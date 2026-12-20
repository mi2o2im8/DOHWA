// @ts-nocheck
// 기존 DOM 편집기의 내부 로직은 유지하며, React 화면과 연결하는 입력은 타입으로 선언합니다.
import sceneDeleteIcon from './icons/trash-2.svg?raw'
import {
  listMyCharacters,
  loadMyCharacter,
  loadMyCharacterSmile,
} from '../virtual/studio/myCharacterService'
import { publicMotion } from '../virtual/gallery/publicMotionFormat'
import { renderRigMotion } from '../virtual/studio/renderPublicMotion'
import type { StageReadingCheckpoint } from './stageReading'
import type { DraftCursor, StoryboardProject } from './stageWorks'

// 제작 화면과 공개 뷰어가 편집기에 전달하는 데이터와 콜백입니다.
type StoryboardOptions = {
  draft: StoryboardProject
  ownerId?: string
  cursor?: DraftCursor
  publishedCount: number
  readOnly?: boolean
  initialNotice?: string
  reading?: StageReadingCheckpoint
  onReadProgress?: (checkpoint: StageReadingCheckpoint) => void
  persist?: (
    project: StoryboardProject,
    cursor: DraftCursor,
    cover: string,
    publish: boolean,
  ) => Promise<void>
}

const MIN_TALKS = 10
const imagePattern = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/
const assetId = () => crypto.randomUUID()

function newLine(actor, text = '') {
  return { actor, text, backdrop: '' }
}

// ⭐ 기존 HTML에서 저장하던 단일 대사와 개별 배경을 새 편집기에 이어받습니다.
function migrateProject(data) {
  data.backgrounds ??= []
  for (const episode of data.episodes) {
    episode.id ??= assetId()
    episode.endings ??= []
    for (const scene of episode.scenes) {
      scene.id ??= assetId()
      if (scene.backgroundImage) {
        let asset = data.backgrounds.find((item) => item.image === scene.backgroundImage)
        if (!asset) {
          asset = { id: assetId(), name: scene.title + ' 배경', image: scene.backgroundImage }
          data.backgrounds.push(asset)
        }
        scene.backdrop = asset.id
        delete scene.backgroundImage
      }
      scene.lines ??= [newLine(scene.actor ?? null, scene.dialogue)]
      scene.flow ??= 'choice'
      scene.continuation ??= { next: null }
      for (const option of scene.options) {
        option.actor ??= scene.actor ?? scene.lines[0].actor ?? null
        // 기존 선택지별 엔딩을 보드 카드로 옮기고 선택지 연결을 유지합니다.
        if (option.ending && !option.endingId) {
          const ending = { id: assetId(), ...option.ending }
          episode.endings.push(ending)
          option.endingId = ending.id
          delete option.ending
        }
      }
      scene.cast = [
        ...new Set(
          [
            ...(scene.cast ?? []),
            ...scene.lines.flatMap((line) => (line.actor === null ? [] : [line.actor])),
            ...scene.options.flatMap((option) => (scene.flow === 'continue' ? [] : [option.actor])),
          ].filter((index) => Number.isInteger(index) && data.actors[index]),
        ),
      ]
      delete scene.actor
      delete scene.dialogue
    }
  }
  return data
}

// ⭐ 기존 초안의 프로토타입 인물만 걷어내고 작성한 대사와 선택지를 보존합니다.
function removeSampleCast(data) {
  const actorIds = new Map()
  data.actors = data.actors.filter((actor, index) => {
    if (!actor.characterId && typeof actor.palette === 'number') return false
    actorIds.set(index, actorIds.size)
    return true
  })

  for (const episode of data.episodes) {
    for (const scene of episode.scenes) {
      scene.cast = scene.cast.flatMap((index) => (actorIds.has(index) ? [actorIds.get(index)] : []))
      for (const entry of [...scene.lines, ...scene.options]) {
        entry.actor = actorIds.get(entry.actor) ?? null
      }
    }
  }

  if (actorIds.has(data.rule.actor)) data.rule.actor = actorIds.get(data.rule.actor)
  else {
    data.rule.actor = 0
    data.rule.mode = 'choice'
  }
}

// ⭐ 작품과 장면의 식별자는 저장 순서가 바뀌어도 유지합니다.
function blankOption(actor) {
  return { label: '', reaction: '', actor, delta: 0, next: null }
}
function blankScene() {
  return {
    id: assetId(),
    title: '새 대사',
    body: '',
    lines: [newLine(null)],
    cast: [],
    flow: 'choice',
    continuation: { next: null },
    options: [blankOption(null), blankOption(null)],
  }
}
export function createStoryboard() {
  return {
    title: '',
    intro: '',
    genre: '미스터리',
    tags: '',
    cover: '',
    backgrounds: [],
    actors: [],
    episodes: [{ id: assetId(), title: '1화', scenes: [blankScene()] }],
    rule: {
      mode: 'choice',
      actor: 0,
      min: 60,
      scene: 0,
      option: 0,
      good: '좋은 엔딩',
      goodText: '',
      base: '기본 엔딩',
      baseText: '',
    },
  }
}

