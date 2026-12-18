import { useCallback, useEffect, useRef, useState } from 'react'
import { activeRoomRequest, RoomError } from './workRoomService'
import type { RoomAccess } from './workRoomService'

export type Member = {
    id: string
    name: string
    mic: boolean
    headset: boolean
    speaking: boolean
    screen: boolean
    camera: boolean
}

export type ChatMessage = {
    id: number
    name: string
    body: string
    created: number
}

type SignalPayload =
    | { kind: 'offer' | 'answer'; data: RTCSessionDescriptionInit }
    | { kind: 'candidate'; data: RTCIceCandidateInit }

type Signal = SignalPayload & { id: number; sender: string }

type RoomState = {
    capacity: number
    members: Member[]
    messages: ChatMessage[]
    signals: Signal[]
}

type MediaSource = 'screen' | 'camera' | 'mic'
type Sources = Partial<Record<MediaSource, MediaStream>>
type Connection = {
    pc: RTCPeerConnection
    video?: RTCRtpSender
    audio?: RTCRtpSender
    candidates: RTCIceCandidateInit[]
    outbox: SignalPayload[]
}

const defaultIceServers = [{ urls: 'stun:stun.l.google.com:19302' }]

function mediaConfig(): RTCConfiguration {
    try {
        const configured = import.meta.env.VITE_WORKROOM_ICE_SERVERS
        return { iceServers: configured ? JSON.parse(configured) : defaultIceServers }
    } catch {
        return { iceServers: defaultIceServers }
    }
}

function stopStream(stream?: MediaStream) {
    stream?.getTracks().forEach((track) => track.stop())
}

