import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { FaceLandmarker } from '@mediapipe/tasks-vision'
import type { CSSProperties, FormEvent, PointerEvent, RefObject } from 'react'
import botImage from './covers/room-bot.webp'
import { drawMotion } from '../virtual/studio/characterEditor'
import type { Editor, EyeClosure } from '../virtual/studio/characterEditor'
import { listMyCharacters, loadMyCharacter } from '../virtual/studio/myCharacterService'
import type { CharacterSummary } from '../virtual/studio/myCharacterService'
import { useWorkRoom } from './useWorkRoom'
import type { Member } from './useWorkRoom'
import { activeRoomRequest, prepareRoomCover, roomCapacities } from './workRoomService'
import type { RoomAccess } from './workRoomService'
import './WorkRoomStudio.css'

type Layout = 'single' | 'split' | 'wide' | 'grid'
const bot: Member = {
    id: 'bot', name: '캐릭터봇 · 방 전용', mic: false, headset: false,
    speaking: false, screen: false, camera: false,
}

function AudioIcon({ mic, enabled }: { mic?: boolean; enabled: boolean }) {
    return (
        <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            aria-hidden="true"
        >
            {mic ? (
                <>
                    <rect x="9" y="2" width="6" height="12" rx="3" />
                    <path d="M5 10v1a7 7 0 0 0 14 0v-1M12 18v4m-4 0h8" />
                </>
            ) : (
                <>
                    <path d="M3 14v-2a9 9 0 0 1 18 0v2" />
                    <rect x="3" y="12" width="4" height="8" rx="2" />
                    <rect x="17" y="12" width="4" height="8" rx="2" />
                </>
            )}
            {!enabled && <path d="m3 3 18 18" />}
        </svg>
    )
}

function Media({ stream, audio = false, muted = true }: {
    stream: MediaStream
    audio?: boolean
    muted?: boolean
}) {
    const element = useRef<HTMLMediaElement | null>(null)
    useEffect(() => {
        if (element.current) element.current.srcObject = stream
    }, [stream])
    if (audio) {
        return <audio ref={(node) => { element.current = node }} autoPlay muted={muted} />
    }
    return <video ref={(node) => { element.current = node }} autoPlay playsInline muted />
}

const faceWasm = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.32/wasm'
const faceModel = 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task'

// ⭐ 웹캠 감김 점수를 캐릭터 눈 움직임 범위에 맞춥니다.
function normalizeBlink(score: number) {
    const openScore = 0.12
    const closedScore = 0.80
    return Math.max(0, Math.min(1, (score - openScore) / (closedScore - openScore)))
}

// ⭐ 눈 추적용 영상과 분석 결과는 내 타일에서만 사용합니다.
function useEyeTracking(roomId: string, available: boolean) {
    const eyes = useRef<EyeClosure | undefined>(undefined)
    const dispose = useRef<(() => void) | undefined>(undefined)
    const [enabled, setEnabled] = useState(false)
    const [message, setMessage] = useState('')

    useLayoutEffect(() => () => dispose.current?.(), [roomId, available])

    function stop() {
        dispose.current?.()
        setEnabled(false)
        setMessage('')
    }

    async function start(camera?: MediaStream) {
        if (!available || dispose.current) return

        const video = document.createElement('video')
        video.muted = true
        video.playsInline = true
        let track: MediaStreamTrack | undefined
        let model: FaceLandmarker | undefined
        let frame = 0
        let closed = false
        let lastVideoTime = -1
        let lastFrameAt = -Infinity
        let lastInferenceAt = -Infinity
        let loadingModel = false

        function cleanup() {
            closed = true
            dispose.current = undefined
            eyes.current = undefined
            cancelAnimationFrame(frame)
            track?.removeEventListener('ended', cameraEnded)
            track?.stop()
            video.pause()
            video.srcObject = null
            model?.close()
        }

        function fail(message: string) {
            cleanup()
            setEnabled(false)
            setMessage(message)
        }

        function cameraEnded() {
            fail('웹캠 연결이 끊겼어요. 웹캠 눈 추적을 다시 켜 주세요.')
        }

        function detect(now: number) {
            if (!model || closed) return
            if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && video.currentTime !== lastVideoTime) {
                if (now - lastInferenceAt >= 42) {
                    lastVideoTime = video.currentTime
                    lastFrameAt = lastInferenceAt = now
                    try {
                        const result = model.detectForVideo(video, now)
                        const scores = result.faceBlendshapes[0]?.categories
                        const left = scores?.find(({ categoryName }) => categoryName === 'eyeBlinkLeft')?.score
                        const right = scores?.find(({ categoryName }) => categoryName === 'eyeBlinkRight')?.score
                        const jawOpen = scores?.find(
                            ({ categoryName }) => categoryName === 'jawOpen',
                        )?.score
                        // MediaPipe는 얼굴의 실제 좌우, 그림 레이어는 이미지의 좌우 기준입니다.
                        eyes.current = result.faceLandmarks.length && left !== undefined && right !== undefined
                            ? {
                                eyeL: normalizeBlink(right),
                                eyeR: normalizeBlink(left),
                                jawOpen,
                            }
                            : undefined
                    } catch {
                        fail('웹캠 눈 추적 중 오류가 발생했어요. 다시 켜 주세요.')
                        return
                    }
                }
            } else if (now - lastFrameAt > 250) {
                eyes.current = undefined
            }
            frame = requestAnimationFrame(detect)
        }

        dispose.current = cleanup
        setEnabled(true)
        setMessage('웹캠 눈 추적을 준비 중이에요.')

        try {
            const sharedTrack = camera?.getVideoTracks().find(({ readyState }) => readyState === 'live')
            // 복제한 트랙을 정리해도 작업방 카메라 송출은 계속됩니다.
            if (sharedTrack) {
                track = sharedTrack.clone()
            } else {
                const devices = navigator.mediaDevices
                if (!devices?.getUserMedia) {
                    fail('localhost 또는 HTTPS에서 웹캠 눈 추적을 사용할 수 있어요.')
                    return
                }
                const stream = await devices.getUserMedia({
                    video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: 'user' },
                    audio: false,
                })
                track = stream.getVideoTracks()[0]
            }

            if (closed) {
                track?.stop()
                return
            }
            if (!track || track.readyState !== 'live') {
                cameraEnded()
                return
            }

            track.addEventListener('ended', cameraEnded)
            video.srcObject = new MediaStream([track])
            await video.play()
            if (closed) return

            loadingModel = true
            const { FaceLandmarker, FilesetResolver } = await import('@mediapipe/tasks-vision')
            if (closed) return
            const files = await FilesetResolver.forVisionTasks(faceWasm)
            if (closed) return
            model = await FaceLandmarker.createFromOptions(files, {
                baseOptions: { modelAssetPath: faceModel },
                runningMode: 'VIDEO',
                numFaces: 1,
                outputFaceBlendshapes: true,
            })
            if (closed) {
                model.close()
                return
            }
            setMessage('웹캠 눈 추적이 켜졌어요.')
            frame = requestAnimationFrame(detect)
        } catch (error) {
            if (closed) return
            if (error instanceof DOMException && error.name === 'NotAllowedError' && !loadingModel) {
                fail('카메라 권한이 거부됐어요. 브라우저에서 카메라를 허용한 뒤 다시 켜 주세요.')
            } else {
                fail(loadingModel
                    ? '눈 추적 모델을 불러오지 못했어요. 인터넷 연결을 확인하고 다시 켜 주세요.'
                    : '웹캠을 시작하지 못했어요. 카메라 연결을 확인해 주세요.')
            }
        }
    }

    return { eyes, enabled, message, start, stop }
}

