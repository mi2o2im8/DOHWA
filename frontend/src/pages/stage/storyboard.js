import { listMyCharacters } from '../virtual/studio/myCharacterService'

const MIN_TALKS = 10
const imagePattern = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/
const assetId = () => crypto.randomUUID()

function newLine(actor, text = '') {
  return {actor, text, backdrop: ''}
}

// ⭐ 기존 HTML에서 저장하던 단일 대사와 개별 배경을 새 편집기에 이어받습니다.
function migrateProject(data) {
  data.backgrounds ??= []
  for (const episode of data.episodes) {
    episode.id ??= assetId()
    for (const scene of episode.scenes) {
      scene.id ??= assetId()
      if (scene.backgroundImage) {
        let asset = data.backgrounds.find(item => item.image === scene.backgroundImage)
        if (!asset) {
          asset = {id: assetId(), name: scene.title + ' 배경', image: scene.backgroundImage}
          data.backgrounds.push(asset)
        }
        scene.backdrop = asset.id
        delete scene.backgroundImage
      }
      scene.lines ??= [newLine(scene.actor ?? null, scene.dialogue)]
      scene.flow ??= 'choice'
      scene.continuation ??= {next:null}
      for (const option of scene.options) {
        option.actor ??= scene.actor ?? scene.lines[0].actor ?? null
      }
      scene.cast = [...new Set([
        ...(scene.cast ?? []),
        ...scene.lines.flatMap(line => line.actor === null ? [] : [line.actor]),
        ...scene.options.flatMap(option => scene.flow === 'continue' ? [] : [option.actor])
      ].filter(index => Number.isInteger(index) && data.actors[index]))]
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
      scene.cast = scene.cast.flatMap(index => actorIds.has(index) ? [actorIds.get(index)] : [])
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
  return {label:'',reaction:'',actor,delta:0,next:null}
}
function blankScene() {
  return {id:assetId(), title:'새 대사', body:'', lines:[newLine(null)], cast:[], flow:'choice', continuation:{next:null}, options:[blankOption(null),blankOption(null)]}
}
export function createStoryboard() {
  return {
    title: '', intro: '', genre: '미스터리', tags: '', cover: '', backgrounds: [],
    actors: [],
    episodes: [{id: assetId(), title: '1화', scenes: [blankScene()]}],
    rule: {mode:'choice', actor:0, min:60, scene:0, option:0, good:'좋은 엔딩', goodText:'', base:'기본 엔딩', baseText:''}
  }
}

export function mountStoryboard(root, options) {
  const {draft, ownerId, cursor, publishedCount, readOnly = false, persist, initialNotice = '', reading, onReadProgress} = options
  const project = {draft: migrateProject(structuredClone(draft))}
  const listeners = new AbortController()
  const listen = (type, handler, capture = false) => {
    root.addEventListener(type, handler, {capture, signal: listeners.signal})
  }
  const work = project.draft
  if (!readOnly && work.actors.some(actor => !actor.characterId && typeof actor.palette === 'number')) {
    removeSampleCast(work)
  }
  work.count = readOnly ? publishedCount : undefined

  // 편집 위치와 화면 상태
  let tab = readOnly ? 'play' : 'edit'
  let episodeIndex = Math.max(0, work.episodes.findIndex(episode => episode.id === cursor?.episode_id))
  let sceneIndex = Math.max(0, work.episodes[episodeIndex].scenes.findIndex(scene => scene.id === cursor?.scene_id))
  let publicEpisodes = publishedCount
  let lineIndex = 0
  let selectedOption = null
  let inspectorView = 'lines'
  let mobileInspector = false
  let modal = null
  let notice = initialNotice
  let saved = Boolean(initialNotice)
  let saving = false
  let graphNotice = ''
  let boardScroll = {left: 0, top: 0}
  let characterList = {status: 'idle', items: []}
  let game = null
  let connector = null
  let pointerDrag = null

  const app = document.createElement('div')
  const nav = document.createElement('nav')
  nav.id = 'nav'
  nav.setAttribute('aria-label', '스토리보드 메뉴')
  if (!readOnly) root.append(nav)
  root.append(app)
  const escapeHTML = value => String(value ?? '').replace(/[&<>"']/g, char =>
    ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[char])
  )
  const tags = data => [...new Set(data.tags.split(',').map(tag => tag.trim()).filter(Boolean))]
  const destination = (index, route) => route.next ?? index + 1
  // ⭐ 선택 없는 카드는 한 개의 진행 연결만 쓰고, 선택 횟수는 더하지 않습니다.
  const continues = scene => scene.flow === 'continue'
  const activeRoutes = scene => continues(scene) ? [scene.continuation] : scene.options
  const routeAt = (scene, index) => continues(scene)
    ? (index === -1 ? scene.continuation : undefined)
    : scene.options[index]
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
    if (!scenes[source] || !routeAt(scenes[source], index) || !Number.isInteger(target) || target < 0 || target > scenes.length) return false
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

  function graphOrder(scenes) {
    const degrees = scenes.map(() => 0)
    const ranks = scenes.map(() => 0)
    scenes.forEach((scene, from) => {
      for (const option of activeRoutes(scene)) {
        const to = destination(from, option)
        if (to < scenes.length) degrees[to]++
      }
    })
    const order = scenes.flatMap((_, index) => degrees[index] === 0 ? [index] : [])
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
    return {order, ranks}
  }

  function shortest(scenes) {
    const {order} = graphOrder(scenes)
    if (order.length !== scenes.length) return 0
    const counts = [...scenes.map(() => 0), 0]
    for (const index of order.reverse()) {
      // 한 카드에 대사가 여러 줄이어도 선택지를 고른 횟수는 1회입니다.
      const scene = scenes[index]
      const choices = continues(scene) ? 0 : 1
      counts[index] = choices + Math.min(...activeRoutes(scene).map(route => counts[destination(index, route)]))
    }
    return counts[0]
  }

  function connect(source, index, target) {
    const scenes = currentEpisode().scenes
    if (!canConnect(scenes, source, index, target)) {
      graphNotice = '이미 지나온 대사로 되돌아오는 순환 경로는 연결할 수 없어요.'
      return false
    }
    const route = routeAt(scenes[source], index)
    route.next = target
    if (sceneIndex !== source) lineIndex = 0
    sceneIndex = source
    selectedOption = index === -1 ? null : index
    inspectorView = 'flow'
    const label = target === scenes.length ? '회차 종료' : scenes[target].title || '제목 없는 대사'
    graphNotice = `‘${route.label || (index === -1 ? '계속 진행' : '선택지')}’의 다음을 ‘${label}’로 연결했어요.`
    return true
  }

  function allBackgrounds(data) {
    return data.backgrounds
  }

  function backgroundAsset(data, key) {
    return allBackgrounds(data).find(asset => asset.id === key)
      ?? { id: '', name: '배경 없음' }
  }

  function backdropMarkup(data, key) {
    const asset = backgroundAsset(data, key)
    const style = imagePattern.test(asset.image ?? '') ? `style="background-image:url('${asset.image}')"` : ''
    return `data-backdrop="${escapeHTML(asset.id)}" ${style}`
  }

  function lineBackground(scene, index) {
    for (let i = index; i >= 0; i--) {
      if (scene.lines[i].backdrop) return scene.lines[i].backdrop
    }
    return scene.backdrop ?? ''
  }

  function optionBackground(scene, option) {
    return option.backdrop || lineBackground(scene, scene.lines.length - 1)
  }

  function field(label, path, value, type = 'text') {
    return `<label class="field"><span>${escapeHTML(label)}</span><input type="${type}" data-path="${path}" value="${escapeHTML(value)}"></label>`
  }

  function area(label, path, value) {
    return `<label class="field"><span>${escapeHTML(label)}</span><textarea data-path="${path}">${escapeHTML(value)}</textarea></label>`
  }

  function select(label, path, value, entries) {
    return `<label class="field"><span>${escapeHTML(label)}</span><select data-path="${path}">${entries.map(([key,name]) =>
      `<option value="${escapeHTML(key)}"${String(key) === String(value) ? ' selected' : ''}>${escapeHTML(name)}</option>`
    ).join('')}</select></label>`
  }

  function actorOptions(data, cast = data.actors.map((_, index) => index)) {
    return cast.map(actor => [actor, data.actors[actor].name])
  }

  // ⭐ 대사와 선택지 반응에 화자의 표정을 각각 저장합니다.
  function expressionField(entry, path) {
    if (entry.actor == null) return ''
    const faces = [...new Set(['기본', '미소', '경계', '놀람', entry.face].filter(Boolean))]
    return select('표정', path + '.expression', entry.face ?? '기본', faces.map(face => [face, face]))
  }

  function backgroundButton(data, key, purpose, title = '배경') {
    const asset = backgroundAsset(data, key)
    return `<div class="field"><span>${title}</span><button type="button" class="bg-picker" data-pick="${purpose}">
      <span class="thumb" ${backdropMarkup(data, key)} aria-hidden="true"></span>
      <span class="bg-name">${escapeHTML(asset.name)}</span>
      <span class="pick-verb">이미지 선택</span>
    </button></div>`
  }

  function targetOptions(scenes, index, optionIndex) {
    return [
      ...scenes.flatMap((scene, candidate) =>
        canConnect(scenes, index, optionIndex, candidate) ? [[candidate, `${candidate+1}. ${scene.title || '제목 없는 대사'}`]] : []),
      [scenes.length, '회차 종료']
    ]
  }

  // ⭐ 대사 카드를 의존 순서에 놓아 갈라지는 선택지와 합류 지점을 함께 보여줍니다.
  function renderBoard(data, episode) {
    const scenes = episode.scenes
    const graph = graphOrder(scenes)
    const ranks = graph.order.length === scenes.length ? graph.ranks : scenes.map((_, index) => index)
    const lastRank = Math.max(...ranks) + 1
    const columns = Array.from({length:lastRank + 1}, () => [])
    ranks.forEach((rank, index) => columns[rank].push(index))
    columns[lastRank].push(scenes.length)
    const blockHeight = 90 + Math.max(2, ...scenes.map(scene => activeRoutes(scene).length)) * 54
    const rows = Math.max(...columns.map(column => column.length))
    const positions = []
    columns.forEach((column, rank) => column.forEach((index, row) => {
      positions[index] = {x:31 + rank*281, y:26 + row*(blockHeight+30) + (rows-column.length)*35, rank}
    }))
    const width = positions[scenes.length].x + 254
    const height = Math.max(390, 52 + rows*(blockHeight+30))
    const paths = []
    const cards = []

    for (const [index, scene] of scenes.entries()) {
      const {x, y} = positions[index]
      const selected = index === sceneIndex
      const cast = scene.cast.map(actor => data.actors[actor].name).join(' · ') || '내레이션'
      const sceneLabel = scene.title || '제목 없는 대사'
      cards.push(`<div class="node" style="left:${x}px;top:${y}px">
        <button class="node-main" data-scene="${index}" data-target="${index}" aria-current="${selected && selectedOption === null}">
          <span><span class="node-meta">${String(index+1).padStart(2,'0')} · ${escapeHTML(cast)}</span>
          <strong class="node-title">${escapeHTML(sceneLabel)}</strong></span>
          <span class="thumb" ${backdropMarkup(data, lineBackground(scene, 0))} aria-hidden="true"></span>
        </button><span class="input-port" aria-hidden="true"></span>
      </div>`)

      for (const [row, option] of activeRoutes(scene).entries()) {
        const linear = continues(scene)
        const optionIndex = linear ? -1 : row
        const top = y + 89 + row*54
        const isSelected = selected && selectedOption === (linear ? null : optionIndex)
        const target = destination(index, option)
        const next = positions[target]
        const targetLabel = scenes[target]?.title || (target === scenes.length ? '회차 종료' : '제목 없는 대사')
        const startX = x + 220
        const startY = top + 23
        if (next) {
          const endX = next.x - 5
          const endY = next.y + 38
          const d = next.rank === positions[index].rank + 1
            ? `M${startX},${startY} C${startX+26},${startY} ${endX-26},${endY} ${endX},${endY}`
            : `M${startX},${startY} H${startX+17+row*4} V${height-18-(row%4)*8} H${endX-12} V${endY} H${endX}`
          paths.push(`<path class="board-edge${isSelected?' is-selected':''}" d="${d}" marker-end="url(#${isSelected?'active':'regular'}-arrow)"/>`)
        }
        paths.push(`<path class="board-edge is-local" d="M${x+9},${y+76} H${x-12} V${startY} H${x}"/>`)
        cards.push(`<div class="node" style="left:${x}px;top:${top}px">
          <button class="choice-card${linear ? ' continue-card' : ''}" data-scene="${index}"${linear ? ' data-flow-card' : ` data-option="${optionIndex}"`} aria-current="${isSelected && !linear}">
            <span class="choice-index" aria-hidden="true">${linear ? '→' : optionIndex+1}</span><span>
            <strong class="choice-title">${escapeHTML(linear ? '선택 없이 진행' : option.label || '선택지 입력')}</strong>
            <span class="choice-meta">→ ${escapeHTML(targetLabel)}</span></span>
          </button>
          <button class="branch-port" data-source="${index}" data-branch="${optionIndex}" aria-label="${escapeHTML((linear ? '계속 진행' : option.label || '선택지')+'의 연결점')}" title="끌어서 다음 장면으로 연결"></button>
        </div>`)
      }
    }

    const exit = positions[scenes.length]
    return `<div class="board" style="width:${width}px;height:${height}px">
      <svg class="board-lines" width="${width}" height="${height}" aria-hidden="true">
        <defs>
          <marker id="regular-arrow" markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto"><path d="M0 0 L7 3.5 L0 7 Z" fill="#b6a6c6"/></marker>
          <marker id="active-arrow" markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto"><path d="M0 0 L7 3.5 L0 7 Z" fill="#744ca4"/></marker>
        </defs>${paths.join('')}<path data-drag-line class="drag-line" d=""/>
      </svg>
      ${cards.join('')}
      <div class="node node-end" style="left:${exit.x}px;top:${exit.y}px">
        <button class="node-main" data-target="${scenes.length}" data-action="endNode"><strong>회차 종료</strong></button>
        <span class="input-port" aria-hidden="true"></span>
      </div>
    </div>`
  }

  // ⭐ '대사'에서는 장면 안의 순서를, '진행'에서는 다음 장면을 편집합니다.
  function renderInspector(data, episode) {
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
          <div class="inspector-section-title"><h3>장면 안의 순서</h3><small>${scene.lines.length}줄</small></div>
          <div class="line-list" role="group" aria-label="대사 줄">
            ${scene.lines.map((item,index)=>`<button class="line-row${index===lineIndex?' is-active':''}" data-line="${index}" aria-pressed="${index===lineIndex}">
              <span class="line-number">${index+1}</span><span class="line-copy">
              <strong>${escapeHTML(data.actors[item.actor]?.name ?? '내레이션')}</strong>
              <small data-line-summary="${index}">${escapeHTML(item.text.trim() || '내용 입력')}</small></span></button>`).join('')}
          </div>
          <button class="secondary inspector-add" data-action="addLine">+ 이 장면에 줄 추가</button>
        </section>
        <div class="stack editor-fields">
          ${area(line.actor === null ? '내레이션' : '대사', linePath+'.text', line.text)}
          ${select('화자', linePath+'.actor', line.actor ?? 'narrator', [['narrator','내레이션'], ...actorOptions(data, scene.cast)])}
          ${expressionField(line, linePath)}
          ${backgroundButton(data,lineBackground(scene,lineIndex),'line','이 줄의 배경')}
        </div>
        <details class="scene-details"><summary>장면 설정</summary><div class="stack">
          ${field('장면 제목',path+'.title',scene.title)}
          ${area('1인칭 내레이션',path+'.body',scene.body)}
          <div class="actions">
            <button class="quiet danger" data-action="removeLine"${scene.lines.length<=1?' disabled':''}>이 줄 삭제</button>
            <button class="quiet danger" data-action="removeScene"${episode.scenes.length<=1?' disabled':''}>장면 삭제</button>
          </div>
        </div></details>`
    } else {
      fields = `${select('마지막 줄 다음',path+'.flow',scene.flow,[['choice','선택지 표시'],['continue','선택 없이 진행']])}`
      if (continues(scene)) {
        fields += `<div class="follow-target">
          ${select('이어질 장면',path+'.continuation.next',destination(sceneIndex,scene.continuation),targetOptions(episode.scenes,sceneIndex,-1))}
          <p>플레이어가 ‘계속’을 누르면 이 장면으로 이어져요.</p>
        </div>`
      } else {
        fields += `<section class="inspector-section">
          <div class="inspector-section-title"><h3>선택지</h3><button class="secondary inspector-add" data-action="addOption">+ 선택지 추가</button></div>
          <div class="choice-overview">${scene.options.map((item,index)=>{
            const target=episode.scenes[destination(sceneIndex,item)]?.title ?? '회차 종료'
            return `<button class="route-row" data-scene="${sceneIndex}" data-option="${index}" aria-pressed="${selectedOption===index}">
              <span class="line-number">${index+1}</span><span class="line-copy">
              <strong>${escapeHTML(item.label || '선택지 입력')}</strong><small>${escapeHTML(target)}</small>
              </span><span class="route-arrow" aria-hidden="true">→</span></button>`
          }).join('')}</div>
        </section>`
      }
      if (option) {
        const optionPath=`${path}.options.${selectedOption}`
        fields += `<section class="stack route-editor" aria-label="선택지 상세">
          ${field('플레이어 선택지',optionPath+'.label',option.label)}
          ${select('이어질 장면',optionPath+'.next',destination(sceneIndex,option),targetOptions(episode.scenes,sceneIndex,selectedOption))}
          ${area('반응 대사',optionPath+'.reaction',option.reaction)}
          ${select('응답 화자', optionPath+'.actor', option.actor ?? 'narrator', [['narrator','내레이션'], ...actorOptions(data, scene.cast)])}
          ${expressionField(option, optionPath)}
          ${backgroundButton(data,optionBackground(scene,option),'option','반응 배경')}
          <details class="scene-details"><summary>선택지 설정</summary><div class="stack">
            ${field('관계 수치 변화',optionPath+'.delta',option.delta,'number')}
            <div><button class="quiet danger" data-action="removeOption"${scene.options.length<=2?' disabled':''}>선택지 삭제</button></div>
          </div></details>
        </section>`
      }
    }
    return `<aside class="inspector" data-mobile-open="${mobileInspector}" aria-label="선택한 장면 편집">
      <div class="inspect-head">
        <div class="actions"><div><p class="inspect-key">장면 ${String(sceneIndex+1).padStart(2,'0')}</p>
          <h2 class="inspect-title">${escapeHTML(scene.title || '제목 없는 장면')}</h2></div>
          <button class="mobile-edit-control" data-action="hideInspector">닫기</button></div>
        <div class="inspector-tabs" role="group" aria-label="장면 편집 영역">
          <button data-inspector-view="lines" aria-pressed="${view==='lines'}">대사 <small>${scene.lines.length}줄</small></button>
          <button data-inspector-view="flow" aria-pressed="${view==='flow'}">진행 <small>${continues(scene)?'선택 없음':scene.options.length+'개 선택지'}</small></button>
        </div>
      </div>
      <div class="inspect-body stack">${fields}</div>
    </aside>`
  }

  // 편집기와 설정 화면
  function renderEditor() {
    const data = project.draft
    const episode = currentEpisode()
    const count = shortest(data.episodes[0].scenes)
    return `<section>
      <div class="page-head">
        <div><p class="eyebrow">스테이지 / 스토리보드</p><h1>${escapeHTML(data.title || '제목 없는 작품')}</h1></div>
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
            ${select('회차', 'editorEpisode', episodeIndex, data.episodes.map((item,index) => [index, `${index+1}화 · ${item.title}`]))}
            ${select('장면 찾기', 'boardJump', sceneIndex, episode.scenes.map((scene,index) => [index, `${index+1}. ${scene.title}`]))}
            <button class="secondary" data-action="addScene">+ 새 장면</button>
          </div>
          <div class="actions">
            <button class="quiet" data-open="background">배경 보관함</button>
            <button class="quiet" data-open="cast">등장인물</button>
            <button class="quiet" data-open="settings">작품 설정</button>
          </div>
        </header>
        <div class="editor-body">
          <section class="graph-section" aria-label="대사와 선택지">
            <div class="map-scroll" tabindex="0" aria-label="가로 스토리보드">${renderBoard(data,episode)}</div>
            <footer class="map-foot">
              <p class="map-instruction"><span class="port-legend" aria-hidden="true"></span><span data-graph-status class="muted" role="status">${escapeHTML(graphNotice || '연결점을 다음 장면 카드로 끌어 놓으세요.')}</span></p>
              <div class="actions"><span class="path-count" data-short="${count < MIN_TALKS}">1화 최단 경로 <strong>${count} / ${MIN_TALKS}회</strong></span>
              <button class="mobile-edit-control" data-action="showInspector">카드 편집</button></div>
            </footer>
          </section>
          ${renderInspector(data, episode)}
        </div>
      </div>
    </section>`
  }

  function renderBackgroundModal(data) {
    const scene = currentScene()
    const selected = modal.pick === 'line' ? scene.lines[lineIndex].backdrop
      : modal.pick === 'option' ? scene.options[selectedOption].backdrop : data.cover
    return `<div class="stack">
      <div class="split">
        ${field('배경 이름', 'assetName', modal.name ?? '')}
        <label class="field"><span>이미지 올리기</span><input type="file" data-background-image accept="image/png,image/jpeg,image/webp"></label>
      </div>
      <div class="asset-list">
        ${modal.pick && modal.pick !== 'cover' ? `<button class="asset-tile no-image" data-asset="" aria-pressed="${!selected}"><strong>앞 배경 유지</strong></button>` : ''}
        ${allBackgrounds(data).map(asset => `<${modal.pick ? 'button' : 'figure'} class="asset-tile"${modal.pick ? ` data-asset="${escapeHTML(asset.id)}" aria-pressed="${selected === asset.id}"` : ''}>
          <span class="thumb" ${backdropMarkup(data, asset.id)} aria-hidden="true"></span><strong>${escapeHTML(asset.name)}</strong>
        </${modal.pick ? 'button' : 'figure'}>`).join('')}
      </div>
    </div>`
  }

  // ⭐ 기존 마이버추얼 목록에서 등록된 캐릭터와 썸네일을 가져옵니다.
  async function loadCharacters() {
    if (readOnly || !ownerId || characterList.status === 'loading') return
    characterList = {status: 'loading', items: []}
    render()
    try {
      const characters = await listMyCharacters(ownerId)
      const items = (characters ?? []).filter(character => imagePattern.test(character.thumbnail))
        .map((character, index) => ({
          id: character.id,
          thumbnail: character.thumbnail,
          name: `마이버추얼 ${index + 1}`,
        }))
      characterList = {status: 'ready', items}
    } catch {
      characterList = {status: 'error', items: []}
    }
    if (!listeners.signal.aborted && modal?.type === 'cast') render()
  }

  function renderCastModal(data) {
    const scene = currentScene()
    const needed = new Set([...scene.lines.map(line => line.actor), ...scene.options.map(option => option.actor)])
    const available = characterList.items.filter(character =>
      !data.actors.some(actor => actor.characterId === character.id)
    )
    const gallery = characterList.status === 'error'
      ? '<p role="alert">마이버추얼을 불러오지 못했어요.</p><button data-action="retryCharacters">다시 불러오기</button>'
      : characterList.status !== 'ready'
        ? '<p role="status">마이버추얼을 불러오는 중이에요.</p>'
        : !characterList.items.length
          ? '<p>등록한 마이버추얼이 없어요.</p><a href="/virtual/create">마이버추얼 만들기</a>'
          : available.length
            ? `<div class="character-picker">${available.map(character =>
              `<button class="secondary" data-add-virtual="${escapeHTML(character.id)}">
                <img src="${escapeHTML(character.thumbnail)}" alt="">
                <span>${escapeHTML(character.name)} 추가</span>
              </button>`
            ).join('')}</div>`
            : '<p>등록한 마이버추얼을 모두 작품에 추가했어요.</p>'
    return `<div class="stack">
      <p class="muted">‘${escapeHTML(scene.title)}’의 화면에 등장할 버추얼을 골라요. 체크 순서대로 배치돼요.</p>
      <div class="cast-list">${data.actors.map((actor,index) =>
        `<label class="cast-row"><input type="checkbox" data-cast="${index}"${scene.cast.includes(index)?' checked':''}${needed.has(index)?' disabled':''}>
        <strong>${escapeHTML(actor.name)}</strong><small>${needed.has(index)?'대사에 사용 중':escapeHTML(actor.metric)}</small></label>`
      ).join('')}</div>
      <section class="stack">
        <h3>마이버추얼에서 추가</h3>
        ${gallery}
      </section>
    </div>`
  }

  function renderSettings(data, episode) {
    const rule = data.rule
    const firstScenes = data.episodes[0].scenes
    return `<div class="stack">
      <div class="split">${field('작품 제목','title',data.title)}${field('회차 제목',`episodes.${episodeIndex}.title`,episode.title)}</div>
      ${backgroundButton(data, data.cover, 'cover', '작품 표지')}
      ${area('작품 소개','intro',data.intro)}
      <div class="split">
        ${select('장르 1개','genre',data.genre,['미스터리','판타지','로맨스','일상','모험','공포'].map(genre=>[genre,genre]))}
        ${field('태그 · 쉼표로 구분, 최대 20개','tags',data.tags)}
      </div>
      ${data.actors.length ? `<details><summary>등장인물 이름과 관계 수치</summary><div class="split">
        ${data.actors.map((actor,index)=>
          field('등장인물 이름', `actors.${index}.name`, actor.name)
          + field('관계 수치 이름', `actors.${index}.metric`, actor.metric)
        ).join('')}
      </div></details>` : ''}
      <details${modal.details ? ' open' : ''}><summary>최종 엔딩 설정</summary><div class="stack">
        ${select('판정 조건', 'rule.mode', rule.mode, [
          ['choice','선택 기록만'],
          ...(data.actors.length ? [['both','수치와 선택 둘 다'],['score','관계 수치만']] : []),
        ])}
        ${rule.mode!=='choice'?`<div class="split">${select('판정 대상','rule.actor',rule.actor,actorOptions(data))}${field('필요 수치 (0–100)','rule.min',rule.min,'number')}</div>`:''}
        ${rule.mode!=='score'?`<div class="split">${select('1화 판정 카드','rule.scene',rule.scene,[...(continues(firstScenes[rule.scene]) ? [[rule.scene,'판정 카드를 다시 선택하세요']] : []), ...firstScenes.flatMap((scene,index)=>continues(scene)?[]:[[index,scene.title]])])}${select('필요한 선택','rule.option',rule.option,(continues(firstScenes[rule.scene]) ? [['','판정 카드를 다시 선택하세요']] : firstScenes[rule.scene].options.map((option,index)=>[index,option.label])))}</div>`:''}
        ${field('조건 충족 엔딩 제목','rule.good',rule.good)}${area('조건 충족 엔딩 내용','rule.goodText',rule.goodText)}
        ${field('기본 엔딩 제목','rule.base',rule.base)}${area('기본 엔딩 내용','rule.baseText',rule.baseText)}
      </div></details>
      <div><button data-action="addEpisode"${publicEpisodes < data.episodes.length?' disabled':''}>+ 회차 추가</button></div>
    </div>`
  }

  function renderModal() {
    if (!modal) return ''
    const draft = project.draft
    const content = {
      background: () => [modal.pick ? '배경 이미지 선택' : '배경 보관함', renderBackgroundModal(draft)],
      cast: () => ['등장인물 설정', renderCastModal(draft)],
      settings: () => ['작품 설정', renderSettings(draft,currentEpisode())]
    }
    const [title, body] = content[modal.type]()
    return `<dialog aria-labelledby="modal-title"><div class="modal-head">
      <h2 id="modal-title">${title}</h2><button class="quiet" data-action="closeModal">닫기</button>
    </div><div class="modal-body stack"><p class="notice" role="status">${escapeHTML(notice)}</p>${body}</div></dialog>`
  }

  // 미리보기와 공개 회차 재생
  function start(data, episode = 0, preview = false) {
    game = {
      data: structuredClone(data), episode, startEpisode:episode, scene:0, line:0, total:0, turns:0,
      scores: data.actors.map(() => 40), history:[], reaction:null, preview
    }
    tab = 'play'
    render()
  }

  // ⭐ 공개 플레이의 읽던 위치만 복원합니다. 기존 분기와 엔딩 계산은 그대로 사용합니다.
  function restoreReading(data, checkpoint) {
    const {episode, startEpisode, scene, line, scores, history, choice, total, turns} = checkpoint
    const active = data.episodes[episode]
    if (!active || episode >= publishedCount || startEpisode > episode || scores.length !== data.actors.length) return null
    if (scene > active.scenes.length) return null

    const sceneData = active.scenes[scene]
    if (sceneData ? line >= sceneData.lines.length : line !== 0) return null
    if (choice !== null && (!sceneData?.options[choice] || continues(sceneData) ||
      line !== sceneData.lines.length - 1)) return null

    const option = choice === null ? null : sceneData.options[choice]
    return {
      data: structuredClone(data), episode, startEpisode, scene, line, total, turns,
      scores: [...scores], history: history.map(item => ({...item})),
      reaction: option ? {...option, target:destination(scene, option)} : null, preview:false,
    }
  }

  function rememberReading() {
    if (!readOnly || !game || !onReadProgress) return
    const {episode, startEpisode, scene, line, total, turns, scores, history, reaction} = game
    onReadProgress({
      episode, startEpisode, scene, line, total, turns, scores, history,
      choice: reaction ? history.at(-1)?.option ?? null : null,
    })
  }

  function playingScene() {
    return game?.data.episodes[game.episode].scenes[game.scene]
  }

  function choose(index) {
    const scene = playingScene()
    const option = scene?.options[index]
    if (!option || continues(scene) || game.reaction || game.line !== scene.lines.length - 1) return
    game.total++
    game.turns++
    if (option.actor !== null && game.data.actors[option.actor]) {
      game.scores[option.actor] = Math.max(0, Math.min(100, game.scores[option.actor] + option.delta))
    }
    game.history.push({episode:game.episode, scene:game.scene, option:index})
    game.reaction = {...option, target:destination(game.scene, option)}
    render({playFocus:true})
  }

  function ending() {
    const {rule} = game.data
    const score = game.scores[rule.actor] >= rule.min
    const picked = game.history.some(item => item.episode === 0 && item.scene === rule.scene && item.option === rule.option)
    const good = rule.mode === 'score' ? score : rule.mode === 'choice' ? picked : score && picked
    return good ? [rule.good, rule.goodText] : [rule.base, rule.baseText]
  }

  // ⭐ 한 명은 중앙에, 두 명 이상은 좌우에 배치합니다.
  // 세 명부터는 현재 화자가 직전에 말을 건넨 인물과 함께 화면에 남습니다.
  function stageCast(data, scene, lineIndex, response) {
    const hasImage = index => imagePattern.test(data.actors[index]?.thumbnail ?? '')
    const available = scene.cast.filter(hasImage)
    const seats = available.slice(0, 2)
    if (available.length <= 2) return seats
    let previous = seats[0]
    const spoken = scene.lines.slice(0, lineIndex + 1).flatMap(line => line.actor === null ? [] : [line.actor])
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
    const portraits = cast.map((index, seat) => {
      const actor = data.actors[index]
      const position = cast.length === 1 ? 50 : seat === 0 ? 27 : 73
      return `<div class="actor-slot${active === index ? ' is-speaking' : ''}" style="--seat:${position}%"><img src="${escapeHTML(actor.thumbnail)}" alt=""></div>`
    }).join('')
    return {portraits, side:cast.length < 2 ? 'center' : cast[0] === active ? 'left' : 'right'}
  }

  function renderPlay() {
    const data = game?.data ?? work
    const episode = data.episodes[game?.episode ?? 0]
    const scene = playingScene()
    const line = scene?.lines[game.line]
    const reaction = game?.reaction
    let content, backdrop, portraits = ''
    if (!game) {
      backdrop = data.cover ?? ''
      content = `<div class="cover-content"><div class="tags"><span class="tag">${escapeHTML(data.genre)}</span></div>
        <h1>${escapeHTML(data.title)}</h1><p>${escapeHTML(data.intro)}</p>
        <div class="actions">${readOnly ? data.episodes.map((_, index) =>
          `<button class="primary" data-start-episode="${index}">${index+1}화 시작</button>`
        ).join('') : '<button class="primary" data-action="preview">현재 회차 미리보기</button>'}</div></div>`
    } else if (scene) {
      const speaker = data.actors[reaction ? reaction.actor : line.actor]
      const cast = actorsOnStage(data,scene,line,reaction)
      portraits = cast.portraits
      backdrop = reaction ? optionBackground(scene,reaction) : lineBackground(scene,game.line)
      const lastLine = game.line === scene.lines.length-1
      const controls = reaction
        ? `<div class="actions"><button data-action="advanceScene">계속</button></div>`
        : !lastLine
          ? `<div class="actions"><button data-action="advanceLine">다음 대사</button></div>`
          : continues(scene)
            ? `<div class="actions"><button data-action="advanceScene">계속</button></div>`
            : `<div class="play-choices">${scene.options.map((option,index) =>
              `<button data-choice="${index}">${escapeHTML(option.label)}</button>`
            ).join('')}</div>`
      content = `<div class="speech">
        ${!reaction && !game.line && scene.body ? `<p class="narration">${escapeHTML(scene.body)}</p>` : ''}
        ${speaker ? `<div class="speaker" data-side="${cast.side}">${escapeHTML(speaker.name)}</div>` : ''}
        <p>${escapeHTML(reaction?.reaction ?? line.text)}</p>${controls}
      </div>`
    } else {
      backdrop = 'dawn'
      if (game.episode+1 < (game.preview ? data.episodes.length : data.count)) {
        content = `<div class="speech"><h2>${game.episode+1}화 종료</h2><p>관계 수치와 선택 기록이 다음 화로 이어져요.</p>
          <div class="actions"><button data-action="nextEpisode">다음 화</button></div></div>`
      } else {
        const [title,body] = ending()
        content = `<div class="speech"><div class="eyebrow" style="color:#e3c9f5">엔딩 도달</div><h2>${escapeHTML(title)}</h2><p>${escapeHTML(body)}</p>
          <div class="actions"><button data-action="replay">다시 시작</button></div></div>`
      }
    }
    const playMeta = game
      ? `<span class="tag">이번 화 선택 ${game.turns}회</span>${data.actors.map((actor,index) =>
        `<span class="tag">${escapeHTML(actor.name)} · ${escapeHTML(actor.metric)} ${Number(game.scores[index])}</span>`
      ).join('')}`
      : tags(data).map(tag=>`<span class="tag">${escapeHTML(tag)}</span>`).join('')
    return `<section class="play-page">
      <div class="page-head">
        <div><p class="eyebrow">스테이지 / ${game?.preview?'미리보기':'플레이'}</p><h1>${escapeHTML(game ? data.title : '작품 플레이')}</h1></div>
        ${readOnly
          ? (game ? '<button data-action="playTab">회차 목록</button>' : '')
          : '<button data-action="editTab">스토리보드로</button>'}
      </div>
      <div class="panel play-shell">
        <div class="stage-view thumb" ${backdropMarkup(data,backdrop)}>
          ${game?`<span class="scene-label">${game.episode+1}화 · ${escapeHTML(scene?.title || episode.title)}</span>`:''}
          ${portraits?`<div class="cast-stage">${portraits}</div>`:''}${content}
        </div>
        <div class="play-foot"><div class="tags">${playMeta}</div>${game?.preview?`<small>미리보기 중</small>`:''}</div>
      </div>
    </section>`
  }

  function render({reveal = false, playFocus = false} = {}) {
    const previousBoard = app.querySelector('.map-scroll')
    if (previousBoard) boardScroll = {left:previousBoard.scrollLeft, top:previousBoard.scrollTop}
    nav.innerHTML = [
      ['edit', '스토리보드'], ['play', '플레이']
    ].map(([key,label]) =>
      `<button class="quiet" data-action="${key}Tab" aria-current="${tab === key}">${label}</button>`
    ).join('')
    const content = tab === 'edit' ? renderEditor() : renderPlay()
    app.innerHTML = content + renderModal()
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
        const active = board.querySelector('[aria-current="true"]')
        if (active) {
          const card = active.getBoundingClientRect()
          const view = board.getBoundingClientRect()
          if (card.right > view.right || card.left < view.left) board.scrollLeft += card.left - view.left - 24
          if (card.bottom > view.bottom || card.top < view.top) board.scrollTop += card.top - view.top - 24
        }
      }
      if (connector) updateConnector()
    }
    app.querySelector('dialog')?.showModal()
    if (playFocus) app.querySelector('.speech button')?.focus({preventScroll:true})
    rememberReading()
  }

  // 보드 포인터와 장면 연결
  let ignoredPort = null

  function markConnector(source, index) {
    const scenes = currentEpisode().scenes
    const valid = new Set(scenes.flatMap((_, target) => canConnect(scenes,source,index,target)?[target]:[]))
    valid.add(scenes.length)
    connector = {source, index, valid}
    updateConnector()
  }

  function updateConnector() {
    const board = app.querySelector('.board')
    if (!board) return
    board.classList.toggle('is-connecting', Boolean(connector))
    board.classList.toggle('is-dragging', Boolean(pointerDrag?.moved))
    for (const target of board.querySelectorAll('[data-target]')) {
      if (connector) target.dataset.valid = String(connector.valid.has(Number(target.dataset.target)))
      else delete target.dataset.valid
      delete target.dataset.hover
    }
    for (const port of board.querySelectorAll('[data-source]')) {
      port.setAttribute('aria-pressed', String(Number(port.dataset.source)===connector?.source && Number(port.dataset.branch)===connector?.index))
    }
    if (!pointerDrag?.moved) board.querySelector('[data-drag-line]').setAttribute('d','')
    const status = app.querySelector('[data-graph-status]')
    status.textContent = connector ? '이어질 장면 카드를 선택하세요. Esc로 취소할 수 있어요.'
      : graphNotice || '연결점을 다음 장면 카드로 끌어 놓으세요.'
  }

  function changeConnection(target) {
    const {source,index} = connector
    const changed = connect(source,index,target)
    if (changed) connector = null
    if (changed) render()
    else {
      const status = app.querySelector('[data-graph-status]')
      status.textContent = graphNotice
    }
  }

  function targetAt(x,y) {
    return root.elementFromPoint(x,y)?.closest('.board [data-target]')
  }

  function dragFrame() {
    if (!pointerDrag?.moved) return
    const viewport = app.querySelector('.map-scroll')
    const view = viewport.getBoundingClientRect()
    const {x,y,port} = pointerDrag
    const margin = 30
    if (y >= view.top && y <= view.bottom) {
      if (x > view.right-margin && x <= view.right+15) viewport.scrollLeft += 11
      if (x < view.left+margin && x >= view.left-15) viewport.scrollLeft -= 11
    }
    if (x >= view.left && x <= view.right) {
      if (y > view.bottom-margin && y <= view.bottom+15) viewport.scrollTop += 8
      if (y < view.top+margin && y >= view.top-15) viewport.scrollTop -= 8
    }
    const board = viewport.querySelector('.board')
    const area = board.getBoundingClientRect()
    const start = port.getBoundingClientRect()
    const ax = start.left + start.width/2 - area.left
    const ay = start.top + start.height/2 - area.top
    const bx = Math.max(0,Math.min(area.width,x-area.left))
    const by = Math.max(0,Math.min(area.height,y-area.top))
    const bend = Math.max(22,Math.abs(bx-ax)*.4)
    const direction = bx >= ax ? 1 : -1
    board.querySelector('[data-drag-line]').setAttribute('d',`M${ax},${ay} C${ax+bend*direction},${ay} ${bx-bend*direction},${by} ${bx},${by}`)
    const hit = targetAt(x,y)
    if (pointerDrag.hover !== hit) {
      if (pointerDrag.hover) delete pointerDrag.hover.dataset.hover
      if (hit && connector.valid.has(Number(hit.dataset.target))) hit.dataset.hover = 'true'
      pointerDrag.hover = hit
    }
    pointerDrag.frame = requestAnimationFrame(dragFrame)
  }

  listen('pointerdown', event => {
    const port = event.target.closest('[data-source][data-branch]')
    if (!port || event.button !== 0 || pointerDrag) return
    event.preventDefault()
    pointerDrag = {
      id:event.pointerId, port, startX:event.clientX, startY:event.clientY,
      x:event.clientX, y:event.clientY, moved:false, frame:0, hover:null
    }
    port.setPointerCapture(event.pointerId)
  })

  listen('pointermove', event => {
    if (pointerDrag?.id !== event.pointerId) return
    pointerDrag.x = event.clientX
    pointerDrag.y = event.clientY
    if (pointerDrag.moved || Math.hypot(pointerDrag.x-pointerDrag.startX, pointerDrag.y-pointerDrag.startY) < 5) return
    pointerDrag.moved = true
    markConnector(Number(pointerDrag.port.dataset.source), Number(pointerDrag.port.dataset.branch))
    dragFrame()
  })

  function pressPort(port) {
    const source = Number(port.dataset.source)
    const index = Number(port.dataset.branch)
    if (connector?.source === source && connector.index === index) {
      connector = null
      updateConnector()
    } else markConnector(source,index)
  }

  function finishPointer(event, cancelled = false) {
    if (pointerDrag?.id !== event.pointerId) return
    const {port,frame,moved,id} = pointerDrag
    cancelAnimationFrame(frame)
    if (port.hasPointerCapture(id)) port.releasePointerCapture(id)
    pointerDrag = null
    ignoredPort = port
    if (!cancelled && !moved) {
      pressPort(port)
      return
    }
    const hit = cancelled ? null : targetAt(event.clientX,event.clientY)
    if (hit && connector.valid.has(Number(hit.dataset.target))) {
      changeConnection(Number(hit.dataset.target))
      return
    }
    if (hit) graphNotice = '순환 경로를 만들 수 있어 이 대사에는 연결할 수 없어요.'
    connector = null
    updateConnector()
  }

  listen('pointerup', event => finishPointer(event))
  listen('pointercancel', event => finishPointer(event,true))
  listen('keydown', event => {
    if (event.key !== 'Escape' || !connector || modal) return
    if (pointerDrag) finishPointer({pointerId:pointerDrag.id},true)
    connector = null
    updateConnector()
  })
  listen('cancel', event => {
    if (!event.target.matches('dialog')) return
    event.preventDefault()
    closeModal()
  },true)

  // 입력 이벤트와 파일 등록
  function valueTarget(path) {
    const parts = path.split('.')
    const key = parts.pop()
    const target = parts.reduce((object,part)=>object[part],project.draft)
    return {target,key}
  }
  function setValue(path,value) {
    const {target,key} = valueTarget(path)
    target[key] = value
  }

  function closeModal() {
    const returnTo = modal?.returnTo
    modal = returnTo ? {type:returnTo} : null
    notice = ''
    render()
  }

  listen('input', event => {
    const input = event.target
    const path = input.dataset.path
    if (!path || input.matches('select')) return
    if (path === 'assetName') {
      if (modal) modal.name = input.value
      return
    }
    setValue(path,input.type === 'number' ? Number(input.value) : input.value)
    if (path.endsWith('.title') || path.endsWith('.label')) {
      if (!modal) {
        const active = app.querySelector('.node [aria-current="true"] strong')
        if (active) active.textContent = input.value
        if (path.endsWith('.scenes.'+sceneIndex+'.title')) {
          const title = app.querySelector('.inspect-title')
          if (title) title.textContent = input.value || '제목 없는 장면'
        }
      }
    }
    if (path.endsWith('.text')) {
      const summary = app.querySelector('[data-line-summary="'+lineIndex+'"]')
      if (summary) summary.textContent = input.value.trim() || '내용 입력'
    }
  })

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
      render({reveal:true})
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
    } else if (path.endsWith('.actor') && value === 'narrator') {
      setValue(path,null)
    } else {
      setValue(path,/^\d+$/.test(value)?Number(value):value)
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

        const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/webp', 0.85))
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
    const name = modal.name?.trim() || file.name.replace(/\.[^.]+$/,'')
    if (!['image/png','image/jpeg','image/webp'].includes(file.type) || file.size > 10000000) {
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
        project.draft.backgrounds.push({id:assetId(),name,image:reader.result})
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

  listen('change', event => {
    const input = event.target
    if (input.matches('select[data-path]')) changeSelect(input)
    if (input.hasAttribute('data-background-image')) uploadBackground(input)
    if (input.hasAttribute('data-cast')) {
      const scene = currentScene()
      const index = Number(input.dataset.cast)
      if (input.checked && !scene.cast.includes(index)) scene.cast.push(index)
      else if (!input.checked) scene.cast = scene.cast.filter(actor => actor !== index)
      render()
    }
  })

  // 공개 유효성 검사와 장면 편집
  function publish() {
    const draft = project.draft
    const count = shortest(draft.episodes[0].scenes)
    if (count < MIN_TALKS) {
      notice = `1화의 가장 짧은 경로에 대화 선택 ${MIN_TALKS-count}회가 더 필요해요.`
      return
    }
    if (tags(draft).length > 20) {
      notice = '태그는 최대 20개까지 사용할 수 있어요.'
      return
    }
    const incomplete = draft.episodes.some(episode => !episode.title.trim() || episode.scenes.some(scene =>
      !scene.title.trim() || scene.lines.some(line => !line.text.trim())
      || (!continues(scene) && scene.options.some(option => !option.label.trim() || !option.reaction.trim()))
    ))
    if (!draft.title.trim() || incomplete) {
      notice = '작품·회차·카드 제목과 대사, 선택지, 반응 대사를 채워 주세요.'
      return
    }
    if (draft.actors.some(actor => !actor.name.trim() || !actor.metric.trim()) || !draft.rule.good.trim()
      || !draft.rule.base.trim() || draft.rule.min < 0 || draft.rule.min > 100) {
      notice = '등장인물 수치 이름, 엔딩 제목, 수치 범위를 확인해 주세요.'
      return
    }
    if (draft.rule.mode !== 'score' && continues(draft.episodes[0].scenes[draft.rule.scene])) {
      notice = '작품 설정에서 엔딩 판정에 사용할 선택지 카드를 다시 골라 주세요.'
      return
    }
    void save(true)
  }

  function selectScene(index, option = null) {
    sceneIndex = index
    lineIndex = 0
    selectedOption = option
    inspectorView = option === null ? 'lines' : 'flow'
    graphNotice = ''
  }
  function removeScene() {
    const scenes = currentEpisode().scenes
    if (scenes.length <= 1) return
    const removed = sceneIndex
    const oldLength = scenes.length
    scenes.forEach((scene,index) => {
      if (index === removed) return
      for (const option of [...scene.options, scene.continuation]) {
        const to = destination(index,option)
        if (to === removed || to === oldLength) option.next = oldLength-1
        else if (option.next !== null && to > removed) option.next = to-1
      }
    })
    scenes.splice(removed,1)
    const rule = project.draft.rule
    if (episodeIndex===0) {
      if (rule.scene===removed) {
        rule.scene = Math.min(removed,scenes.length-1)
        rule.option = 0
      } else if (rule.scene>removed) rule.scene--
    }
    selectScene(Math.min(removed,scenes.length-1))
  }
  function removeOption() {
    const scene = currentScene()
    if (selectedOption === null || scene.options.length<=2) return
    scene.options.splice(selectedOption,1)
    const rule=project.draft.rule
    if (episodeIndex===0 && rule.scene===sceneIndex && rule.option>=selectedOption) rule.option=Math.max(0,rule.option-1)
    selectedOption=null
  }
  function chooseBackground(value) {
    const scene = currentScene()
    if (modal.pick === 'line') scene.lines[lineIndex].backdrop = value
    if (modal.pick === 'option') scene.options[selectedOption].backdrop = value
    if (modal.pick === 'cover') project.draft.cover = value
    closeModal()
  }

  listen('click', event => {
    const button = event.target.closest('button')
    if (!button || button.disabled) return
    const {dataset} = button
    if (readOnly) {
      if (dataset.startEpisode !== undefined) start(work, Number(dataset.startEpisode))
      else if (dataset.action === 'playTab') {
        game = null
        render()
      }
      if (!['advanceLine', 'advanceScene', 'nextEpisode', 'replay'].includes(dataset.action)
        && dataset.choice === undefined) return
    }
    if (dataset.inspectorView) {
      inspectorView = dataset.inspectorView
      if (inspectorView === 'lines') selectedOption = null
      render()
      app.querySelector('[data-inspector-view="'+inspectorView+'"]')?.focus({preventScroll:true})
      return
    }
    const draft = project.draft
    const episode = currentEpisode()
    const scene = currentScene()
    if (dataset.choice !== undefined) {choose(Number(dataset.choice));return}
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
      selectScene(Number(dataset.scene), dataset.option===undefined ? null : Number(dataset.option))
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
      modal = dataset.pick ? {type:'background',pick:dataset.pick,returnTo} : {type:dataset.open}
      notice = ''
      if (modal.type === 'cast' && characterList.status === 'idle') void loadCharacters()
      else render()
      return
    }
    if (dataset.asset !== undefined) {chooseBackground(dataset.asset);return}
    if (dataset.addVirtual !== undefined) {
      const character = characterList.items.find(item => item.id === dataset.addVirtual)
      if (!character || draft.actors.some(actor => actor.characterId === character.id)) return
      draft.actors.push({
        characterId: character.id,
        name: character.name,
        thumbnail: character.thumbnail,
        metric: '관계 수치',
      })
      scene.cast.push(draft.actors.length-1)
      render()
      return
    }

    switch (dataset.action) {
      case 'editTab':
      case 'playTab':
        tab = dataset.action.slice(0,-3)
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
        start(draft,episodeIndex,true)
        return
      case 'advanceLine':
        game.line++
        render({playFocus:true})
        return
      case 'advanceScene': {
        const card = playingScene()
        if (!game.reaction && (!card || !continues(card) || game.line !== card.lines.length-1)) return
        game.scene=game.reaction?.target ?? destination(game.scene,card.continuation)
        game.reaction=null
        game.line=0
        render({playFocus:true})
        return
      }
      case 'nextEpisode':
        game.episode++
        game.scene=0
        game.line=0
        game.turns=0
        render({playFocus:true})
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
        const nextActor = scene.cast.find(actor => actor !== scene.lines[lineIndex].actor) ?? scene.lines[lineIndex].actor
        scene.lines.push(newLine(nextActor))
        lineIndex=scene.lines.length-1
        render()
        app.querySelector('.inspect-body textarea')?.focus({preventScroll:true})
        return
      }
      case 'removeLine':
        if (scene.lines.length>1) {
          scene.lines.splice(lineIndex,1)
          lineIndex=Math.min(lineIndex,scene.lines.length-1)
        }
        break
      case 'addOption':
        const actor = scene.lines.findLast(line => line.actor !== null)?.actor ?? scene.cast[0] ?? null
        if (actor !== null && !scene.cast.includes(actor)) scene.cast.push(actor)
        scene.options.push(blankOption(actor))
        selectedOption=scene.options.length-1
        render({reveal:true})
        return
      case 'removeOption':
        removeOption()
        break
      case 'addScene':
        for (const item of episode.scenes) {
          for (const option of [...item.options,item.continuation]) if (option.next===episode.scenes.length) option.next++
        }
        episode.scenes.push(blankScene())
        selectScene(episode.scenes.length-1)
        mobileInspector = true
        render({reveal:true})
        return
      case 'removeScene':
        removeScene()
        break
      case 'addEpisode':
        if (publicEpisodes < draft.episodes.length) return
        draft.episodes.push({id:assetId(), title:'새 회차',scenes:[blankScene()]})
        episodeIndex=draft.episodes.length-1
        modal=null
        selectScene(0)
        render({reveal:true})
        return
      case 'endNode':
        graphNotice = '선택지 연결점을 이 카드에 놓으면 회차가 끝나요.'
        break
      default:
        return
    }
    connector=null
    render()
  })

  if (readOnly && reading) game = restoreReading(work, reading)
  render({reveal: true})
  return () => {
    listeners.abort()
    if (pointerDrag) cancelAnimationFrame(pointerDrag.frame)
    nav.remove()
    app.remove()
  }
}
