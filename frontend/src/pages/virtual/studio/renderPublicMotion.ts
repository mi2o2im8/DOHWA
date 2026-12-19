import { publicMotion } from '../gallery/publicMotionFormat'
import { canvas, drawMotion } from './characterEditor'
import type { Editor } from './characterEditor'
import { loadMyCharacter } from './myCharacterService'

// ⭐ 저장된 기본 움직임을 렌더링합니다. 공개본에 원본 이미지나 레이어를 전달하지 않습니다.
export async function renderPublicMotion(id: string) {
    return renderRigMotion(await loadMyCharacter(id))
}

// 이미 불러온 리깅도 공개 가능한 프레임 시트로 변환합니다.
export async function renderRigMotion(editor: Editor) {
    const { columns, rows, fps, maxSize } = publicMotion
    const frame = canvas(editor.source.width, editor.source.height)
    const size = 192
    const sheet = canvas(size * columns, size * rows)
    const context = sheet.getContext('2d')
    if (!context) throw new Error('움직임 미리보기를 만들 수 없어요.')

    const scale = size / Math.max(frame.width, frame.height)
    const width = frame.width * scale
    const height = frame.height * scale

    for (let index = 0; index < columns * rows; index += 1) {
        drawMotion(frame, editor, index / fps)
        const x = (index % columns) * size + (size - width) / 2
        const y = Math.floor(index / columns) * size + (size - height) / 2
        context.drawImage(frame, x, y, width, height)

        // 여러 프레임을 그리는 동안에도 저장 중 상태를 표시합니다.
        if (index % columns === columns - 1) {
            await new Promise<void>((resolve) => window.setTimeout(resolve, 0))
        }
    }

    for (const quality of [0.78, 0.58, 0.38]) {
        const image = sheet.toDataURL('image/webp', quality)
        if (/^data:image\/webp;base64,/.test(image) && image.length <= maxSize) return image
    }

    // 큰 그림은 프레임 배치를 유지한 채 마지막으로 해상도를 줄입니다.
    const smallerSheet = canvas(128 * columns, 128 * rows)
    smallerSheet.getContext('2d')?.drawImage(sheet, 0, 0, smallerSheet.width, smallerSheet.height)
    const image = smallerSheet.toDataURL('image/webp', 0.6)
    if (/^data:image\/webp;base64,/.test(image) && image.length <= maxSize) return image
    throw new Error('움직임 미리보기 용량을 줄일 수 없어요.')
}
