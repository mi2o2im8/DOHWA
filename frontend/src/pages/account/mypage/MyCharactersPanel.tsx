import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import {
    listMyVirtualPublications,
    publishVirtual,
    unpublishVirtual,
} from '../../virtual/gallery/publicVirtualService'
import type { MyVirtualPublication } from '../../virtual/gallery/publicVirtualService'
import { Link } from 'react-router'
import { drawMotion } from '../../virtual/studio/characterEditor'
import type { Editor } from '../../virtual/studio/characterEditor'
import { renderPublicMotion } from '../../virtual/studio/renderPublicMotion'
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

export default function MyCharactersPanel({ artistName }: { artistName: string }) {
    const [characters, setCharacters] = useState<CharacterSummary[]>()
    const [listFailed, setListFailed] = useState(false)
    const [attempt, setAttempt] = useState(0)
    const viewer = useRef<HTMLDialogElement>(null)
    const [selection, setSelection] = useState<string>()
    const [preview, setPreview] = useState<{ id: string; editor?: Editor }>()
    const [publicationList, setPublicationList] = useState<MyVirtualPublication[] | null>()
    const [publicationAttempt, setPublicationAttempt] = useState(0)
    const publicationDialog = useRef<HTMLDialogElement>(null)
    const [publication, setPublication] = useState<MyVirtualPublication>()
    const [publicationMode, setPublicationMode] = useState<'edit' | 'hide'>('edit')
    const [savingPublication, setSavingPublication] = useState(false)
    const [publicationError, setPublicationError] = useState('')
    const [publicationNotice, setPublicationNotice] = useState('')

    useEffect(() => {
        let active = true
        void listMyVirtualPublications().then(
            (items) => { if (active) setPublicationList(items) },
            () => { if (active) setPublicationList(null) },
        )
        return () => { active = false }
    }, [publicationAttempt])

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

    // ⭐ 등록한 캐릭터는 소유자가 공개를 선택한 뒤에만 갤러리에 표시합니다.
    function openPublication(id: string, current?: MyVirtualPublication, hide = false) {
        setPublication(current ?? { id, title: '', artist_name: artistName })
        setPublicationMode(hide ? 'hide' : 'edit')
        setPublicationError('')
        setPublicationNotice('')
        publicationDialog.current?.showModal()
    }

    async function savePublication(event: FormEvent<HTMLFormElement>) {
        event.preventDefault()
        if (!publication || savingPublication) return
        const hidden = publicationMode === 'hide'
        const updated = {
            ...publication,
            title: publication.title.trim(),
            artist_name: publication.artist_name.trim(),
        }
        if (!hidden && (!updated.title || !updated.artist_name)) {
            setPublicationError('작품명과 작가명을 입력해 주세요.')
            return
        }

        setSavingPublication(true)
        setPublicationError('')
        try {
            if (hidden) await unpublishVirtual(updated.id)
            else {
                // ⭐ 현재 저장된 설정으로 공개 움직임을 생성합니다.
                const motionSheet = await renderPublicMotion(updated.id)
                await publishVirtual(updated.id, updated.title, updated.artist_name, motionSheet)
            }

            setPublicationList((items) => {
                const otherItems = (items ?? []).filter((item) => item.id !== updated.id)
                return hidden ? otherItems : [...otherItems, updated]
            })
            setPublicationNotice(hidden ? '버추얼을 비공개로 전환했어요.' : '갤러리에 버추얼을 공개했어요.')
            publicationDialog.current?.close()
        } catch {
            setPublicationError('공개 상태를 저장하지 못했어요. 다시 시도해 주세요.')
        } finally {
            setSavingPublication(false)
        }
    }

    return (
        <>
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
            {publicationNotice && <p role="status">{publicationNotice}</p>}
            {publicationList === null && (
                <div role="status">
                    <p>버추얼 공개 상태를 불러오지 못했어요.</p>
                    <button type="button" className="mypage-action" onClick={() => {
                        setPublicationList(undefined)
                        setPublicationAttempt((previous) => previous + 1)
                    }}>
                        다시 시도
                    </button>
                </div>
            )}
            {Boolean(characters?.length) && (
                <ul className="dohwa-my-characters">
                    {characters?.map(({ id, thumbnail, created_at }) => {
                        const current = publicationList?.find((item) => item.id === id)
                        return (
                            <li key={id} className="dohwa-my-character-card">
                                {/* ⭐ 표지 크기가 달라도 카드의 이미지 영역을 고정합니다. */}
                                <div className="dohwa-my-character-cover">
                                    <img src={thumbnail} alt="등록한 캐릭터 대표 이미지" loading="lazy" />
                                </div>
                                <div className="dohwa-my-character-info">
                                    <h2>{current?.title || '마이캐릭터'}</h2>
                                    <time dateTime={created_at}>
                                        {new Date(created_at).toLocaleDateString('ko-KR')}
                                    </time>
                                </div>

                                {/* 기본 캐릭터와 스토리에서 쓸 웃음 표정은 각각 편집합니다. */}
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
                                    <Link
                                        className="mypage-action"
                                        to={`/virtual/create?edit=${encodeURIComponent(id)}&face=smile`}
                                    >
                                        웃음 표정 편집
                                    </Link>
                                </div>

                                {/* ⭐ 갤러리 관리만 펼쳐서 공개 관련 작업을 확인합니다. */}
                                {publicationList && (
                                    <details className="dohwa-my-character-gallery">
                                        <summary>
                                            갤러리 관리 <span>{current ? '공개' : '미공개'}</span>
                                        </summary>
                                        <div className="dohwa-my-character-gallery-actions">
                                            <button
                                                type="button"
                                                className="mypage-action"
                                                aria-haspopup="dialog"
                                                onClick={() => openPublication(id, current)}
                                            >
                                                {current ? '공개 정보 수정' : '갤러리에 공개'}
                                            </button>
                                            {current && (
                                                <>
                                                    <Link className="mypage-action" to={`/virtual/${id}`}>
                                                        공개 작품 보기
                                                    </Link>
                                                    <button
                                                        type="button"
                                                        className="mypage-action"
                                                        aria-haspopup="dialog"
                                                        onClick={() => openPublication(id, current, true)}
                                                    >
                                                        비공개로 전환
                                                    </button>
                                                </>
                                            )}
                                        </div>
                                    </details>
                                )}
                            </li>
                        )
                    })}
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
            <dialog
                ref={publicationDialog}
                className="dohwa-my-character-viewer"
                aria-labelledby="dohwa-virtual-publication-title"
                onCancel={(event) => { if (savingPublication) event.preventDefault() }}
            >
                {publication && (
                    <form className="dohwa-virtual-publication-form" onSubmit={savePublication}>
                        <h2 id="dohwa-virtual-publication-title">
                            {publicationMode === 'hide' ? '버추얼 비공개 전환' : '버추얼 갤러리 공개'}
                        </h2>
                        {publicationMode === 'hide' ? (
                            <p>작품이 갤러리에서 내려가고 기존 조회수와 좋아요가 삭제돼요.</p>
                        ) : (
                            <>
                                <p>작품명과 작가명이 표시되고, 저장한 기본 움직임이 공개 상세에서 재생돼요.</p>
                                <label>
                                    작품명
                                    <input
                                        value={publication.title}
                                        required
                                        maxLength={80}
                                        onChange={(event) => setPublication({
                                            ...publication,
                                            title: event.target.value,
                                        })}
                                    />
                                </label>
                                <label>
                                    작가명
                                    <input
                                        value={publication.artist_name}
                                        required
                                        maxLength={80}
                                        onChange={(event) => setPublication({
                                            ...publication,
                                            artist_name: event.target.value,
                                        })}
                                    />
                                </label>
                            </>
                        )}
                        {publicationError && <p role="alert">{publicationError}</p>}
                        <div className="dohwa-my-character-actions">
                            <button
                                type="submit"
                                className="mypage-action mypage-action-primary"
                                disabled={savingPublication}
                            >
                                {savingPublication ? '저장 중…' : (
                                    publicationMode === 'hide' ? '비공개로 전환' : '공개 정보 저장'
                                )}
                            </button>
                            <button
                                type="button"
                                className="mypage-action"
                                disabled={savingPublication}
                                onClick={() => publicationDialog.current?.close()}
                            >
                                닫기
                            </button>
                        </div>
                    </form>
                )}
            </dialog>
        </>
    )
}
