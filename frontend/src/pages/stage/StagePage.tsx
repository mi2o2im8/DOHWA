// 미연시

import { useLayoutEffect, useRef } from 'react'
import type { ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router'
import { MyStageWorks, StageAuthorGate, StagePublishedReader, StageStoryboard } from './StageWorksPages'
import { StageCatalog } from './StageCatalog'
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
    const catalog = params.get('catalog')
    const resume = params.get('resume') === '1'
    const browseMode = catalog === 'recent' || catalog === 'recommended' || catalog === 'continue'
        ? catalog
        : category === '전체' ? 'all' : 'genre'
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
        } else {
            window.scrollTo(0, 0)
        }
        const route = navigation.querySelector<HTMLElement>('.stage-route')
        const active = route?.querySelector<HTMLElement>('[aria-current="page"]')

        if (route && active) {
            route.scrollLeft = active.offsetLeft - (route.clientWidth - active.offsetWidth) / 2
        }
    }, [category, view, work, draftId, publicationId, browseMode])

    const showCatalog = !publicationId && !work && view !== 'mine' && view !== 'create' && view !== 'preview'

    // ⭐ 기존 스테이지 주소 안에서 작가 화면과 공개 작품을 연결합니다.
    let content: ReactNode

    if (publicationId) {
        content = <StagePublishedReader key={publicationId + (resume ? ':resume' : '')} id={publicationId} resume={resume} />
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
            <StageCatalog
                key={browseMode + ':' + category}
                mode={browseMode}
                category={category}
                categories={storyCategories}
                storyUrl={storyUrl}
                navigationRef={sticky}
                editorUrl={editorUrl}
            />
        )
    }

    return (
        <main
            ref={page}
            className={showCatalog ? 'story-stage story-stage-browse' : 'story-stage'}
        >
            {content}
        </main>
    )
}

export default StagePage