// ⭐ 마이페이지에 저장한 리깅 설정으로 내 참여자 화면에서 재생
function VirtualAvatar({ editor, standalone, eyes }: {
    editor: Editor
    standalone: boolean
    eyes?: RefObject<EyeClosure | undefined>
}) {
    const canvas = useRef<HTMLCanvasElement>(null)

    useEffect(() => {
        const target = canvas.current
        if (!target) return

        const start = performance.now()
        let lastDraw = -Infinity
        let frame = 0

        const animate = (now: number) => {
            if (now - lastDraw >= 30) {
                drawMotion(target, editor, (now - start) / 1000, eyes?.current)
                lastDraw = now
            }
            frame = requestAnimationFrame(animate)
        }

        frame = requestAnimationFrame(animate)
        return () => cancelAnimationFrame(frame)
    }, [editor, eyes])

    return (
        <canvas
            ref={canvas}
            className="workroom-avatar"
            data-standalone={standalone}
            width={editor.source.width}
            height={editor.source.height}
            aria-label="내 마이버추얼"
        />
    )
}

function Feed({ member, stream, self, virtual, eyes }: {
    member: Member
    stream?: MediaStream
    self: boolean
    virtual?: Editor
    eyes?: RefObject<EyeClosure | undefined>
}) {
    const hasMedia = Boolean(stream && (member.screen || member.camera))
    const label = member.screen ? '화면 공유 중' : member.camera ? '카메라 켜짐' : ''
    return (
        <>
            {member.id === bot.id ? (
                <img className="workroom-bot" src={botImage} alt="" />
            ) : stream && hasMedia ? (
                <Media stream={stream} />
            ) : !virtual && (
                <span className="workroom-placeholder">{member.name.slice(0, 1)}</span>
            )}
            <span className="workroom-feed-label">
                {self ? '나 · ' : ''}{member.name}{label ? ' · ' + label : ''}
            </span>
            {virtual && (
                <VirtualAvatar
                    editor={virtual}
                    standalone={!hasMedia}
                    eyes={eyes}
                />
            )}
            {member.id !== bot.id && (
                <div className="workroom-audio-badges">
                    <span aria-label={member.headset ? '헤드셋 켜짐' : '헤드셋 꺼짐'}>
                        <AudioIcon enabled={member.headset} />
                    </span>
                    <span aria-label={member.mic ? '마이크 켜짐' : '마이크 꺼짐'}>
                        <AudioIcon mic enabled={member.mic} />
                    </span>
                </div>
            )}
        </>
    )
}

const resizeHandles = ['n', 'e', 's', 'w', 'ne', 'se', 'sw', 'nw']

