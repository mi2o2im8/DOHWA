import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { Link } from 'react-router'
import { supabase } from '../../../lib/supabase'
import { artistFilters, filterKeys } from '../../artist/artistTypes'
import type { FilterKey } from '../../artist/artistTypes'

type ArtistDraft = Record<FilterKey, string[]> & { name: string; bio: string }

export default function ArtistRegistration({
    userId, nickname, bio,
}: {
    userId: string
    nickname: string
    bio: string
}) {
    const [draft, setDraft] = useState<ArtistDraft>()
    const [registered, setRegistered] = useState(false)
    const [pending, setPending] = useState(false)
    const [error, setError] = useState('')
    const [notice, setNotice] = useState('')

    // ⭐ 기존에 등록한 계정이면 한 프로필을 이어서 수정합니다.
    useEffect(() => {
        const controller = new AbortController()
        void supabase.from('artist_public_profiles')
            .select('name,bio,field,style,mood')
            .eq('id', userId)
            .abortSignal(controller.signal)
            .maybeSingle()
            .then(({ data, error }) => {
                if (controller.signal.aborted) return
                if (error) {
                    setError('작가 프로필을 불러오지 못했어요.')
                    return
                }
                setRegistered(Boolean(data))
                setDraft(data ?? { name: nickname, bio, field: [], style: [], mood: [] })
            })
        return () => controller.abort()
    }, [userId, nickname, bio])

    async function save(event: FormEvent<HTMLFormElement>) {
        event.preventDefault()
        if (!draft || pending) return
        const name = draft.name.trim()
        if (!name) {
            setError('공개 작가명을 입력해 주세요.')
            return
        }
        setPending(true)
        setError('')
        setNotice('')
        try {
            const { error } = await supabase.from('artist_public_profiles')
                .upsert({ ...draft, name, bio: draft.bio.trim(), id: userId }, { onConflict: 'id' })
            if (error) throw error
            setRegistered(true)
            setNotice('작가 프로필을 저장했어요.')
        } catch {
            setError('작가 프로필을 저장하지 못했어요. 다시 시도해 주세요.')
        } finally {
            setPending(false)
        }
    }

    return (
        <main className="mypage">
            <div className="mypage-registration">
                <Link className="mypage-action" to="/mypage">← 마이페이지</Link>
                <section className="mypage-panel">
                    <h1>{registered ? '작가 프로필 수정' : '작가 프로필 공개 등록'}</h1>
                    {error && <p role="alert">{error}</p>}
                    {!draft && !error && <p role="status">작가 프로필을 불러오는 중이에요.</p>}
                    {draft && (
                        <form onSubmit={save}>
                            <fieldset className="mypage-registration-fields" disabled={pending}>
                                <label>작가명
                                    <input required maxLength={80} value={draft.name}
                                        onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
                                </label>
                                <label>소개
                                    <textarea maxLength={1000} value={draft.bio}
                                        onChange={(event) => setDraft({ ...draft, bio: event.target.value })} />
                                </label>
                                {filterKeys.map((key) => (
                                    <fieldset key={key} className="mypage-registration-options">
                                        <legend>{artistFilters[key].label}</legend>
                                        {artistFilters[key].options.map((option) => (
                                            <label key={option}>
                                                <input type="checkbox" checked={draft[key].includes(option)}
                                                    onChange={(event) => {
                                                        const values = event.target.checked
                                                            ? [...draft[key], option]
                                                            : draft[key].filter((value) => value !== option)
                                                        setDraft({ ...draft, [key]: values })
                                                    }} />
                                                {option}
                                            </label>
                                        ))}
                                    </fieldset>
                                ))}
                                <div className="mypage-actions">
                                    <button type="submit" className="mypage-action mypage-action-primary">
                                        {pending ? '저장 중…' : registered ? '변경 저장' : '공개 등록'}
                                    </button>
                                    {registered && (
                                        <Link className="mypage-action" to={`/artist/${userId}`}>작가 페이지 보기</Link>
                                    )}
                                </div>
                            </fieldset>
                        </form>
                    )}
                    {notice && <p role="status">{notice}</p>}
                </section>
            </div>
        </main>
    )
}
