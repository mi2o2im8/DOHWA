import { supabase } from '../../lib/supabase'

type ReadingChoice = { episode: number; scene: number; option: number }

export type StageReadingCheckpoint = {
    episode: number
    startEpisode: number
    scene: number
    line: number
    total: number
    turns: number
    scores: number[]
    history: ReadingChoice[]
    choice: number | null
}

const isIndex = (value: unknown): value is number =>
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

function isReadingChoice(value: unknown): value is ReadingChoice {
    if (!value || typeof value !== 'object') return false
    const choice = value as Partial<ReadingChoice>
    return isIndex(choice.episode) && isIndex(choice.scene) && isIndex(choice.option)
}

function isCheckpoint(value: unknown): value is StageReadingCheckpoint {
    if (!value || typeof value !== 'object') return false
    const checkpoint = value as Partial<StageReadingCheckpoint>
    return [
        checkpoint.episode, checkpoint.startEpisode, checkpoint.scene,
        checkpoint.line, checkpoint.total, checkpoint.turns,
    ].every(isIndex)
        && Array.isArray(checkpoint.scores) && checkpoint.scores.every(Number.isFinite)
        && Array.isArray(checkpoint.history) && checkpoint.history.every(isReadingChoice)
        && (checkpoint.choice === null || isIndex(checkpoint.choice))
}

export async function listStageReadingIds(viewer: string, signal: AbortSignal): Promise<string[]> {
    const { data, error } = await supabase.from('stage_reading_history')
        .select('publication_id')
        .eq('reader_id', viewer)
        .order('updated_at', { ascending: false })
        .order('publication_id')
        .limit(24)
        .abortSignal(signal)

    if (error) throw error
    return data.map((item) => item.publication_id)
}

export async function loadStageReading(viewer: string, id: string, version: string) {
    const { data, error } = await supabase.from('stage_reading_history')
        .select('checkpoint')
        .eq('reader_id', viewer)
        .eq('publication_id', id)
        .eq('publication_version', version)
        .maybeSingle()

    if (error) throw error
    return isCheckpoint(data?.checkpoint) ? data.checkpoint : undefined
}

export async function saveStageReading(
    viewer: string,
    id: string,
    version: string,
    checkpoint: StageReadingCheckpoint,
) {
    const { error } = await supabase.from('stage_reading_history').upsert({
        reader_id: viewer,
        publication_id: id,
        publication_version: version,
        checkpoint,
    }, { onConflict: 'reader_id,publication_id' })

    if (error) throw error
}

export async function listStageRecommendationIds(limit: number, signal: AbortSignal): Promise<string[]> {
    const { data, error } = await supabase.rpc('stage_recommended_publications', { p_limit: limit })
        .abortSignal(signal)

    if (error) throw error
    return (data as { id: string }[]).map((item) => item.id)
}
