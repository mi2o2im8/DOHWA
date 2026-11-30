import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { CSSProperties, FormEvent, PointerEvent } from 'react'
import botImage from './covers/room-bot.webp'
import virtualSample from './covers/room-virtual.webp'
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

function Feed({ member, stream, self, virtual }: {
    member: Member
    stream?: MediaStream
    self: boolean
    virtual?: string
}) {
    const label = member.screen ? '화면 공유 중' : member.camera ? '카메라 켜짐' : ''
    return (
        <>
            {member.id === bot.id ? (
                <img className="workroom-bot" src={botImage} alt="" />
            ) : stream && (member.screen || member.camera) ? (
                <Media stream={stream} />
            ) : (
                <span className="workroom-placeholder">{member.name.slice(0, 1)}</span>
            )}
            <span className="workroom-feed-label">
                {self ? '나 · ' : ''}{member.name}{label ? ' · ' + label : ''}
            </span>
            {virtual && (
                <img className="workroom-avatar" src={virtual} alt="내 마이버추얼" />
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
    const [splitWidth, setSplitWidth] = useState<number>()
    const [height, setHeight] = useState<number>()
    const [full, setFull] = useState<string>()
    const [pip, setPip] = useState(false)
    const [pinned, setPinned] = useState(false)
    const [virtual, setVirtual] = useState<string>()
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

    // ⭐ 화면 너비는 CSS로 고정하고, 썸네일을 위한 높이는 첫 페인트 전에 확보합니다.
    useLayoutEffect(() => {
        const frame = stage.current
        const strip = thumbnails.current
        if (!frame || !strip) return

        function fit() {
            if (!frame || !strip) return
            const occupied = strip.getBoundingClientRect().bottom - frame.getBoundingClientRect().height
            const available = Math.max(128, window.innerHeight - occupied - 16)
            frame.style.setProperty('--stage-limit', available + 'px')
        }

        fit()
        const observer = new ResizeObserver(fit)
        const workroom = frame.closest('.workroom')
        const observed = [
            workroom?.previousElementSibling,
            workroom?.querySelector('.workroom-heading'),
            workroom?.querySelector('.workroom-toolbar'),

            strip,
        ]
        for (const element of observed) {
            if (element) observer.observe(element)
        }
        window.addEventListener('resize', fit)
        return () => {
            observer.disconnect()
            window.removeEventListener('resize', fit)
            frame.style.removeProperty('--stage-limit')
        }
    }, [layout, media.terminated])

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
        const start = { x: event.clientX, y: event.clientY, width: tile.offsetWidth, height: area.offsetHeight }
        const pointerId = event.pointerId
        handle.setPointerCapture(pointerId)
        const drag = (pointer: globalThis.PointerEvent) => {
            const dx = (pointer.clientX - start.x) * (edge.includes('w') ? -1 : 1)
            const dy = (pointer.clientY - start.y) * (edge.includes('n') ? -1 : 1)
            const horizontal = /[ew]/.test(edge)
            const vertical = /[ns]/.test(edge)
            if (stackedGrid) {
                const delta = horizontal ? dx : dy * 16 / 9
                const percent = Math.round((start.width + delta) / area.clientWidth * 100)
                setSize(Math.max(40, Math.min(100, percent)))
            } else if (layout === 'grid') {
                const delta = horizontal && (!vertical || Math.abs(dx) >= Math.abs(dy)) ? dx : dy * 16 / 9
                const width = Math.max(112, Math.min(area.clientWidth, start.width + delta))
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
        const style = layout === 'grid' && gridWidth
            ? { '--tile-override': gridWidth + 'px' } as CSSProperties
            : undefined
        const edges = layout === 'single' ? ['s'] : resizeHandles
        return (
            <div
                key={member.id}
                className="workroom-feed"
                data-speaking={Boolean(member.mic && member.speaking)}
                data-member={member.id}
                style={style}
                onDoubleClick={handles ? () => setFull(member.id) : undefined}
            >
                <Feed
                    member={member}
                    self={member.id === room.peer}
                    stream={streamFor(member.id)}
                    virtual={member.id === room.peer ? virtual : undefined}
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
        '--split-width': (splitWidth ?? (layout === 'wide' ? 66.67 : 50)) + '%',
        '--frame-height': height ? height + 'px' : undefined,
    } as CSSProperties
    const nativePip = pip && Boolean(document.pictureInPictureElement)

    return (
        <main className="workroom" data-pinned={pinned} data-grid={layout === 'grid'}>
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
                            aria-pressed={Boolean(virtual)}
                            onClick={() => {
                                setVirtual(virtual ? undefined : virtualSample)
                                setStatus(virtual ? '마이버추얼 꺼짐' : '샘플 마이버추얼 켜짐')
                            }}
                        >
                            마이버추얼
                        </button>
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

            {layout !== 'grid' && (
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

            <p className="workroom-status" role="status">{status || media.connectionStatus}</p>

            {pip && !nativePip && (
                <aside className="workroom-pip" aria-label="PiP 창">
                    {renderFeed(primary, false)}
                    <button onClick={closePip}>PiP 닫기</button>
                </aside>
            )}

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
