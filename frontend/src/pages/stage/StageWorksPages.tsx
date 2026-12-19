import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Link, useLocation, useNavigate } from 'react-router'
import { useCommunityUser as useSupabaseUser } from '../community/communityParts'
import {
    listStageDrafts,
    listStagePublications,
    loadStageDraft,
    loadStagePublication,
    myStageWorksUrl,
    publishStageWork,
    saveStageDraft,
    stageCover,
    stageEditorUrl,
    stagePublicationUrl,
} from './stageWorks'
import type { DraftCursor, StoryboardProject } from './stageWorks'
import { loadStageReading, saveStageReading } from './stageReading'
import type { StageReadingCheckpoint } from './stageReading'
// ⭐ 제작 화면과 공개 뷰어가 같은 TSX 편집기 모듈을 사용합니다.
import { createStoryboard, mountStoryboard } from './storyboard.tsx'
import storyboardCss from './storyboard.css?inline'

const dateFormat = new Intl.DateTimeFormat('ko-KR', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Asia/Seoul',
})

type RequestState<T> =
    | { status: 'loading' }
    | { status: 'error' }
    | { status: 'ready'; data: T }

// 요청과 로그인 상태
function useStageRequest<T>(request: () => Promise<T>) {
    const [attempt, setAttempt] = useState(0)
    const [state, setState] = useState<RequestState<T>>({ status: 'loading' })

    useEffect(() => {
        let active = true
        void request().then(
            (data) => { if (active) setState({ status: 'ready', data }) },
            () => { if (active) setState({ status: 'error' }) },
        )
        return () => { active = false }
    }, [request, attempt])

    function retry() {
        setState({ status: 'loading' })
        setAttempt((value) => value + 1)
    }

    return { state, retry }
}

function WorkPage({ title, children }: { title: string; children?: ReactNode }) {
    return (
        <article className="stage-detail stage-work-page">
            <Link to="/story">‹ 스테이지</Link>
            <h1>{title}</h1>
            {children}
        </article>
    )
}

function LoadError({ retry }: { retry: () => void }) {
    return (
        <div className="stage-work-empty">
            <p role="alert">작품을 불러오지 못했어요.</p>
            <button type="button" className="stage-button" onClick={retry}>다시 불러오기</button>
        </div>
    )
}

export function StageAuthorGate({ children }: { children: (ownerId: string) => ReactNode }) {
    const owner = useSupabaseUser()
    const location = useLocation()

    if (owner === undefined) return <WorkPage title="작품을 불러오는 중이에요." />
    if (!owner) {
        return (
            <WorkPage title="로그인이 필요해요.">
                <p>로그인하면 내 작품을 저장하고 다른 컴퓨터에서도 이어 쓸 수 있어요.</p>
                <Link
                    className="stage-button"
                    to="/login"
                    state={{ stageReturnTo: location.pathname + location.search }}
                >
                    로그인
                </Link>
            </WorkPage>
        )
    }
    return children(owner)
}

// ⭐ 내 작품의 작성 중 목록과 연재 중 작품 진입점
export function MyStageWorks({ ownerId, showPublished }: { ownerId: string; showPublished: boolean }) {
    return (
        <WorkPage title="내 작품">
            <nav className="stage-work-tabs" aria-label="내 작품 상태">
                <Link to={myStageWorksUrl} aria-current={!showPublished ? 'page' : undefined}>
                    작성 중
                </Link>
                <Link
                    to={myStageWorksUrl + '&tab=published'}
                    aria-current={showPublished ? 'page' : undefined}
                >
                    연재 중
                </Link>
            </nav>
            {showPublished
                ? <PublishedWorks ownerId={ownerId} />
                : <DraftWorks ownerId={ownerId} />}
        </WorkPage>
    )
}

// ⭐ 표지는 작가가 등록한 이미지가 있을 때 표시합니다.
function WorkCover({ cover }: { cover: string }) {
    const source = stageCover(cover)
    return source
        ? <img className="stage-work-cover" src={source} alt="" />
        : <span className="stage-work-cover stage-work-cover-empty" aria-hidden="true" />
}

