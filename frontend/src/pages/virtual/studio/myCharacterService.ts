import { supabase } from '../../../lib/supabase'
import { canvas, createEditor, drawMotion, layerIds, loadImage } from './characterEditor'
import type { Editor, LayerId, Motion, Point } from './characterEditor'

type SavedLayer = {
    mask: string
    pivot: Point | null
    motion: Motion
}

type SavedRig = {
    version: 1
    source: string
    layers: Record<LayerId, SavedLayer>
}

export type CharacterSummary = {
    id: string
    thumbnail: string
    created_at: string
}

// ⭐ 렌더링에 쓰는 편집 상태를 같은 좌표계로 저장
function serializeCharacter(editor: Editor) {
    const layers = {} as SavedRig['layers']
    for (const layerId of layerIds) {
        const layer = editor.layers[layerId]
        layers[layerId] = {
            mask: layer.mask.toDataURL('image/png'),
            pivot: layer.pivot,
            motion: { ...layer.motion },
        }
    }

    const rig: SavedRig = {
        version: 1,
        source: editor.source.toDataURL('image/png'),
        layers,
    }

    if (JSON.stringify(rig).length > 8_900_000) {
        throw new Error('캐릭터 저장 용량을 초과했어요. 더 작은 이미지로 시도해 주세요.')
    }

    const frame = canvas(editor.source.width, editor.source.height)
    drawMotion(frame, editor, 0)
    const scale = 240 / Math.max(frame.width, frame.height)
    const thumbnail = canvas(
        Math.max(1, Math.round(frame.width * scale)),
        Math.max(1, Math.round(frame.height * scale)),
    )
    thumbnail.getContext('2d')!.drawImage(frame, 0, 0, thumbnail.width, thumbnail.height)

    return { thumbnail: thumbnail.toDataURL('image/webp', 0.85), rig }
}

export async function registerCharacter(id: string, editor: Editor) {
    const character = serializeCharacter(editor)
    const { data, error: authError } = await supabase.auth.getUser()
    if (authError || !data.user) {
        throw new Error('로그인한 뒤 캐릭터를 등록할 수 있어요.')
    }

    const { data: saved, error } = await supabase
        .from('my_characters')
        .upsert(
            {
                id,
                owner_id: data.user.id,
                ...character,
            },
            { onConflict: 'id', ignoreDuplicates: true },
        )
        .select('id')
        .maybeSingle()

    if (error) throw new Error('캐릭터를 등록하지 못했어요. 다시 시도해 주세요.')
    if (saved) return

    // 앞선 저장 요청은 성공했지만 응답이 끊긴 경우에도 같은 캐릭터를 사용
    const { data: existing, error: lookupError } = await supabase
        .from('my_characters')
        .select('id')
        .eq('id', id)
        .maybeSingle()

    if (lookupError || !existing) {
        throw new Error('등록 결과를 확인하지 못했어요. 다시 시도해 주세요.')
    }
}

// ⭐ 기존 행의 이미지와 리깅 설정만 저장
export async function updateMyCharacter(id: string, editor: Editor) {
    const { data, error } = await supabase
        .from('my_characters')
        .update(serializeCharacter(editor))
        .eq('id', id)
        .select('id')
        .maybeSingle()

    if (error || !data) {
        throw new Error('변경사항을 저장하지 못했어요. 다시 시도해 주세요.')
    }
}

export async function listMyCharacters(ownerId?: string) {
    const query = supabase
        .from('my_characters')
        .select('id, thumbnail, created_at')
        .order('created_at', { ascending: false })

    // ⭐ 스테이지에서 가져올 때는 편집기를 연 계정 기준으로 조회합니다.
    const { data, error } = await (ownerId ? query.eq('owner_id', ownerId) : query)
        .returns<CharacterSummary[]>()

    if (error) throw error
    return data
}

// ⭐ 웃음 리깅은 기본 그림과 움직임을 덮어쓰지 않고 따로 저장합니다.
export async function saveMyCharacterSmile(id: string, editor: Editor) {
    const { rig } = serializeCharacter(editor)
    const { data, error } = await supabase
        .from('my_characters')
        .update({ smile_rig: rig })
        .eq('id', id)
        .select('id')
        .maybeSingle()

    if (error || !data) throw new Error('웃음 표정을 저장하지 못했어요.')
}

// 웃음 편집을 처음 열 때는 기본 리깅을 편집 시작점으로 사용합니다.
export async function loadMyCharacter(id: string, face: 'default' | 'smile' = 'default') {
    if (face === 'smile') {
        const smile = await loadMyCharacterSmile(id)
        if (smile) return smile
    }

    const { data, error } = await supabase
        .from('my_characters')
        .select('rig')
        .eq('id', id)
        .single<{ rig: SavedRig }>()

    if (error || data.rig.version !== 1) {
        throw new Error('저장한 캐릭터를 열 수 없어요.')
    }

    return restoreRig(data.rig)
}

// 저장된 웃음만 반환합니다. 아직 저장하지 않았다면 선택 목록에 표시하지 않습니다.
export async function loadMyCharacterSmile(id: string) {
    const { data, error } = await supabase
        .from('my_characters')
        .select('smile_rig')
        .eq('id', id)
        .single<{ smile_rig: SavedRig | null }>()

    if (error) throw new Error('웃음 표정을 불러오지 못했어요.')
    return data.smile_rig ? restoreRig(data.smile_rig) : null
}

// 두 표정은 동일한 리깅 복원 과정을 사용합니다.
async function restoreRig(rig: SavedRig) {
    const image = await loadImage(rig.source)
    const editor = createEditor(image, rig.source)

    await Promise.all(layerIds.map(async (layerId) => {
        const saved = rig.layers[layerId]
        const mask = await loadImage(saved.mask)
        const layer = editor.layers[layerId]
        layer.mask.getContext('2d')!.drawImage(mask, 0, 0)
        layer.pivot = saved.pivot
        layer.motion = saved.motion
        layer.initial = {
            mask: layer.mask.getContext('2d')!.getImageData(0, 0, layer.mask.width, layer.mask.height),
            pivot: saved.pivot,
        }
    }))

    return editor
}
