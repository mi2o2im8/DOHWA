import { useEffect, useRef, useState } from 'react'
import type { FormEvent, KeyboardEvent } from 'react'
import { supabase } from '../../lib/supabase'
import { categories, roomCapacities, workRoomService } from './workRoomService'
import type { Category, PublicRoom, RoomAccess, WorkRoomService } from './workRoomService'
import lockIcon from './icons/lock-closed.svg'
import './WorkRoomsPage.css'

const roomListTabs = [
    { scope: 'public', label: '공개방' },
    { scope: 'private', label: '비공개방' },
    { scope: 'host', label: '호스트방' },
] as const

const roomLayouts = [
    { value: 'list', label: '목록형', path: 'M4 5h16M4 12h16M4 19h16' },
    { value: 'tile', label: '타일형', path: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z' },
] as const

type RoomLayout = (typeof roomLayouts)[number]['value']
type RoomListScope = (typeof roomListTabs)[number]['scope']
type Modal = 'join' | 'create'
type Props = {
    service?: WorkRoomService
    onEnterRoom: (room: RoomAccess, invitePassword?: string) => void
}

export default function WorkRoomsPage({ service = workRoomService, onEnterRoom }: Props) {
    // 공개방·비공개방·호스트방 목록과 보기 방식
    const [roomList, setRoomList] = useState<RoomListScope>('public')
    const [layout, setLayout] = useState<RoomLayout>('list')
    const [rooms, setRooms] = useState<PublicRoom[]>([])
    const [loading, setLoading] = useState(true)
    const [listError, setListError] = useState('')
    const [reload, setReload] = useState(0)
    const [hostedRooms, setHostedRooms] = useState<PublicRoom[]>([])
    const [hostedLoading, setHostedLoading] = useState(true)
    const [hostedError, setHostedError] = useState(false)
    const [hostedReload, setHostedReload] = useState(0)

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

    // ⭐ 내 방을 한 번 조회해 비공개방과 호스트방 탭에서 함께 사용합니다.
    useEffect(() => {
        let active = true

        const request = service.listMyHostedRooms?.() ?? service.listMyPrivateRooms()
        request.then(
            (result) => {
                if (!active) return
                setHostedRooms(result)
                setHostedError(false)
                setHostedLoading(false)
            },
            () => {
                if (!active) return
                setHostedError(true)
                setHostedLoading(false)
            },
        )

        // 계정이 바뀌면 화면에 남은 목록과 이전 조회 응답을 비웁니다.
        let accountId: string | undefined
        const subscription = service === workRoomService
            ? supabase.auth.onAuthStateChange((event, session) => {
                const nextAccountId = session?.user.id
                if (event === 'INITIAL_SESSION') {
                    accountId = nextAccountId
                    return
                }
                if (event !== 'SIGNED_OUT' && nextAccountId === accountId) return

                active = false
                accountId = nextAccountId
                setHostedRooms([])
                setHostedError(false)
                setHostedLoading(Boolean(nextAccountId))
                if (nextAccountId) setHostedReload((value) => value + 1)
            }).data.subscription
            : undefined

        return () => {
            active = false
            subscription?.unsubscribe()
        }
    }, [service, hostedReload])

    function refreshRooms() {
        setListError('')
        setLoading(true)
        setReload((value) => value + 1)
    }

    function refreshHostedRooms() {
        setHostedError(false)
        setHostedLoading(true)
        setHostedReload((value) => value + 1)
    }

    // 공개 범위 탭의 키보드 이동
    function handleTabKeyDown(
        event: KeyboardEvent<HTMLButtonElement>,
        scope: RoomListScope,
    ) {
        let nextIndex: number
        const currentIndex = roomListTabs.findIndex((tab) => tab.scope === scope)
        const tabCount = roomListTabs.length
        switch (event.key) {
            case 'ArrowLeft':
                nextIndex = (currentIndex - 1 + tabCount) % tabCount
                break
            case 'ArrowRight':
                nextIndex = (currentIndex + 1) % tabCount
                break
            case 'Home':
                nextIndex = 0
                break
            case 'End':
                nextIndex = tabCount - 1
                break
            default:
                return
        }

        const nextScope = roomListTabs[nextIndex].scope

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

    async function joinListedRoom(id: string) {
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

    // 대표·일반 작업방과 방장 본인의 목록
    const featured = rooms.filter((room) => room.featured)
    const listed = rooms.filter((room) => !room.featured)
    const privateRooms = hostedRooms.filter((room) => room.isPrivate !== false)
    const ownRooms = roomList === 'private' ? privateRooms : hostedRooms


    return (
        <main className="work-rooms" aria-label="작업방">
            {/* ⭐ 상단 조작부 · 작업방 탭, 보기 방식, 입장·생성 */}
            <header className="work-rooms-toolbar">
                <div
                    className="work-rooms-tabs"
                    role="tablist"
                    aria-label="작업방 종류"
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

                <div className="work-rooms-actions">
                    <div
                        className="work-rooms-layout-controls"
                        role="group"
                        aria-label="작업방 보기 방식"
                    >
                        {roomLayouts.map(({ value, label, path }) => (
                            <button
                                key={value}
                                type="button"
                                aria-label={label}
                                aria-pressed={layout === value}
                                title={label}
                                onClick={() => setLayout(value)}
                            >
                                <svg
                                    viewBox="0 0 24 24"
                                    fill="none"
                                    stroke="currentColor"
                                    strokeWidth="2"
                                    strokeLinecap="round"
                                    strokeLinejoin="round"
                                    aria-hidden="true"
                                    width="18"
                                    height="18"
                                >
                                    <path d={path} />
                                </svg>
                            </button>
                        ))}
                    </div>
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

            <div className="work-rooms-browser" data-layout={layout}>
                {notice && (
                    <p className="work-rooms-notice" role="status">{notice}</p>
                )}

                {roomListTabs.map(({ scope, label }) => (
                    <div
                        key={scope}
                        id={`work-rooms-panel-${scope}`}
                        className="work-rooms-panel"
                        role="tabpanel"
                        aria-labelledby={`work-rooms-tab-${scope}`}
                        hidden={roomList !== scope}
                        tabIndex={0}
                    >
                        {roomList === scope && (scope === 'public' ? (
                            <>
                                {/* 공개방 탭 · 대표 카드, 일반 카드, 조회 상태 */}
                                {loading && (
                                    <p role="status">작업방을 불러오는 중이에요.</p>
                                )}
                                {listError && (
                                    <p role="alert">
                                        {listError}{' '}
                                        <button onClick={refreshRooms}>다시 시도</button>
                                    </p>
                                )}

                                {featured.length > 0 && (
                                    <section className="work-rooms-list work-rooms-featured-section">
                                        <h2>HOT</h2>
                                        <RoomGrid
                                            rooms={featured}
                                            busy={busy}
                                            onJoin={joinListedRoom}
                                            featured
                                        />
                                    </section>
                                )}

                                {!loading && !listError && listed.length > 0 && (
                                    <section className="work-rooms-list" aria-label="열려 있는 작업방">
                                        <RoomGrid
                                            rooms={listed}
                                            busy={busy}
                                            onJoin={joinListedRoom}
                                        />
                                    </section>
                                )}
                                {!loading && !listError && rooms.length === 0 && (
                                    <p>열려 있는 작업방이 없어요.</p>
                                )}
                            </>
                        ) : (
                            <section className="work-rooms-list">
                                {/* 비공개방·호스트방 탭 · 로그인한 방장 본인의 방 */}
                                {hostedLoading && (
                                    <p role="status">작업방을 불러오는 중이에요.</p>
                                )}
                                {hostedError && (
                                    <p role="alert">
                                        {label} 목록을 불러오지 못했어요.{' '}
                                        <button onClick={refreshHostedRooms}>다시 시도</button>
                                    </p>
                                )}
                                {!hostedLoading && !hostedError && ownRooms.length === 0 && (
                                    <p>
                                        {scope === 'private'
                                            ? '내 비공개 작업방이 없어요.'
                                            : '내가 방장인 작업방이 없어요.'}
                                    </p>
                                )}
                                {ownRooms.length > 0 && (
                                    <RoomGrid
                                        rooms={ownRooms}
                                        busy={busy}
                                        onJoin={joinListedRoom}
                                        owned
                                    />
                                )}
                            </section>
                        ))}
                    </div>
                ))}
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

// 작업방 카드 목록 · 기존 응답의 비공개방은 자물쇠를 함께 표시
type RoomGridProps = {
    rooms: PublicRoom[]
    busy: boolean
    onJoin: (id: string) => void
    featured?: boolean
    owned?: boolean
}

function RoomGrid({ rooms, busy, onJoin, featured, owned }: RoomGridProps) {
    const className = featured ? 'work-rooms-grid work-rooms-featured' : 'work-rooms-grid'
    return (
        <div className={className}>
            {rooms.map((room) => (
                <RoomCard
                    key={room.id}
                    room={room}
                    busy={busy}
                    onJoin={onJoin}
                    featured={featured}
                    isPrivate={owned && room.isPrivate !== false}
                />
            ))}
        </div>
    )
}

// 작업방 카드와 입장 버튼
function RoomCard({ room, featured, isPrivate, busy, onJoin }: {
    room: PublicRoom
    featured?: boolean
    isPrivate?: boolean
    busy: boolean
    onJoin: (id: string) => void
}) {
    const full = room.memberCount >= room.capacity
    const categoryLabel = categories[room.category].replaceAll(' ', '')
    const cardClass = featured
        ? 'work-rooms-card work-rooms-card-featured'
        : 'work-rooms-card'

    return (
        <article className={cardClass}>
            <div className="work-rooms-cover">
                {room.coverUrl && <img src={room.coverUrl} alt="" />}
                {featured && room.note && (
                    <span className="work-rooms-pin">{room.note}</span>
                )}
            </div>
            <div className="work-rooms-card-body">
                <div className="work-rooms-card-info">
                    <h3>
                        <span>{room.name}</span>
                        {isPrivate && (
                            <a
                                className="work-rooms-lock"
                                href="https://github.com/tailwindlabs/heroicons/blob/v2.2.0/optimized/24/outline/lock-closed.svg"
                                title="비공개방 · 자물쇠 아이콘 출처 Heroicons (MIT)"
                                target="_blank"
                                rel="noreferrer"
                            >
                                <img src={lockIcon} width={16} height={16} alt="비공개방 · 아이콘 출처" />
                            </a>
                        )}
                    </h3>
                    <span className="work-rooms-tag">#{categoryLabel}</span>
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