// Shadow DOM 안에 편집기를 열고 화면을 닫을 때 등록한 이벤트를 정리합니다.
export function mountStoryboard(root: ShadowRoot, options: StoryboardOptions): () => void {
  const {
    draft,
    ownerId,
    cursor,
    publishedCount,
    readOnly = false,
    persist,
    initialNotice = '',
    reading,
    onReadProgress,
  } = options
  const project = { draft: migrateProject(structuredClone(draft)) }
  const listeners = new AbortController()
  const listen = (type, handler, capture = false) => {
    root.addEventListener(type, handler, { capture, signal: listeners.signal })
  }
  const work = project.draft
  if (
    !readOnly &&
    work.actors.some((actor) => !actor.characterId && typeof actor.palette === 'number')
  ) {
    removeSampleCast(work)
  }
  work.count = readOnly ? publishedCount : undefined

  // 편집 위치와 화면 상태
  let tab = readOnly ? 'play' : 'edit'
  let episodeIndex = Math.max(
    0,
    work.episodes.findIndex((episode) => episode.id === cursor?.episode_id),
  )
  let sceneIndex = Math.max(
    0,
    work.episodes[episodeIndex].scenes.findIndex((scene) => scene.id === cursor?.scene_id),
  )
  let publicEpisodes = publishedCount
  let lineIndex = 0
  let selectedOption = null
  let selectedEnding = null
  let inspectorView = 'lines'
  let mobileInspector = false
  let modal = null
  let notice = initialNotice
  let saved = Boolean(initialNotice)
  let saving = false
  let graphNotice = ''
  let boardScroll = { left: 0, top: 0 }
  let characterList = { status: 'idle', items: [] }
  let game = null
  let connector = null
  let pointerDrag = null

  const app = document.createElement('div')
  root.append(app)
  const escapeHTML = (value) =>
    String(value ?? '').replace(
      /[&<>"']/g,
      (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char],
    )
  const tags = (data) => [
    ...new Set(
      data.tags
        .split(',')
        .map((tag) => tag.trim())
        .filter(Boolean),
    ),
  ]
  const destination = (index, route) => route.next ?? index + 1
  // ⭐ 선택 없는 카드는 한 개의 진행 연결만 쓰고, 선택 횟수는 더하지 않습니다.
  const continues = (scene) => scene.flow === 'continue'
  const activeRoutes = (scene) => (continues(scene) ? [scene.continuation] : scene.options)
  const routeAt = (scene, index) =>
    continues(scene) ? (index === -1 ? scene.continuation : undefined) : scene.options[index]
  const currentEpisode = () => project.draft.episodes[episodeIndex]
  const currentScene = () => currentEpisode().scenes[sceneIndex]

  // ⭐ 편집 중인 원본과 마지막 회차·장면을 한 요청으로 저장합니다.
  async function save(publish = false) {
    if (saving || readOnly) return
    const cursor = {
      episode_id: currentEpisode().id,
      scene_id: currentScene().id,
      episode_number: episodeIndex + 1,
    }
    const cover = backgroundAsset(work, work.cover).image ?? ''

    saving = true
    saved = false
    notice = publish ? '공개하는 중이에요.' : '저장하는 중이에요.'
    render()
    try {
      await persist(structuredClone(work), cursor, cover, publish)
      if (publish) publicEpisodes = work.episodes.length
      saved = true
      notice = publish ? '작품을 공개했어요.' : '임시저장했어요'
    } catch {
      notice = publish
        ? '공개하지 못했어요. 편집 내용을 유지했어요. 다시 시도해 주세요.'
        : '임시저장하지 못했어요. 편집 내용을 유지했어요. 다시 저장해 주세요.'
    } finally {
      saving = false
      if (!listeners.signal.aborted) render()
    }
  }

  // ⭐ 연결 변경은 어떤 경로도 자기 자신으로 되돌아가지 않도록 검사합니다.
  function canConnect(scenes, source, index, target) {
    if (
      !scenes[source] ||
      !routeAt(scenes[source], index) ||
      !Number.isInteger(target) ||
      target < 0 ||
      target > scenes.length
    )
      return false
    if (target === scenes.length) return true
    if (target === 0 || target === source) return false
    const pending = [target]
    const visited = new Set()
    while (pending.length) {
      const item = pending.pop()
      if (item === source) return false
      if (visited.has(item) || item >= scenes.length) continue
      visited.add(item)
      for (const option of activeRoutes(scenes[item])) pending.push(destination(item, option))
    }
    return true
  }

  // 장면을 진행 순서로 정렬하고 보드에 놓을 열을 계산합니다.
  function graphOrder(scenes) {
    const degrees = scenes.map(() => 0)
    const ranks = scenes.map(() => 0)
    scenes.forEach((scene, from) => {
      for (const option of activeRoutes(scene)) {
        const to = destination(from, option)
        if (to < scenes.length) degrees[to]++
      }
    })
    const order = scenes.flatMap((_, index) => (degrees[index] === 0 ? [index] : []))
    for (let cursor = 0; cursor < order.length; cursor++) {
      const from = order[cursor]
      for (const option of activeRoutes(scenes[from])) {
        const to = destination(from, option)
        if (to >= scenes.length) continue
        ranks[to] = Math.max(ranks[to], ranks[from] + 1)
        degrees[to]--
        if (degrees[to] === 0) order.push(to)
      }
    }
    return { order, ranks }
  }

  // 공개 요건에 사용할 가장 짧은 선택 경로를 계산합니다.
  function shortest(scenes) {
    const { order } = graphOrder(scenes)
    if (order.length !== scenes.length) return 0
    const counts = [...scenes.map(() => 0), 0]
    for (const index of order.reverse()) {
      // 한 카드에 대사가 여러 줄이어도 선택지를 고른 횟수는 1회입니다.
      const scene = scenes[index]
      const choices = continues(scene) ? 0 : 1
      counts[index] =
        choices + Math.min(...activeRoutes(scene).map((route) => counts[destination(index, route)]))
    }
    return counts[0]
  }

  // 선택지 또는 계속 진행 연결을 저장하고 편집 화면을 해당 장면으로 옮깁니다.
  function connect(source, index, target) {
    const episode = currentEpisode()
    const scenes = episode.scenes

    // 엔딩 카드는 보드에서만 별도 번호를 사용합니다. 저장되는 경로는 회차 종료 위치입니다.
    const ending = episode.endings[target - scenes.length - 1]
    const next = ending ? scenes.length : target
    if ((ending && index === -1) || !canConnect(scenes, source, index, next)) {
      graphNotice = '이미 지나온 대사로 되돌아오는 순환 경로는 연결할 수 없어요.'
      return false
    }
    const route = routeAt(scenes[source], index)
    route.next = next
    if (ending) route.endingId = ending.id
    else delete route.endingId
    selectedEnding = null
    if (sceneIndex !== source) lineIndex = 0
    sceneIndex = source
    selectedOption = index === -1 ? null : index
    inspectorView = 'flow'
    const label =
      ending?.title ||
      (next === scenes.length ? '회차 종료' : scenes[next].title || '제목 없는 대사')
    graphNotice = `‘${route.label || (index === -1 ? '계속 진행' : '선택지')}’의 다음을 ‘${label}’로 연결했어요.`
    return true
  }

  function allBackgrounds(data) {
    return data.backgrounds
  }

  // 저장된 배경을 찾고 배경이 없으면 흰색 기본값을 반환합니다.
  function backgroundAsset(data, key) {
    return allBackgrounds(data).find((asset) => asset.id === key) ?? { id: '', name: '배경 없음' }
  }

  // 유효한 이미지에만 배경 스타일을 적용합니다.
  function backdropMarkup(data, key) {
    const asset = backgroundAsset(data, key)
    const style = imagePattern.test(asset.image ?? '')
      ? `style="background-image:url('${asset.image}')"`
      : ''
    return `data-backdrop="${escapeHTML(asset.id)}" ${style}`
  }

  // 현재 줄부터 앞쪽으로 확인해 마지막에 지정한 배경을 찾습니다.
  function lineBackground(scene, index) {
    for (let i = index; i >= 0; i--) {
      if (scene.lines[i].backdrop) return scene.lines[i].backdrop
    }
    return scene.backdrop ?? ''
  }

  // 반응 대사의 배경을 찾고 비어 있으면 장면 배경으로 이어갑니다.
  function optionBackground(scene, option) {
    return option.backdrop || lineBackground(scene, scene.lines.length - 1)
  }

  // 작품 데이터 경로가 연결된 한 줄 입력 항목을 그립니다.
  function field(label, path, value, type = 'text') {
    return `<label class="field"><span>${escapeHTML(label)}</span><input type="${type}" data-path="${path}" value="${escapeHTML(value)}"></label>`
  }

  // 작품 데이터 경로가 연결된 여러 줄 입력 항목을 그립니다.
  function area(label, path, value) {
    return `<label class="field"><span>${escapeHTML(label)}</span><textarea data-path="${path}">${escapeHTML(value)}</textarea></label>`
  }

  // 현재 값과 선택 가능한 항목으로 드롭다운을 그립니다.
  function select(label, path, value, entries) {
    return `<label class="field"><span>${escapeHTML(label)}</span><select data-path="${path}">${entries
      .map(
        ([key, name]) =>
          `<option value="${escapeHTML(key)}"${String(key) === String(value) ? ' selected' : ''}>${escapeHTML(name)}</option>`,
      )
      .join('')}</select></label>`
  }

  // 이 장면에서 선택할 수 있는 화자 목록을 만듭니다.
  function actorOptions(data, cast = data.actors.map((_, index) => index)) {
    return cast.map((actor) => [actor, data.actors[actor].name])
  }

  // ⭐ 각 대사는 작품에 가져온 모든 캐릭터를 화자로 선택할 수 있습니다.
  function speakerField(data, entry, path, label = '말하는 캐릭터') {
    return select(label, path + '.actor', entry.actor ?? 'narrator', [
      ['narrator', '캐릭터 없음 (지문)'],
      ...actorOptions(data),
    ])
  }

  // 저장한 웃음 리깅이 있는 캐릭터에만 웃음 선택지를 표시합니다.
  function expressionField(data, entry, path) {
    const actor = data.actors[entry.actor]
    if (!actor) return ''
    const hasSmile = Boolean(actor.motion?.smile)
    const face = hasSmile && (entry.face === '웃음' || entry.face === '미소') ? '웃음' : '기본'
    return select('표정', path + '.expression', face, [
      ['기본', '기본'],
      ...(hasSmile ? [['웃음', '웃음']] : []),
    ])
  }

  // 현재 배경 미리보기와 이미지 선택 버튼을 함께 그립니다.
  function backgroundButton(data, key, purpose, title = '배경') {
    const asset = backgroundAsset(data, key)
    return `<div class="field"><span>${title}</span><button type="button" class="bg-picker" data-pick="${purpose}">
      <span class="thumb" ${backdropMarkup(data, key)} aria-hidden="true"></span>
      <span class="bg-name">${escapeHTML(asset.name)}</span>
      <span class="pick-verb">이미지 선택</span>
    </button></div>`
  }

  // 선택지에는 다른 장면과 회차 엔딩을 연결할 수 있습니다.
  function targetOptions(scenes, index, optionIndex) {
    return [
      ...scenes.flatMap((scene, candidate) =>
        canConnect(scenes, index, optionIndex, candidate)
          ? [[candidate, `${candidate + 1}. ${scene.title || '제목 없는 대사'}`]]
          : [],
      ),
      [scenes.length, '회차 종료'],
      ...(optionIndex === -1
        ? []
        : currentEpisode().endings.map((ending, index) => [
            scenes.length + index + 1,
            ending.title || '제목 없는 엔딩',
          ])),
    ]
  }

  // ⭐ 대사 카드를 의존 순서에 놓아 갈라지는 선택지와 합류 지점을 함께 보여줍니다.
  function renderBoard(data, episode) {
    const scenes = episode.scenes
    const graph = graphOrder(scenes)
    const ranks =
      graph.order.length === scenes.length ? graph.ranks : scenes.map((_, index) => index)
    const lastRank = Math.max(...ranks) + 1
    const columns = Array.from({ length: lastRank + 1 }, () => [])
    ranks.forEach((rank, index) => columns[rank].push(index))
    // 기본 회차 종료와 작성자가 추가한 엔딩은 같은 열에 개별 카드로 배치합니다.
    columns[lastRank].push(scenes.length)
    episode.endings.forEach((_, index) => columns[lastRank].push(scenes.length + index + 1))
    const blockHeight = 90 + Math.max(2, ...scenes.map((scene) => activeRoutes(scene).length)) * 54
    const rows = Math.max(...columns.map((column) => column.length))
    const positions = []
    columns.forEach((column, rank) =>
      column.forEach((index, row) => {
        positions[index] = {
          x: 31 + rank * 281,
          y: 26 + row * (blockHeight + 30) + (rows - column.length) * 35,
          rank,
        }
      }),
    )
    const width = positions[scenes.length].x + 254
    const height = Math.max(390, 52 + rows * (blockHeight + 30))
    const paths = []
    const cards = []

    for (const [index, scene] of scenes.entries()) {
      const { x, y } = positions[index]
      const selected = index === sceneIndex
      const cast = scene.cast.map((actor) => data.actors[actor].name).join(' · ') || '캐릭터 없음'
      const sceneLabel = scene.title || '제목 없는 대사'
      cards.push(`<div class="node" style="left:${x}px;top:${y}px">
        <button class="node-main" data-scene="${index}" data-target="${index}" aria-current="${selected && selectedOption === null}">
          <span><span class="node-meta">${String(index + 1).padStart(2, '0')} · ${escapeHTML(cast)}</span>
          <strong class="node-title">${escapeHTML(sceneLabel)}</strong></span>
          <span class="thumb" ${backdropMarkup(data, lineBackground(scene, 0))} aria-hidden="true"></span>
        </button>
        ${
          index > 0
            ? `<button class="board-scene-delete"
          data-delete-scene="${index}" aria-label="${escapeHTML(sceneLabel)} 삭제">
          <span aria-hidden="true">${sceneDeleteIcon}</span>
        </button>`
            : ''
        }
        <span class="input-port" aria-hidden="true"></span>
      </div>`)

      for (const [row, option] of activeRoutes(scene).entries()) {
        const linear = continues(scene)
        const optionIndex = linear ? -1 : row
        const top = y + 89 + row * 54
        const isSelected = selected && selectedOption === (linear ? null : optionIndex)
        const endingIndex = episode.endings.findIndex((ending) => ending.id === option.endingId)
        const target =
          endingIndex < 0 ? destination(index, option) : scenes.length + endingIndex + 1
        const next = positions[target]
        // 엔딩이 지정된 선택지는 연결선 아래에도 해당 엔딩 이름을 표시합니다.
        const targetLabel =
          episode.endings[endingIndex]?.title ||
          scenes[target]?.title ||
          (target >= scenes.length ? '회차 종료' : '제목 없는 대사')
        const startX = x + 220
        const startY = top + 23
        if (next) {
          const endX = next.x - 5
          const endY = next.y + 38
          const d =
            next.rank === positions[index].rank + 1
              ? `M${startX},${startY} C${startX + 26},${startY} ${endX - 26},${endY} ${endX},${endY}`
              : `M${startX},${startY} H${startX + 17 + row * 4} V${height - 18 - (row % 4) * 8} H${endX - 12} V${endY} H${endX}`
          paths.push(
            `<path class="board-edge${isSelected ? ' is-selected' : ''}" d="${d}" marker-end="url(#${isSelected ? 'active' : 'regular'}-arrow)"/>`,
          )
        }
        paths.push(
          `<path class="board-edge is-local" d="M${x + 9},${y + 76} H${x - 12} V${startY} H${x}"/>`,
        )
        cards.push(`<div class="node" style="left:${x}px;top:${top}px">
          <button class="choice-card${linear ? ' continue-card' : ''}" data-scene="${index}"${linear ? ' data-flow-card' : ` data-option="${optionIndex}"`} aria-current="${isSelected && !linear}">
            <span class="choice-index" aria-hidden="true">${linear ? '→' : optionIndex + 1}</span><span>
            <strong class="choice-title">${escapeHTML(linear ? '선택 없이 진행' : option.label || '선택지 입력')}</strong>
            <span class="choice-meta" data-route-ending="${escapeHTML(option.endingId ?? '')}">→ ${escapeHTML(targetLabel)}</span></span>
          </button>
          <button class="branch-port" data-source="${index}" data-branch="${optionIndex}" aria-label="${escapeHTML((linear ? '계속 진행' : option.label || '선택지') + '의 연결점')}" title="끌어서 다음 장면으로 연결"></button>
        </div>`)
      }
    }

    // 엔딩 이름과 회차 종료를 카드 안에 함께 표시합니다.
    const endingCards = episode.endings
      .map((ending, index) => {
        const target = scenes.length + index + 1
        const { x, y } = positions[target]
        return `<div class="node node-end node-ending" style="left:${x}px;top:${y}px">
        <button class="node-main"
          data-target="${target}"
          data-edit-ending="${index}"
          aria-current="${selectedEnding === index}">
          <span class="node-meta">회차 종료</span>
          <strong>${escapeHTML(ending.title || '제목 없는 엔딩')}</strong>
        </button>
        <span class="input-port" aria-hidden="true"></span>
      </div>`
      })
      .join('')
    const exit = positions[scenes.length]
    return `<div class="board" style="width:${width}px;height:${height}px">
      <svg class="board-lines" width="${width}" height="${height}" aria-hidden="true">
        <defs>
          <marker id="regular-arrow" markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto"><path d="M0 0 L7 3.5 L0 7 Z" fill="#b6a6c6"/></marker>
          <marker id="active-arrow" markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto"><path d="M0 0 L7 3.5 L0 7 Z" fill="#744ca4"/></marker>
        </defs>${paths.join('')}<path data-drag-line class="drag-line" d=""/>
      </svg>
      ${cards.join('')}
      ${endingCards}
      <div class="node node-end" style="left:${exit.x}px;top:${exit.y}px">
        <button class="node-main" data-target="${scenes.length}" data-action="endNode"><strong>회차 종료</strong></button>
        <span class="input-port" aria-hidden="true"></span>
      </div>
    </div>`
  }

  // ⭐ '대사'에서는 장면 안의 순서를, '진행'에서는 다음 장면을 편집합니다.
  function renderInspector(data, episode) {
    // ⭐ 엔딩 카드를 선택하면 같은 왼쪽 패널에서 제목과 내용을 수정합니다.
    if (selectedEnding !== null && episode.endings[selectedEnding]) {
      const ending = episode.endings[selectedEnding]
      const path = `episodes.${episodeIndex}.endings.${selectedEnding}`
      return `<aside class="inspector" data-mobile-open="${mobileInspector}" aria-label="회차 엔딩 편집">
        <h2 class="studio-panel-heading">회차 엔딩 편집</h2>
        <div class="inspect-body stack">
          ${field('엔딩 제목', path + '.title', ending.title)}
          ${area('엔딩 내용', path + '.body', ending.body)}
          <div class="actions">
            <button class="quiet" data-action="closeEnding">장면 편집으로</button>
            <button class="quiet danger" data-action="removeEnding">엔딩 삭제</button>
          </div>
        </div>
      </aside>`
    }
    const scene = episode.scenes[sceneIndex]
    const option = selectedOption === null ? null : scene.options[selectedOption]
    const path = `episodes.${episodeIndex}.scenes.${sceneIndex}`
    const line = scene.lines[lineIndex]
    const linePath = `${path}.lines.${lineIndex}`
    const view = option ? 'flow' : inspectorView
    let fields
    if (view === 'lines') {
      fields = `
        <section class="inspector-section" aria-label="장면 안의 대사">
          <div class="inspector-section-title"><h3>대사 순서</h3><small>${scene.lines.length}줄</small></div>
          <div class="line-list" role="group" aria-label="대사 줄">
            ${scene.lines
              .map(
                (
                  item,
                  index,
                ) => `<button class="line-row${index === lineIndex ? ' is-active' : ''}" data-line="${index}" aria-pressed="${index === lineIndex}">
              <span class="line-number">${index + 1}</span><span class="line-copy">
              <strong>${escapeHTML(data.actors[item.actor]?.name ?? '지문')}</strong>
              <small data-line-summary="${index}">${escapeHTML(item.text.trim() || '내용 입력')}</small></span></button>`,
              )
              .join('')}
          </div>
          <button class="secondary inspector-add" data-action="addLine">+ 선택한 줄 아래에 추가</button>
        </section>
        <div class="stack editor-fields">
          ${speakerField(data, line, linePath)}
          ${area(line.actor === null ? '지문 (상황이나 행동)' : '대사', linePath + '.text', line.text)}
          ${expressionField(data, line, linePath)}
          <button class="quiet" data-open="cast">마이캐릭터 가져오기</button>
          ${backgroundButton(data, lineBackground(scene, lineIndex), 'line', '이 줄의 배경')}
          <button class="quiet danger" data-action="removeLine"
            ${scene.lines.length <= 1 ? 'disabled' : ''}>
            선택한 줄 삭제
          </button>
        </div>`
    } else {
      fields = `${select('마지막 줄 다음', path + '.flow', scene.flow, [
        ['choice', '선택지 표시'],
        ['continue', '선택 없이 진행'],
      ])}`
      if (continues(scene)) {
        fields += `<div class="follow-target">
          ${select('이어질 장면', path + '.continuation.next', destination(sceneIndex, scene.continuation), targetOptions(episode.scenes, sceneIndex, -1))}
          <p>플레이어가 ‘계속’을 누르면 이 장면으로 이어져요.</p>
        </div>`
      } else {
        fields += `<section class="inspector-section">
          <div class="inspector-section-title"><h3>선택지</h3><button class="secondary inspector-add" data-action="addOption">+ 선택지 추가</button></div>
          <div class="choice-overview">${scene.options
            .map((item, index) => {
              const ending = episode.endings.find((candidate) => candidate.id === item.endingId)
              const target =
                ending?.title ?? episode.scenes[destination(sceneIndex, item)]?.title ?? '회차 종료'
              return `<button class="route-row" data-scene="${sceneIndex}" data-option="${index}" aria-pressed="${selectedOption === index}">
              <span class="line-number">${index + 1}</span><span class="line-copy">
              <strong>${escapeHTML(item.label || '선택지 입력')}</strong><small>${escapeHTML(target)}</small>
              </span><span class="route-arrow" aria-hidden="true">→</span></button>`
            })
            .join('')}</div>
        </section>`
      }
      if (option) {
        const optionPath = `${path}.options.${selectedOption}`
        const endingIndex = episode.endings.findIndex((ending) => ending.id === option.endingId)
        const selectedTarget =
          endingIndex < 0
            ? destination(sceneIndex, option)
            : episode.scenes.length + endingIndex + 1
        fields += `<section class="stack route-editor" aria-label="선택지 상세">
          ${field('플레이어 선택지', optionPath + '.label', option.label)}
          ${select('이어질 장면', optionPath + '.next', selectedTarget, targetOptions(episode.scenes, sceneIndex, selectedOption))}
          ${area('선택 직후 나오는 대사', optionPath + '.reaction', option.reaction)}
          ${speakerField(data, option, optionPath, '반응하는 캐릭터')}
          ${expressionField(data, option, optionPath)}
          <button class="quiet danger" data-action="removeOption"
            ${scene.options.length <= 2 ? 'disabled' : ''}>
            선택지 삭제
          </button>
        </section>`
      }
    }
    return `<aside class="inspector" data-mobile-open="${mobileInspector}" aria-label="선택한 장면 편집">
      <h2 class="studio-panel-heading">장면 편집</h2>
      <div class="inspect-head">
        <div class="actions"><div><p class="inspect-key">장면 ${String(sceneIndex + 1).padStart(2, '0')}</p>
          <h2 class="inspect-title">${escapeHTML(scene.title || '제목 없는 장면')}</h2></div>
          <button class="mobile-edit-control" data-action="hideInspector">닫기</button></div>
        ${sceneIndex === 0 && episode.scenes.length > 1
          ? '<button class="quiet danger" data-action="removeScene">장면 삭제</button>'
          : ''}
        <div class="inspector-tabs" role="group" aria-label="장면 편집 영역">
          <button data-inspector-view="lines" aria-pressed="${view === 'lines'}">대사 <small>${scene.lines.length}줄</small></button>
          <button data-inspector-view="flow" aria-pressed="${view === 'flow'}">진행 <small>${continues(scene) ? '선택 없음' : scene.options.length + '개 선택지'}</small></button>
        </div>
      </div>
      <div class="inspect-body stack">${fields}</div>
    </aside>`
  }

  // ⭐ 툴바 아래에서 두 패널이 차지할 높이를 실제 화면 기준으로 계산합니다.
  function fitEditorPanels() {
    const panels = app.querySelector('.editor-body')
    if (!panels) return
    const top = panels.getBoundingClientRect().top + window.scrollY
    panels.style.setProperty('--editor-panel-top', top + 'px')
  }

  window.addEventListener('resize', fitEditorPanels, { signal: listeners.signal })
  const header = root.host?.closest('main')?.previousElementSibling
  const headerObserver = new ResizeObserver(fitEditorPanels)
  if (!readOnly && header instanceof HTMLElement) headerObserver.observe(header)

  // 편집기와 설정 화면
  function renderEditor() {
    const data = project.draft
    const episode = currentEpisode()
    const count = shortest(data.episodes[0].scenes)
    return `<section>
      <div class="page-head">
        <h1>${escapeHTML(data.title || '제목 없는 작품')}</h1>
        <div class="actions">
          <button data-action="save">임시저장</button>
          <button data-action="preview">미리보기</button>
          <button class="primary" data-action="publish">공개</button>
        </div>
        <div class="save-feedback">
          <p class="notice" role="status">${escapeHTML(notice)}</p>
          ${saved ? '<a href="/story?view=mine" data-my-works>내 작품 보기</a>' : ''}
        </div>
      </div>
      <div class="panel editor">
        <header class="editor-bar">
          <div class="actions">
            ${select(
              '회차',
              'editorEpisode',
              episodeIndex,
              data.episodes.map((item, index) => [index, `${index + 1}화 · ${item.title}`]),
            )}
            ${select(
              '장면 찾기',
              'boardJump',
              sceneIndex,
              episode.scenes.map((scene, index) => [index, `${index + 1}. ${scene.title}`]),
            )}
            <button class="secondary" data-action="addScene">+ 새 장면</button>
            <button class="secondary" data-action="addEnding">+ 엔딩</button>
            <button class="quiet" data-open="endings">기본 엔딩</button>
          </div>
          <div class="actions">
            <button class="quiet" data-open="background">배경 보관함</button>
            <button class="quiet" data-open="cast">등장인물</button>
            <button class="quiet" data-open="settings">작품 설정</button>
          </div>
        </header>
        <div class="editor-body">
          <section class="graph-section" aria-label="대사와 선택지">
            <h2 class="studio-panel-heading">장면 연결</h2>
            <div class="map-scroll" tabindex="0" aria-label="가로 스토리보드">${renderBoard(data, episode)}</div>
            <footer class="map-foot">
              <p class="map-instruction"><span class="port-legend" aria-hidden="true"></span><span data-graph-status class="muted" role="status">${escapeHTML(graphNotice || '연결점을 장면 또는 엔딩 카드로 끌어 놓으세요.')}</span></p>
              <div class="actions">
                <button data-action="previousScene" aria-label="이전 장면"${sceneIndex === 0 ? ' disabled' : ''}>‹</button>
                <button data-action="followingScene" aria-label="다음 장면"${sceneIndex >= episode.scenes.length - 1 ? ' disabled' : ''}>›</button>
                <span class="path-count" data-short="${count < MIN_TALKS}">1화 최단 경로 <strong>${count} / ${MIN_TALKS}회</strong></span>
              <button class="mobile-edit-control" data-action="showInspector">카드 편집</button></div>
            </footer>
          </section>
          ${renderInspector(data, episode)}
        </div>
      </div>
    </section>`
  }

  // 등록된 배경을 고르거나 새 파일을 올리는 화면입니다.
  function renderBackgroundModal(data) {
    const scene = currentScene()
    const selected =
      modal.pick === 'line'
        ? scene.lines[lineIndex].backdrop
        : modal.pick === 'option'
          ? scene.options[selectedOption].backdrop
          : data.cover
    return `<div class="stack">
      <div class="split">
        ${field('배경 이름', 'assetName', modal.name ?? '')}
        <label class="field"><span>이미지 올리기</span><input type="file" data-background-image accept="image/png,image/jpeg,image/webp"></label>
      </div>
      <div class="asset-list">
        ${modal.pick && modal.pick !== 'cover' ? `<button class="asset-tile no-image" data-asset="" aria-pressed="${!selected}"><strong>앞 배경 유지</strong></button>` : ''}
        ${allBackgrounds(data)
          .map(
            (
              asset,
            ) => `<${modal.pick ? 'button' : 'figure'} class="asset-tile"${modal.pick ? ` data-asset="${escapeHTML(asset.id)}" aria-pressed="${selected === asset.id}"` : ''}>
          <span class="thumb" ${backdropMarkup(data, asset.id)} aria-hidden="true"></span><strong>${escapeHTML(asset.name)}</strong>
        </${modal.pick ? 'button' : 'figure'}>`,
          )
          .join('')}
      </div>
    </div>`
  }

  // ⭐ 기존 마이버추얼 목록에서 등록된 캐릭터와 썸네일을 가져옵니다.
  async function loadCharacters() {
    if (readOnly || !ownerId || characterList.status === 'loading') return
    characterList = { status: 'loading', items: [] }
    render()
    try {
      const characters = await listMyCharacters(ownerId)
      const items = (characters ?? [])
        .filter((character) => imagePattern.test(character.thumbnail))
        .map((character, index) => ({
          id: character.id,
          thumbnail: character.thumbnail,
          name: `마이버추얼 ${index + 1}`,
        }))
      characterList = { status: 'ready', items }
    } catch {
      characterList = { status: 'error', items: [] }
    }
    if (!listeners.signal.aborted && modal?.type === 'cast') render()
  }

  // 가져오기와 새로고침은 같은 캐릭터의 렌더링 결과만 갱신합니다.
  let importingActor = false
  async function importActor(id) {
    const character = characterList.items.find((item) => item.id === id)
    if (!character || importingActor) return
    const scene = currentScene()
    const draft = project.draft
    importingActor = true
    notice = '저장한 표정과 움직임을 불러오는 중이에요.'
    render()
    try {
      const [base, smile] = await Promise.all([loadMyCharacter(id), loadMyCharacterSmile(id)])
      const motion = { default: await renderRigMotion(base) }
      if (smile) motion.smile = await renderRigMotion(smile)
      if (listeners.signal.aborted) return

      let index = draft.actors.findIndex((actor) => actor.characterId === id)
      if (index < 0) {
        index = draft.actors.length
        draft.actors.push({
          characterId: id,
          name: character.name,
          thumbnail: character.thumbnail,
          metric: '관계 수치',
        })
      }
      const actor = draft.actors[index]
      actor.thumbnail = character.thumbnail
      actor.motion = motion
      if (!scene.cast.includes(index)) scene.cast.push(index)
      notice = '표정과 움직임을 불러왔어요.'
    } catch {
      notice = '캐릭터의 표정과 움직임을 가져오지 못했어요. 다시 시도해 주세요.'
    } finally {
      importingActor = false
      if (!listeners.signal.aborted && modal?.type === 'cast') render()
    }
  }

  // 현재 장면에서 사용하는 등장인물을 확인하고 변경합니다.
  function renderCastModal(data) {
    const scene = currentScene()
    const needed = new Set([
      ...scene.lines.map((line) => line.actor),
      ...scene.options.map((option) => option.actor),
    ])
    const available = characterList.items
    const gallery =
      characterList.status === 'error'
        ? '<p role="alert">마이버추얼을 불러오지 못했어요.</p><button data-action="retryCharacters">다시 불러오기</button>'
        : characterList.status !== 'ready'
          ? '<p role="status">마이버추얼을 불러오는 중이에요.</p>'
          : !characterList.items.length
            ? '<p>등록한 마이버추얼이 없어요.</p><a href="/virtual/create">마이버추얼 만들기</a>'
            : available.length
              ? `<div class="character-picker">${available
                  .map(
                    (character) =>
                      `<button class="secondary" data-add-virtual="${escapeHTML(character.id)}" ${importingActor ? 'disabled' : ''}>
                <img src="${escapeHTML(character.thumbnail)}" alt="">
                <span>${escapeHTML(character.name)}
                  ${data.actors.some((actor) => actor.characterId === character.id) ? '움직임 갱신' : '추가'}
                </span>
              </button>`,
                  )
                  .join('')}</div>`
              : '<p>등록한 마이버추얼을 모두 작품에 추가했어요.</p>'
    return `<div class="stack">
      <p class="muted">‘${escapeHTML(scene.title)}’의 화면에 등장할 버추얼을 골라요. 체크 순서대로 배치돼요.</p>
      <div class="cast-list">${data.actors
        .map(
          (actor, index) =>
            `<label class="cast-row"><input type="checkbox" data-cast="${index}"${scene.cast.includes(index) ? ' checked' : ''}${needed.has(index) ? ' disabled' : ''}>
        <strong>${escapeHTML(actor.name)}</strong><small>${needed.has(index) ? '대사에 사용 중' : escapeHTML(actor.metric)}</small></label>`,
        )
        .join('')}</div>
      <section class="stack">
        <h3>마이버추얼에서 추가</h3>
        ${gallery}
      </section>
    </div>`
  }

  // 작품 제목, 표지, 장르와 회차 정보를 편집합니다.
  function renderSettings(data, episode) {
    return `<div class="stack">
      <div class="split">${field('작품 제목', 'title', data.title)}${field('회차 제목', `episodes.${episodeIndex}.title`, episode.title)}</div>
      ${backgroundButton(data, data.cover, 'cover', '작품 표지')}
      ${area('작품 소개', 'intro', data.intro)}
      <div class="split">
        ${select(
          '장르 1개',
          'genre',
          data.genre,
          ['미스터리', '판타지', '로맨스', '일상', '모험', '공포'].map((genre) => [genre, genre]),
        )}
        ${field('태그 · 쉼표로 구분, 최대 20개', 'tags', data.tags)}
      </div>
      ${
        data.actors.length
          ? `<details><summary>등장인물 이름과 관계 수치</summary><div class="split">
        ${data.actors
          .map(
            (actor, index) =>
              field('등장인물 이름', `actors.${index}.name`, actor.name) +
              field('관계 수치 이름', `actors.${index}.metric`, actor.metric),
          )
          .join('')}
      </div></details>`
          : ''
      }

      <div><button data-action="addEpisode"${publicEpisodes < data.episodes.length ? ' disabled' : ''}>+ 회차 추가</button></div>
    </div>`
  }

  // ⭐ 현재 장면의 선택지에 제목과 내용을 붙여 서로 다른 최종 엔딩을 만듭니다.
  function renderEndingEditor(data) {
    const rule = data.rule
    const firstScenes = data.episodes[0].scenes
    // ⭐ 기본 엔딩의 판정 장면과 해당 장면의 선택지를 열 때마다 구성합니다.
    const ruleScenes = firstScenes.map((scene, index) => [
      index,
      `${index + 1}. ${scene.title || '제목 없는 장면'}`,
    ])
    const ruleOptions = (firstScenes[rule.scene]?.options ?? []).map((option, index) => [
      index,
      option.label || `선택지 ${index + 1}`,
    ])
    return `<div class="stack">
      <details${modal.details ? ' open' : ''}><summary>기본 엔딩 판정</summary><div class="stack">
        ${select('판정 조건', 'rule.mode', rule.mode, [
          ['choice', '선택 기록만'],
          ...(data.actors.length
            ? [
                ['both', '수치와 선택 둘 다'],
                ['score', '관계 수치만'],
              ]
            : []),
        ])}
        ${
          rule.mode !== 'choice'
            ? `<div class="split">
          ${select('판정 대상', 'rule.actor', rule.actor, actorOptions(data))}
          ${field('필요 수치 (0–100)', 'rule.min', rule.min, 'number')}
        </div>`
            : ''
        }
        ${
          rule.mode !== 'score'
            ? `<div class="split">
          ${select('1화 판정 카드', 'rule.scene', rule.scene, ruleScenes)}
          ${select('필요한 선택', 'rule.option', rule.option, ruleOptions)}
        </div>`
            : ''
        }
        ${field('조건 충족 엔딩 제목', 'rule.good', rule.good)}
        ${area('조건 충족 엔딩 내용', 'rule.goodText', rule.goodText)}
        ${field('기본 엔딩 제목', 'rule.base', rule.base)}
        ${area('기본 엔딩 내용', 'rule.baseText', rule.baseText)}
      </div></details>
    </div>`
  }

  // 편집 중인 도구에 맞는 대화상자를 엽니다.
  function renderModal() {
    if (!modal) return ''
    const draft = project.draft
    const content = {
      background: () => [
        modal.pick ? '배경 이미지 선택' : '배경 보관함',
        renderBackgroundModal(draft),
      ],
      cast: () => ['등장인물 설정', renderCastModal(draft)],
      settings: () => ['작품 설정', renderSettings(draft, currentEpisode())],
      endings: () => ['기본 엔딩', renderEndingEditor(draft)],
    }
    const [title, body] = content[modal.type]()
    return `<dialog aria-labelledby="modal-title"><div class="modal-head">
      <h2 id="modal-title">${title}</h2><button class="quiet" data-action="closeModal">닫기</button>
    </div><div class="modal-body stack"><p class="notice" role="status">${escapeHTML(notice)}</p>${body}</div></dialog>`
  }

  // 미리보기와 공개 회차 재생
  function start(data, episode = 0, preview = false) {
    game = {
      data: structuredClone(data),
      episode,
      startEpisode: episode,
      scene: 0,
      line: 0,
      total: 0,
      turns: 0,
      scores: data.actors.map(() => 40),
      history: [],
      reaction: null,
      preview,
    }
    tab = 'play'
    render()
  }

  // ⭐ 공개 플레이의 읽던 위치만 복원합니다. 기존 분기와 엔딩 계산은 그대로 사용합니다.
  function restoreReading(data, checkpoint) {
    const { episode, startEpisode, scene, line, scores, history, choice, total, turns } = checkpoint
    const active = data.episodes[episode]
    if (
      !active ||
      episode >= publishedCount ||
      startEpisode > episode ||
      scores.length !== data.actors.length
    )
      return null
    if (scene > active.scenes.length) return null

    const sceneData = active.scenes[scene]
    if (sceneData ? line >= sceneData.lines.length : line !== 0) return null
    if (
      choice !== null &&
      (!sceneData?.options[choice] || continues(sceneData) || line !== sceneData.lines.length - 1)
    )
      return null

    const option = choice === null ? null : sceneData.options[choice]
    return {
      data: structuredClone(data),
      episode,
      startEpisode,
      scene,
      line,
      total,
      turns,
      scores: [...scores],
      history: history.map((item) => ({ ...item })),
      reaction: option ? { ...option, target: destination(scene, option) } : null,
      preview: false,
    }
  }

  // 공개작의 현재 회차, 장면, 대사 위치와 선택을 저장합니다.
  function rememberReading() {
    if (!readOnly || !game || !onReadProgress) return
    const { episode, startEpisode, scene, line, total, turns, scores, history, reaction } = game
    onReadProgress({
      episode,
      startEpisode,
      scene,
      line,
      total,
      turns,
      scores,
      history,
      choice: reaction ? (history.at(-1)?.option ?? null) : null,
    })
  }

  // 현재 플레이 위치의 장면을 읽습니다.
  function playingScene() {
    return game?.data.episodes[game.episode].scenes[game.scene]
  }

  // 선택 결과와 반응을 기록하고 독자 화면을 갱신합니다.
  function choose(index) {
    const scene = playingScene()
    const option = scene?.options[index]
    if (!option || continues(scene) || game.reaction || game.line !== scene.lines.length - 1) return
    game.total++
    game.turns++
    if (option.actor !== null && game.data.actors[option.actor]) {
      game.scores[option.actor] = Math.max(
        0,
        Math.min(100, game.scores[option.actor] + option.delta),
      )
    }
    game.history.push({ episode: game.episode, scene: game.scene, option: index })
    game.reaction = { ...option, target: destination(game.scene, option) }
    render({ playFocus: true })
  }

  // ⭐ 완료 위치와 마지막 선택 기록에서 직접 연결한 엔딩을 찾습니다.
  // 기존 공개작이나 엔딩에 연결되지 않은 경로는 기존 판정식을 사용합니다.
  function branchEnding() {
    const episode = game?.data.episodes[game.episode]
    const lastChoice = game?.history.at(-1)
    if (!episode || game.scene !== episode.scenes.length || lastChoice?.episode !== game.episode) {
      return null
    }
    const option = episode.scenes[lastChoice.scene]?.options[lastChoice.option]
    return episode.endings.find((ending) => ending.id === option?.endingId) ?? null
  }

  // 선택지의 엔딩을 우선 사용하고 그 외에는 기존 기본 엔딩을 계산합니다.
  function ending() {
    const direct = branchEnding()
    if (direct) return [direct.title, direct.body]
    const { rule } = game.data
    const score = game.scores[rule.actor] >= rule.min
    const picked = game.history.some(
      (item) => item.episode === 0 && item.scene === rule.scene && item.option === rule.option,
    )
    const good = rule.mode === 'score' ? score : rule.mode === 'choice' ? picked : score && picked
    return good ? [rule.good, rule.goodText] : [rule.base, rule.baseText]
  }

  // ⭐ 한 명은 중앙에, 두 명 이상은 좌우에 배치합니다.
  // 세 명부터는 현재 화자가 직전에 말을 건넨 인물과 함께 화면에 남습니다.
  function stageCast(data, scene, lineIndex, response) {
    const hasImage = (index) => imagePattern.test(data.actors[index]?.thumbnail ?? '')
    const available = scene.cast.filter(hasImage)
    const seats = available.slice(0, 2)
    if (available.length <= 2) return seats
    let previous = seats[0]
    const spoken = scene.lines
      .slice(0, lineIndex + 1)
      .flatMap((line) => (line.actor === null ? [] : [line.actor]))
    if (response?.actor != null) spoken.push(response.actor)
    for (const actor of spoken.filter(hasImage)) {
      if (!seats.includes(actor)) seats[seats[0] === previous ? 1 : 0] = actor
      previous = actor
    }
    return seats
  }

  function actorsOnStage(data, scene, line, response) {
    const active = response ? response.actor : line.actor
    const cast = stageCast(data, scene, game.line, response)
    const portraits = cast
      .map((index, seat) => {
        const actor = data.actors[index]
        const position = cast.length === 1 ? 50 : seat === 0 ? 27 : 73
        // 화자가 아닌 캐릭터는 기본 움직임을 사용합니다.
        const face = active === index ? (response ?? line).face : '기본'
        const smile = face === '웃음' || face === '미소'
        const motion = (smile ? actor.motion?.smile : null) || actor.motion?.default
        const animation = isMotionSheet(motion)
          ? `<canvas data-story-motion="${index}" data-face="${smile ? 'smile' : 'default'}" hidden></canvas>`
          : ''
        return `<div class="actor-slot${active === index ? ' is-speaking' : ''}" style="--seat:${position}%">
          <img src="${escapeHTML(actor.thumbnail)}" alt="">
          ${animation}
        </div>`
      })
      .join('')
    return { portraits, side: cast.length < 2 ? 'center' : cast[0] === active ? 'left' : 'right' }
  }

  // 회차 선택, 대사 진행, 회차 종료 중 현재 상태에 맞는 화면을 그립니다.
  function renderPlay() {
    const data = game?.data ?? work
    const episode = data.episodes[game?.episode ?? 0]
    const scene = playingScene()
    const line = scene?.lines[game.line]
    const reaction = game?.reaction
    let content,
      backdrop,
      portraits = ''
    if (!game) {
      backdrop = data.cover ?? ''
      content = `<div class="cover-content"><div class="tags"><span class="tag">${escapeHTML(data.genre)}</span></div>
        <h1>${escapeHTML(data.title)}</h1><p>${escapeHTML(data.intro)}</p>
        <div class="actions">${data.episodes
          .map(
            (_, index) =>
              `<button class="primary" data-start-episode="${index}">${index + 1}화 시작</button>`,
          )
          .join('')}</div></div>`
    } else if (scene) {
      const speaker = data.actors[reaction ? reaction.actor : line.actor]
      const cast = actorsOnStage(data, scene, line, reaction)
      portraits = cast.portraits
      backdrop = reaction ? optionBackground(scene, reaction) : lineBackground(scene, game.line)
      const lastLine = game.line === scene.lines.length - 1
      const controls = reaction
        ? `<div class="actions"><button data-action="advanceScene">계속</button></div>`
        : !lastLine
          ? `<div class="actions"><button data-action="advanceLine">다음 대사</button></div>`
          : continues(scene)
            ? `<div class="actions"><button data-action="advanceScene">계속</button></div>`
            : `<div class="play-choices">${scene.options
                .map(
                  (option, index) =>
                    `<button data-choice="${index}">${escapeHTML(option.label)}</button>`,
                )
                .join('')}</div>`
      content = `<div class="speech">
        ${!reaction && !game.line && scene.body ? `<p class="narration">${escapeHTML(scene.body)}</p>` : ''}
        ${speaker ? `<div class="speaker" data-side="${cast.side}">${escapeHTML(speaker.name)}</div>` : ''}
        <p>${escapeHTML(reaction?.reaction ?? line.text)}</p>${controls}
      </div>`
    } else {
      backdrop = 'dawn'
      if (game.episode + 1 < (game.preview ? data.episodes.length : data.count)) {
        // 엔딩에 도착하면 해당 회차를 마치고, 공개된 다음 화가 있으면 이어갑니다.
        const direct = branchEnding()
        const title = direct?.title || `${game.episode + 1}화 종료`
        const body = direct?.body ?? ''
        content = `<div class="speech">
          <h2>${escapeHTML(title)}</h2><p>${escapeHTML(body)}</p>
          <div class="actions"><button data-action="nextEpisode">다음 화</button></div></div>`
      } else {
        const [title, body] = ending()
        content = `<div class="speech"><div class="eyebrow" style="color:#e3c9f5">엔딩 도달</div><h2>${escapeHTML(title)}</h2><p>${escapeHTML(body)}</p>
          <div class="actions"><button data-action="replay">다시 시작</button></div></div>`
      }
    }
    const playMeta = game
      ? `<span class="tag">이번 화 선택 ${game.turns}회</span>${data.actors
          .map(
            (actor, index) =>
              `<span class="tag">${escapeHTML(actor.name)} · ${escapeHTML(actor.metric)} ${Number(game.scores[index])}</span>`,
          )
          .join('')}`
      : tags(data)
          .map((tag) => `<span class="tag">${escapeHTML(tag)}</span>`)
          .join('')
    return `<section class="play-page">
      <div class="page-head">
        <div><p class="eyebrow">스테이지 / ${game?.preview ? '미리보기' : '플레이'}</p><h1>${escapeHTML(game ? data.title : '작품 플레이')}</h1></div>
        ${
          readOnly
            ? game
              ? '<button data-action="showEpisodeList">회차 목록</button>'
              : ''
            : '<button data-action="editTab">스토리보드로</button>'
        }
      </div>
      <div class="panel play-shell">
        <div class="stage-view thumb" ${backdropMarkup(data, backdrop)}>
          ${game ? `<span class="scene-label">${game.episode + 1}화 · ${escapeHTML(scene?.title || episode.title)}</span>` : ''}
          ${portraits ? `<div class="cast-stage">${portraits}</div>` : ''}${content}
        </div>
        <div class="play-foot"><div class="tags">${playMeta}</div>${game?.preview ? `<small>미리보기 중</small>` : ''}</div>
      </div>
    </section>`
  }

  // 공개 작품에서는 저장된 렌더링 프레임만 재생하고 리깅 원본을 읽지 않습니다.
  const motionImages = new Map()
  let stopMotion = () => {}
  function isMotionSheet(value) {
    return (
      typeof value === 'string' &&
      value.length <= publicMotion.maxSize &&
      /^data:image\/webp;base64,[A-Za-z0-9+/=]+$/.test(value)
    )
  }

  function playActorMotion() {
    const targets = [...app.querySelectorAll('[data-story-motion]')]
    if (!targets.length) return
    let active = true
    let frame = 0
    const start = performance.now()
    const { columns, rows, fps } = publicMotion
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const players = targets
      .map((target) => {
        const actor = game.data.actors[Number(target.dataset.storyMotion)]
        const motion =
          (target.dataset.face === 'smile' ? actor.motion?.smile : null) || actor.motion?.default
        if (!isMotionSheet(motion)) return null
        let image = motionImages.get(motion)
        if (!image) {
          image = new Image()
          image.src = motion
          motionImages.set(motion, image)
        }
        return { target, image, context: target.getContext('2d'), lastFrame: -1 }
      })
      .filter(Boolean)

    // 프레임 시트를 못 읽으면 기존 대표 이미지가 그대로 남습니다.
    function draw(now) {
      if (!active) return
      const index = reduced ? 0 : Math.floor(((now - start) * fps) / 1000) % (columns * rows)
      let waiting = false
      for (const player of players) {
        const { target, image, context } = player
        if (!image.complete) {
          waiting = true
          continue
        }
        const size = image.naturalWidth / columns
        if (
          !context ||
          !Number.isInteger(size) ||
          !size ||
          image.naturalHeight !== size * rows ||
          player.lastFrame === index
        )
          continue
        if (player.lastFrame === -1) {
          target.width = target.height = size
          target.hidden = false
          target.previousElementSibling.hidden = true
        }
        context.clearRect(0, 0, size, size)
        context.drawImage(
          image,
          (index % columns) * size,
          Math.floor(index / columns) * size,
          size,
          size,
          0,
          0,
          size,
          size,
        )
        player.lastFrame = index
      }
      if (!reduced || waiting) frame = requestAnimationFrame(draw)
    }
    frame = requestAnimationFrame(draw)
    stopMotion = () => {
      active = false
      cancelAnimationFrame(frame)
    }
  }

  // 현재 모드에 맞는 화면을 그린 뒤 스크롤과 초점, 읽기 위치를 복원합니다.
  function render({ reveal = false, playFocus = false } = {}) {
    const previousBoard = app.querySelector('.map-scroll')
    if (previousBoard)
      boardScroll = { left: previousBoard.scrollLeft, top: previousBoard.scrollTop }
    const content = tab === 'edit' ? renderEditor() : renderPlay()
    stopMotion()
    app.innerHTML = content + renderModal()
    if (tab === 'play') playActorMotion()
    fitEditorPanels()
    for (const button of root.querySelectorAll('button')) {
      if (saving) button.disabled = true
    }
    for (const input of app.querySelectorAll('input, textarea, select')) {
      if (saving) input.disabled = true
    }
    const board = app.querySelector('.map-scroll')
    if (board) {
      board.scrollLeft = boardScroll.left
      board.scrollTop = boardScroll.top
      if (reveal) {
        const active =
          selectedEnding === null
            ? board.querySelector('[aria-current="true"]')
            : board.querySelector(`[data-edit-ending="${selectedEnding}"]`)
        if (active) {
          const card = active.getBoundingClientRect()
          const view = board.getBoundingClientRect()
          if (card.right > view.right || card.left < view.left)
            board.scrollLeft += card.left - view.left - 24
          if (card.bottom > view.bottom || card.top < view.top)
            board.scrollTop += card.top - view.top - 24
        }
      }
      if (connector) updateConnector()
    }
    app.querySelector('dialog')?.showModal()
    if (playFocus) app.querySelector('.speech button')?.focus({ preventScroll: true })
    rememberReading()
  }

  // 보드 포인터와 장면 연결
  let ignoredPort = null

  // 선택한 연결점에서 이동할 수 있는 장면과 엔딩을 표시합니다.
  function markConnector(source, index) {
    const scenes = currentEpisode().scenes
    const valid = new Set(
      scenes.flatMap((_, target) => (canConnect(scenes, source, index, target) ? [target] : [])),
    )
    valid.add(scenes.length)
    if (index !== -1) {
      currentEpisode().endings.forEach((_, endingIndex) => {
        valid.add(scenes.length + endingIndex + 1)
      })
    }
    connector = { source, index, valid }
    updateConnector()
  }

  // 연결할 수 있는 카드의 상태와 보드 안내문을 갱신합니다.
  function updateConnector() {
    const board = app.querySelector('.board')
    if (!board) return
    board.classList.toggle('is-connecting', Boolean(connector))
    board.classList.toggle('is-dragging', Boolean(pointerDrag?.moved))
    for (const target of board.querySelectorAll('[data-target]')) {
      if (connector)
        target.dataset.valid = String(connector.valid.has(Number(target.dataset.target)))
      else delete target.dataset.valid
      delete target.dataset.hover
    }
    for (const port of board.querySelectorAll('[data-source]')) {
      port.setAttribute(
        'aria-pressed',
        String(
          Number(port.dataset.source) === connector?.source &&
            Number(port.dataset.branch) === connector?.index,
        ),
      )
    }
    if (!pointerDrag?.moved) board.querySelector('[data-drag-line]').setAttribute('d', '')
    const status = app.querySelector('[data-graph-status]')
    status.textContent = connector
      ? '이어질 장면 또는 엔딩 카드를 선택하세요. Esc로 취소할 수 있어요.'
      : graphNotice || '연결점을 장면 또는 엔딩 카드로 끌어 놓으세요.'
  }

  // 연결을 저장하고 보드를 갱신하거나 연결 실패 안내를 표시합니다.
  function changeConnection(target) {
    const { source, index } = connector
    const changed = connect(source, index, target)
    if (changed) connector = null
    if (changed) render()
    else {
      const status = app.querySelector('[data-graph-status]')
      status.textContent = graphNotice
    }
  }

  // 포인터 아래에서 연결 가능한 카드 요소를 찾습니다.
  function targetAt(x, y) {
    return root.elementFromPoint(x, y)?.closest('.board [data-target]')
  }

  // 드래그 중 보드를 스크롤하고 현재 연결선을 갱신합니다.
  function dragFrame() {
    if (!pointerDrag?.moved) return
    const viewport = app.querySelector('.map-scroll')
    const view = viewport.getBoundingClientRect()
    const { x, y, port } = pointerDrag
    const margin = 30
    if (y >= view.top && y <= view.bottom) {
      if (x > view.right - margin && x <= view.right + 15) viewport.scrollLeft += 11
      if (x < view.left + margin && x >= view.left - 15) viewport.scrollLeft -= 11
    }
    if (x >= view.left && x <= view.right) {
      if (y > view.bottom - margin && y <= view.bottom + 15) viewport.scrollTop += 8
      if (y < view.top + margin && y >= view.top - 15) viewport.scrollTop -= 8
    }
    const board = viewport.querySelector('.board')
    const area = board.getBoundingClientRect()
    const start = port.getBoundingClientRect()
    const ax = start.left + start.width / 2 - area.left
    const ay = start.top + start.height / 2 - area.top
    const bx = Math.max(0, Math.min(area.width, x - area.left))
    const by = Math.max(0, Math.min(area.height, y - area.top))
    const bend = Math.max(22, Math.abs(bx - ax) * 0.4)
    const direction = bx >= ax ? 1 : -1
    board
      .querySelector('[data-drag-line]')
      .setAttribute(
        'd',
        `M${ax},${ay} C${ax + bend * direction},${ay} ${bx - bend * direction},${by} ${bx},${by}`,
      )
    const hit = targetAt(x, y)
    if (pointerDrag.hover !== hit) {
      if (pointerDrag.hover) delete pointerDrag.hover.dataset.hover
      if (hit && connector.valid.has(Number(hit.dataset.target))) hit.dataset.hover = 'true'
      pointerDrag.hover = hit
    }
    pointerDrag.frame = requestAnimationFrame(dragFrame)
  }

  listen('pointerdown', (event) => {
    const port = event.target.closest('[data-source][data-branch]')
    if (!port || event.button !== 0 || pointerDrag) return
    event.preventDefault()
    pointerDrag = {
      id: event.pointerId,
      port,
      startX: event.clientX,
      startY: event.clientY,
      x: event.clientX,
      y: event.clientY,
      moved: false,
      frame: 0,
      hover: null,
    }
    port.setPointerCapture(event.pointerId)
  })

  listen('pointermove', (event) => {
    if (pointerDrag?.id !== event.pointerId) return
    pointerDrag.x = event.clientX
    pointerDrag.y = event.clientY
    if (
      pointerDrag.moved ||
      Math.hypot(pointerDrag.x - pointerDrag.startX, pointerDrag.y - pointerDrag.startY) < 5
    )
      return
    pointerDrag.moved = true
    markConnector(Number(pointerDrag.port.dataset.source), Number(pointerDrag.port.dataset.branch))
    dragFrame()
  })

  // 연결점 클릭으로 연결 모드를 시작하거나 취소합니다.
  function pressPort(port) {
    const source = Number(port.dataset.source)
    const index = Number(port.dataset.branch)
    if (connector?.source === source && connector.index === index) {
      connector = null
      updateConnector()
    } else markConnector(source, index)
  }

  // 드래그를 마칠 때 도착 카드에 연결하고 포인터 상태를 정리합니다.
  function finishPointer(event, cancelled = false) {
    if (pointerDrag?.id !== event.pointerId) return
    const { port, frame, moved, id } = pointerDrag
    cancelAnimationFrame(frame)
    if (port.hasPointerCapture(id)) port.releasePointerCapture(id)
    pointerDrag = null
    ignoredPort = port
    if (!cancelled && !moved) {
      pressPort(port)
      return
    }
    const hit = cancelled ? null : targetAt(event.clientX, event.clientY)
    if (hit && connector.valid.has(Number(hit.dataset.target))) {
      changeConnection(Number(hit.dataset.target))
      return
    }
    if (hit) graphNotice = '순환 경로를 만들 수 있어 이 대사에는 연결할 수 없어요.'
    connector = null
    updateConnector()
  }

  listen('pointerup', (event) => finishPointer(event))
  listen('pointercancel', (event) => finishPointer(event, true))
  listen('keydown', (event) => {
    if (event.key !== 'Escape' || !connector || modal) return
    if (pointerDrag) finishPointer({ pointerId: pointerDrag.id }, true)
    connector = null
    updateConnector()
  })
  listen(
    'cancel',
    (event) => {
      if (!event.target.matches('dialog')) return
      event.preventDefault()
      closeModal()
    },
    true,
  )

  // 입력 이벤트와 파일 등록
  // 점으로 구분된 데이터 경로를 실제 작품 객체와 속성으로 나눕니다.
  function valueTarget(path) {
    const parts = path.split('.')
    const key = parts.pop()
    const target = parts.reduce((object, part) => object[part], project.draft)
    return { target, key }
  }
  // 변경한 입력값을 작품에서 해당하는 속성에 저장합니다.
  function setValue(path, value) {
    const { target, key } = valueTarget(path)
    target[key] = value
  }

  // 대화상자를 닫고 이전 대화상자나 편집 화면으로 돌아갑니다.
  function closeModal() {
    const returnTo = modal?.returnTo
    modal = returnTo ? { type: returnTo } : null
    notice = ''
    render()
  }

  // 입력한 값을 작품 데이터에 반영하고 보드 이름을 즉시 갱신합니다.
  listen('input', (event) => {
    const input = event.target
    const path = input.dataset.path
    if (!path || input.matches('select')) return
    if (path === 'assetName') {
      if (modal) modal.name = input.value
      return
    }
    setValue(path, input.type === 'number' ? Number(input.value) : input.value)
    if (path.endsWith('.title') || path.endsWith('.label')) {
      if (!modal) {
        const active = app.querySelector('.node [aria-current="true"] strong')
        if (active && selectedEnding === null) active.textContent = input.value
        if (selectedEnding !== null && path.endsWith(`.endings.${selectedEnding}.title`)) {
          for (const title of app.querySelectorAll(
            '[data-edit-ending][aria-current="true"] strong',
          )) {
            title.textContent = input.value || '제목 없는 엔딩'
          }
          const ending = currentEpisode().endings[selectedEnding]
          for (const label of app.querySelectorAll('[data-route-ending]')) {
            if (label.dataset.routeEnding === ending.id) label.textContent = '→ ' + ending.title
          }
        }
        if (path.endsWith('.scenes.' + sceneIndex + '.title')) {
          const title = app.querySelector('.inspect-title')
          if (title) title.textContent = input.value || '제목 없는 장면'
        }
      }
    }
    if (path.endsWith('.text')) {
      const summary = app.querySelector('[data-line-summary="' + lineIndex + '"]')
      if (summary) summary.textContent = input.value.trim() || '내용 입력'
    }
  })

  // 회차 이동과 장면 연결을 포함한 선택 입력의 변경을 적용합니다.
  function changeSelect(input) {
    const path = input.dataset.path
    const value = input.value
    if (path === 'editorEpisode' || path === 'boardJump') {
      if (path === 'editorEpisode') {
        episodeIndex = Number(value)
        sceneIndex = 0
      } else sceneIndex = Number(value)
      lineIndex = 0
      selectedOption = null
      inspectorView = 'lines'
      connector = null
      graphNotice = ''
      render({ reveal: true })
      return
    } else if (path.endsWith('.flow')) {
      const episode = currentEpisode()
      const scene = currentScene()
      const previous = scene.flow
      scene.flow = value
      if (graphOrder(episode.scenes).order.length !== episode.scenes.length) {
        scene.flow = previous
        notice = '진행 방식을 바꾸면 순환 경로가 생겨요. 연결을 먼저 조정해 주세요.'
      }
      selectedOption = null
      connector = null
    } else if (path.endsWith('.next')) {
      connect(sceneIndex, path.endsWith('.continuation.next') ? -1 : selectedOption, Number(value))
    } else if (path.endsWith('.expression')) {
      const entryPath = path.slice(0, -'.expression'.length)
      setValue(entryPath + '.face', value)
      setValue(entryPath + '.faceMode', 'manual')
    } else if (path.endsWith('.actor') && !path.startsWith('rule.')) {
      // 화자를 바꾸면 해당 장면의 등장 목록에 추가하고 새 화자의 기본 표정을 사용합니다.
      const actor = value === 'narrator' ? null : Number(value)
      setValue(path, actor)
      setValue(path.replace(/\.actor$/, '.face'), '기본')
      const scene = currentScene()
      if (actor !== null && !scene.cast.includes(actor)) scene.cast.push(actor)
    } else {
      setValue(path, /^\d+$/.test(value) ? Number(value) : value)
      if (path === 'rule.scene') project.draft.rule.option = 0
      if (path.startsWith('rule.')) modal.details = true
    }
    render()
  }

  // ⭐ 큰 배경은 가로세로 비율을 유지하며 저장 용량을 줄입니다.
  async function compressBackground(file) {
    const image = await createImageBitmap(file)
    try {
      const canvas = document.createElement('canvas')
      const context = canvas.getContext('2d')
      if (!context) throw new Error('Cannot open canvas')

      for (const maxEdge of [2560, 1920, 1440, 1080, 768, 512]) {
        const scale = Math.min(1, maxEdge / Math.max(image.width, image.height))
        canvas.width = Math.max(1, Math.round(image.width * scale))
        canvas.height = Math.max(1, Math.round(image.height * scale))
        context.drawImage(image, 0, 0, canvas.width, canvas.height)

        const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/webp', 0.85))
        if (blob?.type === 'image/webp' && blob.size <= 1000000) return blob
      }
      throw new Error('Cannot compress background')
    } finally {
      image.close()
    }
  }

  async function uploadBackground(input) {
    const file = input.files[0]
    if (!file) return
    const name = modal.name?.trim() || file.name.replace(/\.[^.]+$/, '')
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 10000000) {
      notice = 'PNG, JPG, WebP 배경은 10MB 이하로 올려 주세요.'
      render()
      return
    }
    const activeModal = modal
    let image = file
    try {
      if (file.size > 1000000) image = await compressBackground(file)
    } catch {
      if (listeners.signal.aborted) return
      notice = '배경 이미지를 압축하지 못했어요.'
      render()
      return
    }
    if (listeners.signal.aborted) return

    const reader = new FileReader()
    reader.onload = () => {
      if (listeners.signal.aborted) return
      if (!imagePattern.test(reader.result)) {
        notice = '지원되는 이미지 파일을 확인해 주세요.'
      } else {
        project.draft.backgrounds.push({ id: assetId(), name, image: reader.result })
        if (modal === activeModal) modal.name = ''
        notice = '배경을 보관함에 등록했어요.'
      }
      render()
    }
    reader.onerror = () => {
      if (listeners.signal.aborted) return
      notice = '배경 이미지를 읽지 못했어요.'
      render()
    }
    reader.readAsDataURL(image)
  }

  listen('change', (event) => {
    const input = event.target
    if (input.matches('select[data-path]')) changeSelect(input)
    if (input.hasAttribute('data-background-image')) uploadBackground(input)
    if (input.hasAttribute('data-cast')) {
      const scene = currentScene()
      const index = Number(input.dataset.cast)
      if (input.checked && !scene.cast.includes(index)) scene.cast.push(index)
      else if (!input.checked) scene.cast = scene.cast.filter((actor) => actor !== index)
      render()
    }
  })

  // 공개 유효성 검사와 장면 편집
  // 공개 요건을 확인한 뒤 현재 프로젝트를 저장하고 공개합니다.
  function publish() {
    const draft = project.draft
    const count = shortest(draft.episodes[0].scenes)
    if (count < MIN_TALKS) {
      notice = `1화의 가장 짧은 경로에 대화 선택 ${MIN_TALKS - count}회가 더 필요해요.`
      return
    }
    if (tags(draft).length > 20) {
      notice = '태그는 최대 20개까지 사용할 수 있어요.'
      return
    }
    // ⭐ 공개를 막는 첫 입력의 회차, 장면, 줄 또는 선택지 번호를 알려 줍니다.
    if (!draft.title.trim()) {
      notice = '작품 설정에서 작품 제목을 입력해 주세요.'
      return
    }
    for (const [episodeIndex, episode] of draft.episodes.entries()) {
      const episodeLocation = `${episodeIndex + 1}화`
      if (!episode.title.trim()) {
        notice = `작품 설정에서 ${episodeLocation} 제목을 입력해 주세요.`
        return
      }

      for (const [sceneIndex, scene] of episode.scenes.entries()) {
        const location = `${episodeLocation} → 장면 ${sceneIndex + 1}`
        if (!scene.title.trim()) {
          notice = `${location}의 제목이 비어 있어요.`
          return
        }

        const emptyLine = scene.lines.findIndex((line) => !line.text.trim())
        if (emptyLine !== -1) {
          notice = `${location} → 대사 탭의 ${emptyLine + 1}번째 줄을 입력해 주세요.`
          return
        }

        if (continues(scene)) continue

        const incompleteOption = scene.options.findIndex(
          (option) => !option.label.trim() || !option.reaction.trim(),
        )
        if (incompleteOption !== -1) {
          const option = scene.options[incompleteOption]
          const field = option.label.trim() ? '선택 직후 나오는 대사' : '플레이어 선택지'
          notice = `${location} → 진행 탭 → 선택지 ${incompleteOption + 1}의 ‘${field}’를 입력해 주세요.`
          return
        }
      }
    }
    if (
      draft.actors.some((actor) => !actor.name.trim() || !actor.metric.trim()) ||
      !draft.rule.good.trim() ||
      !draft.rule.base.trim() ||
      draft.rule.min < 0 ||
      draft.rule.min > 100
    ) {
      notice = '등장인물 수치 이름, 엔딩 제목, 수치 범위를 확인해 주세요.'
      return
    }
    const missingEndingTitle = draft.episodes.some((episode) =>
      episode.endings.some((ending) => !ending.title.trim()),
    )
    if (missingEndingTitle) {
      notice = '연결된 최종 엔딩의 제목을 입력해 주세요.'
      return
    }
    if (draft.rule.mode !== 'score' && continues(draft.episodes[0].scenes[draft.rule.scene])) {
      notice = '최종 엔딩의 기본 판정에서 사용할 선택지 카드를 다시 골라 주세요.'
      return
    }
    void save(true)
  }

  // 보드와 편집 패널에서 공유하는 장면 선택을 갱신합니다.
  function selectScene(index, option = null) {
    selectedEnding = null
    sceneIndex = index
    lineIndex = 0
    selectedOption = option
    inspectorView = option === null ? 'lines' : 'flow'
    graphNotice = ''
  }

  // 장면을 삭제한 뒤 남은 선택지의 연결 인덱스를 다시 맞춥니다.
  function removeScene(removed = sceneIndex) {
    const scenes = currentEpisode().scenes
    if (scenes.length <= 1) return
    const oldLength = scenes.length
    scenes.forEach((scene, index) => {
      if (index === removed) return
      for (const option of [...scene.options, scene.continuation]) {
        const to = destination(index, option)
        if (to === removed || to === oldLength) option.next = oldLength - 1
        else if (option.next !== null && to > removed) option.next = to - 1
      }
    })
    scenes.splice(removed, 1)
    const rule = project.draft.rule
    if (episodeIndex === 0) {
      if (rule.scene === removed) {
        rule.scene = Math.min(removed, scenes.length - 1)
        rule.option = 0
      } else if (rule.scene > removed) rule.scene--
    }
    selectScene(Math.min(removed, scenes.length - 1))
  }

  // 선택지를 지운 뒤 기존 기본 엔딩 판정이 가리키는 번호를 조정합니다.
  function removeOption() {
    const scene = currentScene()
    if (selectedOption === null || scene.options.length <= 2) return
    scene.options.splice(selectedOption, 1)
    const rule = project.draft.rule
    const affectsDefaultEnding =
      episodeIndex === 0 && rule.scene === sceneIndex && rule.option >= selectedOption

    if (affectsDefaultEnding) {
      rule.option = Math.max(0, rule.option - 1)
    }
    selectedOption = null
  }

  // 현재 배경 선택 창의 대상에 이미지를 적용한 뒤 닫습니다.
  function chooseBackground(value) {
    const scene = currentScene()
    if (modal.pick === 'line') scene.lines[lineIndex].backdrop = value
    if (modal.pick === 'cover') project.draft.cover = value
    closeModal()
  }

  // 버튼의 데이터 속성을 읽어 재생, 편집, 보드 동작을 분기합니다.
  listen('click', (event) => {
    const button = event.target.closest('button')
    if (!button || button.disabled) return
    const { dataset } = button
    if (readOnly) {
      if (dataset.startEpisode !== undefined) start(work, Number(dataset.startEpisode))
      else if (dataset.action === 'showEpisodeList') {
        game = null
        render()
      }
      if (
        !['advanceLine', 'advanceScene', 'nextEpisode', 'replay'].includes(dataset.action) &&
        dataset.choice === undefined
      )
        return
    }
    // ⭐ 카드 삭제 버튼은 편집 중인 장면과 별개로 해당 카드를 지정합니다.
    if (dataset.deleteScene !== undefined) {
      const index = Number(dataset.deleteScene)
      if (Number.isInteger(index) && index > 0 && index < currentEpisode().scenes.length) {
        removeScene(index)
        render({ reveal: true })
      }
      return
    }
    if (dataset.inspectorView) {
      inspectorView = dataset.inspectorView
      if (inspectorView === 'lines') selectedOption = null
      render()
      app
        .querySelector('[data-inspector-view="' + inspectorView + '"]')
        ?.focus({ preventScroll: true })
      return
    }
    const draft = project.draft
    const episode = currentEpisode()
    const scene = currentScene()
    if (dataset.choice !== undefined) {
      choose(Number(dataset.choice))
      return
    }
    if (dataset.source !== undefined) {
      if (event.detail === 0 || ignoredPort !== button) pressPort(button)
      ignoredPort = null
      return
    }
    if (connector && dataset.target !== undefined) {
      changeConnection(Number(dataset.target))
      return
    }
    if (dataset.scene !== undefined) {
      connector = null
      selectScene(
        Number(dataset.scene),
        dataset.option === undefined ? null : Number(dataset.option),
      )
      if (button.hasAttribute('data-flow-card')) inspectorView = 'flow'
      mobileInspector = true
      render()
      return
    }
    if (dataset.line !== undefined) {
      lineIndex = Number(dataset.line)
      render()
      return
    }
    if (dataset.open || dataset.pick) {
      connector = null
      const returnTo = modal?.type
      modal = dataset.pick
        ? { type: 'background', pick: dataset.pick, returnTo }
        : { type: dataset.open }
      notice = ''
      if (modal.type === 'cast' && characterList.status === 'idle') void loadCharacters()
      else render()
      return
    }
    // 연결 모드에서는 위에서 연결을 처리하고, 일반 클릭은 엔딩 편집을 엽니다.
    if (dataset.editEnding !== undefined) {
      selectedEnding = Number(dataset.editEnding)
      mobileInspector = true
      render({ reveal: true })
      return
    }
    if (dataset.asset !== undefined) {
      chooseBackground(dataset.asset)
      return
    }
    // 마이캐릭터를 추가하거나 수정한 표정을 다시 가져옵니다.
    if (dataset.addVirtual !== undefined) {
      void importActor(dataset.addVirtual)
      return
    }

    switch (dataset.action) {
      case 'editTab':
        // 미리보기를 닫고 편집 중인 장면으로 돌아갑니다.
        tab = 'edit'
        mobileInspector = false
        modal = null
        notice = ''
        connector = null
        render()
        return
      case 'replay':
        start(game.data, game.startEpisode, game.preview)
        return
      case 'preview':
        connector = null
        start(draft, episodeIndex, true)
        return
      case 'advanceLine':
        game.line++
        render({ playFocus: true })
        return
      case 'advanceScene': {
        const card = playingScene()
        if (!game.reaction && (!card || !continues(card) || game.line !== card.lines.length - 1))
          return
        game.scene = game.reaction?.target ?? destination(game.scene, card.continuation)
        game.reaction = null
        game.line = 0
        render({ playFocus: true })
        return
      }
      case 'nextEpisode':
        game.episode++
        game.scene = 0
        game.line = 0
        game.turns = 0
        render({ playFocus: true })
        return
      case 'showInspector':
      case 'hideInspector':
        mobileInspector = dataset.action === 'showInspector'
        render()
        return
      case 'closeModal':
        closeModal()
        return
      case 'save':
        void save()
        return
      case 'publish':
        publish()
        if (saving) return
        break
      case 'retryCharacters':
        void loadCharacters()
        return
      case 'addLine': {
        // ⭐ 선택한 줄 바로 아래에 같은 화자로 추가하고 입력창을 엽니다.
        const actor = scene.lines[lineIndex].actor
        lineIndex += 1
        scene.lines.splice(lineIndex, 0, newLine(actor))
        render()
        app.querySelector('.editor-fields textarea')?.focus()
        return
      }
      case 'removeLine':
        if (scene.lines.length > 1) {
          scene.lines.splice(lineIndex, 1)
          lineIndex = Math.min(lineIndex, scene.lines.length - 1)
        }
        break
      case 'addOption':
        const actor =
          scene.lines.findLast((line) => line.actor !== null)?.actor ?? scene.cast[0] ?? null
        if (actor !== null && !scene.cast.includes(actor)) scene.cast.push(actor)
        scene.options.push(blankOption(actor))
        selectedOption = scene.options.length - 1
        render({ reveal: true })
        return
      case 'removeOption':
        removeOption()
        break
      // ⭐ 새 엔딩을 회차에 추가하고 곧바로 편집 패널을 엽니다.
      case 'addEnding': {
        const index = episode.endings.length
        episode.endings.push({ id: assetId(), title: `엔딩 ${index + 1}`, body: '' })
        selectedEnding = index
        mobileInspector = true
        connector = null
        render({ reveal: true })
        return
      }
      case 'removeEnding': {
        if (selectedEnding === null) return
        const [deleted] = episode.endings.splice(selectedEnding, 1)

        // 삭제된 카드로 가던 선택지는 일반 회차 종료에 남겨 경로를 보존합니다.
        for (const card of episode.scenes) {
          for (const option of card.options) {
            if (option.endingId === deleted.id) delete option.endingId
          }
        }
        selectedEnding = null
        break
      }
      case 'closeEnding':
        selectedEnding = null
        break
      case 'addScene':
        for (const item of episode.scenes) {
          for (const option of [...item.options, item.continuation])
            if (option.next === episode.scenes.length) option.next++
        }
        episode.scenes.push(blankScene())
        selectScene(episode.scenes.length - 1)
        mobileInspector = true
        render({ reveal: true })
        return
      // ⭐ 장면 번호나 연결 구조를 바꾸지 않고 선택한 장면으로 이동합니다.
      case 'previousScene':
      case 'followingScene': {
        const target = sceneIndex + (dataset.action === 'previousScene' ? -1 : 1)
        if (target >= 0 && target < episode.scenes.length) {
          selectScene(target)
          app
            .querySelector(`[data-action="${dataset.action}"]:not(:disabled)`)
            ?.focus({ preventScroll: true })
        }
        return
      }
      case 'removeScene':
        removeScene()
        break
      case 'addEpisode':
        if (publicEpisodes < draft.episodes.length) return
        draft.episodes.push({
          id: assetId(),
          title: '새 회차',
          endings: [],
          scenes: [blankScene()],
        })
        episodeIndex = draft.episodes.length - 1
        modal = null
        selectScene(0)
        render({ reveal: true })
        return
      case 'endNode':
        graphNotice = '선택지 연결점을 이 카드에 놓으면 회차가 끝나요.'
        break
      default:
        return
    }
    connector = null
    render()
  })

  if (readOnly && reading) game = restoreReading(work, reading)
  render({ reveal: true })
  return () => {
    listeners.abort()
    stopMotion()
    motionImages.clear()
    headerObserver.disconnect()
    if (pointerDrag) cancelAnimationFrame(pointerDrag.frame)
    app.remove()
  }
}
