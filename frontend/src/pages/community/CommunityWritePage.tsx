import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { Link, Navigate, useLocation, useNavigate, useParams } from 'react-router'
import { categories } from './communityTypes'
import type { Media, Post } from './communityTypes'
import { communityApi, communityUpload, validateCommunityAttachments } from './communityApi'
import { useCommunityUser } from './communityParts'
import './CommunityPage.css'
import './CommunityWritePage.css'

type Attachment = { key: string; source: File | Media; url: string; video: boolean }

// ⭐ 작성 및 수정 공통 폼
export default function CommunityWritePage() {
    const { postId } = useParams()
    const user = useCommunityUser()
    const navigate = useNavigate()
    const location = useLocation()
    const [category, setCategory] = useState<Post['category']>('일러스트')
    const [title, setTitle] = useState('')
    const [body, setBody] = useState('')
    const [attachments, setAttachments] = useState<Attachment[]>([])
    const [status, setStatus] = useState(postId ? 'loading' : 'ready')
    const [notice, setNotice] = useState('')
    const [busy, setBusy] = useState(false)
    const lock = useRef(false)
    const draftId = useRef<string | undefined>(undefined)
    const urls = useRef(new Set<string>())
    const previousPath = location.state?.from
    const from = typeof previousPath === 'string' &&
        previousPath.startsWith('/community')
        ? previousPath
        : '/community'
    const cancel = postId ? `/community/${postId}` : from

    useEffect(() => {
        const created = urls.current
        return () => {
            created.forEach(url => URL.revokeObjectURL(url));
            created.clear()
        }
    }, [])

    useEffect(() => {
        if (!postId || !user) return
        let active = true
        setStatus('loading')
        communityApi.detail(postId).then(post => {
            if (!active) return
            if (!post || post.author.id !== user) {
                setStatus('denied');
                return
            }
            setCategory(post.category)
            setTitle(post.title)
            setBody(post.body)
            setAttachments(post.media.map(media => ({
                key: media.id,
                source: media,
                url: media.url,
                video: media.type === 'video',
            })))
            setStatus('ready')
        }).catch(() => {
            if (active) setStatus('error')
        })
        return () => {
            active = false
        }
    }, [postId, user])

    // ⭐ 미리보기 생성 전에 새 파일과 기존 첨부를 함께 검사
    const addFiles = (files: FileList | null) => {
        const picked = Array.from(files ?? [])
        if (!picked.length || lock.current) return

        const message = validateCommunityAttachments([
            ...attachments.map(item => item.source),
            ...picked,
        ])
        if (message) {
            setNotice(message)
            return
        }

        const additions = picked.map(file => {
            const url = URL.createObjectURL(file)
            urls.current.add(url)
            return { key: url, source: file, url, video: file.type.startsWith('video/') }
        })
        setNotice('')
        setAttachments(items => [...items, ...additions])
    }

    const remove = (item: Attachment) => {
        if (urls.current.delete(item.url)) URL.revokeObjectURL(item.url)
        setAttachments(items => items.filter(entry => entry.key !== item.key))
        setNotice('')
    }

    const move = (index: number, offset: number) => {
        setAttachments(items => {
            const next = [...items]
            const target = index + offset
            if (target < 0 || target >= next.length) return items
            const [item] = next.splice(index, 1)
            next.splice(target, 0, item)
            return next
        })
    }

    const submit = async (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault()
        if (lock.current || !user || status !== 'ready') return
        if (!title.trim() || !body.trim()) {
            setNotice('제목과 내용을 입력해 주세요.');
            return
        }
        lock.current = true
        setBusy(true)
        setNotice('')
        try {
            const draft = {
                category,
                title: title.trim(),
                body: body.trim(),
                attachments: attachments.map(item => item.source),
            }
            const id = postId ?? (draftId.current ??= crypto.randomUUID())
            await communityApi.save(draft, id, Boolean(postId))
            navigate(`/community/${id}`, { replace: true, state: { from } })
        } catch (error) {
            setNotice(error instanceof Error ? error.message : '저장하지 못했어요.')
        }
        finally {
            lock.current = false;
            setBusy(false)
        }
    }

    const statusMessage = status === 'loading'
        ? '불러오는 중...'
        : status === 'denied'
            ? '게시글이 없거나 수정 권한이 없어요.'
            : '게시글을 불러오지 못했어요.'

    if (user === undefined) return <div
        role="main"
        className="dc dc-write"
    >
        로그인 확인 중...
    </div>
    if (!user) return <Navigate
        to="/login"
        replace
        state={{ from: location.pathname }}
    />
    return (
        <div
            role="main"
            className="dc dc-write"
        >
            {/* 글쓰기 제목과 목록 복귀 */}
            <header className="dc-write-header">
                <Link className="dc-write-back" to={cancel} state={{ from }} aria-label="돌아가기">
                    ←
                </Link>
                <h1>{postId ? '게시글 수정' : '게시글 작성'}</h1>
            </header>
            {status !== 'ready' ? (
                <p>{statusMessage}</p>
            ) : (
                <form
                    className="dc-form"
                    onSubmit={submit}
                    aria-busy={busy}
                >
                    <fieldset disabled={busy} className="dc-write-fields">
                        {/* 카테고리, 제목 및 내용 */}
                        <label>
                            카테고리
                            <select
                                value={category}
                                onChange={event => setCategory(event.target.value as Post['category'])}
                            >
                                {categories.slice(1).map(item => <option key={item}>{item}</option>)}
                            </select>
                        </label>
                        <label>
                            제목
                            <input
                                required
                                maxLength={communityUpload.titleLength}
                                value={title}
                                onChange={event => setTitle(event.target.value)}
                            />
                            <small className="dc-write-counter">{title.length} / {communityUpload.titleLength}</small>
                        </label>
                        <label>
                            내용
                            <textarea
                                required
                                maxLength={communityUpload.bodyLength}
                                value={body}
                                onChange={event => setBody(event.target.value)}
                            />
                            <small className="dc-write-counter">{body.length} / {communityUpload.bodyLength}</small>
                        </label>

                        {/* 이미지·영상 첨부, 정렬 및 삭제 */}
                        <div className="dc-write-attachment-picker">
                            <h2>이미지 및 동영상 첨부</h2>
                            <p id="dc-write-upload-limits">
                                이미지 JPG·PNG·WebP 최대 2장, 장당 1MB 또는 영상 MP4·WebM 1개, 5MB
                            </p>
                            <label className="dc-write-choose">
                                첨부 파일 선택
                                <input
                                    type="file"
                                    accept={Object.keys(communityUpload.extensions).join(',')}
                                    aria-describedby="dc-write-upload-limits"
                                    multiple
                                    onChange={event => {
                                        addFiles(event.target.files)
                                        event.target.value = ''
                                    }}
                                />
                            </label>
                        </div>
                        {attachments.length > 0 && <div className="dc-attachments">
                            {attachments.map((item, index) => (
                                <div key={item.key}>
                                    {item.video ? <video
                                        src={item.url}
                                        controls
                                        playsInline
                                    /> : <img
                                        src={item.url}
                                        alt={`첨부 ${index + 1}`}
                                    />}
                                    <div className="dc-controls">
                                        <button
                                            type="button"
                                            disabled={index === 0}
                                            onClick={() => move(index, -1)}
                                        >
                                            앞으로
                                        </button>
                                        <button
                                            type="button"
                                            disabled={index === attachments.length - 1}
                                            onClick={() => move(index, 1)}
                                        >
                                            뒤로
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => remove(item)}
                                        >
                                            삭제
                                        </button>
                                    </div>
                                </div>
                            ))}
                        </div>}
                    </fieldset>
                    {/* 등록 상태 및 폼 제출 */}
                    {notice && <p className="dc-write-notice" role="alert">{notice}</p>}
                    {busy && <p className="dc-write-notice" role="status">게시글을 저장하고 있어요.</p>}
                    <div className="dc-end">
                        <button type="button" disabled={busy} onClick={() => navigate(cancel, { state: { from } })}>
                            작성 취소
                        </button>
                        <button
                            type="submit"
                            className="dc-primary"
                            disabled={busy}
                        >
                            {busy ? '처리 중...' : postId ? '수정하기' : '등록하기'}
                        </button>
                    </div>
                </form>
            )}
        </div>
    )
}
