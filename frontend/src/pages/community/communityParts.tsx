import { useEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router'
import { supabase } from '../../lib/supabase'
import type { Author, Post } from './communityTypes'
import { communityApi } from './communityApi'

// ⭐ 기존 Supabase 인증 상태 재사용
export function useCommunityUser() {
    const [user, setUser] = useState<string | null | undefined>(undefined)
    // 초기 세션과 로그인 상태 변경을 함께 확인
    useEffect(() => {
        let active = true
        let changed = false
        const { data } = supabase.auth.onAuthStateChange(
            (_event, session) => {
                changed = true
                if (active) setUser(session?.user.id ?? null)
            }
        )
        void supabase.auth.getSession().then(({ data }) => {
            if (active && !changed) {
                setUser(data.session?.user.id ?? null)
            }
        }).catch(() => {
            if (active && !changed) setUser(null)
        })
        return () => {
            active = false
            data.subscription.unsubscribe()
        }
    }, [])
    return user
}

// 작가 이름과 사진
export function AuthorLabel({ author, showAvatar = true }: { author: Author; showAvatar?: boolean }) {
    return (
        <span className="dc-author">
            {/* 작가 상세 라우트 확정 후 연결 */}
            <Link
                to={`/artist?author=${encodeURIComponent(author.id)}`}
                className="dc-author"
            >
                {showAvatar && author.avatarUrl && <img
                    src={author.avatarUrl}
                    alt=""
                />}
                {author.nickname}
            </Link>
        </span>
    )
}

// ⭐ 영상 호버 및 화면 이탈 제어
export function Preview({ post, playing }: { post: Post; playing?: boolean }) {
    const [hover, setHover] = useState(false)
    const [visible, setVisible] = useState(false)
    const [hidden, setHidden] = useState(document.hidden)
    const ref = useRef<HTMLVideoElement>(null)
    const media = post.media[0]
    const duration = media?.duration
    const videoLabel = duration == null
        ? '영상'
        : `${Math.floor(duration / 60)}:${String(Math.floor(duration % 60)).padStart(2, '0')}`
    useEffect(() => {
        const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting))
        if (ref.current) observer.observe(ref.current)
        const sync = () => setHidden(document.hidden)
        document.addEventListener('visibilitychange', sync)
        return () => {
            observer.disconnect()
            document.removeEventListener('visibilitychange', sync)
        }
    }, [media?.url])
    useEffect(() => {
        const video = ref.current
        if (!video) return
        if (visible && !hidden && (playing ?? hover)) void video.play().catch(() => { })
        else video.pause()
        return () => video.pause()
    }, [visible, hidden, playing, hover, media?.url])
    return (
        <div
            className="dc-preview"
            onMouseEnter={() => setHover(true)}
            onMouseLeave={() => setHover(false)}
        >
            {media?.type === 'video' ? (
                <video
                    ref={ref}
                    src={media.url}
                    poster={media.poster}
                    muted
                    loop
                    playsInline
                    preload="metadata"
                />
            ) : media ? <img
                src={media.url}
                alt={post.title}
                loading="lazy"
            /> : <div className="dc-text-thumb">{post.title}</div>}
            {media?.type === 'video' && (
                <span className="dc-tag">▶ {videoLabel}</span>
            )}
            {post.media.length > 1 && <span className="dc-count">+{post.media.length - 1}</span>}
        </div>
    )
}

// ⭐ 커뮤니티 목록에서 쓰는 배너 조작, 보기 방식과 반응 아이콘
const communityIconPaths = {
    previous: 'm14 6-6 6 6 6',
    next: 'm10 6 6 6-6 6',
    play: 'm9 5 11 7-11 7z',
    pause: 'M9 5v14M15 5v14',
    grid: 'M3.5 3.5h6v6h-6zM14.5 3.5h6v6h-6zM3.5 14.5h6v6h-6zM14.5 14.5h6v6h-6z',
    list: 'M4 5h16M4 12h16M4 19h16',
    heart: 'M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1.1-1.1a5.5 5.5 0 0 0-7.8 7.8L12 21l8.8-8.6a5.5 5.5 0 0 0 0-7.8Z',
    comment: 'M21 11.5a9 9 0 0 1-9 9 9 9 0 0 1-4-.9L3 21l1.4-4.5a9 9 0 1 1 16.6-5Z',
    bookmark: 'M6 3h12v18l-6-4-6 4Z',
} as const

export function CommunityIcon({ name }: { name: keyof typeof communityIconPaths }) {
    return (
        <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
        >
            <path d={communityIconPaths[name]} />
        </svg>
    )
}

// 조회수, 좋아요, 댓글 및 북마크
interface ReactionsProps {
    post: Post
    user: string | null | undefined
    notify: (text: string) => void
    compact?: boolean
}

export function Reactions({
    post,
    user,
    notify,
    compact = false,
}: ReactionsProps) {
    const navigate = useNavigate()
    const location = useLocation()
    const [busy, setBusy] = useState(false)
    const action = async (name: string) => {
        if (user === undefined || busy) return
        if (!user) {
            navigate('/login');
            return
        }
        setBusy(true)
        try {
            await communityApi.action(post.id, name)
        }
        catch (error) {
            notify(error instanceof Error ? error.message : '요청에 실패했어요.')
        }
        finally {
            setBusy(false)
        }
    }
    return (
        <div className="dc-actions">
            <span>조회 {post.views.toLocaleString('ko-KR')}</span>
            <button
                disabled={busy}
                aria-pressed={post.liked}
                aria-label={compact ? `좋아요 ${post.likes}` : undefined}
                onClick={() => void action('like')}
            >
                {compact ? <><CommunityIcon name="heart" />{post.likes}</>
                    : <>{post.liked ? '♥' : '♡'} {post.likes}</>}
            </button>
            <Link
                to={`/community/${post.id}`}
                aria-label={compact ? `댓글 ${post.commentCount}` : undefined}
                state={{ from: location.pathname === '/community' ? location.pathname + location.search : location.state?.from }}
                onClick={() => {
                    if (location.pathname === '/community') sessionStorage.setItem(`dc-scroll:${location.search}`, String(window.scrollY))
                }}
            >
                {compact ? <><CommunityIcon name="comment" />{post.commentCount}</>
                    : <>댓글 {post.commentCount}</>}
            </Link>
            <button
                disabled={busy}
                aria-label="북마크"
                aria-pressed={post.bookmarked}
                onClick={() => void action('bookmark')}
            >
                {compact ? <CommunityIcon name="bookmark" /> : post.bookmarked ? '◆' : '◇'}
            </button>
        </div>
    )
}
