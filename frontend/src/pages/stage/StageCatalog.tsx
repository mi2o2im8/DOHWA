import { useEffect, useState } from 'react'
import type { RefObject } from 'react'
import { Link } from 'react-router'
import { useCommunityUser } from '../community/communityParts'
import { listStageReadingIds, listStageRecommendationIds } from './stageReading'
import {
    listStageCatalogWorks,
    myStageWorksUrl,
    stageCover,
    stagePublicationUrl,
    withStageCatalogAuthors,
} from './stageWorks'
import type { StageCatalogWork } from './stageWorks'
import './StageCatalog.css'

// URL에서 선택한 목록을 구분하는 화면 종류입니다.
type BrowseMode = 'all' | 'genre' | 'recent' | 'recommended' | 'continue'

type CatalogProps = {
    mode: BrowseMode
    category: string
    categories: readonly string[]
    storyUrl: (category: string, screen?: Record<string, string>) => string
    navigationRef: RefObject<HTMLDivElement | null>
    editorUrl: string
}

type CatalogData = {
    works: StageCatalogWork[]
    recommendations: StageCatalogWork[]
}

type CatalogState =
    | { status: 'loading' }
    | { status: 'error' }
    | { status: 'ready'; data: CatalogData }

const browseLabels = {
    recent: '신규 도착 스토리',
    recommended: '취향저격 추천',
    continue: '이어보기',
} as const

const workTitle = (work: StageCatalogWork) => work.title?.trim() || '제목 없는 작품'

// 섹션 제목과 더보기 링크를 같은 줄에 배치합니다.
function TitleRow({ title, more }: { title: string; more?: string }) {
    return (
        <div className="stage-browse-heading">
            <h2>{title}</h2>
            {more && <Link to={more} aria-label={title + ' 더보기'}>더보기 ›</Link>}
        </div>
    )
}

// 제목과 공개로 등록된 작가 닉네임을 표시합니다.
function NameAndTitle({ work }: { work: StageCatalogWork }) {
    return (
        <span className="stage-browse-caption">
            <strong>{workTitle(work)}</strong>
            <small>{work.author || '작가명 미등록'}</small>
        </span>
    )
}

// 대표 배너와 작은 신작 카드가 같은 작품 링크를 사용합니다.
function ArrivalCard({ work, featured }: { work: StageCatalogWork; featured: boolean }) {
    const cover = stageCover(work.cover)
    return (
        <Link
            className={`stage-browse-arrival${featured ? ' stage-browse-feature' : ''}${cover ? ' has-cover' : ''}`}
            to={stagePublicationUrl(work.id)}
        >
            {cover && <img src={cover} alt="" loading={featured ? 'eager' : 'lazy'} />}
            <NameAndTitle work={work} />
        </Link>
    )
}

// ⭐ 공개작이 없거나 로딩 중에도 배너와 보조 카드 네 칸을 유지합니다.
function Arrivals({
    works, url, status,
}: {
    works: StageCatalogWork[]
    url: string
    status: CatalogState['status']
}) {
    // 첫 작품은 대표 배너에, 다음 네 작품은 오른쪽 카드에 배치합니다.
    const [first, ...remaining] = works
    return (
        <section className="stage-browse-arrivals" aria-label={browseLabels.recent}>
            <TitleRow title={browseLabels.recent} more={first ? url : undefined} />
            <div className="stage-browse-arrival-grid">
                {first ? <ArrivalCard work={first} featured /> : (
                    <div className="stage-browse-arrival stage-browse-feature stage-browse-arrival-empty">
                        {status === 'ready' && <p>공개된 작품이 없어요.</p>}
                    </div>
                )}
                <div className="stage-browse-arrival-side">
                    {Array.from({ length: 4 }, (_, index) => {
                        const work = remaining[index]
                        return work
                            ? <ArrivalCard key={work.id} work={work} featured={false} />
                            : <div key={index} className="stage-browse-arrival stage-browse-arrival-empty" aria-hidden="true" />
                    })}
                </div>
            </div>
        </section>
    )
}

