import { useEffect, useRef, useState } from 'react'
import { Link, useParams } from 'react-router'
import { useSupabaseUser } from '../../../lib/useSupabaseUser'
import { getPublicMotion, getPublicVirtual, visitPublicVirtual } from './publicVirtualService'
import type { PublicVirtual } from './publicVirtualService'
import { publicMotion } from './publicMotionFormat'
import './VirtualGalleryPage.css'
import './VirtualDetailPage.css'

const numberFormat = new Intl.NumberFormat('ko-KR')

function VirtualDetail({ work, relatedWorks }: {
    work: PublicVirtual
    relatedWorks: PublicVirtual[]
}) {
    const user = useSupabaseUser()

    return (
        <>
            <div className="virtual-detail-layout">
                <PublicVirtualMotion key={work.id} work={work} />

                <div className="virtual-detail-side virtual-window">
                    {/* 작품 정보와 작가 프로필 */}
                    <section aria-labelledby="virtual-detail-title">
                        <h1 className="virtual-window-title" id="virtual-detail-title">{work.title}</h1>
                        <VirtualStats key={user ?? 'guest'} work={work} userId={user} />
                        <div className="virtual-detail-artist">
                            <strong>{work.artist_name}</strong>
                        </div>
                    </section>
                </div>
            </div>

            {/* 작가의 다른 공개 작품 */}
            {relatedWorks.length > 0 && (
                <section className="virtual-detail-related virtual-window" aria-labelledby="virtual-detail-related-title">
                    <h2 className="virtual-window-title" id="virtual-detail-related-title">이 작가의 다른 버추얼</h2>
                    <div className="virtual-detail-cards">
                        {relatedWorks.map((item) => (
                            <Link key={item.id} to={`/virtual/${item.id}`}>
                                <img src={item.poster} alt="" loading="lazy" />
                                <span>{item.title}</span>
                            </Link>
                        ))}
                    </div>
                </section>
            )}
        </>
    )
}

// 프레임 로드 전과 오래된 공개본에서는 대표 이미지가 먼저 보입니다.
function PublicVirtualMotion({ work }: { work: PublicVirtual }) {
    const player = useRef<HTMLCanvasElement>(null)
    const [sheet, setSheet] = useState<HTMLImageElement>()
    const [ready, setReady] = useState(false)
    const [paused, setPaused] = useState(() =>
        window.matchMedia('(prefers-reduced-motion: reduce)').matches,
    )

    useEffect(() => {
        const controller = new AbortController()
        void getPublicMotion(work.id, controller.signal).then(async (source) => {
            if (!source || controller.signal.aborted) return
            const image = new Image()
            image.src = source
            await image.decode()
            const size = image.naturalWidth / publicMotion.columns
            if (!controller.signal.aborted && Number.isInteger(size) && size >= 1 && size <= 192
                && image.naturalHeight === size * publicMotion.rows) {
                setSheet(image)
            }
        }).catch(() => {
            // 미리보기를 읽지 못해도 작품 대표 이미지는 계속 표시합니다.
        })
        return () => controller.abort()
    }, [work.id])

    useEffect(() => {
        const target = player.current
        const context = target?.getContext('2d')
        if (!sheet || !target || !context || paused) return

        const { columns, rows, fps } = publicMotion
        const size = sheet.naturalWidth / columns
        target.width = size
        target.height = size
        const start = performance.now()
        let previous = -1
        let request = 0

        function draw(now: number) {
            const frame = Math.floor((now - start) * fps / 1000) % (columns * rows)
            if (frame !== previous && context) {
                context.clearRect(0, 0, size, size)
                context.drawImage(sheet!, (frame % columns) * size, Math.floor(frame / columns) * size,
                    size, size, 0, 0, size, size)
                if (previous === -1) setReady(true)
                previous = frame
            }
            request = requestAnimationFrame(draw)
        }

        request = requestAnimationFrame(draw)
        return () => cancelAnimationFrame(request)
    }, [sheet, paused])

    return (
        <section className="virtual-detail-screen" aria-label="버추얼 움직임 미리보기">
            <img src={work.poster} alt={work.title} hidden={ready} />
            {sheet && (
                <>
                    <canvas ref={player} aria-label={`${work.title} 기본 움직임`} hidden={!ready} />
                    <button className="virtual-action virtual-motion-toggle" type="button"
                        onClick={() => setPaused((value) => !value)}>
                        {paused ? '움직임 재생' : '움직임 일시정지'}
                    </button>
                </>
            )}
        </section>
    )
}

