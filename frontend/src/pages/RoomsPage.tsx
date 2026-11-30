// 작업방 페이지
import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router'
import WorkRoomsPage from './rooms/WorkRoomsPage'
import WorkRoomStudio from './rooms/WorkRoomStudio'
import { forgetRoom, rememberRoom, restoreRoom } from './rooms/workRoomService'
import type { RoomAccess } from './rooms/workRoomService'

export default function RoomsPage() {
    const [params, setParams] = useSearchParams()
    const id = params.get('room')
    const [invite, setInvite] = useState<{ id: string; password: string }>()
    const [access, setAccess] = useState<RoomAccess>()
    const [failure, setFailure] = useState<{ id: string; message: string }>()

    // 기존 /rooms 경로에서 방을 열고 주소 새로고침 시 재접속합니다.
    useEffect(() => {
        if (!id || access?.id === id) return
        let active = true
        restoreRoom(id).then(
            (room) => { if (active) setAccess(room) },
            (error: Error) => { if (active) setFailure({ id, message: error.message }) },
        )
        return () => { active = false }
    }, [id, access?.id])

    function leave() {
        if (id) forgetRoom(id)
        setInvite(undefined)
        setAccess(undefined)
        setFailure(undefined)
        setParams({}, { replace: true })
    }

    if (!id) {
        return (
            <WorkRoomsPage
                onEnterRoom={(room, password) => {
                    setInvite(password ? { id: room.id, password } : undefined)
                    rememberRoom(room)
                    setAccess(room)
                    setParams({ room: room.id })
                }}
            />
        )
    }

    if (access?.id === id) {
        return (
            <WorkRoomStudio
                key={access.peer}
                room={access}
                invitePassword={invite?.id === access.id ? invite.password : undefined}
                onLeave={leave}
            />
        )
    }

    return (
        <main className="work-rooms">
            <p role="status">{failure?.id === id ? failure.message : '작업방에 연결 중이에요.'}</p>
            <button onClick={leave}>작업방 목록</button>
        </main>
    )
}
