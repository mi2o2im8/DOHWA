import { useEffect, useRef, useState } from 'react'
import type { FormEvent, KeyboardEvent } from 'react'
import { categories, roomCapacities, workRoomService } from './workRoomService'
import type { Category, PublicRoom, RoomAccess, WorkRoomService } from './workRoomService'
import './WorkRoomsPage.css'

const roomListTabs = [
    { scope: 'public', label: '공개방' },
    { scope: 'private', label: '내 비공개방' },
] as const

type RoomListScope = (typeof roomListTabs)[number]['scope']
type Modal = 'join' | 'create'
type Props = {
    service?: WorkRoomService
    onEnterRoom: (room: RoomAccess, invitePassword?: string) => void
}

export default function WorkRoomsPage({ service = workRoomService, onEnterRoom }: Props) {
    // 공개방과 내 비공개방 목록 상태
    const [roomList, setRoomList] = useState<RoomListScope>('public')
    const [rooms, setRooms] = useState<PublicRoom[]>([])
    const [category, setCategory] = useState<Category | 'all'>('all')
    const [loading, setLoading] = useState(true)
    const [listError, setListError] = useState('')
    const [reload, setReload] = useState(0)
    const [privateRooms, setPrivateRooms] = useState<PublicRoom[]>([])
    const [privateLoading, setPrivateLoading] = useState(true)
    const [privateError, setPrivateError] = useState(false)
    const [privateReload, setPrivateReload] = useState(0)

    // 방 생성·입장 팝업 상태
    const [notice, setNotice] = useState('')
    const [modal, setModal] = useState<Modal>('join')
    const [isPrivate, setIsPrivate] = useState(false)
    const [showPassword, setShowPassword] = useState(false)
    const [formError, setFormError] = useState('')
    const [busy, setBusy] = useState(false)
    const dialog = useRef<HTMLDialogElement>(null)

    // 공개 목록 조회와 새로고침
    useEffect(() => {
        let active = true
        let timer: number | undefined

        async function loadPublicRooms() {
            try {
                const result = await service.listPublicRooms()
                if (active) {
                    setRooms(result)
                    setListError('')
                }
            } catch {
                if (active) setListError('작업방 목록을 불러오지 못했어요.')
            } finally {
                if (active) {
                    setLoading(false)
                    timer = window.setTimeout(loadPublicRooms, 15_000)
                }
            }
        }

        void loadPublicRooms()
        return () => {
            active = false
            window.clearTimeout(timer)
        }
    }, [service, reload])

    // ⭐ 내 비공개방 목록은 공개방과 별도로 불러오고 재시도합니다.
    useEffect(() => {
        let active = true

        service.listMyPrivateRooms().then(
            (result) => {
                if (!active) return
                setPrivateRooms(result)
                setPrivateError(false)
                setPrivateLoading(false)
            },
            () => {
                if (!active) return
                setPrivateError(true)
                setPrivateLoading(false)
            },
        )

        return () => { active = false }
    }, [service, privateReload])

    function refreshRooms() {
        setListError('')
        setLoading(true)
        setReload((value) => value + 1)
    }

    function refreshPrivateRooms() {
        setPrivateError(false)
        setPrivateLoading(true)
        setPrivateReload((value) => value + 1)
    }

    // 공개 범위 탭의 키보드 이동
    function handleTabKeyDown(
        event: KeyboardEvent<HTMLButtonElement>,
        scope: RoomListScope,
    ) {
        let nextScope: RoomListScope
        switch (event.key) {
            case 'ArrowLeft':
            case 'ArrowRight':
                nextScope = scope === 'public' ? 'private' : 'public'
                break
            case 'Home':
                nextScope = 'public'
                break
            case 'End':
                nextScope = 'private'
                break
            default:
                return
        }

        event.preventDefault()
        setRoomList(nextScope)
        event.currentTarget.parentElement
            ?.querySelector<HTMLButtonElement>(`#work-rooms-tab-${nextScope}`)
            ?.focus()
    }

    // 방 입장과 팝업 열기
    function openDialog(next: Modal) {
        setModal(next)
        setIsPrivate(false)
        setShowPassword(false)
        setFormError('')
        setNotice('')
        dialog.current?.showModal()
    }

    async function joinPublicRoom(id: string) {
        if (busy) return
        setBusy(true)
        setNotice('')
        try {
            onEnterRoom(await service.joinPublicRoom(id))
        } catch (error) {
            setNotice(error instanceof Error ? error.message : '입장에 실패했어요.')
        } finally {
            setBusy(false)
        }
    }

    // 방 생성과 비공개 입장
    async function submitRoom(event: FormEvent<HTMLFormElement>) {
        event.preventDefault()
        if (busy) return
        const fields = new FormData(event.currentTarget)
        const password = String(fields.get('password') ?? '')
        setFormError('')
        setBusy(true)

        try {
            if (modal === 'join') {
                const roomNumber = String(fields.get('roomNumber') ?? '').trim()
                if (!/^\d{6}$/.test(roomNumber)) {
                    throw new Error('방 번호 6자리를 입력해 주세요.')
                }
                const room = await service.joinPrivateRoom({ roomNumber, password })
                dialog.current?.close()
                onEnterRoom(room)
                return
            }

            const name = String(fields.get('name') ?? '').trim()
            if (!name) throw new Error('방 이름을 입력해 주세요.')
            if (isPrivate && !password.trim()) throw new Error('비밀번호를 입력해 주세요.')
            const capacity = Number(fields.get('capacity'))
            const roomCategory = fields.get('category') as Category
            const roomDetails = { name, category: roomCategory, capacity }
            const room = await service.createRoom(
                isPrivate
                    ? { ...roomDetails, visibility: 'private', password }
                    : { ...roomDetails, visibility: 'public' },
            )

            // ⭐ 생성 응답에 포함된 방장 접속 정보로 바로 입장합니다.
            dialog.current?.close()
            onEnterRoom(room, isPrivate ? password : undefined)
        } catch (error) {
            setFormError(error instanceof Error ? error.message : '요청에 실패했어요.')
        } finally {
            setBusy(false)
        }
    }

    // 공개방 분류와 대표 작업방
    const visibleRooms = rooms.filter(
        (room) => category === 'all' || room.category === category,
    )
    const featured = category === 'all'
        ? visibleRooms.filter((room) => room.featured)
        : []
    const listed = category === 'all'
        ? visibleRooms.filter((room) => !room.featured)
        : visibleRooms
    const showPublicList = !loading && !listError
        && (listed.length > 0 || visibleRooms.length === 0)
    const showPrivateEmpty = !privateLoading && !privateError && privateRooms.length === 0

    return (
        <main className="work-rooms">
            {/* 작업방 제목과 입장·생성 버튼 */}
            <header className="work-rooms-heading">
                <h1>오늘은 어디서 그릴까요?</h1>
                <div className="work-rooms-actions">
                    <button disabled={busy} onClick={() => openDialog('join')}>
                        비공개 방 입장
                    </button>
                    <button
                        className="work-rooms-primary"
                        disabled={busy}
                        onClick={() => openDialog('create')}
                    >
                        + 방 만들기
                    </button>
                </div>
            </header>

            {/* ⭐ 공개방과 내 비공개방을 각각의 탭에서 표시합니다. */}
            <div className="work-rooms-browser">
                <div
                    className="work-rooms-tabs"
                    role="tablist"
                    aria-label="작업방 공개 범위"
                >
                    {roomListTabs.map(({ scope, label }) => (
                        <button
                            key={scope}
                            id={`work-rooms-tab-${scope}`}
                            type="button"
                            role="tab"
                            aria-controls={`work-rooms-panel-${scope}`}
                            aria-selected={roomList === scope}
                            tabIndex={roomList === scope ? 0 : -1}
                            onClick={() => setRoomList(scope)}
                            onKeyDown={(event) => handleTabKeyDown(event, scope)}
                        >
                            {label}
                        </button>
                    ))}
                </div>

                {notice && (
                    <p className="work-rooms-notice" role="status">{notice}</p>
                )}

                {/* 공개방 탭 · 분류 필터, 대표 카드, 일반 카드 */}
                <div
                    id="work-rooms-panel-public"
                    className="work-rooms-panel"
                    role="tabpanel"
                    aria-labelledby="work-rooms-tab-public"
                    hidden={roomList !== 'public'}
                    tabIndex={0}
                >
                    {roomList === 'public' && (
                        <>
                            <nav className="work-rooms-filters" aria-label="작업방 분류">
                                <button
                                    aria-pressed={category === 'all'}
                                    onClick={() => setCategory('all')}
                                >
                                    전체
                                </button>
                                {Object.entries(categories).map(([value, label]) => (
                                    <button
                                        key={value}
                                        aria-pressed={category === value}
                                        onClick={() => setCategory(value as Category)}
                                    >
                                        {label}
                                    </button>
                                ))}
                            </nav>

                            {loading && <p role="status">작업방을 불러오는 중이에요.</p>}
                            {listError && (
                                <p role="alert">
                                    {listError}{' '}
                                    <button onClick={refreshRooms}>다시 시도</button>
                                </p>
                            )}

                            {featured.length > 0 && (
                                <section className="work-rooms-list">
                                    <h2>대표 작업방</h2>
                                    <div className="work-rooms-grid work-rooms-featured">
                                        {featured.map((room) => (
                                            <RoomCard
                                                key={room.id}
                                                room={room}
                                                featured
                                                busy={busy}
                                                onJoin={joinPublicRoom}
                                            />
                                        ))}
                                    </div>
                                </section>
                            )}

                            {showPublicList && (
                                <section className="work-rooms-list">
                                    <h2>열려 있는 작업방</h2>
                                    {listed.length === 0 ? (
                                        <p>이 분류에 열린 작업방이 없어요.</p>
                                    ) : (
                                        <div className="work-rooms-grid">
                                            {listed.map((room) => (
                                                <RoomCard
                                                    key={room.id}
                                                    room={room}
                                                    busy={busy}
                                                    onJoin={joinPublicRoom}
                                                />
                                            ))}
                                        </div>
                                    )}
                                </section>
                            )}
                        </>
                    )}
                </div>

                {/* 내 비공개방 탭 · 로그인한 방장 본인의 방 목록 */}
                <div
                    id="work-rooms-panel-private"
                    className="work-rooms-panel"
                    role="tabpanel"
                    aria-labelledby="work-rooms-tab-private"
                    hidden={roomList !== 'private'}
                    tabIndex={0}
                >
                    {roomList === 'private' && (
                        <section className="work-rooms-list">
                            <h2>내 비공개 작업방</h2>
                            {privateLoading && (
                                <p role="status">작업방을 불러오는 중이에요.</p>
                            )}
                            {privateError && (
                                <p role="alert">
                                    내 비공개 작업방을 불러오지 못했어요.{' '}
                                    <button onClick={refreshPrivateRooms}>다시 시도</button>
                                </p>
                            )}
                            {showPrivateEmpty && (
                                <p>내 비공개 작업방이 없어요.</p>
                            )}
                            {privateRooms.length > 0 && (
                                <div className="work-rooms-grid">
                                    {privateRooms.map((room) => (
                                        <RoomCard
                                            key={room.id}
                                            room={room}
                                            busy={busy}
                                            onJoin={joinPublicRoom}
                                        />
                                    ))}
                                </div>
                            )}
                        </section>
                    )}
                </div>
            </div>

            {/* 비공개 입장 / 방 만들기 / 초대 정보 */}
            <dialog
                ref={dialog}
                className="work-rooms-dialog"
                aria-labelledby="work-rooms-modal-title"
                onCancel={(event) => {
                    if (busy) event.preventDefault()
                }}
                onClose={() => setFormError('')}
            >
                <h2 id="work-rooms-modal-title">
                    {modal === 'join' ? '비공개 방 입장' : '방 만들기'}
                </h2>
                <form key={modal} className="work-rooms-form" onSubmit={submitRoom}>
                    {modal === 'join' ? (
                        <>
                            <p>호스트에게 받은 방 번호와 비밀번호를 입력해 주세요.</p>
                            <label>
                                방 번호
                                <input
                                    name="roomNumber"
                                    inputMode="numeric"
                                    maxLength={6}
                                    pattern="[0-9]{6}"
                                    placeholder="ex) 004218"
                                    required
                                />
                            </label>
                        </>
                    ) : (
                        <>
                            <label>
                                방 이름
                                <input
                                    name="name"
                                    placeholder="연습 스케치 작업실"
                                    maxLength={40}
                                    required
                                />
                            </label>
                            <label>
                                분류
                                <select name="category">
                                    {Object.entries(categories).map(([value, label]) => (
                                        <option key={value} value={value}>{label}</option>
                                    ))}
                                </select>
                            </label>
                            <label>
                                입장 정원
                                <select name="capacity" defaultValue="6">
                                    {roomCapacities.map((count) => (
                                        <option key={count} value={count}>{count}명</option>
                                    ))}
                                </select>
                            </label>
                            <fieldset className="work-rooms-visibility">
                                <legend>공개 범위</legend>
                                <label>
                                    <input
                                        type="radio"
                                        name="visibility"
                                        checked={!isPrivate}
                                        onChange={() => {
                                            setIsPrivate(false)
                                            setShowPassword(false)
                                        }}
                                    />
                                    공개
                                </label>
                                <label>
                                    <input
                                        type="radio"
                                        name="visibility"
                                        checked={isPrivate}
                                        onChange={() => setIsPrivate(true)}
                                    />
                                    비공개
                                </label>
                            </fieldset>
                        </>
                    )}

                    {(modal === 'join' || isPrivate) && (
                        <>
                            <label>
                                비밀번호
                                <input
                                    name="password"
                                    type={showPassword ? 'text' : 'password'}
                                    maxLength={64}
                                    placeholder="비밀번호 입력"
                                    autoComplete={modal === 'create' ? 'new-password' : 'off'}
                                    required
                                />
                            </label>
                            <button
                                type="button"
                                className="work-rooms-toggle-password"
                                aria-pressed={showPassword}
                                onClick={() => setShowPassword(!showPassword)}
                            >
                                {showPassword ? '비밀번호 숨기기' : '비밀번호 보기'}
                            </button>
                        </>
                    )}

                    {formError && <p className="work-rooms-error" role="alert">{formError}</p>}
                    <footer className="work-rooms-actions">
                        <button
                            type="button"
                            disabled={busy}
                            onClick={() => dialog.current?.close()}
                        >
                            취소
                        </button>
                        <button className="work-rooms-primary" disabled={busy}>
                            {busy ? '처리 중…' : modal === 'join' ? '입장하기' : '만들기'}
                        </button>
                    </footer>
                </form>
            </dialog>
        </main>
    )
}

