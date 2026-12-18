import { supabase } from '../../lib/supabase'
export const categories = {
    free: '자유 작업',
    drawing: '드로잉',
    feedback: '피드백',
} as const

export type Category = keyof typeof categories

export type PublicRoom = {
    id: string
    name: string
    description: string
    category: Category
    memberCount: number
    capacity: number
    coverUrl?: string | null
    note?: string
    nextRoundAt?: string
    featured?: boolean
    isPrivate?: boolean
}

export const roomCapacities = [1, 2, 3, 4, 5, 6]

type CreateRoom = Pick<PublicRoom, 'name' | 'category' | 'capacity'> &
    ({ visibility: 'public' } | { visibility: 'private'; password: string })

export type RoomAccess = {
    id: string
    name: string
    peer: string
    owner: boolean
    capacity: number
    roomNumber: string | null
}

// ⭐ 목록과 입장 흐름을 FastAPI에 연결합니다.
export interface WorkRoomService {
    listPublicRooms(): Promise<PublicRoom[]>
    listMyPrivateRooms(): Promise<PublicRoom[]>
    listMyHostedRooms?(): Promise<PublicRoom[]>
    createRoom(input: CreateRoom): Promise<RoomAccess>
    joinPublicRoom(id: string): Promise<RoomAccess>
    joinPrivateRoom(input: { roomNumber: string; password: string }): Promise<RoomAccess>
}

export class RoomError extends Error {
    readonly status: number

    constructor(status: number, message: string) {
        super(message)
        this.status = status
    }
}

export async function roomRequest<T>(
    path: string,
    body?: object,
    keepalive = false,
    signal?: AbortSignal,
): Promise<T> {
    const base = (import.meta.env.VITE_API_URL || 'http://127.0.0.1:8000').replace(/\/$/, '')
    const headers = new Headers()
    if (body) {
        const { data } = await supabase.auth.getSession()
        if (!data.session) throw new RoomError(401, '로그인 후 작업방을 이용해 주세요.')
        headers.set('Authorization', 'Bearer ' + data.session.access_token)
        headers.set('Content-Type', 'application/json')
    }

    // ⭐ 기존 제한 시간과 퇴장 시 요청 취소를 함께 적용합니다.
    const timeoutSignal = AbortSignal.timeout(keepalive ? 3_000 : 15_000)
    const response = await fetch(base + '/rooms' + path, {
        method: body ? 'POST' : 'GET',
        body: body ? JSON.stringify(body) : undefined,
        headers,
        keepalive,
        signal: signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal,
    })
    const result = await response.json()
    if (!response.ok) {
        const detail = typeof result.detail === 'string' ? result.detail : '작업방 요청을 처리할 수 없어요.'
        throw new RoomError(response.status, detail)
    }
    return result
}

function join(reference: string, password?: string, previous?: string) {
    return roomRequest<RoomAccess>('/' + encodeURIComponent(reference) + '/join', {
        peer: crypto.randomUUID(),
        password,
        previous,
    })
}

export function rememberRoom(room: RoomAccess) {
    sessionStorage.setItem('dohwa.room.' + room.id, room.peer)
}

export function forgetRoom(id: string) {
    sessionStorage.removeItem('dohwa.room.' + id)
}

const restoring = new Map<string, Promise<RoomAccess>>()

export function restoreRoom(id: string) {
    const pending = restoring.get(id)
    if (pending) return pending
    const previous = sessionStorage.getItem('dohwa.room.' + id) ?? undefined
    const task = join(id, undefined, previous).then((room) => {
        rememberRoom(room)
        return room
    }).finally(() => restoring.delete(id))
    restoring.set(id, task)
    return task
}

export function activeRoomRequest<T>(
    room: RoomAccess,
    action: string,
    body: object = {},
    query = '',
    keepalive = false,
    signal?: AbortSignal,
) {
    const path = '/' + encodeURIComponent(room.id) + '/' + action + '?peer=' + room.peer + query
    return roomRequest<T>(path, body, keepalive, signal)
}

// ⭐ 업로드용 이미지를 작은 JPEG로 변환해 서버에 저장합니다.
export async function prepareRoomCover(file: File) {
    if (file.size > 10 * 1024 * 1024) throw new Error('대표 이미지는 10MB까지 올릴 수 있어요.')
    const image = await createImageBitmap(file).catch(() => {
        throw new Error('대표 이미지를 열 수 없어요.')
    })
    try {
        const scale = Math.min(1, 960 / Math.max(image.width, image.height))
        const canvas = document.createElement('canvas')
        canvas.width = Math.max(1, Math.round(image.width * scale))
        canvas.height = Math.max(1, Math.round(image.height * scale))
        const context = canvas.getContext('2d')
        if (!context) throw new Error('대표 이미지를 변환할 수 없어요.')
        context.fillStyle = '#fff'
        context.fillRect(0, 0, canvas.width, canvas.height)
        context.drawImage(image, 0, 0, canvas.width, canvas.height)
        const cover = canvas.toDataURL('image/jpeg', 0.75)
        if (cover.length > 360_000) throw new Error('용량이 더 작은 대표 이미지를 선택해 주세요.')
        return cover
    } finally {
        image.close()
    }
}

export const workRoomService: WorkRoomService = {
    listPublicRooms: () => roomRequest<PublicRoom[]>(''),
    async listMyPrivateRooms() {
        const { data } = await supabase.auth.getSession()
        return data.session ? roomRequest<PublicRoom[]>('/mine', {}) : []
    },
    async listMyHostedRooms() {
        const { data } = await supabase.auth.getSession()
        return data.session ? roomRequest<PublicRoom[]>('/mine?include_public=true', {}) : []
    },
    createRoom: (input) => roomRequest<RoomAccess>('', { ...input, peer: crypto.randomUUID() }),
    joinPublicRoom: (id) => join(id),
    joinPrivateRoom: ({ roomNumber, password }) => join(roomNumber, password),
}