function VirtualStats({ work, userId }: { work: PublicVirtual; userId: string | null | undefined }) {
    const [activity, setActivity] = useState<Awaited<ReturnType<typeof visitPublicVirtual>>>()
    const [saving, setSaving] = useState(false)
    const [error, setError] = useState('')

    // 로그인한 계정의 조회와 좋아요를 서버에서 집계합니다.
    useEffect(() => {
        if (!userId) return
        const controller = new AbortController()
        void visitPublicVirtual(work.id, undefined, controller.signal).then(
            (data) => {
                if (!controller.signal.aborted) setActivity(data)
            },
            () => {
                if (!controller.signal.aborted) setError('좋아요 정보를 불러오지 못했어요.')
            },
        )
        return () => controller.abort()
    }, [userId, work.id])

    async function toggleLike() {
        if (!activity || saving) return
        setSaving(true)
        setError('')
        try {
            setActivity(await visitPublicVirtual(work.id, !activity.liked))
        } catch {
            setError('좋아요를 저장하지 못했어요. 다시 시도해 주세요.')
        } finally {
            setSaving(false)
        }
    }

    const likeLabel = `좋아요 ${numberFormat.format(activity?.like_count ?? work.like_count)}`
    return (
        <>
            <div className="virtual-detail-stats">
                {userId === null ? (
                    <Link className="virtual-detail-like virtual-action" to="/login" aria-label={`${likeLabel}, 로그인하기`}>
                        <span aria-hidden="true">♡</span>{likeLabel}
                    </Link>
                ) : (
                    <button
                        className="virtual-detail-like virtual-action"
                        type="button"
                        aria-pressed={activity?.liked ?? false}
                        disabled={!activity || saving}
                        onClick={toggleLike}
                    >
                        <span aria-hidden="true">{activity?.liked ? '♥' : '♡'}</span>{likeLabel}
                    </button>
                )}
                <span className="virtual-detail-views">
                    <span className="virtual-detail-eye" aria-hidden="true" />
                    조회수 {numberFormat.format(activity?.view_count ?? work.view_count)}
                </span>
            </div>
            {error && <p role="status">{error}</p>}
        </>
    )
}

export default function VirtualDetailPage() {
    const { virtualId } = useParams()
    return <VirtualDetailResult key={virtualId} virtualId={virtualId} />
}

function VirtualDetailResult({ virtualId }: { virtualId: string | undefined }) {
    const [result, setResult] = useState<Awaited<ReturnType<typeof getPublicVirtual>> | null>()
    const [attempt, setAttempt] = useState(0)

    useEffect(() => {
        window.scrollTo(0, 0)
    }, [])

    useEffect(() => {
        const controller = new AbortController()
        void getPublicVirtual(virtualId, controller.signal).then(
            (data) => {
                if (!controller.signal.aborted) setResult(data)
            },
            () => {
                if (!controller.signal.aborted) setResult(null)
            },
        )
        return () => controller.abort()
    }, [virtualId, attempt])

    return (
        <main className="virtual-detail">
            {/* 공통 헤더 아래 갤러리로 돌아가는 링크 */}
            <Link className="virtual-detail-back virtual-action" to="/virtual">
                <span aria-hidden="true">←</span> 버추얼 갤러리
            </Link>
            {result === undefined && <p className="virtual-window" role="status">버추얼을 불러오는 중이에요.</p>}
            {result === null && (
                <div className="virtual-detail-error virtual-window" role="status">
                    <p>버추얼을 불러오지 못했어요.</p>
                    <button className="virtual-action" type="button" onClick={() => {
                        setResult(undefined)
                        setAttempt((value) => value + 1)
                    }}>
                        다시 시도
                    </button>
                </div>
            )}
            {result && (result.work ? (
                <VirtualDetail work={result.work} relatedWorks={result.relatedWorks} />
            ) : (
                <h1 className="virtual-window virtual-detail-missing" id="virtual-detail-title">공개된 버추얼 작품을 찾을 수 없어요.</h1>
            ))}
        </main>
    )
}
