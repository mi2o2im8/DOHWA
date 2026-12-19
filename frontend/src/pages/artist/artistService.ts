import { supabase } from '../../lib/supabase'
import { stageCover, stagePublicationUrl } from '../stage/stageWorks'
import type { Artist, ArtistWork, FilterKey } from './artistTypes'

export const artistPageSize = 12

export type ArtistSearch = Record<FilterKey, string> & { query: string; id?: string }

type ArtistRow = Omit<Artist, 'tags' | 'categories'> & Record<FilterKey, string[]>

export function artistWorkUrl({ kind, id }: ArtistWork) {
    return kind === 'virtual' ? `/virtual/${id}` : stagePublicationUrl(id)
}

export const artistWorkImage = stageCover

// ⭐ 공개 프로필과 발행본을 묶은 결과만 읽습니다.
export async function fetchArtists(search: ArtistSearch, offset: number, signal: AbortSignal) {
    if (search.id && !/^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i.test(search.id)) {
        return { artists: [], hasMore: false }
    }

    const { data, error } = await supabase.rpc('artist_directory', {
        p_id: search.id,
        p_query: search.query,
        p_field: search.field,
        p_style: search.style,
        p_mood: search.mood,
        p_offset: offset,
    }).abortSignal(signal)

    if (error) throw error

    const rows = (data ?? []) as ArtistRow[]
    const artists = rows.slice(0, artistPageSize).map(({ field, style, mood, ...row }) => ({
        ...row,
        tags: [...new Set([...field, ...style, ...mood])],
        categories: { field, style, mood },
    }))

    return { artists, hasMore: rows.length > artistPageSize }
}