// ⭐ 영상과 마이크 트랙을 참여자별 WebRTC 연결에 연결합니다.
export function useWorkRoom(room: RoomAccess) {
    const [capacity, setCapacity] = useState(room.capacity ?? 6)
    const [members, setMembers] = useState<Member[]>([])
    const [messages, setMessages] = useState<ChatMessage[]>([])
    const [remote, setRemote] = useState<Record<string, MediaStream>>({})
    const [local, setLocal] = useState<Sources>({})
    const [headset, setHeadset] = useState(true)
    const [speaking, setSpeaking] = useState(false)
    const [connectionStatus, setConnectionStatus] = useState('')
    const [terminated, setTerminated] = useState(false)
    const sources = useRef<Sources>({})
    const connections = useRef(new Map<string, Connection>())
    const alive = useRef(false)
    // ⭐ 퇴장 중 상태 조회 및 시그널 요청을 중단합니다.
    const exiting = useRef(false)
    const requestController = useRef<AbortController | null>(null)
    const presence = useRef({ mic: false, headset: true, speaking: false, screen: false, camera: false })

    useEffect(() => {
        presence.current = {
            mic: Boolean(local.mic),
            headset,
            speaking,
            screen: Boolean(local.screen),
            camera: Boolean(local.camera),
        }
    }, [local, headset, speaking])

    const stopRoomRequests = useCallback(() => {
        exiting.current = true
        requestController.current?.abort()
    }, [])

    // ⭐ 방 종료 실패 시 상태 조회를 재개합니다.
    const resumeRoomRequests = useCallback(() => {
        requestController.current = new AbortController()
        exiting.current = false
    }, [])

    const updateTracks = useCallback(async (connection: Connection) => {
        const { screen, camera, mic } = sources.current
        const video = (screen ?? camera)?.getVideoTracks()[0] ?? null
        const audio = mic?.getAudioTracks()[0] ?? null
        await Promise.all([
            connection.video?.replaceTrack(video),
            connection.audio?.replaceTrack(audio),
        ])
    }, [])

    function changeSource(key: MediaSource, stream?: MediaStream) {
        stopStream(sources.current[key])
        sources.current = { ...sources.current, [key]: stream }
        setLocal(sources.current)
        for (const connection of connections.current.values()) {
            void updateTracks(connection).catch(() => setConnectionStatus('미디어 연결을 갱신하지 못했어요.'))
        }
    }

    async function toggleSource(key: MediaSource) {
        if (sources.current[key]) {
            changeSource(key)
            return
        }
        const devices = navigator.mediaDevices
        if (!devices) throw new Error('보안 연결에서 화면과 마이크를 사용할 수 있어요.')
        const stream = key === 'screen'
            ? await devices.getDisplayMedia({ video: true })
            : await devices.getUserMedia({ video: key === 'camera', audio: key === 'mic' })
        if (!alive.current) {
            stopStream(stream)
            return
        }
        stream.getTracks()[0]?.addEventListener('ended', () => {
            if (sources.current[key] === stream) changeSource(key)
        })
        changeSource(key, stream)
    }

    useEffect(() => {
        if (!local.mic) return
        const audio = new AudioContext()
        const analyser = audio.createAnalyser()
        analyser.fftSize = 256
        audio.createMediaStreamSource(local.mic).connect(analyser)
        void audio.resume().catch(() => {})
        const samples = new Float32Array(analyser.fftSize)
        let lastVoice = -Infinity
        const timer = window.setInterval(() => {
            analyser.getFloatTimeDomainData(samples)
            const rms = Math.sqrt(samples.reduce((sum, value) => sum + value * value, 0) / samples.length)
            if (rms > 0.035) lastVoice = performance.now()
            setSpeaking(performance.now() - lastVoice < 750)
        }, 120)
        return () => {
            window.clearInterval(timer)
            void audio.close()
        }
    }, [local.mic])

    useEffect(() => {
        alive.current = true
        exiting.current = false
        requestController.current = new AbortController()
        const peers = connections.current
        let active = true
        let timer = 0
        let after = 0
        let signalAfter = 0

        function connect(id: string) {
            const pc = new RTCPeerConnection(mediaConfig())
            const stream = new MediaStream()
            const connection: Connection = { pc, candidates: [], outbox: [] }
            peers.set(id, connection)
            pc.ontrack = ({ track }) => {
                stream.addTrack(track)
                if (active) setRemote((current) => ({ ...current, [id]: stream }))
            }
            pc.onicecandidate = ({ candidate }) => {
                if (candidate) connection.outbox.push({ kind: 'candidate', data: candidate.toJSON() })
            }
            pc.onconnectionstatechange = () => {
                if (active && pc.connectionState === 'failed') {
                    setConnectionStatus('일부 참여자의 영상 연결에 실패했어요.')
                    if (room.peer < id) pc.restartIce()
                }
            }
            pc.onnegotiationneeded = async () => {
                if (room.peer > id || pc.signalingState !== 'stable') return
                try {
                    await updateTracks(connection)
                    await pc.setLocalDescription()
                    if (pc.localDescription) {
                        connection.outbox.unshift({ kind: 'offer', data: pc.localDescription.toJSON() })
                    }
                } catch {
                    if (active) setConnectionStatus('참여자의 영상 연결을 만들지 못했어요.')
                }
            }
            if (room.peer < id) {
                connection.video = pc.addTransceiver('video', { direction: 'sendrecv' }).sender
                connection.audio = pc.addTransceiver('audio', { direction: 'sendrecv' }).sender
            }
            return connection
        }

        async function receive(signal: Signal) {
            const connection = peers.get(signal.sender)
            if (!connection) return
            const { pc, candidates, outbox } = connection
            if (signal.kind === 'candidate') {
                if (pc.remoteDescription) await pc.addIceCandidate(signal.data)
                else candidates.push(signal.data)
                return
            }
            await pc.setRemoteDescription(signal.data)
            for (const candidate of candidates.splice(0)) await pc.addIceCandidate(candidate)
            if (signal.kind === 'offer') {
                for (const transceiver of pc.getTransceivers()) {
                    transceiver.direction = 'sendrecv'
                    if (transceiver.receiver.track.kind === 'video') connection.video = transceiver.sender
                    if (transceiver.receiver.track.kind === 'audio') connection.audio = transceiver.sender
                }
                await updateTracks(connection)
                await pc.setLocalDescription()
                if (pc.localDescription) outbox.unshift({ kind: 'answer', data: pc.localDescription.toJSON() })
            }
        }

        async function poll() {
            if (!active) return
            // ⭐ 퇴장 중에는 새 요청을 보내지 않습니다.
            if (exiting.current) {
                timer = window.setTimeout(poll, 700)
                return
            }
            const signal = requestController.current?.signal
            const stopped = () => !active || exiting.current || Boolean(signal?.aborted)
            try {
                const data = await activeRoomRequest<RoomState>(
                    room, 'state', presence.current,
                    '&after=' + after + '&signal_after=' + signalAfter,
                    false, signal,
                )
                if (stopped()) return
                setMembers(data.members)
                setCapacity(data.capacity ?? 6)
                if (data.messages.length) {
                    after = data.messages[data.messages.length - 1].id
                    setMessages((current) => [...current, ...data.messages])
                }

                const remoteIds = new Set(data.members.map((member) => member.id))
                remoteIds.delete(room.peer)
                for (const [id, connection] of peers) {
                    if (remoteIds.has(id)) continue
                    connection.pc.close()
                    peers.delete(id)
                    setRemote((current) => {
                        const next = { ...current }
                        delete next[id]
                        return next
                    })
                }
                for (const id of remoteIds) {
                    if (!peers.has(id)) connect(id)
                }
                for (const receivedSignal of data.signals) {
                    if (stopped()) return
                    try {
                        await receive(receivedSignal)
                    } catch {
                        if (!stopped()) setConnectionStatus('일부 영상 연결 정보를 처리하지 못했어요.')
                    }
                    signalAfter = receivedSignal.id
                }
                for (const [recipient, connection] of peers) {
                    while (!stopped() && connection.outbox.length > 0) {
                        const next = connection.outbox[0]
                        try {
                            await activeRoomRequest(room, 'signal', { ...next, recipient }, '', false, signal)
                        } catch (error) {
                            if (!(error instanceof RoomError) || error.status !== 404) throw error
                        }
                        const index = connection.outbox.indexOf(next)
                        if (index !== -1) connection.outbox.splice(index, 1)
                    }
                }
            } catch (error) {
                // ⭐ 의도적인 요청 취소와 실제 권한 오류를 구분합니다.
                if (stopped()) return
                if (error instanceof RoomError && [401, 403, 410].includes(error.status)) {
                    setConnectionStatus(error.message)
                    active = false
                    setTerminated(true)
                    return
                }
                setConnectionStatus('서버에 다시 연결하는 중이에요.')
            } finally {
                if (active) timer = window.setTimeout(poll, 700)
            }
        }

        void poll()
        return () => {
            active = false
            alive.current = false
            requestController.current?.abort()
            window.clearTimeout(timer)
            for (const connection of peers.values()) connection.pc.close()
            peers.clear()
            for (const stream of Object.values(sources.current)) stopStream(stream)
            sources.current = {}
        }
    }, [room, updateTracks])

    useEffect(() => {
        if (!terminated) return
        alive.current = false
        for (const connection of connections.current.values()) connection.pc.close()
        for (const stream of Object.values(sources.current)) stopStream(stream)
        sources.current = {}
    }, [terminated])

    return {
        capacity, members, messages, remote, local, headset, speaking,
        connectionStatus, terminated, setHeadset, toggleSource,
        stopRoomRequests, resumeRoomRequests,
    }
}
