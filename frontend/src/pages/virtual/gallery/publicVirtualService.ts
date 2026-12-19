import { supabase } from '../../../lib/supabase'

export type PublicVirtual = {
    id: string
    title: string
    artist_name: string
    poster: string
    like_count: number
    view_count: number
}

export type MyVirtualPublication = Pick<PublicVirtual, 'id' | 'title' | 'artist_name'>

type VirtualActivity = Pick<PublicVirtual, 'like_count' | 'view_count'> & {
    liked: boolean
}

// ⭐ 기존 갤러리 정렬 옵션을 공개 작품 조회에 연결
export const virtualGallerySorts = [
    { value: 'recommended', label: '추천순' },
    { value: 'popular', label: '인기순' },
    { value: 'views', label: '조회순' },
    { value: 'likes', label: '좋아요순' },
] as const

export const virtualGalleryPageSize = 24

type VirtualGallerySort = (typeof virtualGallerySorts)[number]['value']

type GalleryQuery = {
    p_query?: string
    p_sort?: VirtualGallerySort
    p_offset?: number
    p_id?: string
    p_related_to?: string
}

export async function listPublicVirtuals(query: GalleryQuery, signal: AbortSignal) {
    const { data, error } = await supabase
        .rpc('virtual_gallery_list', query)
        .abortSignal(signal)

    if (error || !Array.isArray(data)) throw error ?? new Error('갤러리 응답을 확인하지 못했어요.')
    return data as PublicVirtual[]
}

export async function getPublicVirtual(id: string | undefined, signal: AbortSignal) {
    if (!id || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) {
        return { work: undefined, relatedWorks: [] }
    }

    const [works, relatedWorks] = await Promise.all([
        listPublicVirtuals({ p_id: id }, signal),
        listPublicVirtuals({ p_related_to: id }, signal),
    ])
    return { work: works[0], relatedWorks }
}

export async function visitPublicVirtual(id: string, liked?: boolean, signal?: AbortSignal) {
    const request = supabase.rpc('virtual_gallery_visit', {
        p_id: id,
        p_liked: liked,
    })
    const { data, error } = await (signal ? request.abortSignal(signal) : request)
        .maybeSingle<VirtualActivity>()

    if (error || !data) throw error ?? new Error('공개 작품을 찾을 수 없어요.')
    return data
}

export async function listMyVirtualPublications() {
    const { data, error } = await supabase
        .rpc('virtual_my_publications')

    if (error || !Array.isArray(data)) throw error ?? new Error('공개 상태 응답을 확인하지 못했어요.')
    return data as MyVirtualPublication[]
}

// ⭐ 렌더링한 프레임은 상세 요청에서만 가져옵니다.
export async function getPublicMotion(id: string, signal: AbortSignal) {
    const { data, error } = await supabase.rpc('virtual_public_motion', { p_id: id }).abortSignal(signal)
    if (error || typeof data !== 'string' || !data.startsWith('data:image/webp;base64,')) return undefined
    return data
}

export async function publishVirtual(id: string, title: string, artistName: string, motionSheet: string) {
    const { error } = await supabase.rpc('virtual_publish_motion', {
        p_id: id,
        p_title: title,
        p_artist_name: artistName,
        p_motion_sheet: motionSheet,
    })
    if (error) throw error
}

export async function unpublishVirtual(id: string) {
    const { error } = await supabase.rpc('virtual_unpublish', { p_id: id })
    if (error) throw error
}
