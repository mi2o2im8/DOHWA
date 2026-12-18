import { Link, useSearchParams } from 'react-router'
import {
    listPublicVirtuals,
    virtualGalleryPageSize,
    virtualGallerySorts,
} from './publicVirtualService'
import type { PublicVirtual } from './publicVirtualService'
import { useEffect, useRef, useState } from 'react'
import './VirtualGalleryPage.css'

export default function VirtualGalleryPage() {
    // 검색어와 정렬을 URL에 저장해 뒤로가기 시 복원
    const [searchParams, setSearchParams] = useSearchParams()
    // 검색창 입력값과 URL에 반영된 검색어를 따로 관리
    const savedQuery = searchParams.get('q') ?? ''
    const [query, setQuery] = useState(savedQuery)
    const isComposing = useRef(false)
    const [attempt, setAttempt] = useState(0)
    const [result, setResult] = useState<{
        requestKey: string
        rows?: PublicVirtual[]
    }>()

    useEffect(() => {
        // 뒤로가기로 갤러리에 돌아오면 URL의 검색어 복원
        if (!isComposing.current) {
            setQuery(savedQuery)
        }
    }, [savedQuery])
    const sort = virtualGallerySorts.find(
        ({ value }) => value === searchParams.get('sort'),
    ) ?? virtualGallerySorts[0]

    const pageParam = Number(searchParams.get('page'))
    const page = Number.isSafeInteger(pageParam) && pageParam >= 1 && pageParam <= 89_478_485
        ? pageParam
        : 1
    const normalizedQuery = savedQuery.trim().normalize('NFC')
    const requestKey = JSON.stringify([normalizedQuery, sort.value, page, attempt])
    const currentResult = result?.requestKey === requestKey ? result : undefined
    const works = currentResult?.rows?.slice(0, virtualGalleryPageSize) ?? []
    const hasNext = (currentResult?.rows?.length ?? 0) > virtualGalleryPageSize

    // ⭐ 한국어 입력이 확정된 뒤 검색하고, 이전 요청은 새 결과를 덮어쓰지 않도록 취소
    useEffect(() => {
        const controller = new AbortController()
        const timer = window.setTimeout(() => {
            void listPublicVirtuals({
                p_query: normalizedQuery,
                p_sort: sort.value,
                p_offset: (page - 1) * virtualGalleryPageSize,
            }, controller.signal).then(
                (rows) => {
                    if (!controller.signal.aborted) setResult({ requestKey, rows })
                },
                () => {
                    if (!controller.signal.aborted) setResult({ requestKey })
                },
            )
        }, normalizedQuery ? 250 : 0)

        return () => {
            window.clearTimeout(timer)
            controller.abort()
        }
    }, [normalizedQuery, sort.value, page, requestKey])

    function changePage(nextPage: number) {
        const next = new URLSearchParams(searchParams)
        if (nextPage === 1) next.delete('page')
        else next.set('page', String(nextPage))
        setSearchParams(next, { replace: true })
        window.scrollTo(0, 0)
    }

    function updateFilter(name: 'q' | 'sort', value: string) {
        const next = new URLSearchParams(searchParams)
        if ((next.get(name) ?? '') === value) return
        next.delete('page')

        if (value) {
            next.set(name, value)
        } else {
            next.delete(name)
        }

        setSearchParams(next, { replace: true, preventScrollReset: true })
    }

    return (
        <main className="virtual-gallery">
            {/* ⭐ 프로토타입의 제목 창 안에 검색·정렬과 제작 링크 배치 */}
            <header className="virtual-gallery-heading virtual-window">
                <h1 className="virtual-window-title">
                    <img src={`${import.meta.env.BASE_URL}home-icons/heart.svg`} alt="" />
                    버추얼 갤러리
                </h1>
                <div className="virtual-gallery-toolbar">
                    {/* 작품명·작가명 검색과 결과 정렬 */}
                    <div className="virtual-gallery-filters">
                        <label>
                            <span>작품 검색</span>
                            <input
                                type="search"
                                maxLength={100}
                                value={query}
                                placeholder="작품명 또는 작가명"
                                onCompositionStart={() => {
                                    isComposing.current = true
                                }}
                                onCompositionEnd={(event) => {
                                    const value = event.currentTarget.value

                                    isComposing.current = false
                                    setQuery(value)
                                    updateFilter('q', value)
                                }}
                                onChange={(event) => {
                                    const value = event.currentTarget.value
                                    setQuery(value)

                                    if (!isComposing.current) {
                                        updateFilter('q', value)
                                    }
                                }}
                            />
                        </label>

                        <label>
                            <span>정렬</span>
                            <select
                                value={sort.value}
                                onChange={(event) => updateFilter('sort', event.target.value)}
                            >
                                {virtualGallerySorts.map(({ value, label }) => (
                                    <option key={value} value={value}>
                                        {label}
                                    </option>
                                ))}
                            </select>
                        </label>
                    </div>
                    <Link className="virtual-action" to="/virtual/create">
                        마이 버추얼 만들기
                    </Link>
                </div>
            </header>

            {!currentResult && (
                <p className="virtual-gallery-empty virtual-window" role="status">버추얼을 불러오는 중이에요.</p>
            )}
            {currentResult && !currentResult.rows && (
                <div className="virtual-gallery-empty virtual-window" role="status">
                    <p>버추얼을 불러오지 못했어요.</p>
                    <button className="virtual-action" type="button" onClick={() => setAttempt((value) => value + 1)}>
                        다시 시도
                    </button>
                </div>
            )}
            {currentResult?.rows?.length === 0 && (
                <p className="virtual-gallery-empty virtual-window" role="status">
                    {normalizedQuery || page > 1 ? '검색 결과가 없어요.' : '아직 공개된 버추얼이 없어요.'}
                </p>
            )}

            {/* 카드에서 작품별 공개 상세 페이지로 이동 */}
            {works.length > 0 && (
                <ul className="virtual-gallery-cards">
                    {works.map((work) => (
                        <li key={work.id}>
                            <Link className="virtual-window" to={`/virtual/${encodeURIComponent(work.id)}`}>
                                <div className="virtual-gallery-image">
                                    <img src={work.poster} alt="" loading="lazy" decoding="async" />
                                </div>
                                <strong>{work.title}</strong>
                                <span>{work.artist_name}</span>
                            </Link>
                        </li>
                    ))}
                </ul>
            )}
            {(page > 1 || hasNext) && (
                <nav className="virtual-gallery-pagination" aria-label="갤러리 페이지">
                    <button className="virtual-action" type="button" disabled={page <= 1} onClick={() => changePage(page - 1)}>
                        이전
                    </button>
                    <span aria-current="page">{page} 페이지</span>
                    <button className="virtual-action" type="button" disabled={!hasNext} onClick={() => changePage(page + 1)}>
                        다음
                    </button>
                </nav>
            )}
        </main>
    )
}