// 추천과 장르별 목록은 같은 카드 구조를 사용합니다.
function WorkRow({
    title, works, more, resume = false, fourColumns = false,
}: {
    title: string
    works: StageCatalogWork[]
    more?: string
    resume?: boolean
    fourColumns?: boolean
}) {
    return (
        <section aria-label={title}>
            <TitleRow title={title} more={more} />
            <ul className={fourColumns ? "stage-browse-row" : "stage-browse-row stage-browse-posters"}>
                {works.map((work) => {
                    const cover = stageCover(work.cover)
                    const url = stagePublicationUrl(work.id)
                    return (
                        <li key={work.id}>
                            <Link className="stage-browse-work" to={resume ? url + '&resume=1' : url}>
                                <span className="stage-browse-work-cover">
                                    {cover && <img src={cover} alt="" loading="lazy" />}
                                </span>
                                <NameAndTitle work={work} />
                            </Link>
                        </li>
                    )
                })}
            </ul>
        </section>
    )
}

export function StageCatalog({
    mode, category, categories, storyUrl, navigationRef, editorUrl,
}: CatalogProps) {
    // 공개 목록은 누구나 볼 수 있고, 개인 기록과 추천에 로그인 상태를 사용합니다.
    const viewer = useCommunityUser()
    const [attempt, setAttempt] = useState(0)
    const [state, setState] = useState<CatalogState>({ status: 'loading' })
    const viewerReady = viewer !== undefined
    const needsRecommendations = mode === 'all' || mode === 'recommended'
    const needsSession = needsRecommendations || mode === 'continue'
    const continueUrl = storyUrl('전체', { catalog: 'continue' })

    // 목록 종류에 따라 공개작, 이어보기 기록 또는 추천 순서를 가져옵니다.
    useEffect(() => {
        if (needsSession && viewer === undefined) return
        const controller = new AbortController()
        const { signal } = controller

        async function load() {
            // 전체에서는 추천 5개, 추천 더보기에서는 최대 24개를 불러옵니다.
            const recommendationLimit = mode === 'all' ? 5 : 24
            const [baseWorks, ids] = await Promise.all([
                mode === 'continue' || (mode === 'recommended' && viewer)
                    ? [] : listStageCatalogWorks({ category: mode === 'genre' ? category : undefined, signal }),
                mode === 'continue' && viewer ? listStageReadingIds(viewer, signal)
                    : needsRecommendations && viewer ? listStageRecommendationIds(recommendationLimit, signal) : [],
            ])
            // 기본 목록에 없는 추천작이나 읽던 작품만 ID로 추가 조회합니다.
            const currentIds = new Set(baseWorks.map((work) => work.id))
            const related = await listStageCatalogWorks({
                ids: ids.filter((id) => !currentIds.has(id)), signal,
            })
            const withAuthors = await withStageCatalogAuthors([...baseWorks, ...related], signal)
            // 조회 응답 순서와 관계없이 읽기 기록·추천 순서를 복원합니다.
            const byId = new Map(withAuthors.map((work) => [work.id, work]))
            const order = (workIds: string[]) => workIds.flatMap((id) => {
                const work = byId.get(id)
                return work ? [work] : []
            })
            const works = mode === 'continue' ? order(ids) : order(baseWorks.map((work) => work.id))
            // 로그인하면 추천 서버의 순서를 쓰고, 비로그인은 최근 공개작을 사용합니다.
            const recommendations = needsRecommendations
                ? viewer ? order(ids) : works.slice(0, recommendationLimit)
                : []

            if (!signal.aborted) {
                setState({
                    status: 'ready',
                    data: { works, recommendations },
                })
            }
        }

        void load().catch(() => {
            if (!signal.aborted) setState({ status: 'error' })
        })
        // 다른 장르로 이동하면 이전 화면의 요청을 취소합니다.
        return () => controller.abort()
    }, [attempt, category, mode, needsRecommendations, needsSession, viewer])

    // 로딩·오류 상태와 조회가 끝난 작품 데이터를 구분합니다.
    const data = state.status === 'ready' ? state.data : undefined
    const works = data?.works ?? []
    const recommendations = data?.recommendations ?? []
    const selectedWorks = mode === 'recommended' ? recommendations : works

    return (
        <>
            {mode === 'all' && <Arrivals works={works} status={state.status} url={storyUrl('전체', { catalog: 'recent' })} />}
            {/* 제작 버튼과 장르 선택은 공용 헤더 아래에 함께 고정합니다. */}
            <div className="stage-sticky stage-browse-navigation" ref={navigationRef}>
                <div className="stage-author-actions">
                    <Link className="stage-button" to={editorUrl}>+ 마이 버추얼 스토리 제작</Link>
                    <Link className="stage-my-works" to={myStageWorksUrl}>내 작품</Link>
                </div>
                <div className="stage-browse-filters">
                    <span>장르</span>
                    <nav className="stage-route" aria-label="스토리 장르">
                        {categories.map((item) => (
                            <Link
                                key={item}
                                to={storyUrl(item)}
                                aria-current={category === item && (mode === 'all' || mode === 'genre') ? 'page' : undefined}
                            >
                                {item}
                            </Link>
                        ))}
                    </nav>
                    <Link
                        className="stage-browse-continue"
                        to={continueUrl}
                        aria-current={mode === 'continue' ? 'page' : undefined}
                    >
                        이어보기
                    </Link>
                </div>
            </div>

            {/* 선택한 메뉴에 맞는 작품 목록과 요청 상태를 표시합니다. */}
            <div className="stage-catalog stage-browse-catalog">
                {(state.status === 'loading' || (mode === 'continue' && !viewerReady)) && (
                    <p role="status">작품을 불러오는 중이에요.</p>
                )}
                {state.status === 'error' && (
                    <div className="stage-work-empty">
                        <p role="alert">작품을 불러오지 못했어요.</p>
                        <button type="button" className="stage-button" onClick={() => {
                            setState({ status: 'loading' })
                            setAttempt((value) => value + 1)
                        }}>
                            다시 불러오기
                        </button>
                    </div>
                )}
                {data && mode !== 'all' && !selectedWorks.length && (mode === 'continue' && viewer === null ? (
                    <div className="stage-work-empty">
                        <p>로그인하면 읽던 작품을 이어볼 수 있어요.</p>
                        <Link className="stage-button" to="/login" state={{ stageReturnTo: continueUrl }}>
                            로그인
                        </Link>
                    </div>
                ) : (
                    <p className="stage-work-empty">
                        {mode === 'continue' ? '이어볼 작품이 없어요.' : '공개된 작품이 없어요.'}
                    </p>
                ))}
                {data && mode === 'all' && works.length > 0 && (
                    <>
                        <WorkRow title={browseLabels.recommended} works={recommendations}
                            more={storyUrl('전체', { catalog: 'recommended' })} />
                        {categories.slice(1).map((genre) => {
                            const items = works.filter((work) => work.genre === genre)
                            return items.length > 0 && (
                                <WorkRow
                                    key={genre}
                                    title={genre}
                                    works={items.slice(0, 4)}
                                    more={storyUrl(genre)}
                                    fourColumns
                                />
                            )
                        })}
                        {works.some((work) => !work.genre || !categories.includes(work.genre)) && (
                            <WorkRow title="공개 작품" works={works.filter((work) => !work.genre || !categories.includes(work.genre))} />
                        )}
                    </>
                )}
                {data && mode !== 'all' && selectedWorks.length > 0 && (
                    <WorkRow title={mode === 'genre' ? category : browseLabels[mode]} works={selectedWorks}
                        resume={mode === 'continue'} />
                )}
            </div>
        </>
    )
}
