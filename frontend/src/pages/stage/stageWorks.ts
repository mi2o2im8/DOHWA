import { supabase } from '../../lib/supabase'

export type StoryboardProject = {
    title: string
    episodes: { id: string; scenes: { id: string }[] }[]
}

export type DraftCursor = {
    episode_id: string
    scene_id: string
    episode_number: number
}

type DraftSummary = DraftCursor & {
    id: string
    title: string
    cover: string
    saved_at: string
}

type PublicationSummary = {
    id: string
    title: string
    cover: string
    episode_count: number
}

const publicationFields = 'id,title,cover,episode_count'
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

// 주소와 표지
export const myStageWorksUrl = '/story?view=mine'
export const stageEditorUrl = (id: string) => `/story?view=create&draft=${id}`
export const stagePublicationUrl = (id: string) => `/story?published=${id}`

export function stageCover(cover: string) {
    return /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(cover)
        ? cover
        : undefined
}

// ⭐ 현재 로그인 세션으로 요청합니다. Supabase RLS가 소유권을 검사합니다.
export async function listStageDrafts(ownerId: string): Promise<DraftSummary[]> {
    const { data, error } = await supabase.from('stage_drafts')
        .select('id,title,cover,saved_at,episode_number,episode_id,scene_id')
        .eq('owner_id', ownerId)
        .eq('is_draft', true)
        .order('saved_at', { ascending: false })

    if (error) throw error
    return data
}

export async function loadStageDraft(id: string, ownerId: string) {
    if (!uuid.test(id)) return null

    const { data, error } = await supabase.from('stage_drafts')
        .select('project,episode_id,scene_id,episode_number')
        .eq('id', id)
        .eq('owner_id', ownerId)
        .maybeSingle()

    if (error) throw error
    if (!data) return null

    const published = await loadStagePublicationCount(id)
    return { ...data, published }
}

async function loadStagePublicationCount(id: string) {
    const { data, error } = await supabase.from('stage_publications')
        .select('episode_count')
        .eq('id', id)
        .maybeSingle()

    if (error) throw error
    return data?.episode_count ?? 0
}

export async function saveStageDraft(
    id: string,
    ownerId: string,
    project: StoryboardProject,
    cursor: DraftCursor,
    cover: string,
) {
    const { error } = await supabase.from('stage_drafts').upsert({
        id,
        owner_id: ownerId,
        project,
        cover,
        ...cursor,
        is_draft: true,
    })

    if (error) throw error
}

// 공개 작품과 회차
export async function listStagePublications(
    ownerId?: string,
    category?: string,
): Promise<PublicationSummary[]> {
    let query = supabase.from('stage_publications')
        .select(publicationFields)
        .order('published_at', { ascending: false })

    if (ownerId) query = query.eq('owner_id', ownerId)
    else query = query.limit(24)

    // ⭐ 기존 스테이지와 편집기에서 쓰던 미스터리 표기를 모두 조회합니다.
    if (category === '미스테리') query = query.in('project->>genre', ['미스테리', '미스터리'])
    else if (category) query = query.eq('project->>genre', category)

    const { data, error } = await query
    if (error) throw error
    return data
}

// ⭐ 공개 목록에서도 발행본과 작가 디렉터리의 공개 이름만 사용합니다.
export type StageCatalogWork = PublicationSummary & {
    owner_id: string
    genre: string | null
    author?: string
}

export async function listStageCatalogWorks({
    category,
    ids,
    limit = 24,
    signal,
}: {
    category?: string
    ids?: string[]
    limit?: number
    signal: AbortSignal
}): Promise<StageCatalogWork[]> {
    if (ids?.length === 0) return []

    let query = supabase.from('stage_publications')
        .select('id,title,cover,episode_count,owner_id,genre:project->>genre')
        .order('published_at', { ascending: false })
        .order('id')
        .limit(limit)

    if (ids) query = query.in('id', ids)
    if (category === '미스테리') query = query.in('project->>genre', ['미스테리', '미스터리'])
    else if (category) query = query.eq('project->>genre', category)

    const { data, error } = await query.abortSignal(signal)
    if (error) throw error
    return data.map((work) => ({
        ...work,
        genre: work.genre === '미스터리' ? '미스테리' : work.genre,
    }))
}

export async function withStageCatalogAuthors(
    works: StageCatalogWork[],
    signal: AbortSignal,
): Promise<StageCatalogWork[]> {
    const owners = [...new Set(works.map((work) => work.owner_id))]
    const names = new Map<string, string>()

    // ⭐ 디렉터리 이름을 우선하고, 없으면 본인이 게시글에 이미 공개한 이름을 사용합니다.
    await Promise.all(owners.map(async (owner) => {
        const directory = await supabase.rpc('artist_directory', { p_id: owner })
            .select('name').abortSignal(signal).maybeSingle()
        const publicName = typeof directory.data?.name === 'string'
            ? directory.data.name.trim()
            : ''
        if (publicName) {
            names.set(owner, publicName)
            return
        }
        if (signal.aborted) return

        const { data } = await supabase.from('community_posts')
            .select('author_name')
            .eq('owner_id', owner)
            .order('created_at', { ascending: false })
            .order('id')
            .limit(1)
            .abortSignal(signal)
            .maybeSingle()
        const postedName = data?.author_name?.trim()
        if (postedName) names.set(owner, postedName)
    }))

    return works.map((work) => ({ ...work, author: names.get(work.owner_id) }))
}

export async function loadStagePublication(id: string) {
    if (!uuid.test(id)) return null

    const { data, error } = await supabase.from('stage_publications')
        .select('project,episode_count,published_at')
        .eq('id', id)
        .maybeSingle()

    if (error) throw error
    return data
}

export async function publishStageWork(
    id: string,
    ownerId: string,
    project: StoryboardProject,
    cursor: DraftCursor,
    cover: string,
) {
    const { error } = await supabase.rpc('stage_publish', {
        work_id: id,
        work_owner: ownerId,
        work_project: project,
        work_cover: cover,
        current_episode_id: cursor.episode_id,
        current_scene_id: cursor.scene_id,
        current_episode_number: cursor.episode_number,
    })

    if (error) throw error
}
