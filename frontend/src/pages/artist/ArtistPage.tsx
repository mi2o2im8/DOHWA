import { useEffect, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router'
import {
    artistPageSize,
    artistWorkImage,
    artistWorkUrl,
    fetchArtists,
} from './artistService'
import type { ArtistSearch } from './artistService'
import { artistFilters, filterKeys } from './artistTypes'
import type { Artist } from './artistTypes'
import './ArtistPage.css'

function ArtistCard({ artist, listSearch }: { artist: Artist; listSearch?: string }) {
    const isDetail = listSearch === undefined

    return (
        <article className="artist-card">
            <div className="artist-intro">
                {isDetail ? (
                    <h1>{artist.name}</h1>
                ) : (
                    <h2>
                        <Link to={{ pathname: `/artist/${artist.id}`, search: listSearch }}>
                            {artist.name} <span aria-hidden="true">↗</span>
                        </Link>
                    </h2>
                )}
                {artist.tags.length > 0 && (
                    <ul className="artist-tags" aria-label="작가 태그">
                        {artist.tags.map((tag) => <li key={tag}>#{tag}</li>)}
                    </ul>
                )}
                {artist.bio && <p className="artist-bio">{artist.bio}</p>}
            </div>
            {artist.works.length > 0 ? (
                <ul
                    className={`artist-works artist-works--${artist.works.length}`}
                    aria-label="공개 작품"
                >
                    {artist.works.map((work) => {
                        const image = artistWorkImage(work.src)
                        const title = work.title?.trim() || '제목 없는 작품'

                        return (
                            <li key={`${work.kind}-${work.id}`}>
                                <Link to={artistWorkUrl(work)}>
                                    {image && <img src={image} alt="" loading="lazy" />}
                                    <span>{title}</span>
                                </Link>
                            </li>
                        )
                    })}
                </ul>
            ) : (
                <p className="artist-work-empty">아직 공개 작품이 없어요.</p>
            )}
        </article>
    )
}

type ArtistResult = Awaited<ReturnType<typeof fetchArtists>>

function ArtistResults({
    search,
    listSearch,
    hasFilters,
    onReset,
}: {
    search: ArtistSearch
    listSearch?: string
    hasFilters?: boolean
    onReset?: () => void
}) {
    const [page, setPage] = useState(0)
    const [attempt, setAttempt] = useState(0)
    const [result, setResult] = useState<ArtistResult | 'error' | null>(null)
    const { id, query, field, style, mood } = search

    // 검색 입력 중 요청을 줄이고, 화면 전환 시 이전 조회를 취소합니다.
    useEffect(() => {
        const controller = new AbortController()
        const timer = window.setTimeout(() => {
            fetchArtists({ id, query, field, style, mood }, page * artistPageSize, controller.signal)
                .then((data) => {
                    if (!controller.signal.aborted) setResult(data)
                })
                .catch(() => {
                    if (!controller.signal.aborted) setResult('error')
                })
        }, query ? 250 : 0)

        return () => {
            window.clearTimeout(timer)
            controller.abort()
        }
    }, [id, query, field, style, mood, page, attempt])

    function changePage(nextPage: number) {
        setResult(null)
        setPage(nextPage)
    }

    if (!result) {
        return <p className="artist-empty" role="status">작가 정보를 불러오는 중이에요.</p>
    }

    if (result === 'error') {
        return (
            <div className="artist-empty">
                <p role="alert">작가 정보를 불러오지 못했어요.</p>
                <button type="button" onClick={() => {
                    setResult(null)
                    setAttempt(attempt + 1)
                }}>
                    다시 시도
                </button>
            </div>
        )
    }

    if (result.artists.length === 0) {
        let message = '아직 공개된 작가 프로필이 없어요.'
        if (id) message = '공개된 작가 프로필을 찾을 수 없어요.'
        else if (hasFilters) message = '조건에 맞는 작가가 없어요.'

        return (
            <div className="artist-empty">
                <p role="status">{message}</p>
                {hasFilters && (
                    <button type="button" onClick={onReset}>검색과 필터 초기화</button>
                )}
                {page > 0 && (
                    <button type="button" onClick={() => changePage(page - 1)}>이전</button>
                )}
            </div>
        )
    }

    return (
        <>
            {result.artists.map((artist) => (
                <ArtistCard key={artist.id} artist={artist} listSearch={listSearch} />
            ))}
            {(page > 0 || result.hasMore) && (
                <nav className="artist-pagination" aria-label="작가 목록 페이지">
                    <button type="button" disabled={page === 0} onClick={() => changePage(page - 1)}>
                        이전
                    </button>
                    <span>{page + 1} 페이지</span>
                    <button type="button" disabled={!result.hasMore} onClick={() => changePage(page + 1)}>
                        다음
                    </button>
                </nav>
            )}
        </>
    )
}

export default function ArtistPage() {
    const { artistId } = useParams()
    const [params, setParams] = useSearchParams()
    const query = params.get('q') ?? ''
    const listSearch = params.toString()

    function selectedFilter(key: keyof typeof artistFilters) {
        const value = params.get(key) ?? ''
        return artistFilters[key].options.includes(value) ? value : ''
    }

    // URL에 검색어와 필터를 보관해 상세에서 돌아올 때 복원합니다.
    const search = {
        query: query.trim(),
        field: selectedFilter('field'),
        style: selectedFilter('style'),
        mood: selectedFilter('mood'),
    }
    const hasFilters = Object.values(search).some(Boolean)

    function updateParam(key: string, value: string, replace = false) {
        const next = new URLSearchParams(params)
        if (value) next.set(key, value)
        else next.delete(key)
        setParams(next, { replace })
    }

    if (artistId) {
        return (
            <main className="artist-page">
                <div className="artist-layout artist-layout--detail">
                    <Link className="artist-back" to={{ pathname: '/artist', search: listSearch }}>
                        ← 작가 찾기
                    </Link>
                    <ArtistResults
                        key={artistId}
                        search={{ id: artistId, query: '', field: '', style: '', mood: '' }}
                    />
                </div>
            </main>
        )
    }

    return (
        <main className="artist-page">
            <div className="artist-layout">
                <div className="artist-sidebar">
                    <div className="artist-heading">
                        <h1>취향이 닮은 작가를 만나보세요</h1>
                        <div className="artist-search" role="search">
                            <input
                                type="search"
                                aria-label="작가 이름, 분야, 그림체, 분위기 검색"
                                placeholder="작가 이름 · 분야 검색"
                                maxLength={100}
                                value={query}
                                onChange={(event) => updateParam('q', event.target.value, true)}
                            />
                        </div>
                    </div>

                    <div className="artist-filters" aria-label="작가 필터">
                        {filterKeys.map((key) => {
                            const { label, options } = artistFilters[key]

                            return (
                                <div className="artist-filter-group" role="group" aria-label={label} key={key}>
                                    <span className="artist-filter-label">{label}</span>
                                    <div className="artist-filter-options">
                                        {['', ...options].map((option) => (
                                            <button
                                                type="button"
                                                key={option}
                                                aria-pressed={search[key] === option}
                                                onClick={() => updateParam(key, option)}
                                            >
                                                {option || '전체'}
                                            </button>
                                        ))}
                                    </div>
                                </div>
                            )
                        })}
                    </div>
                </div>

                <section className="artist-list" aria-label="작가 목록">
                    <ArtistResults
                        key={JSON.stringify(search)}
                        search={search}
                        listSearch={listSearch}
                        hasFilters={hasFilters}
                        onReset={() => setParams({})}
                    />
                </section>
            </div>
        </main>
    )
}