// 작업방 카드와 입장 버튼
function RoomCard({ room, featured, busy, onJoin }: {
    room: PublicRoom
    featured?: boolean
    busy: boolean
    onJoin: (id: string) => void
}) {
    const full = room.memberCount >= room.capacity
    const categoryLabel = categories[room.category]
    const cardClass = featured
        ? 'work-rooms-card work-rooms-card-featured'
        : 'work-rooms-card'

    return (
        <article className={cardClass}>
            <div className="work-rooms-cover">
                {room.coverUrl && <img src={room.coverUrl} alt="" />}
                {featured && <span className="work-rooms-tag">{categoryLabel}</span>}
                {featured && room.note && (
                    <span className="work-rooms-pin">{room.note}</span>
                )}
            </div>
            <div className="work-rooms-card-body">
                <div className="work-rooms-card-info">
                    {!featured && <span className="work-rooms-tag">{categoryLabel}</span>}
                    <h3>{room.name}</h3>
                    {room.description && <p>{room.description}</p>}
                </div>
                <div className="work-rooms-card-meta">
                    {room.nextRoundAt && <RoundCountdown endsAt={room.nextRoundAt} />}
                    <span className="work-rooms-count">{room.memberCount}/{room.capacity}명</span>
                    <button
                        disabled={busy || full}
                        onClick={() => onJoin(room.id)}
                        aria-label={full ? undefined : `${room.name} 함께하기`}
                    >
                        {full ? '정원 마감' : '함께하기 ›'}
                    </button>
                </div>
            </div>
        </article>
    )
}

// 크로키 시작까지 남은 시간
function RoundCountdown({ endsAt }: { endsAt: string }) {
    const [now, setNow] = useState(Date.now)
    const seconds = Math.max(0, Math.ceil((Date.parse(endsAt) - now) / 1000))

    useEffect(() => {
        if (!Number.isFinite(Date.parse(endsAt))) return
        const timer = window.setInterval(() => {
            const next = Date.now()
            setNow(next)
            if (next >= Date.parse(endsAt)) window.clearInterval(timer)
        }, 1000)
        return () => window.clearInterval(timer)
    }, [endsAt])

    if (!Number.isFinite(seconds)) return null
    const time = [Math.floor(seconds / 60), seconds % 60]
        .map((part) => String(part).padStart(2, '0')).join(':')

    return <span className="work-rooms-countdown">{seconds ? `다음 크로키까지 ${time}` : '크로키 시작'}</span>
}