export default function WorkRoomStudio({ room, invitePassword, onLeave }: {
    room: RoomAccess
    invitePassword?: string
    onLeave: () => void
}) {
    const media = useWorkRoom(room)
    const [layout, setLayout] = useState<Layout>('single')
    const [selected, setSelected] = useState(room.peer)
    const [second, setSecond] = useState('')
    const [size, setSize] = useState(100)
    const [widths, setWidths] = useState<Record<string, number>>({})
    const [tileHeights, setTileHeights] = useState<Record<string, number>>({})
    const [splitWidth, setSplitWidth] = useState<number>()
    const [height, setHeight] = useState<number>()
    const [full, setFull] = useState<string>()
    const [pip, setPip] = useState(false)
    const [pinned, setPinned] = useState(false)
    const [virtual, setVirtual] = useState<{ id: string; editor: Editor }>()
    const eyeTracking = useEyeTracking(room.peer, Boolean(virtual) && !media.terminated)
    // ⭐ 마이버추얼 선택 후 웹캠으로 눈과 입을 자동 추적합니다.
    const selectedVirtualId = virtual?.id

    useEffect(() => {
        if (!selectedVirtualId || media.terminated) return

        void eyeTracking.start(media.local.camera)
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [selectedVirtualId, media.terminated])
    const [characters, setCharacters] = useState<CharacterSummary[]>()
    const [virtualError, setVirtualError] = useState('')
    const [loadingVirtual, setLoadingVirtual] = useState(false)
    const virtualPicker = useRef<HTMLDialogElement>(null)
    const virtualRequest = useRef(0)
    const [drawing, setDrawing] = useState(false)
    const [music, setMusic] = useState<string>()
    const [musicSearch, setMusicSearch] = useState('')
    const [draft, setDraft] = useState('')
    const [tts, setTts] = useState(false)
    const [status, setStatus] = useState('')
    const [coverSaving, setCoverSaving] = useState(false)
    const [coverPreview, setCoverPreview] = useState<string>()
    const [coverError, setCoverError] = useState('')
    const [capacityDraft, setCapacityDraft] = useState(media.capacity)
    const [capacityError, setCapacityError] = useState('')
    const [capacitySaving, setCapacitySaving] = useState(false)
    const capacityDialog = useRef<HTMLDialogElement>(null)
    const coverDialog = useRef<HTMLDialogElement>(null)
    const coverPicker = useRef<HTMLInputElement>(null)
    const [busy, setBusy] = useState(false)
    const stage = useRef<HTMLDivElement>(null)
    const thumbnails = useRef<HTMLElement>(null)
    const canvas = useRef<HTMLCanvasElement>(null)
    const musicPanel = useRef<HTMLDetailsElement>(null)
    const log = useRef<HTMLDivElement>(null)
    const invitation = useRef<HTMLDialogElement>(null)
    const confirmation = useRef<HTMLDialogElement>(null)
    const fullDialog = useRef<HTMLDialogElement>(null)
    const previousMessage = useRef(0)
    const move = useRef<{ x: number; y: number } | undefined>(undefined)

    const me: Member = {
        id: room.peer,
        name: media.members.find((member) => member.id === room.peer)?.name ?? '내 화면',
        mic: Boolean(media.local.mic),
        headset: media.headset,
        speaking: media.speaking && Boolean(media.local.mic),
        screen: Boolean(media.local.screen),
        camera: Boolean(media.local.camera),
    }
    const people = [me, ...media.members.filter((member) => member.id !== room.peer)]
    const participants = [...people, bot]
    const stackedGrid = layout === 'grid' && participants.length === 2
    const primary = participants.find((member) => member.id === selected) ?? me
    const secondary = participants.find((member) => member.id === second && member.id !== primary.id)
        ?? participants.find((member) => member.id !== primary.id)
        ?? bot
    const expanded = participants.find((member) => member.id === full)

    useEffect(() => {
        if (log.current) log.current.scrollTop = log.current.scrollHeight
        const newest = media.messages.at(-1)
        if (tts && media.headset && newest && previousMessage.current && newest.id > previousMessage.current) {
            const speech = new SpeechSynthesisUtterance(newest.body)
            speech.lang = 'ko-KR'
            window.speechSynthesis?.speak(speech)
        }
        previousMessage.current = newest?.id ?? 0
    }, [media.messages, media.headset, tts])

    useEffect(() => () => {
        if (music) URL.revokeObjectURL(music)
    }, [music])

    useEffect(() => {
        if (!tts || !media.headset) window.speechSynthesis?.cancel()
        return () => window.speechSynthesis?.cancel()
    }, [tts, media.headset])

    // ⭐ 분할 보기에서 공유 프레임과 조작 버튼의 자리를 확보합니다.
    useLayoutEffect(() => {
        const frame = stage.current
        const strip = thumbnails.current
        const columns = frame?.closest<HTMLElement>('.workroom-columns')
        const share = frame?.closest<HTMLElement>('.workroom-share')
        if (!frame || !columns || !share) return

        const workroom = columns.closest<HTMLElement>('.workroom')
        const toolbar = share.querySelector<HTMLElement>('.workroom-toolbar')
        const chat = columns.querySelector<HTMLElement>('.workroom-chat')
        const heading = workroom?.querySelector<HTMLElement>('.workroom-heading')
        const split = layout === 'split' || layout === 'wide'
        const mobile = window.matchMedia('(max-width: 650px)')

        const fit = () => {
            if (split && workroom && heading) {
                const columnsTop = heading.getBoundingClientRect().bottom + window.scrollY
                    + (parseFloat(getComputedStyle(heading).marginBottom) || 0)
                const bottomPadding = parseFloat(getComputedStyle(workroom).paddingBottom) || 0
                const available = window.innerHeight - columnsTop - bottomPadding
                const shareStyle = getComputedStyle(share)
                const shareChrome = (toolbar?.getBoundingClientRect().height ?? 0)
                    + parseFloat(shareStyle.paddingTop) + parseFloat(shareStyle.paddingBottom)
                    + parseFloat(shareStyle.borderTopWidth) + parseFloat(shareStyle.borderBottomWidth)
                const rowGap = parseFloat(getComputedStyle(columns).rowGap) || 0
                const chatSpace = mobile.matches && chat ? chat.getBoundingClientRect().height + rowGap : 0
                const minimumStage = mobile.matches ? 220 : 150
                const reserved = Math.max(minimumStage + shareChrome + chatSpace, available)

                columns.style.setProperty('--split-reserved-height', reserved + 'px')
                frame.style.setProperty('--stage-limit', (reserved - shareChrome - chatSpace) + 'px')
                return
            }

            if (!strip) return

            const occupied = strip.getBoundingClientRect().bottom - frame.getBoundingClientRect().height
            const available = Math.max(128, window.innerHeight - occupied - 16)
            frame.style.setProperty('--stage-limit', available + 'px')
        }

        fit()
        const observer = new ResizeObserver(fit)
        for (const element of [workroom?.previousElementSibling, heading, toolbar, strip]) {
            if (element) observer.observe(element)
        }
        window.addEventListener('resize', fit)
        return () => {
            observer.disconnect()
            window.removeEventListener('resize', fit)
            frame.style.removeProperty('--stage-limit')
            columns.style.removeProperty('--split-reserved-height')
        }
    }, [layout, media.terminated])

    // ⭐ 목록을 열 때마다 계정에 등록된 캐릭터를 불러오기
    async function openVirtualPicker() {
        const request = ++virtualRequest.current
        setCharacters(undefined)
        setVirtualError('')
        setLoadingVirtual(false)
        virtualPicker.current?.showModal()

        try {
            const items = await listMyCharacters()
            if (request === virtualRequest.current) setCharacters(items)
        } catch {
            if (request === virtualRequest.current) {
                setVirtualError('마이버추얼 목록을 불러오지 못했어요.')
            }
        }
    }

    async function chooseVirtual(id: string) {
        const request = ++virtualRequest.current
        setLoadingVirtual(true)
        setVirtualError('')

        try {
            const editor = await loadMyCharacter(id)
            if (request !== virtualRequest.current || !virtualPicker.current?.open) return

            setVirtual({ id, editor })
            setStatus('내 화면에 마이버추얼을 켰어요.')
            virtualPicker.current?.close()
        } catch {
            if (request === virtualRequest.current) {
                setVirtualError('캐릭터를 불러오지 못했어요. 다시 선택해 주세요.')
            }
        } finally {
            if (request === virtualRequest.current) setLoadingVirtual(false)
        }
    }

    function streamFor(id: string) {
        return id === room.peer ? media.local.screen ?? media.local.camera : media.remote[id]
    }

    function selectMember(id: string) {
        if (pinned) return
        if (layout === 'single') {
            setSelected(id)
        } else if (primary.id === id) {
            setSelected(secondary.id)
            setSecond(id)
        } else {
            setSecond(id)
        }
    }

    useEffect(() => {
        const dialog = fullDialog.current
        if (!full || !dialog || dialog.open) return
        dialog.showModal()
        const onFullscreenChange = () => {
            if (document.fullscreenElement !== dialog && dialog.open) dialog.close()
        }
        void dialog.requestFullscreen?.().then(() => {
            if (document.fullscreenElement === dialog) {
                document.addEventListener('fullscreenchange', onFullscreenChange)
            }
        }).catch(() => {})
        return () => {
            document.removeEventListener('fullscreenchange', onFullscreenChange)
            if (document.fullscreenElement === dialog) {
                void document.exitFullscreen().catch(() => {})
            }
        }
    }, [full])

    function togglePip() {
        if (document.pictureInPictureElement) {
            void document.exitPictureInPicture().catch(report)
            return
        }
        if (pip) {
            closePip()
            return
        }
        const video = stage.current?.querySelector<HTMLVideoElement>('[data-member="' + primary.id + '"] video')
        if (video && video.readyState > 0 && document.pictureInPictureEnabled) {
            void video.requestPictureInPicture().then(() => {
                setPip(true)
                setStatus('PiP 켜짐')
                video.addEventListener('leavepictureinpicture', closePip, { once: true })
            }).catch(() => {
                setPip(true)
                setStatus('PiP 켜짐')
            })
            return
        }
        setPip(true)
        setStatus('PiP 켜짐')
    }

    function closePip() {
        setPip(false)
        setStatus('PiP 꺼짐')
    }

    function report(error: unknown) {
        setStatus(error instanceof Error ? error.message : '요청을 처리하지 못했어요.')
    }

    // ⭐ 방에 접속한 참여자가 목록의 대표 이미지를 변경합니다.
    async function previewCover(file: File) {
        try {
            setCoverError('')
            setCoverPreview(await prepareRoomCover(file))
            coverDialog.current?.showModal()
        } catch (error) {
            report(error)
        }
    }

    async function changeCover() {
        if (!coverPreview || coverSaving) return
        setCoverSaving(true)
        setCoverError('')
        try {
            await activeRoomRequest(room, 'cover', { cover: coverPreview })
            coverDialog.current?.close()
            setStatus('작업방 대표 이미지를 저장했어요.')
        } catch (error) {
            setCoverError(error instanceof Error ? error.message : '이미지를 저장하지 못했어요.')
        } finally {
            setCoverSaving(false)
        }
    }

    async function saveCapacity(event: FormEvent<HTMLFormElement>) {
        event.preventDefault()
        if (capacitySaving) return
        setCapacitySaving(true)
        setCapacityError('')
        try {
            await activeRoomRequest(room, 'capacity', { capacity: capacityDraft })
            capacityDialog.current?.close()
            setStatus('입장 정원을 변경했어요.')
        } catch (error) {
            setCapacityError(error instanceof Error ? error.message : '정원을 변경하지 못했어요.')
        } finally {
            setCapacitySaving(false)
        }
    }

    async function send(action: 'messages' | 'dice', event?: FormEvent) {
        event?.preventDefault()
        const body = draft.trim()
        if (busy || (action === 'messages' && !body)) return
        setBusy(true)
        try {
            await activeRoomRequest(room, action, action === 'messages' ? { body } : {})
            if (action === 'messages') {
                setDraft((current) => current.trim() === body ? '' : current)
                const song = /^@유튜브\s+(.+)$/.exec(body)
                if (song) {
                    setMusicSearch(song[1])
                    if (musicPanel.current) musicPanel.current.open = true
                }
            }
        } catch (error) {
            report(error)
        } finally {
            setBusy(false)
        }
    }

    async function exit(close: boolean) {
        if (busy) return
        setBusy(true)
        try {
            eyeTracking.stop()
            await activeRoomRequest(room, close ? 'close' : 'leave', {}, '', !close)
            onLeave()
        } catch (error) {
            if (close) report(error)
            else onLeave()
        } finally {
            setBusy(false)
        }
    }

    // ⭐ 타일은 비율을 유지하고 기본 화면의 크기는 높이와 너비를 별도로 조절합니다.
    function resize(event: PointerEvent<HTMLSpanElement>, id: string, edge: string) {
        event.preventDefault()
        event.stopPropagation()
        const handle = event.currentTarget
        const tile = handle.parentElement
        const area = tile?.closest<HTMLElement>('.workroom-stage')
        if (!tile || !area) return
        const start = {
            x: event.clientX,
            y: event.clientY,
            width: tile.offsetWidth,
            height: area.offsetHeight,
            tileHeight: tile.offsetHeight,
        }
        const areaStyle = getComputedStyle(area)
        const otherTile = stackedGrid ? Array.from(area.children).find((child) => child !== tile) : undefined
        const remainingHeight = area.getBoundingClientRect().height
            - (otherTile?.getBoundingClientRect().height ?? 0)
            - (parseFloat(areaStyle.rowGap) || 0)
        const cellWidth = layout === 'grid' && !stackedGrid
            ? parseFloat(areaStyle.gridTemplateColumns)
            : area.clientWidth
        const cellHeight = layout === 'grid' && !stackedGrid
            ? parseFloat(areaStyle.gridTemplateRows)
            : area.clientHeight
        const pointerId = event.pointerId
        handle.setPointerCapture(pointerId)
        const drag = (pointer: globalThis.PointerEvent) => {
            const dx = (pointer.clientX - start.x) * (edge.includes('w') ? -1 : 1)
            const dy = (pointer.clientY - start.y) * (edge.includes('n') ? -1 : 1)
            const horizontal = /[ew]/.test(edge)
            const vertical = /[ns]/.test(edge)
            if (stackedGrid) {
                // ⭐ 상대 타일의 높이를 유지하고 남은 세로 공간까지 늘립니다.
                if (horizontal) {
                    const width = Math.min(cellWidth, Math.max(96, start.width + dx))
                    setWidths((current) => ({ ...current, [id]: width }))
                }
                if (vertical) {
                    const nextHeight = Math.min(remainingHeight, Math.max(48, start.tileHeight + dy))
                    setTileHeights((current) => ({ ...current, [id]: nextHeight }))
                }
            } else if (layout === 'grid') {
                const delta = horizontal && (!vertical || Math.abs(dx) >= Math.abs(dy)) ? dx : dy * 16 / 9
                const widthLimit = Math.min(cellWidth, cellHeight * 16 / 9)
                const minimumWidth = Math.min(64, widthLimit / 2)
                const width = Math.min(widthLimit, Math.max(minimumWidth, start.width + delta))
                setWidths((current) => ({ ...current, [id]: width }))
            } else {
                if (vertical) setHeight(Math.max(150, start.height + dy))
                if (horizontal && layout !== 'single') {
                    const percent = ((start.width + dx) / area.clientWidth) * 100
                    const primaryPercent = id === primary.id ? percent : 100 - percent
                    setSplitWidth(Math.max(20, Math.min(80, primaryPercent)))
                }
            }
        }
        const stop = () => handle.removeEventListener('pointermove', drag)
        handle.addEventListener('pointermove', drag)
        handle.addEventListener('lostpointercapture', stop, { once: true })
    }

    function draw(event: PointerEvent<HTMLCanvasElement>) {
        const surface = event.currentTarget
        const rect = surface.getBoundingClientRect()
        const point = {
            x: (event.clientX - rect.left) * surface.width / rect.width,
            y: (event.clientY - rect.top) * surface.height / rect.height,
        }
        if (event.type === 'pointerdown') {
            surface.setPointerCapture(event.pointerId)
        } else if (!surface.hasPointerCapture(event.pointerId) || !move.current) {
            return
        }
        const context = surface.getContext('2d')
        if (!context) return
        context.strokeStyle = '#c682ff'
        context.lineWidth = 5
        context.lineCap = 'round'
        context.beginPath()
        context.moveTo(move.current?.x ?? point.x, move.current?.y ?? point.y)
        context.lineTo(point.x, point.y)
        context.stroke()
        move.current = point
    }

    function renderFeed(member: Member, handles: boolean) {
        const gridWidth = widths[member.id]
        const tileHeight = tileHeights[member.id]
        const style = handles && layout === 'grid'
            ? {
                '--tile-override': gridWidth ? gridWidth + 'px' : undefined,
                '--tile-height': tileHeight ? tileHeight + 'px' : undefined,
            } as CSSProperties
            : undefined
        // ⭐ 1:1은 같은 크기로 고정하고 드래그 손잡이를 표시하지 않습니다.
        const edges = layout === 'split' ? [] : layout === 'single' ? ['s'] : resizeHandles
        return (
            <div
                key={member.id}
                className="workroom-feed"
                data-speaking={Boolean(member.mic && member.speaking)}
                data-member={member.id}
                style={style}
                data-resizable={handles && layout === 'grid'}
                onDoubleClick={handles ? () => setFull(member.id) : undefined}
            >
                <Feed
                    member={member}
                    self={member.id === room.peer}
                    stream={streamFor(member.id)}
                    virtual={member.id === room.peer ? virtual?.editor : undefined}
                    eyes={member.id === room.peer ? eyeTracking.eyes : undefined}
                />
                {handles && edges.map((edge) => (
                    <span
                        key={edge}
                        className={'workroom-resize workroom-resize-' + edge}
                        onPointerDown={(event) => resize(event, member.id, edge)}
                        onDoubleClick={(event) => event.stopPropagation()}
                        aria-hidden="true"
                    />
                ))}
            </div>
        )
    }

    if (media.terminated) {
        return (
            <main className="workroom">
                <p role="status">{media.connectionStatus}</p>
                <button onClick={onLeave}>작업방 목록</button>
            </main>
        )
    }

    const stageStyle = {
        '--tile-scale': size / 100,
        '--grid-rows-desktop': Math.ceil(participants.length / 3),
        '--grid-rows-tablet': Math.ceil(participants.length / 2),
        '--grid-rows-mobile': participants.length,
        '--split-width': (layout === 'wide' ? (splitWidth ?? 66.67) : 50) + '%',
        '--frame-height': height ? height + 'px' : undefined,
    } as CSSProperties
    const nativePip = pip && Boolean(document.pictureInPictureElement)

    return (
        <main
            className="workroom"
            data-pinned={pinned}
            data-grid={layout === 'grid'}
            data-split={layout === 'split' || layout === 'wide'}
        >
            <small>작업방 / 화면공유</small>
            <div className="workroom-heading">
                <div className="workroom-actions">
                    <h1>{room.name}</h1>
                    <span className="workroom-count">{people.length}/{media.capacity}명</span>
                    {room.owner && (
                        <button
                            type="button"
                            onClick={() => {
                                setCapacityDraft(media.capacity)
                                setCapacityError('')
                                capacityDialog.current?.showModal()
                            }}
                        >
                            정원 설정
                        </button>
                    )}
                    <button
                        type="button"
                        disabled={coverSaving}
                        onClick={() => coverPicker.current?.click()}
                    >
                        {coverSaving ? '이미지 저장 중…' : '대표 이미지 변경'}
                    </button>
                    <input
                        ref={coverPicker}
                        type="file"
                        accept="image/jpeg,image/png,image/webp"
                        hidden
                        onChange={(event) => {
                            const file = event.currentTarget.files?.[0]
                            event.currentTarget.value = ''
                            if (file) void previewCover(file)
                        }}
                    />
                    {room.owner && room.roomNumber && (
                        <button onClick={() => invitation.current?.showModal()}>초대 정보</button>
                    )}
                </div>
                <div className="workroom-actions">
                    <label>
                        화면 분할{' '}
                        <select
                            aria-label="화면 분할"
                            value={layout}
                            onChange={(event) => {
                                setLayout(event.target.value as Layout)
                                setSplitWidth(undefined)
                            }}
                        >
                            <option value="single">일반 보기</option>
                            <option value="split">1:1</option>
                            <option value="wide">2:1</option>
                            <option value="grid">균등 격자</option>
                        </select>
                    </label>
                    {layout === 'grid' && (
                        <label className="workroom-scale">
                            타일 크기
                            <input
                                type="range"
                                min="40"
                                max="100"
                                value={size}
                                onChange={(event) => {
                                    setSize(Number(event.target.value))
                                    setWidths({})
                                    setTileHeights({})
                                }}
                            />
                        </label>
                    )}
                    <button aria-pressed={pinned} onClick={() => setPinned(!pinned)}>화면 고정</button>
                    <button aria-pressed={pip} onClick={togglePip}>PiP</button>
                </div>
            </div>

            <div className="workroom-columns">
                <section className="workroom-panel workroom-share" aria-label="공유 화면">
                    <div
                        ref={stage}
                        className="workroom-stage"
                        data-layout={layout}
                        data-stacked={stackedGrid}
                        style={stageStyle}
                    >
                        {layout === 'grid'
                            ? participants.map((member) => renderFeed(member, true))
                            : renderFeed(primary, true)}
                        {(layout === 'split' || layout === 'wide') && renderFeed(secondary, true)}
                        {layout !== 'grid' && (
                            <canvas
                                ref={canvas}
                                className="workroom-canvas"
                                data-active={drawing}
                                width={1600}
                                height={900}
                                onPointerDown={draw}
                                onPointerMove={draw}
                                onLostPointerCapture={() => { move.current = undefined }}
                                aria-label="공유 화면 위에 그리기"
                            />
                        )}
                    </div>

                    <div className="workroom-actions workroom-toolbar">
                        <button
                            aria-pressed={me.mic}
                            onClick={() => void media.toggleSource('mic').catch(report)}
                        >
                            <AudioIcon mic enabled={me.mic} /> 마이크
                        </button>
                        <button
                            aria-pressed={media.headset}
                            onClick={() => {
                                media.setHeadset(!media.headset)
                                setStatus(media.headset ? '헤드셋 꺼짐' : '헤드셋 켜짐')
                            }}
                        >
                            <AudioIcon enabled={media.headset} /> 헤드셋
                        </button>
                        <button
                            aria-pressed={me.screen}
                            onClick={() => void media.toggleSource('screen').catch(report)}
                        >
                            화면 공유
                        </button>
                        <button
                            aria-pressed={me.camera}
                            onClick={() => void media.toggleSource('camera').catch(report)}
                        >
                            카메라
                        </button>
                        <button
                            aria-haspopup="dialog"
                            onClick={() => void openVirtualPicker()}
                        >
                            마이버추얼
                        </button>
                        {virtual && (
                            <button
                                type="button"
                                aria-pressed={eyeTracking.enabled}
                                onClick={() => {
                                    if (eyeTracking.enabled) eyeTracking.stop()
                                    else void eyeTracking.start(media.local.camera)
                                }}
                            >
                                웹캠 눈 추적
                            </button>
                        )}
                        <button
                            disabled={layout === 'grid'}
                            aria-pressed={drawing && layout !== 'grid'}
                            onClick={() => setDrawing(!drawing)}
                        >
                            그리기
                        </button>
                        {drawing && layout !== 'grid' && (
                            <button onClick={() => canvas.current?.getContext('2d')?.clearRect(0, 0, 1600, 900)}>
                                지우기
                            </button>
                        )}
                        <button className="workroom-danger" disabled={busy} onClick={() => void exit(false)}>
                            나가기
                        </button>
                        {room.owner && (
                            <button className="workroom-danger" onClick={() => confirmation.current?.showModal()}>
                                방 종료
                            </button>
                        )}
                    </div>


                </section>

                <aside className="workroom-panel workroom-chat">
                    <div className="workroom-chat-heading">
                        <h2>채팅</h2>
                        <details className="workroom-music" ref={musicPanel}>
                            <summary>음악봇</summary>
                            <div className="workroom-actions">
                                <label>
                                    내 기기 음원
                                    <input
                                        type="file"
                                        accept="audio/*"
                                        onChange={(event) => {
                                            const file = event.target.files?.[0]
                                            if (file) setMusic(URL.createObjectURL(file))
                                        }}
                                    />
                                </label>
                                {music && <audio src={music} controls muted={!media.headset} />}
                                {musicSearch && (
                                    <a
                                        href={'https://www.youtube.com/results?search_query=' + encodeURIComponent(musicSearch)}
                                        target="_blank"
                                        rel="noreferrer"
                                    >
                                        유튜브에서 찾기
                                    </a>
                                )}
                            </div>
                        </details>
                    </div>
                    <div className="workroom-log" ref={log} role="log" aria-label="작업방 채팅">
                        {media.messages.map((message) => (
                            <article key={message.id}>
                                <strong>{message.name}</strong>{' '}
                                <time dateTime={new Date(message.created * 1000).toISOString()}>
                                    {new Date(message.created * 1000).toLocaleTimeString('ko-KR', {
                                        hour: '2-digit', minute: '2-digit',
                                    })}
                                </time>
                                <p>{message.body}</p>
                            </article>
                        ))}
                    </div>
                    <form className="workroom-composer" onSubmit={(event) => void send('messages', event)}>
                        <input
                            aria-label="메시지 보내기"
                            placeholder="메시지 보내기"
                            value={draft}
                            maxLength={300}
                            onChange={(event) => setDraft(event.target.value)}
                        />
                        <button type="button" aria-pressed={tts} onClick={() => setTts(!tts)}>TTS</button>
                        <button type="button" disabled={busy} onClick={() => void send('dice')}>주사위</button>
                        <button className="workroom-primary" disabled={busy || !draft.trim()}>전송</button>
                    </form>
                </aside>
            </div>

            {layout === 'single' && (
                <section className="workroom-participants" ref={thumbnails}>
                    <h2>참여자 화면</h2>
                    <div className="workroom-thumbnails">
                        {participants.map((member) => (
                            <button
                                key={member.id}
                                className="workroom-thumbnail"
                                aria-label={member.name + ' 화면 선택'}
                                aria-pressed={member.id === primary.id || (layout !== 'single' && member.id === secondary.id)}
                                onClick={() => selectMember(member.id)}
                                onDoubleClick={() => setFull(member.id)}
                            >
                                {renderFeed(member, false)}
                            </button>
                        ))}
                    </div>
                </section>
            )}

            {virtual && (
                <p className="workroom-eye-status" role="status">
                    {eyeTracking.message}
                </p>
            )}
            <p className="workroom-status" role="status">{status || media.connectionStatus}</p>

            {pip && !nativePip && (
                <aside className="workroom-pip" aria-label="PiP 창">
                    {renderFeed(primary, false)}
                    <button onClick={closePip}>PiP 닫기</button>
                </aside>
            )}

            <dialog
                className="workroom-confirm workroom-virtual-picker"
                ref={virtualPicker}
                aria-labelledby="workroom-virtual-title"
                onClose={() => { virtualRequest.current++ }}
            >
                <h2 id="workroom-virtual-title">마이버추얼 선택</h2>
                {virtualError && <p role="alert">{virtualError}</p>}
                {!characters && !virtualError && <p role="status">목록을 불러오는 중이에요.</p>}
                {characters?.length === 0 && <p>마이페이지에 등록한 캐릭터가 없어요.</p>}
                {loadingVirtual && <p role="status">캐릭터를 불러오는 중이에요.</p>}
                {characters && characters.length > 0 && (
                    <ul className="workroom-virtual-options">
                        {characters.map(({ id, thumbnail, created_at }, index) => (
                            <li key={id}>
                                <button
                                    type="button"
                                    aria-pressed={virtual?.id === id}
                                    disabled={loadingVirtual}
                                    onClick={() => void chooseVirtual(id)}
                                >
                                    <img src={thumbnail} alt="" />
                                    <span>마이버추얼 {index + 1}</span>
                                    <time dateTime={created_at}>
                                        {new Date(created_at).toLocaleDateString('ko-KR')}
                                    </time>
                                </button>
                            </li>
                        ))}
                    </ul>
                )}
                <div className="workroom-actions">
                    <button type="button" onClick={() => virtualPicker.current?.close()}>닫기</button>
                    {!characters && virtualError && (
                        <button type="button" onClick={() => void openVirtualPicker()}>다시 시도</button>
                    )}
                    {virtual && (
                        <button
                            type="button"
                            onClick={() => {
                                eyeTracking.stop()
                                setVirtual(undefined)
                                setStatus('마이버추얼을 껐어요.')
                                virtualPicker.current?.close()
                            }}
                        >
                            마이버추얼 끄기
                        </button>
                    )}
                </div>
            </dialog>

            <dialog className="workroom-full" ref={fullDialog} onClose={() => setFull(undefined)}>
                {expanded && renderFeed(expanded, false)}
                <button onClick={() => fullDialog.current?.close()}>전체보기 닫기</button>
            </dialog>

            {room.owner && room.roomNumber && (
                <dialog className="workroom-confirm" ref={invitation}>
                    <h2>초대 정보</h2>
                    <p>방 번호 {room.roomNumber}</p>
                    {!invitePassword && <p>방을 만들 때 설정한 비밀번호를 함께 알려주세요.</p>}
                    <div className="workroom-actions">
                        <button onClick={() => invitation.current?.close()}>닫기</button>
                        <button
                            onClick={() => {
                                const info = '방 번호: ' + room.roomNumber
                                const text = invitePassword ? info + '\n비밀번호: ' + invitePassword : info
                                void navigator.clipboard.writeText(text).then(() => {
                                    invitation.current?.close()
                                    setStatus(invitePassword ? '초대 정보를 복사했어요.' : '방 번호를 복사했어요.')
                                }).catch(report)
                            }}
                        >
                            {invitePassword ? '방 번호와 비밀번호 복사' : '방 번호 복사'}
                        </button>
                    </div>
                </dialog>
            )}

            {room.owner && (
                <dialog
                    ref={capacityDialog}
                    className="workroom-confirm"
                    aria-labelledby="workroom-capacity-title"
                    onCancel={(event) => {
                        if (capacitySaving) event.preventDefault()
                    }}
                >
                    <h2 id="workroom-capacity-title">입장 정원 설정</h2>
                    <form onSubmit={saveCapacity}>
                        <p>현재 {people.length}명이 참여 중이에요.</p>
                        <div className="workroom-actions">
                            <select
                                aria-label="입장 정원"
                                value={capacityDraft}
                                disabled={capacitySaving}
                                onChange={(event) => setCapacityDraft(Number(event.target.value))}
                            >
                                {roomCapacities.map((count) => (
                                    <option key={count} value={count} disabled={count < people.length}>
                                        {count}명
                                    </option>
                                ))}
                            </select>
                            <button
                                type="button"
                                disabled={capacitySaving}
                                onClick={() => capacityDialog.current?.close()}
                            >
                                취소
                            </button>
                            <button className="workroom-primary" disabled={capacitySaving}>저장</button>
                        </div>
                        {capacityError && <p role="alert">{capacityError}</p>}
                    </form>
                </dialog>
            )}

            <dialog
                ref={coverDialog}
                className="workroom-confirm workroom-cover-preview"
                aria-labelledby="workroom-cover-preview-title"
                onClose={() => setCoverPreview(undefined)}
                onCancel={(event) => {
                    if (coverSaving) event.preventDefault()
                }}
            >
                <h2 id="workroom-cover-preview-title">대표 이미지 미리보기</h2>
                {coverPreview && <img src={coverPreview} alt="선택한 작업방 대표 이미지" />}
                {coverError && <p role="alert">{coverError}</p>}
                <div className="workroom-actions">
                    <button disabled={coverSaving} onClick={() => coverDialog.current?.close()}>
                        취소
                    </button>
                    <button
                        className="workroom-primary"
                        disabled={coverSaving}
                        onClick={() => void changeCover()}
                    >
                        {coverSaving ? '저장 중…' : '저장'}
                    </button>
                </div>
            </dialog>

            <dialog className="workroom-confirm" ref={confirmation}>
                <h2>작업방을 종료할까요?</h2>
                <p>채팅 기록이 삭제되고 이 방에 다시 입장할 수 없어요.</p>
                <div className="workroom-actions">
                    <button onClick={() => confirmation.current?.close()}>취소</button>
                    <button
                        className="workroom-danger"
                        onClick={() => {
                            confirmation.current?.close()
                            void exit(true)
                        }}
                    >
                        방 종료 확인
                    </button>
                </div>
            </dialog>

            {Object.entries(media.remote).map(([id, stream]) => (
                <Media key={id} stream={stream} audio muted={!media.headset} />
            ))}
        </main>
    )
}
