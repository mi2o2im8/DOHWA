// 미연시

import { useLayoutEffect, useRef } from 'react'
import type { ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router'
import { MyStageWorks, PublishedWorks, StageAuthorGate, StagePublishedReader, StageStoryboard } from './StageWorksPages'
import { myStageWorksUrl } from './stageWorks'
import './StagePage.css'

const storyCategories = [
    '전체', '로맨스', '스릴러', '미스테리', '액션', '공포',
    '성장물', '힐링물', '판타지', '일상', '모험',
] as const

// ⭐ 기존 /story 경로에서 목록과 개별 화면의 주소를 구성합니다.
function storyUrl(category: string, screen: Record<string, string> = {}) {
    const params = new URLSearchParams(screen)

    if (category !== '전체') {
        params.set('category', category)
    }

    const query = params.toString()
    return query ? `/story?${query}` : '/story'
}

function StagePage() {
    const [params] = useSearchParams()
    const page = useRef<HTMLElement>(null)
    const sticky = useRef<HTMLDivElement>(null)

    const requestedCategory = params.get('category')
    const category = storyCategories
        .find((item) => item === requestedCategory) ?? '전체'
    const work = params.get('work')
    const view = params.get('view')
    const draftId = params.get('draft')
    const publicationId = params.get('published')
    const editorUrl = storyUrl(category, { view: 'create' })

    // ⭐ 공통 헤더의 실제 높이와 크기 변경을 sticky 오프셋에 반영합니다.
    useLayoutEffect(() => {
        const stage = page.current
        const header = stage?.previousElementSibling

        if (!stage || !(header instanceof HTMLElement) || !header.matches('header.header')) {
            return
        }

        const syncHeight = () => {
            stage.style.setProperty('--stage-header-height', `${header.getBoundingClientRect().height}px`)
        }

        syncHeight()
        const observer = new ResizeObserver(syncHeight)
        observer.observe(header)

        return () => observer.disconnect()
    }, [])

    // 목록 진입 및 뒤로가기에서도 선택한 노선을 같은 위치에서 보여줍니다.
    useLayoutEffect(() => {
        const navigation = sticky.current

        if (!navigation || category === '전체') {
            window.scrollTo(0, 0)
            return
        }

        const bannerBottom = navigation.previousElementSibling?.getBoundingClientRect().bottom

        if (bannerBottom !== undefined) {
            const headerHeight = page.current?.previousElementSibling?.getBoundingClientRect().height ?? 0
            window.scrollTo(0, window.scrollY + bannerBottom - headerHeight)
        }
        const route = navigation.querySelector<HTMLElement>('.stage-route')
        const active = route?.querySelector<HTMLElement>('[aria-current="page"]')

        if (route && active) {
            route.scrollLeft = active.offsetLeft - (route.clientWidth - active.offsetWidth) / 2
        }
    }, [category, view, work, draftId, publicationId])

    // ⭐ 기존 스테이지 주소 안에서 작가 화면과 공개 작품을 연결합니다.
    let content: ReactNode

    if (publicationId) {
        content = <StagePublishedReader key={publicationId} id={publicationId} />
    } else if (view === 'mine') {
        content = (
            <StageAuthorGate>
                {(ownerId) => (
                    <MyStageWorks
                        key={ownerId}
                        ownerId={ownerId}
                        showPublished={params.get('tab') === 'published'}
                    />
                )}
            </StageAuthorGate>
        )
    } else if (view === 'create' || view === 'preview') {
        content = (
            <StageAuthorGate>
                {(ownerId) => (
                    <StageStoryboard key={ownerId + ':' + (draftId ?? '')} ownerId={ownerId} draftId={draftId} />
                )}
            </StageAuthorGate>
        )
    } else if (work) {
        content = (
            <article className="stage-detail">
                <Link to={storyUrl(category)}>‹ 작품 목록</Link>
                <h1>작품을 찾을 수 없어요.</h1>
            </article>
        )
    } else {
        content = (
            <>
                <div className="stage-hero">
                    <div>
                        <h1>도화 스테이지</h1>
                        <p>오늘은 어떤 이야기 속으로 떠나볼까요?</p>
                    </div>
                </div>

                <div
                    ref={sticky}
                    className="stage-sticky"
                >
                    <div className="stage-author-actions">
                        <Link className="stage-button" to={editorUrl}>
                            + 마이 버추얼 스토리 제작
                        </Link>
                        <Link className="stage-my-works" to={myStageWorksUrl}>내 작품</Link>
                    </div>

                    <nav
                        className="stage-route"
                        aria-label="스토리 카테고리 노선도"
                    >
                        {storyCategories.map((item) => (
                            <Link
                                key={item}
                                to={storyUrl(item)}
                                aria-current={category === item ? 'page' : undefined}
                            >
                                {item}
                            </Link>
                        ))}
                    </nav>
                </div>

                <div className="stage-catalog">
                    {/* ⭐ 공개 등록된 스테이지 작품만 표시합니다. */}
                    <PublishedWorks
                        key={category}
                        category={category === '전체' ? undefined : category}
                    />
                </div>
            </>
        )
    }

    return (
        <main
            ref={page}
            className="story-stage"
        >
            {content}
        </main>
    )
}

export default StagePage