function DraftWorks({ ownerId }: { ownerId: string }) {
    const listDrafts = useCallback(() => listStageDrafts(ownerId), [ownerId])
    const { state, retry } = useStageRequest(listDrafts)

    if (state.status === 'loading') return <p role="status">초안을 불러오는 중이에요.</p>
    if (state.status === 'error') return <LoadError retry={retry} />

    return state.data.length ? (
        <ul className="stage-work-list">
            {state.data.map((draft) => (
                <li key={draft.id}>
                    <WorkCover cover={draft.cover} />
                    <div>
                        <h2>{draft.title?.trim() || '제목 없는 작품'}</h2>
                        <p>{draft.episode_number}화 작성 중</p>
                        <time dateTime={draft.saved_at}>{dateFormat.format(new Date(draft.saved_at))}</time>
                    </div>
                    <Link className="stage-button" to={stageEditorUrl(draft.id)}>이어 쓰기</Link>
                </li>
            ))}
        </ul>
    ) : (
        <div className="stage-work-empty">
            <p>작성 중인 작품이 없어요.</p>
            <Link className="stage-button" to="/story">스테이지로 돌아가기</Link>
        </div>
    )
}

export function PublishedWorks({ ownerId, category }: { ownerId?: string; category?: string }) {
    const listPublished = useCallback(
        () => listStagePublications(ownerId, category),
        [ownerId, category],
    )
    const { state, retry } = useStageRequest(listPublished)

    if (state.status === 'loading') return <p role="status">작품을 불러오는 중이에요.</p>
    if (state.status === 'error') return <LoadError retry={retry} />
    if (!state.data.length) {
        return (
            <p className="stage-work-empty">
                {ownerId ? '연재 중인 작품이 없어요.' : '공개된 작품이 없어요.'}
            </p>
        )
    }

    return (
        <section className="stage-section stage-published-works" aria-label="연재 중인 작품">
            {!ownerId && <h2>연재 중인 작품</h2>}
            <ul className="stage-work-list">
                {state.data.map((work) => (
                    <li key={work.id}>
                        <WorkCover cover={work.cover} />
                        <div>
                            <h2>{work.title?.trim() || '제목 없는 작품'}</h2>
                            <p>{work.episode_count}화 공개</p>
                        </div>
                        <Link
                            className="stage-button"
                            to={ownerId ? stageEditorUrl(work.id) : stagePublicationUrl(work.id)}
                        >
                            {ownerId ? '스토리보드 열기' : '작품 보기'}
                        </Link>
                    </li>
                ))}
            </ul>
        </section>
    )
}

// 스토리보드 편집과 공개 회차 보기
export function StageStoryboard({ ownerId, draftId }: { ownerId: string; draftId: string | null }) {
    const [id] = useState(() => draftId ?? crypto.randomUUID())
    const request = useCallback(async () => draftId
        ? loadStageDraft(draftId, ownerId)
        : { project: createStoryboard(), published: 0 }, [draftId, ownerId])
    const { state, retry } = useStageRequest(request)
    const navigate = useNavigate()
    const location = useLocation()
    const initialNotice = location.state?.stageNotice
    const persist = useCallback(async (
        project: StoryboardProject,
        cursor: DraftCursor,
        cover: string,
        publish: boolean,
    ) => {
        if (publish) await publishStageWork(id, ownerId, project, cursor, cover)
        else await saveStageDraft(id, ownerId, project, cursor, cover)

        if (!draftId) {
            void navigate(stageEditorUrl(id), {
                replace: true,
                state: { stageNotice: publish ? '작품을 공개했어요.' : '임시저장했어요' },
            })
        }
    }, [draftId, id, navigate, ownerId])

    if (state.status === 'error') return <WorkPage title="스토리보드"><LoadError retry={retry} /></WorkPage>
    if (state.status !== 'ready') return <WorkPage title="스토리보드를 불러오는 중이에요." />
    if (!state.data) return <WorkPage title="내 작품에서 초안을 찾을 수 없어요." />

    return (
        <section className="stage-storyboard-page stage-storyboard-author">
            {/* ⭐ 내 작품 링크와 현재 위치를 동일한 줄과 기준선에 배치합니다. */}
            <nav className="stage-storyboard-trail" aria-label="스토리보드 위치">
                <Link to={myStageWorksUrl}>‹ 내 작품</Link>
                <span aria-current="page">스테이지 / 스토리보드</span>
            </nav>
            <StoryboardSurface
                project={state.data.project}
                ownerId={ownerId}
                cursor={'scene_id' in state.data ? state.data : undefined}
                publishedCount={state.data.published}
                initialNotice={typeof initialNotice === 'string' ? initialNotice : undefined}
                persist={persist}
            />
        </section>
    )
}

