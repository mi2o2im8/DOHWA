// 도화 메인 홈

import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import { artistWorkImage, artistWorkUrl, fetchArtists } from './artist/artistService'
import { communityApi } from './community/communityApi'
import { categories, workRoomService } from './rooms/workRoomService'
import {
  listStageCatalogWorks, stageCover, stagePublicationUrl, withStageCatalogAuthors,
} from './stage/stageWorks'
import './HomePage.css'

// ⭐ 실제 홈 콘텐츠를 연결할 때 사용하는 카드 데이터
type HomeCard = {
  id: string
  title: string
  detail?: string
  label?: string
  href?: string
  imageUrl?: string
}

type HomePageProps = {
  rooms?: readonly HomeCard[]
  clips?: readonly HomeCard[]
  artists?: readonly HomeCard[]
  stories?: readonly HomeCard[]
}

// ⭐ 홈에서 보여 주는 커뮤니티 글과 공개 스토리 개수
const communitySlotCount = 5
const homeStoryLimit = 5

const emptyCards: readonly HomeCard[] = []

// ⭐ 이 폴더에 실제 이미지 파일을 넣으면 해당 홈 프레임에 표시
const homeImages = import.meta.glob<string>('./home-images/*.{webp,png,jpg,jpeg,avif}', {
  eager: true,
  query: '?url',
  import: 'default',
})

function findHomeImage(slot: string) {
  return ['webp', 'png', 'jpg', 'jpeg', 'avif']
    .map(extension => homeImages[`./home-images/${slot}.${extension}`])
    .find(Boolean)
}

// ⭐ 출처와 라이선스는 public/home-icons에 보관
function TitleIcon({ name }: { name: string }) {
  return (
    <img
      className={`dohwa-home__title-icon dohwa-home__title-icon--${name}`}
      src={`${import.meta.env.BASE_URL}home-icons/${name}.svg`}
      alt=""
      aria-hidden="true"
    />
  )
}

function MediaFrame({ imageUrl }: { imageUrl?: string }) {
  return (
    <div className="dohwa-home__media" aria-hidden="true">
      {imageUrl && <img src={imageUrl} alt="" loading="lazy" draggable={false} />}
    </div>
  )
}

