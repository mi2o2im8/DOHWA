import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import { drawMotion } from '../../virtual/studio/characterEditor'
import type { Editor } from '../../virtual/studio/characterEditor'
import { listMyCharacters, loadMyCharacter } from '../../virtual/studio/myCharacterService'
import type { CharacterSummary } from '../../virtual/studio/myCharacterService'

// ⭐ 등록 당시의 리깅 데이터를 기존 제작 미리보기와 같은 방식으로 재생
function CharacterPreview({ editor }: { editor: Editor }) {
    const preview = useRef<HTMLCanvasElement>(null)

    useEffect(() => {
        const target = preview.current
        if (!target) return

        const start = performance.now()
        let frame = 0
        let lastDraw = -Infinity

        function animate(now: number) {
            if (target && now - lastDraw >= 30) {
                drawMotion(target, editor, (now - start) / 1000)
                lastDraw = now
            }
            frame = requestAnimationFrame(animate)
        }

        frame = requestAnimationFrame(animate)
        return () => cancelAnimationFrame(frame)
    }, [editor])

    return (
        <canvas
            ref={preview}
            width={editor.source.width}
            height={editor.source.height}
            aria-label="등록한 캐릭터 움직임"
        />
    )
}

export default function MyCharactersPanel() {
    const [characters, setCharacters] = useState<CharacterSummary[]>()
    const [listFailed, setListFailed] = useState(false)
    const [attempt, setAttempt] = useState(0)
    const viewer = useRef<HTMLDialogElement>(null)
    const [selection, setSelection] = useState<string>()
    const [preview, setPreview] = useState<{ id: string; editor?: Editor }>()

    useEffect(() => {
        let active = true
        void listMyCharacters().then(
            (items) => { if (active) setCharacters(items) },
            () => { if (active) setListFailed(true) },
        )
        return () => { active = false }
    }, [attempt])

    useEffect(() => {
        if (!selection) return
        let active = true
        void loadMyCharacter(selection).then(
            (editor) => { if (active) setPreview({ id: selection, editor }) },
            () => { if (active) setPreview({ id: selection }) },
        )
        return () => { active = false }
    }, [selection])

    return (
        <>
            <Link className="mypage-action" to="/virtual/create">마이캐릭터 만들기</Link>
            {listFailed && (
                <div role="status">
                    <p>마이캐릭터를 불러오지 못했어요.</p>
                    <button type="button" className="mypage-action" onClick={() => {
                        setListFailed(false)
                        setAttempt((previous) => previous + 1)
                    }}>
                        다시 시도
                    </button>
                </div>
            )}
            {!listFailed && !characters && <p role="status">마이캐릭터를 불러오는 중이에요.</p>}
            {characters?.length === 0 && <p className="mypage-empty">등록한 캐릭터가 없어요.</p>}
            {Boolean(characters?.length) && (
                <ul className="dohwa-my-characters">
                    {characters?.map(({ id, thumbnail, created_at }) => (
                        <li key={id}>
                            <img src={thumbnail} alt="등록한 캐릭터 대표 이미지" />
                            <time dateTime={created_at}>
                                {new Date(created_at).toLocaleString('ko-KR')}
                            </time>
                            <div className="dohwa-my-character-actions">
                                <button
                                    type="button"
                                    className="mypage-action"
                                    aria-haspopup="dialog"
                                    onClick={() => {
                                        setPreview(undefined)
                                        setSelection(id)
                                        viewer.current?.showModal()
                                    }}
                                >
                                    움직임 보기
                                </button>
                                <Link
                                    className="mypage-action"
                                    to={`/virtual/create?edit=${encodeURIComponent(id)}`}
                                >
                                    수정하기
                                </Link>
                            </div>
                        </li>
                    ))}
                </ul>
            )}
            <dialog
                ref={viewer}
                className="dohwa-my-character-viewer"
                aria-labelledby="dohwa-my-character-viewer-title"
                onClose={() => {
                    setSelection(undefined)
                    setPreview(undefined)
                }}
            >
                <h2 id="dohwa-my-character-viewer-title">캐릭터 움직임</h2>
                {selection && preview?.id !== selection && (
                    <p role="status">움직임을 불러오는 중이에요.</p>
                )}
                {selection && preview?.id === selection && (
                    preview.editor
                        ? <CharacterPreview editor={preview.editor} />
                        : <p role="alert">움직임을 불러오지 못했어요. 미리보기를 다시 열어 주세요.</p>
                )}
                <form method="dialog">
                    <button type="submit" className="mypage-action">닫기</button>
                </form>
            </dialog>
        </>
    )
}