export function StagePublishedReader({ id, resume }: { id: string; resume: boolean }) {
    const viewer = useSupabaseUser()
    const request = useCallback(() => loadStagePublication(id), [id])
    const { state, retry } = useStageRequest(request)

    if (state.status === 'error') return <WorkPage title="작품"><LoadError retry={retry} /></WorkPage>
    if (state.status !== 'ready' || viewer === undefined) {
        return <WorkPage title="작품을 불러오는 중이에요." />
    }
    if (!state.data) return <WorkPage title="공개된 작품을 찾을 수 없어요." />

    return (
        <section className="stage-storyboard-page">
            <Link to="/story">‹ 스테이지</Link>
            <PublishedStoryboard
                key={viewer ?? 'guest'}
                id={id}
                resume={resume}
                viewer={viewer}
                publication={state.data}
            />
        </section>
    )
}

function PublishedStoryboard({
    id,
    resume,
    viewer,
    publication,
}: {
    id: string
    resume: boolean
    viewer: string | null
    publication: NonNullable<Awaited<ReturnType<typeof loadStagePublication>>>
}) {
    const request = useCallback(
        () => resume && viewer ? loadStageReading(viewer, id, publication.published_at) : Promise.resolve(undefined),
        [resume, viewer, id, publication.published_at],
    )
    const { state, retry } = useStageRequest(request)
    const pending = useRef<StageReadingCheckpoint | null>(null)
    const writing = useRef(false)
    const [saveFailed, setSaveFailed] = useState(false)

    // ⭐ 연속 입력은 마지막 위치로 모으고 이전 쓰기가 끝난 뒤 저장합니다.
    const flush = useCallback(async () => {
        if (!viewer || writing.current) return
        writing.current = true

        try {
            while (pending.current) {
                const checkpoint = pending.current
                pending.current = null
                try {
                    await saveStageReading(viewer, id, publication.published_at, checkpoint)
                } catch {
                    pending.current ??= checkpoint
                    setSaveFailed(true)
                    return
                }
            }
            setSaveFailed(false)
        } finally {
            writing.current = false
        }
    }, [viewer, id, publication.published_at])

    const onReadProgress = useCallback((checkpoint: StageReadingCheckpoint) => {
        if (!viewer) return

        // The player mutates its own arrays as the reader advances.
        pending.current = structuredClone(checkpoint)
        void flush()
    }, [viewer, flush])

    if (state.status === 'loading') return <p role="status">읽기 기록을 불러오는 중이에요.</p>
    if (state.status === 'error') return <LoadError retry={retry} />

    return (
        <>
            {saveFailed && (
                <div className="stage-work-empty">
                    <p role="alert">읽기 기록을 저장하지 못했어요.</p>
                    <button type="button" className="stage-button" onClick={() => { void flush() }}>
                        다시 저장
                    </button>
                </div>
            )}
            <StoryboardSurface
                readOnly
                project={publication.project}
                publishedCount={publication.episode_count}
                reading={state.data}
                onReadProgress={onReadProgress}
            />
        </>
    )
}

function StoryboardSurface({
    project,
    ownerId,
    cursor,
    publishedCount,
    readOnly,
    initialNotice,
    reading,
    onReadProgress,
    persist,
}: {
    project: StoryboardProject
    ownerId?: string
    cursor?: DraftCursor
    publishedCount: number
    readOnly?: boolean
    initialNotice?: string
    reading?: StageReadingCheckpoint
    onReadProgress?: (checkpoint: StageReadingCheckpoint) => void
    persist?: Parameters<typeof mountStoryboard>[1]['persist']
}) {
    const host = useRef<HTMLDivElement>(null)
    const navigate = useNavigate()

    // 기존 편집기와 공통 헤더의 스타일 및 이벤트 범위를 분리합니다.
    useEffect(() => {
        if (!host.current) return
        const root = host.current.shadowRoot ?? host.current.attachShadow({ mode: 'open' })
        const style = document.createElement('style')
        style.textContent = storyboardCss
        root.append(style)

        const openWorks = (event: Event) => {
            if (!(event instanceof MouseEvent)) return
            if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
            if (!(event.target instanceof Element) || !event.target.closest('[data-my-works]')) return
            event.preventDefault()
            void navigate(myStageWorksUrl)
        }
        root.addEventListener('click', openWorks)

        let dispose: (() => void) | undefined
        try {
            dispose = mountStoryboard(root, { draft: project, ownerId, cursor, publishedCount, readOnly, initialNotice, reading, onReadProgress, persist })
        } catch {
            const error = document.createElement('p')
            error.setAttribute('role', 'alert')
            error.textContent = '스토리보드를 열 수 없어요.'
            root.replaceChildren(error)
        }

        return () => {
            dispose?.()
            root.removeEventListener('click', openWorks)
            root.replaceChildren()
        }
    }, [project, ownerId, cursor, publishedCount, readOnly, initialNotice, reading, onReadProgress, navigate, persist])

    return <div ref={host} />
}
