import { supabase } from '../../lib/supabase'
import type { Comment, Draft, HotIssue, Media, Post, Query } from './communityTypes'

const mediaBucket = 'dohwa-community-media'
const postColumns = 'id, owner_id, author_name, category, title, body, media, created_at'
const pageSize = 18

type PostRow = {
    id: string
    owner_id: string
    author_name: string
    category: Post['category']
    title: string
    body: string
    created_at: string
    media: { path: string; type: Media['type'] }[]
}

export const communityUpload = {
    titleLength: 80,
    bodyLength: 3000,
    imageCount: 2,
    imageBytes: 1024 * 1024,
    videoBytes: 5 * 1024 * 1024,
    extensions: {
        'image/jpeg': 'jpg',
        'image/png': 'png',
        'image/webp': 'webp',
        'video/mp4': 'mp4',
        'video/webm': 'webm',
    } as Record<string, string>,
}

// ⭐ 기존 첨부를 포함하여 작성 폼과 저장 요청에 같은 한도 적용
export function validateCommunityAttachments(attachments: (File | Media)[]) {
    let videoCount = 0
    for (const attachment of attachments) {
        if (attachment instanceof File) {
            if (!Object.hasOwn(communityUpload.extensions, attachment.type)) {
                return '이미지는 JPG·PNG·WebP, 영상은 MP4·WebM을 선택해 주세요.'
            }
            const video = attachment.type.startsWith('video/')
            const max = video ? communityUpload.videoBytes : communityUpload.imageBytes
            if (!attachment.size || attachment.size > max) {
                return video ? '영상은 5MB 이하여야 해요.' : '이미지는 장당 1MB 이하여야 해요.'
            }
            videoCount += Number(video)
        } else {
            videoCount += Number(attachment.type === 'video')
        }
    }
    if (videoCount ? attachments.length !== 1 : attachments.length > communityUpload.imageCount) {
        return '이미지 최대 2장 또는 영상 1개만 첨부할 수 있어요.'
    }
}

function toPost(row: PostRow): Post {
    return {
        id: row.id,
        title: row.title,
        body: row.body,
        category: row.category,
        createdAt: row.created_at,
        author: { id: row.owner_id, nickname: row.author_name },
        media: row.media.map(({ path, type }) => ({
            id: path,
            storagePath: path,
            type,
            url: supabase.storage.from(mediaBucket).getPublicUrl(path).data.publicUrl,
        })),
        views: 0,
        likes: 0,
        commentCount: 0,
        liked: false,
        bookmarked: false,
    }
}

async function removeUnusedMedia(paths: string[]) {
    if (!paths.length) return
    // Storage 정책이 게시글에 연결된 파일의 삭제를 차단합니다.
    await supabase.storage.from(mediaBucket).remove(paths).catch(() => undefined)
}

export const communityApi = {
    // 공개 목록과 검색
    async list({ category, search, page }: Query): Promise<{ posts: Post[]; hasMore: boolean }> {
        const offset = (page - 1) * pageSize
        if (!Number.isSafeInteger(offset) || offset < 0 || offset > 2147483600) {
            return { posts: [], hasMore: false }
        }
        let request = supabase.from('community_posts').select(postColumns)
        if (category !== '전체') request = request.eq('category', category)
        const term = search.trim().slice(0, 100).replace(/[\\%_]/g, '\\$&')
        if (term) request = request.ilike('search_text', `%${term}%`)
        const { data, error } = await request
            .order('created_at', { ascending: false })
            .order('id')
            .range(offset, offset + pageSize)
            .returns<PostRow[]>()
        if (error) throw error
        return { posts: data.slice(0, pageSize).map(toPost), hasMore: data.length > pageSize }
    },
    async hot(): Promise<HotIssue[]> {
        return []
    },
    async detail(id: string): Promise<Post | null> {
        if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) return null
        const { data, error } = await supabase.from('community_posts')
            .select(postColumns)
            .eq('id', id)
            .maybeSingle<PostRow>()
        if (error) throw error
        return data ? toPost(data) : null
    },
    async comments(_id: string): Promise<Comment[]> {
        return []
    },
    async view(_id: string): Promise<void> {
        // 서버에서 중복 조회 방지 후 증가하도록 연결
    },
    async action(id: string, action: string, _body?: unknown): Promise<void> {
        if (action !== 'delete') throw new Error('아직 이 기능은 연결되지 않았어요.')
        const { data, error } = await supabase.rpc('community_delete_post', { p_id: id })
        if (error) throw new Error(error.message)
        if (Array.isArray(data)) await removeUnusedMedia(data)
    },
    // ⭐ 먼저 첨부를 올린 뒤 저장하고, 실패 시 사용하지 않는 파일을 정리합니다.
    async save(draft: Draft, id: string, editing: boolean): Promise<string> {
        const validation = validateCommunityAttachments(draft.attachments)
        if (validation) throw new Error(validation)
        const { data: { user }, error: authError } = await supabase.auth.getUser()
        if (authError || !user) throw new Error('로그인 후 게시글을 작성해 주세요.')

        const uploaded: string[] = []
        const paths: string[] = []
        try {
            for (const attachment of draft.attachments) {
                if (!(attachment instanceof File)) {
                    if (!attachment.storagePath) throw new Error('기존 첨부 파일의 위치를 확인하지 못했어요.')
                    paths.push(attachment.storagePath)
                    continue
                }
                const name = `${crypto.randomUUID()}.${communityUpload.extensions[attachment.type]}`
                const path = `${user.id}/${id}/${name}`
                uploaded.push(path)
                const { error } = await supabase.storage.from(mediaBucket).upload(path, attachment)
                if (error) throw new Error('첨부 파일을 올리지 못했어요. 다시 시도해 주세요.')
                paths.push(path)
            }
            const { data, error } = await supabase.rpc('community_save_post', {
                p_id: id,
                p_category: draft.category,
                p_title: draft.title,
                p_body: draft.body,
                p_paths: paths,
                p_edit: editing,
            })
            if (error) throw new Error(error.message)
            if (Array.isArray(data)) await removeUnusedMedia(data)
            return id
        } catch (error) {
            await removeUnusedMedia(uploaded)
            throw error
        }
    },
}