function HomePage({
  rooms: providedRooms,
  clips = emptyCards,
  artists: providedArtists,
  stories: providedPosts,
}: HomePageProps) {
  const [publicRooms, setPublicRooms] = useState(emptyCards)
  const [artistWorks, setArtistWorks] = useState(emptyCards)
  const [posts, setPosts] = useState(emptyCards)
  const [novels, setNovels] = useState<readonly HomeCard[]>()
  const [novelError, setNovelError] = useState(false)
  const rooms = providedRooms ?? publicRooms
  const artists = providedArtists ?? artistWorks
  const stories = providedPosts ?? posts

  // ⭐ 홈 각 영역은 기존 공개 조회를 재사용하고, 한 영역의 오류는 다른 영역에 영향을 주지 않습니다.
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller

    if (!providedRooms) {
      void workRoomService.listPublicRooms().then((items) => {
        if (signal.aborted) return
        const publicItems = items.filter((room) => !room.isPrivate)
        const featured = publicItems.filter((room) => room.featured)
        setPublicRooms((featured.length ? featured : publicItems).slice(0, 3).map((room) => ({
          id: room.id,
          title: room.name,
          label: categories[room.category],
          detail: `${room.memberCount}/${room.capacity}명`,
          imageUrl: room.coverUrl ?? undefined,
          href: '/rooms',
        })))
      }).catch(() => {})
    }

    if (!providedArtists) {
      void fetchArtists({ query: '', field: '', style: '', mood: '' }, 0, signal).then((result) => {
        if (signal.aborted) return
        setArtistWorks(result.artists.flatMap((artist) => artist.works.map((work) => ({
          id: `${work.kind}:${work.id}`,
          title: work.title?.trim() || '제목 없는 작품',
          detail: artist.name,
          imageUrl: artistWorkImage(work.src),
          href: artistWorkUrl(work),
        }))).slice(0, 6))
      }).catch(() => {})
    }

    if (!providedPosts) {
      void communityApi.list({ category: '전체', search: '', sort: 'latest', page: 1 }).then((result) => {
        if (signal.aborted) return
        setPosts(result.posts.slice(0, communitySlotCount).map((post) => ({
          id: post.id,
          title: post.title,
          detail: post.author.nickname,
          label: post.category,
          imageUrl: post.media.find((item) => item.type === 'image')?.url,
          href: `/community/${post.id}`,
        })))
      }).catch(() => {})
    }

    void listStageCatalogWorks({ limit: homeStoryLimit, signal })
      .then((works) => withStageCatalogAuthors(works, signal))
      .then((works) => {
        if (signal.aborted) return
        setNovels(works.map((work) => ({
          id: work.id,
          title: work.title?.trim() || '제목 없는 작품',
          detail: work.author || '작가명 미등록',
          imageUrl: stageCover(work.cover),
          href: stagePublicationUrl(work.id),
        })))
      })
      .catch(() => {
        if (!signal.aborted) setNovelError(true)
      })

    return () => controller.abort()
  }, [providedRooms, providedArtists, providedPosts])

  // 데이터가 없을 때도 기존 빈 작업방 프레임이 움직이도록 유지
  const roomSlots = rooms.length ? rooms : [null, null]
  const canAutoMove = roomSlots.length > 1

  // 작업방 카드가 보이는 영역과 실제로 이동하는 카드 줄
  const roomViewport = useRef<HTMLDivElement>(null)
  const roomTrack = useRef<HTMLDivElement>(null)
  // 작가 갤러리 전체 영역과 좌우로 움직이는 위·아래 작품 줄
  const artistGallery = useRef<HTMLElement>(null)
  const firstArtistRow = useRef<HTMLDivElement>(null)
  const secondArtistRow = useRef<HTMLDivElement>(null)
  // 자동 이동 정지 여부를 애니메이션과 버튼 문구에 각각 반영한다.
  const roomPaused = useRef(false)
  const [paused, setPaused] = useState(false)

  // 작업방은 세로 스크롤과 독립적으로 움직이며, 호버하거나 끌면 정지한다.
  useEffect(() => {
    const viewport = roomViewport.current
    const track = roomTrack.current
    const group = track?.firstElementChild
    if (!canAutoMove || !viewport || !track || !group) return

    const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
    function updateMotionPreference() {
      roomPaused.current = motion.matches
      setPaused(motion.matches)
    }

    roomPaused.current = motion.matches
    const events = new AbortController()
    const options = { signal: events.signal }
    let groupWidth = 0
    let offset = 0
    let frame = 0
    let lastTime = 0
    let suppressClick = false
    let pointer: { id: number; x: number; offset: number; dragging: boolean } | undefined

    function paint() {
      if (!track || groupWidth <= 0) return
      const position = ((offset % groupWidth) + groupWidth) % groupWidth
      track.style.transform = `translate3d(-${position}px, 0, 0)`
    }

    const resize = new ResizeObserver(() => {
      groupWidth = group.getBoundingClientRect().width
      paint()
    })
    resize.observe(group)

    function animate(time: number) {
      if (
        lastTime && !roomPaused.current && !pointer
        && !viewport?.matches(':hover') && !viewport?.querySelector(':focus-visible')
      ) {
        offset += Math.min(time - lastTime, 40) * 0.027
        paint()
      }
      lastTime = time
      frame = window.requestAnimationFrame(animate)
    }

    motion.addEventListener('change', updateMotionPreference, options)
    const preferenceFrame = window.requestAnimationFrame(updateMotionPreference)

    // 누른 위치를 기록하고 6px 이상 움직이면 카드 드래그를 시작한다.
    viewport.addEventListener('pointerdown', event => {
      if (!event.isPrimary || event.button !== 0) return
      suppressClick = false
      pointer = { id: event.pointerId, x: event.clientX, offset, dragging: false }
    }, options)

    window.addEventListener('pointermove', event => {
      if (!pointer || pointer.id !== event.pointerId) return
      const distance = event.clientX - pointer.x
      if (!pointer.dragging && Math.abs(distance) < 6) return
      if (!pointer.dragging) {
        pointer.dragging = true
        suppressClick = true
        viewport.setPointerCapture(event.pointerId)
        viewport.classList.add('is-dragging')
      }
      offset = pointer.offset - distance
      paint()
    }, options)

    function finish(event: PointerEvent) {
      if (!pointer || pointer.id !== event.pointerId) return
      pointer = undefined
      viewport?.classList.remove('is-dragging')
    }

    window.addEventListener('pointerup', finish, options)
    window.addEventListener('pointercancel', finish, options)
    viewport.addEventListener('lostpointercapture', finish, options)
    viewport.addEventListener('dragstart', event => event.preventDefault(), options)
    viewport.addEventListener('click', event => {
      if (!suppressClick || event.detail === 0) return
      suppressClick = false
      event.preventDefault()
      event.stopPropagation()
    }, { ...options, capture: true })
    viewport.addEventListener('focusin', event => {
      if (!(event.target instanceof HTMLElement) || !event.target.matches(':focus-visible')) return
      offset = Math.max(
        0,
        event.target.getBoundingClientRect().right
          - track.getBoundingClientRect().left
          - viewport.clientWidth
          + 12,
      )
      paint()
    }, options)

    frame = window.requestAnimationFrame(animate)
    return () => {
      events.abort()
      resize.disconnect()
      window.cancelAnimationFrame(preferenceFrame)
      window.cancelAnimationFrame(frame)
    }
  }, [canAutoMove, roomSlots.length])

  // 페이지를 내리면 갤러리의 두 줄이 서로 반대 방향으로 이동한다.
  useEffect(() => {
    const gallery = artistGallery.current
    const rows = [firstArtistRow.current, secondArtistRow.current]
    if (!gallery) return

    const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
    let frame = 0

    function update() {
      frame = 0
      if (!artists.length || motion.matches || gallery?.contains(document.activeElement)) return
      const bounds = gallery?.getBoundingClientRect()
      if (!bounds) return
      const viewport = document.documentElement.clientHeight
      const progress = Math.max(0, Math.min(1, (viewport - bounds.top) / (viewport + bounds.height)))

      rows.forEach((row, index) => {
        if (!row) return
        const travel = row.scrollWidth - row.clientWidth
        row.scrollLeft = travel * (index === 0 ? progress : 1 - progress)
      })
    }

    function schedule() {
      if (!frame) frame = window.requestAnimationFrame(update)
    }

    window.addEventListener('scroll', schedule, { passive: true })
    window.addEventListener('resize', schedule)
    motion.addEventListener('change', schedule)
    schedule()
    return () => {
      window.removeEventListener('scroll', schedule)
      window.removeEventListener('resize', schedule)
      motion.removeEventListener('change', schedule)
      window.cancelAnimationFrame(frame)
    }
  }, [artists.length])

  // ⭐ 1차 홈 배치를 유지하고 실제 데이터가 없는 영역은 빈 프레임만 렌더링
  return (
    <main className="dohwa-home">
      <div className="dohwa-home__grid">
        <section className="dohwa-home__window dohwa-home__rooms" aria-labelledby="home-rooms-title">
          <h1 id="home-rooms-title"><TitleIcon name="folder" /><span>지금, <em>같이</em> 그릴까요?</span></h1>
          <p>도화의 작업실에서 작가들과 함께 창작하고 영감을 나누세요.</p>

          <div className="dohwa-home__room-viewport" ref={roomViewport}>
            <div className="dohwa-home__room-track" ref={roomTrack}>
              {(canAutoMove ? [false, true] : [false]).map(duplicate => (
                <div className="dohwa-home__room-group" key={String(duplicate)} aria-hidden={duplicate || undefined}>
                  {roomSlots.map((room, index) => (
                    <article className="dohwa-home__room" key={room?.id ?? index}>
                      <MediaFrame imageUrl={room?.imageUrl || findHomeImage(`room-${index + 1}`)} />
                      {room && <div className="dohwa-home__room-body">
                        {room.label && <span className="dohwa-home__tag">{room.label}</span>}
                        <h2>{room.title}</h2>
                        <div className="dohwa-home__room-footer">
                          {room.detail && <small>{room.detail}</small>}
                          <Link className="dohwa-home__button" to={room.href ?? '/rooms'} tabIndex={duplicate ? -1 : undefined}>
                            둘러보기
                          </Link>
                        </div>
                      </div>}
                    </article>
                  ))}
                </div>
              ))}
            </div>
          </div>


          <div className="dohwa-home__controls">
            <button
              className="dohwa-home__button"
              type="button"
              disabled={!canAutoMove}
              onClick={() => {
                roomPaused.current = !paused
                setPaused(!paused)
              }}
            >
              {paused || !canAutoMove ? '자동 이동 재생' : '자동 이동 멈추기'}
            </button>
            <Link className="dohwa-home__button" to="/rooms">작업방 전체 보기 →</Link>
          </div>
        </section>

        <section className="dohwa-home__window dohwa-home__clips" aria-labelledby="home-clips-title">
          <h2 id="home-clips-title"><TitleIcon name="video" /><span>도화 클립</span></h2>
          <p>그리는 과정과 작가의 이야기를 짧은 영상으로 만나보세요.</p>
          <div className="dohwa-home__clip-list">
            {clips.length ? clips.slice(0, 2).map((clip, index) => (
              <Link className="dohwa-home__clip" to={clip.href ?? '/clip'} key={clip.id}>
                <MediaFrame imageUrl={clip.imageUrl || findHomeImage(`clip-${index + 1}`)} />
                <strong>{clip.title}</strong>
                {clip.detail && <small>{clip.detail}</small>}
              </Link>
            )) : [0, 1].map(slot => <MediaFrame key={slot} imageUrl={findHomeImage(`clip-${slot + 1}`)} />)}
          </div>
          <Link className="dohwa-home__button dohwa-home__footer" to="/clip">클립 전체 보기 →</Link>
        </section>

        <section className="dohwa-home__window dohwa-home__virtual" aria-labelledby="home-virtual-title">
          <h2 id="home-virtual-title"><TitleIcon name="heart" /><span>나만의 버추얼 캐릭터로 창작 활동을 더 특별하게</span></h2>
          <MediaFrame imageUrl={findHomeImage('virtual')} />
          <p>내 그림으로 움직이는 캐릭터를 만들어 보세요.</p>
          <Link className="dohwa-home__button dohwa-home__footer" to="/virtual/create">마이 버추얼 제작하기 →</Link>
        </section>

        {/* 기존 갤러리와 같이 위아래 두 줄로 배치한다. */}
        <section className="dohwa-home__window dohwa-home__gallery" ref={artistGallery} aria-labelledby="home-gallery-title">
          <h2 id="home-gallery-title"><TitleIcon name="image" /><span>작가 갤러리</span></h2>
          <p>도화의 작가들이 만든 일러스트를 감상해 보세요.</p>
          {[firstArtistRow, secondArtistRow].map((row, rowIndex) => {
            const works = artists.slice(rowIndex * 3, rowIndex * 3 + 3)

            return (
              <div className="dohwa-home__artist-row" ref={row} key={rowIndex}>
                {works.length ? works.map((work, index) => (
                  <Link className="dohwa-home__artist-tile" to={work.href ?? '/artist'} key={work.id}>
                    <MediaFrame imageUrl={work.imageUrl || findHomeImage(`gallery-${rowIndex * 3 + index + 1}`)} />
                    <div className="dohwa-home__artist-caption">
                      <strong>{work.title}</strong>
                      {work.detail && <small>{work.detail}</small>}
                      <span aria-hidden="true">↗</span>
                    </div>
                  </Link>
                )) : [0, 1, 2].map(slot => (
                  <div className="dohwa-home__artist-tile" key={slot}><MediaFrame imageUrl={findHomeImage(`gallery-${rowIndex * 3 + slot + 1}`)} /></div>
                ))}
              </div>
            )
          })}
          <Link className="dohwa-home__button dohwa-home__footer" to="/artist">작가 둘러보기 →</Link>
        </section>

        <section className="dohwa-home__window dohwa-home__community" aria-labelledby="home-stories-title">
          <h2 id="home-stories-title"><TitleIcon name="message" /><span>창작자들의 이야기</span></h2>
          <p>작은 질문도, 오늘 완성한 그림도 편하게 나눠요.</p>
          <div className="dohwa-home__stories">
            {/* ⭐ 글이 부족하면 남은 자리에 빈 프레임을 표시합니다. */}
            {Array.from({ length: communitySlotCount }, (_, index) => {
              const story = stories[index]
              const fallbackImage = findHomeImage(`community-${index + 1}`)

              if (!story) {
                return (
                  <div className="dohwa-home__story" key={`empty-${index}`} aria-hidden="true">
                    <MediaFrame imageUrl={stories.length === 0 ? fallbackImage : undefined} />
                  </div>
                )
              }

              return (
                <Link
                  className="dohwa-home__story"
                  to={story.href ?? '/community'}
                  key={story.id}
                >
                  <MediaFrame imageUrl={story.imageUrl || fallbackImage} />
                  <div>
                    {story.label && <span className="dohwa-home__tag">{story.label}</span>}
                    <h3>{story.title}</h3>
                    {story.detail && <small>{story.detail}</small>}
                  </div>
                </Link>
              )
            })}
          </div>
          <Link className="dohwa-home__button dohwa-home__footer" to="/community">커뮤니티 전체 보기 →</Link>
        </section>

        <section className="dohwa-home__window dohwa-home__novel" aria-labelledby="home-novel-title">
          <h2 id="home-novel-title"><TitleIcon name="notes" /><span>캐릭터와 이어가는 이야기</span></h2>
          <p>내 캐릭터와 대사, 선택지로 만드는 작은 비주얼노벨.</p>
          <div className="dohwa-home__novel-banner">
            <Link className="dohwa-home__button" to="/story?view=create">이야기 시작하기 →</Link>
          </div>
          {novelError && <p role="status">공개 스토리를 불러오지 못했어요.</p>}
          {novels?.length === 0 && <p>아직 공개된 스토리가 없어요.</p>}
          {novels && novels.length > 0 && (
            <div className="dohwa-home__novel-list">
              {novels.map((work) => (
                <Link className="dohwa-home__novel-card" to={work.href ?? '/story'} key={work.id}>
                  <MediaFrame imageUrl={work.imageUrl} />
                  <div className="dohwa-home__novel-caption">
                    <h3>{work.title}</h3>
                    <small>{work.detail}</small>
                  </div>
                </Link>
              ))}
            </div>
          )}
          <Link className="dohwa-home__button dohwa-home__footer" to="/story">스토리 둘러보기 →</Link>
        </section>
      </div>
    </main>
  )
}

export default HomePage
