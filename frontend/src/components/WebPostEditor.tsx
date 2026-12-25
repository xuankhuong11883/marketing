'use client'

/**
 * Soạn / sửa một BÀI VIẾT WEBSITE — bố cục WordPress:
 *   cột chính: tiêu đề, đường dẫn tĩnh, trình soạn trực quan, tóm tắt, SEO;
 *   cột phải : Đăng bài (website, trạng thái, lịch, nút), Chuyên mục, Thẻ, Ảnh đại diện.
 *
 * Ba mức lưu, giống WordPress + một bước của Hub:
 *   - "Lưu nháp"            : chỉ lưu ở Hub, website không đổi gì.
 *   - "Đẩy bản nháp lên web": tạo / cập nhật bài ở trạng thái NHÁP trên website (xem trước trên site thật).
 *   - "Đăng" / "Cập nhật"   : đăng công khai / đẩy chỗ sửa lên bài đang đăng.
 * Lịch đăng do Hub giữ — tới giờ máy chủ Hub mới đẩy lên.
 */
import { useRouter } from 'next/navigation'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Badge, Notice } from '@/components/Shell'
import RichEditor from '@/components/RichEditor'
import { WpBox } from '@/components/Wp'
import { api, errMsg, fmtTime } from '@/lib/api'
import { postPath, slugify, WEB_STATUS, type RemoteCategory, type SiteKindInfo, type WebPost, type WebSite } from '@/lib/web'

const toLocalInput = (iso: string | null) => {
  if (!iso) return ''
  const d = new Date(iso)
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
}

const EMPTY = {
  site_id: null as number | null, title: '', slug: '', content: '', excerpt: '', meta_title: '', meta_description: '',
  focus_keyword: '', cover_image: null as string | null, category_ids: [] as number[], tags: [] as string[],
}

export default function WebPostEditor({ postId, brandId }: { postId: number | null; brandId: number }) {
  const router = useRouter()
  const [sites, setSites] = useState<WebSite[]>([])
  const [kinds, setKinds] = useState<Record<string, SiteKindInfo>>({})
  const [form, setForm] = useState(EMPTY)
  const [post, setPost] = useState<WebPost | null>(null)
  const [scheduledAt, setScheduledAt] = useState('')
  const [editSchedule, setEditSchedule] = useState(false)
  const [scheduleDraft, setScheduleDraft] = useState('')
  const [editSlug, setEditSlug] = useState(false)
  const [cats, setCats] = useState<{ siteId: number; rows: RemoteCategory[]; error?: string } | null>(null)
  const [tagInput, setTagInput] = useState('')
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error' | 'warn' | 'info'; text: string } | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [dirty, setDirty] = useState(false)

  const set = <K extends keyof typeof EMPTY>(k: K, v: (typeof EMPTY)[K]) => { setForm((f) => ({ ...f, [k]: v })); setDirty(true) }

  const loadPost = useCallback(async () => {
    if (!postId) return
    const r = await api<{ data: WebPost }>(`/admin/web/posts/${postId}`)
    const p = r.data
    setPost(p)
    setForm({
      site_id: p.site_id, title: p.title, slug: p.slug, content: p.content, excerpt: p.excerpt, meta_title: p.meta_title,
      meta_description: p.meta_description, focus_keyword: p.focus_keyword, cover_image: p.cover_image,
      category_ids: p.category_ids ?? [], tags: p.tags ?? [],
    })
    setScheduledAt(toLocalInput(p.scheduled_at))
    setDirty(false)
  }, [postId])

  useEffect(() => {
    Promise.all([
      api<{ data: WebSite[] }>(`/admin/web/sites?brand_id=${brandId}`),
      api<{ data: { kinds: Record<string, SiteKindInfo> } }>('/admin/web/meta'),
      loadPost(),
    ]).then(([s, m]) => {
      const active = s.data.filter((x) => x.is_active)
      setSites(active)
      setKinds(m.data.kinds)
      // Bài mới + thương hiệu chỉ có một website ⇒ chọn sẵn
      if (!postId && active.length === 1) setForm((f) => ({ ...f, site_id: active[0]!.id }))
    }).catch((e) => setMsg({ kind: 'error', text: errMsg(e) }))
  }, [brandId, postId, loadPost])

  // Rời trang khi còn chỗ sửa chưa lưu ⇒ trình duyệt hỏi lại
  useEffect(() => {
    if (!dirty) return
    const h = (e: BeforeUnloadEvent) => { e.preventDefault() }
    window.addEventListener('beforeunload', h)
    return () => window.removeEventListener('beforeunload', h)
  }, [dirty])

  const site = sites.find((s) => s.id === form.site_id) ?? null
  const kind = site ? kinds[site.kind] : null

  useEffect(() => {
    if (!form.site_id) { setCats(null); return }
    const id = form.site_id
    setCats(null)
    api<{ data: RemoteCategory[] }>(`/admin/web/sites/${id}/categories`)
      .then((r) => setCats({ siteId: id, rows: r.data }))
      .catch((e) => setCats({ siteId: id, rows: [], error: errMsg(e) }))
  }, [form.site_id])

  const status = post?.status ?? 'draft'
  const isPublished = status === 'published'
  const locked = status === 'publishing'
  const isFuture = !!scheduledAt && new Date(scheduledAt).getTime() > Date.now()
  const slugShown = form.slug || slugify(form.title)

  function body(schedule: boolean) {
    return {
      ...form, brand_id: brandId, schedule,
      scheduled_at: schedule && scheduledAt ? new Date(scheduledAt).toISOString() : null,
    }
  }

  async function save(schedule: boolean): Promise<number> {
    const r = postId
      ? await api<{ data: { id: number } }>(`/admin/web/posts/${postId}`, { method: 'PUT', body: body(schedule) })
      : await api<{ data: { id: number } }>('/admin/web/posts', { body: body(schedule) })
    setDirty(false)
    return r.data.id
  }

  async function run(name: string, fn: () => Promise<void>) {
    setBusy(name); setMsg(null)
    try { await fn() } catch (e) { setMsg({ kind: 'error', text: errMsg(e) }); if (postId) loadPost().catch(() => {}) } finally { setBusy(null) }
  }

  const after = async (id: number, text: string) => {
    if (!postId) { router.replace(`/bai-viet/${id}`); return }
    await loadPost()
    setMsg({ kind: 'ok', text })
  }

  const onSaveDraft = () => run('save', async () => {
    const id = await save(false)
    await after(id, isPublished ? 'Đã lưu ở Hub. Bài trên website chưa đổi — bấm "Cập nhật" để đẩy lên.' : 'Đã lưu nháp.')
  })

  const onSchedule = () => run('schedule', async () => {
    const id = await save(true)
    await after(id, `Đã lên lịch đăng lúc ${fmtTime(new Date(scheduledAt).toISOString())}. Máy chủ Hub sẽ tự đẩy lên website đúng giờ.`)
  })

  const onPush = (mode: 'draft' | 'publish') => run(mode, async () => {
    if (!form.site_id) throw new Error('Chọn website để đăng.')
    const id = await save(false)
    const r = await api<{ data: WebPost }>(`/admin/web/posts/${id}/push`, { body: { mode } })
    await after(id, mode === 'draft'
      ? 'Đã đẩy bản nháp lên website — mở trang quản trị của website để xem trước.'
      : `${isPublished ? 'Đã cập nhật bài trên website.' : 'Đã đăng lên website.'}${r.data.remote_url ? ' ' + r.data.remote_url : ''}`)
  })

  const onDelete = () => run('delete', async () => {
    if (!postId) return
    if (!confirm(post?.remote_id ? 'Xoá bài khỏi Hub? Bài trên website KHÔNG bị xoá — gỡ trên website nếu cần.' : 'Xoá bài này?')) return
    await api(`/admin/web/posts/${postId}`, { method: 'DELETE' })
    setDirty(false)
    router.replace('/bai-viet')
  })

  async function uploadImage(file: File): Promise<string> {
    const fd = new FormData()
    fd.append('file', file)
    fd.append('brand_id', String(brandId))
    const r = await api<{ data: { url: string } }>('/admin/media', { form: fd })
    return r.data.url
  }

  const onCover = (file: File | undefined) => file && run('cover', async () => set('cover_image', await uploadImage(file)))

  function addTags(raw: string) {
    const add = raw.split(',').map((t) => t.trim().replace(/\s+/g, ' ')).filter(Boolean)
    if (!add.length) return
    set('tags', [...new Set([...form.tags, ...add])].slice(0, 30))
    setTagInput('')
  }

  const catTree = useMemo(() => {
    const rows = cats?.rows ?? []
    const out: Array<RemoteCategory & { depth: number }> = []
    const walk = (parent: number | null, depth: number) => {
      for (const c of rows.filter((x) => (x.parent_id ?? null) === parent)) { out.push({ ...c, depth }); walk(c.id, depth + 1) }
    }
    walk(null, 0)
    // Chuyên mục có cha không nằm trong danh sách vẫn phải hiện
    for (const c of rows) if (!out.some((o) => o.id === c.id)) out.push({ ...c, depth: 0 })
    return out
  }, [cats])

  const metaTitleLen = form.meta_title.length
  const metaDescLen = form.meta_description.length
  const serpTitle = form.meta_title || form.title || 'Tiêu đề bài viết'
  const serpUrl = site ? `${site.site_url.replace(/^https?:\/\//, '')}${postPath(site.kind, site.lang, slugShown || '…')}` : 'website…'
  const canPush = !!form.site_id && !locked && busy === null

  return (
    <div className="grid lg:grid-cols-[1fr_300px] gap-5 items-start">
      <div className="min-w-0 space-y-4">
        {msg && <Notice kind={msg.kind}>{msg.text}</Notice>}
        {post?.last_error && <Notice kind="error">Lần đẩy lên website gần nhất lỗi: {post.last_error}</Notice>}

        <div>
          <input className="wp-title" value={form.title} disabled={locked} onChange={(e) => set('title', e.target.value)} placeholder="Thêm tiêu đề" aria-label="Tiêu đề" />
          <div className="text-sm text-gray-600 mt-1.5 flex flex-wrap items-center gap-1.5">
            <span>Đường dẫn:</span>
            {editSlug ? (
              <>
                <input className="input !py-0.5 !w-auto min-w-[16rem]" value={form.slug} placeholder={slugify(form.title)}
                  onChange={(e) => set('slug', e.target.value)} />
                <button className="btn btn-sm" onClick={() => { set('slug', slugify(form.slug)); setEditSlug(false) }}>OK</button>
                <button className="wp-link" onClick={() => setEditSlug(false)}>Huỷ</button>
              </>
            ) : (
              <>
                {post?.remote_url && isPublished
                  ? <a className="wp-link break-all" href={post.remote_url} target="_blank" rel="noreferrer">{post.remote_url}</a>
                  : <span className="break-all">{site ? site.site_url : ''}{postPath(site?.kind, site?.lang, slugShown || '…')}</span>}
                {!locked && <button className="btn btn-sm" onClick={() => { setEditSlug(true); if (!form.slug) set('slug', slugify(form.title)) }}>Sửa</button>}
              </>
            )}
          </div>
          {isPublished && editSlug && <div className="text-xs text-amber-700 mt-1">Đổi đường dẫn của bài đang đăng: link cũ có thể không còn mở được nếu website không tự chuyển hướng.</div>}
        </div>

        <RichEditor value={form.content} onChange={(h) => set('content', h)} onUploadImage={uploadImage} disabled={locked}
          placeholder="Bắt đầu viết bài…" />

        <WpBox title="Tóm tắt (đoạn trích)">
          <textarea className="input" rows={3} maxLength={400} value={form.excerpt} disabled={locked} onChange={(e) => set('excerpt', e.target.value)}
            placeholder="Để trống thì website tự lấy đoạn đầu bài." />
          <div className="text-xs text-gray-500 mt-1">Hiện ở trang danh sách bài và khi chia sẻ link.</div>
        </WpBox>

        <WpBox title="SEO">
          <div className="border border-[#dcdcde] rounded p-3 mb-3 bg-white">
            <div className="text-xs text-gray-500 mb-1">Xem trước trên Google</div>
            <div className="text-xs text-[#1a0dab] opacity-70 truncate">{serpUrl}</div>
            <div className="text-[#1a0dab] text-lg leading-snug truncate">{serpTitle}</div>
            <div className="text-sm text-[#4d5156] line-clamp-2">{form.meta_description || form.excerpt || 'Mô tả sẽ lấy từ nội dung bài nếu để trống.'}</div>
          </div>
          <label className="label">Từ khoá chính</label>
          <input className="input mb-3" value={form.focus_keyword} disabled={locked} onChange={(e) => set('focus_keyword', e.target.value)} placeholder="vd. trà phật thủ" />
          <label className="label">Tiêu đề SEO <span className={metaTitleLen > 60 ? 'text-red-700' : 'text-gray-400'}>({metaTitleLen}/60)</span></label>
          <input className="input mb-3" value={form.meta_title} disabled={locked} onChange={(e) => set('meta_title', e.target.value)} placeholder="Để trống = dùng tiêu đề bài" />
          <label className="label">Mô tả SEO <span className={metaDescLen && (metaDescLen < 120 || metaDescLen > 160) ? 'text-amber-700' : 'text-gray-400'}>({metaDescLen} ký tự, nên 120–160)</span></label>
          <textarea className="input" rows={3} value={form.meta_description} disabled={locked} onChange={(e) => set('meta_description', e.target.value)} />
          {site?.kind === 'nocovy' && <div className="text-xs text-gray-500 mt-1">Nocovy giới hạn tiêu đề SEO 70 và mô tả 160 ký tự — phần dư bị cắt khi đăng.</div>}
        </WpBox>
      </div>

      {/* ── Cột phải ── */}
      <div className="space-y-4 lg:sticky lg:top-4">
        <WpBox title="Đăng bài" footer={
          <>
            {postId && !locked
              ? <button className="wp-link wp-link-danger text-sm" disabled={busy !== null} onClick={onDelete}>Xoá bài</button>
              : <span />}
            {!locked && (isFuture && !isPublished
              ? <button className="btn wp-btn-primary" disabled={!canPush} onClick={onSchedule}>{busy === 'schedule' ? 'Đang lưu…' : status === 'scheduled' ? 'Cập nhật lịch' : 'Lên lịch'}</button>
              : <button className="btn wp-btn-primary" disabled={!canPush} onClick={() => onPush('publish')}>
                  {busy === 'publish' ? 'Đang đăng…' : isPublished ? 'Cập nhật' : 'Đăng'}
                </button>)}
          </>
        }>
          <label className="label">Website</label>
          <select className="input mb-3" value={form.site_id ?? ''} disabled={locked || !!post?.remote_id}
            onChange={(e) => { set('site_id', e.target.value ? Number(e.target.value) : null); set('category_ids', []) }}>
            <option value="">— Chọn website —</option>
            {sites.map((s) => <option key={s.id} value={s.id}>{s.name}{s.lang !== 'vi' ? ` (${s.lang})` : ''}</option>)}
          </select>
          {sites.length === 0 && <div className="text-xs text-gray-500 mb-2">Thương hiệu này chưa kết nối website nào — quản trị viên thêm ở <a className="wp-link" href="/bai-viet/website">Website đã kết nối</a>.</div>}

          {!locked && (
            <div className="flex justify-between gap-2 mb-3">
              <button className="btn btn-sm" disabled={busy !== null} onClick={onSaveDraft}>{busy === 'save' ? 'Đang lưu…' : isPublished ? 'Lưu ở Hub' : 'Lưu nháp'}</button>
              {!isPublished && (
                <button className="btn btn-sm" disabled={!canPush} onClick={() => onPush('draft')} title="Tạo / cập nhật bản NHÁP trên website để xem trước, chưa công khai">
                  {busy === 'draft' ? 'Đang đẩy…' : 'Đẩy nháp lên web'}
                </button>
              )}
            </div>
          )}

          <div className="wp-misc"><span>📌 Trạng thái:</span><Badge {...(WEB_STATUS[status] ?? { label: status, color: '#888' })} />{dirty && <span className="text-xs text-amber-700">· chưa lưu</span>}</div>
          <div className="wp-misc flex-wrap">
            <span>📅</span>
            {isPublished
              ? <span>Đăng lúc <b>{fmtTime(post!.published_at)}</b></span>
              : <span>{isFuture ? <>Lên lịch: <b>{fmtTime(new Date(scheduledAt).toISOString())}</b></> : <>Đăng <b>ngay</b></>}</span>}
            {!isPublished && !locked && !editSchedule && (
              <button className="wp-link text-sm" onClick={() => { setScheduleDraft(scheduledAt); setEditSchedule(true) }}>Chỉnh sửa</button>
            )}
          </div>
          {editSchedule && (
            <div className="mt-1 mb-2">
              <input type="datetime-local" className="input mb-2" value={scheduleDraft} onChange={(e) => setScheduleDraft(e.target.value)} />
              <div className="flex gap-2 items-center">
                <button className="btn btn-sm" onClick={() => { setScheduledAt(scheduleDraft); setEditSchedule(false); setDirty(true) }}>OK</button>
                <button className="wp-link text-sm" onClick={() => setEditSchedule(false)}>Huỷ</button>
                {scheduledAt && <button className="wp-link text-sm ml-auto" onClick={() => { setScheduledAt(''); setEditSchedule(false); setDirty(true) }}>Đăng ngay</button>}
              </div>
            </div>
          )}
          {status === 'scheduled' && !isFuture && <div className="text-xs text-amber-700">Đã tới giờ — máy chủ sẽ đăng trong vòng một phút.</div>}
          {post?.remote_url && <div className="wp-misc"><span>🔗</span><a className="wp-link break-all" href={post.remote_url} target="_blank" rel="noreferrer">Xem trên website</a></div>}
          {post?.pushed_at && <div className="text-xs text-gray-500 mt-1">Đẩy lên website lần cuối {fmtTime(post.pushed_at)}</div>}
          {locked && <div className="text-xs text-blue-700 mt-2">Đang đẩy lên website…</div>}
        </WpBox>

        <WpBox title="Chuyên mục">
          {!form.site_id && <div className="text-gray-500">Chọn website để thấy chuyên mục của site đó.</div>}
          {form.site_id && !cats && <div className="text-gray-500">Đang tải…</div>}
          {cats?.error && <div className="text-red-700 text-xs">{cats.error}</div>}
          {cats && !cats.error && cats.rows.length === 0 && <div className="text-gray-500">Website chưa có chuyên mục nào.</div>}
          {catTree.length > 0 && (
            <div className="max-h-56 overflow-y-auto border border-[#dcdcde] p-2">
              {catTree.map((c) => (
                <label key={c.id} className="flex items-center gap-2 py-0.5 cursor-pointer" style={{ paddingLeft: c.depth * 16 }}>
                  <input type="checkbox" disabled={locked} checked={form.category_ids.includes(c.id)}
                    onChange={() => set('category_ids', form.category_ids.includes(c.id) ? form.category_ids.filter((x) => x !== c.id) : [...form.category_ids, c.id])} />
                  {c.name}
                </label>
              ))}
            </div>
          )}
          {site?.kind === 'phatthu' && <div className="text-xs text-gray-500 mt-1">Không chọn thì website xếp vào chuyên mục mặc định.</div>}
        </WpBox>

        {kind?.tags && (
          <WpBox title="Thẻ">
            <div className="flex gap-1">
              <input className="input" value={tagInput} disabled={locked} onChange={(e) => setTagInput(e.target.value)} placeholder="Thêm thẻ"
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addTags(tagInput) } }} />
              <button className="btn btn-sm" disabled={locked} onClick={() => addTags(tagInput)}>Thêm</button>
            </div>
            <div className="text-xs text-gray-500 mt-1">Phân cách các thẻ bằng dấu phẩy.</div>
            <div className="flex flex-wrap gap-1.5 mt-2">
              {form.tags.map((t) => (
                <span key={t} className="inline-flex items-center gap-1 text-xs bg-[#f0f0f1] rounded px-2 py-0.5">
                  {!locked && <button className="text-[#b32d2e]" title="Bỏ thẻ" onClick={() => set('tags', form.tags.filter((x) => x !== t))}>✕</button>}{t}
                </span>
              ))}
            </div>
          </WpBox>
        )}

        <WpBox title="Ảnh đại diện">
          {form.cover_image ? (
            <>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={form.cover_image} alt="" className="w-full border border-[#dcdcde]" />
              {!locked && <button className="wp-link wp-link-danger text-sm mt-2" onClick={() => set('cover_image', null)}>Xoá ảnh đại diện</button>}
            </>
          ) : (
            <label className={`wp-link text-sm ${locked ? 'pointer-events-none opacity-50' : ''}`}>
              {busy === 'cover' ? 'Đang tải lên…' : 'Đặt ảnh đại diện'}
              <input type="file" accept="image/*" className="hidden" onChange={(e) => { onCover(e.target.files?.[0]); e.target.value = '' }} />
            </label>
          )}
          <div className="text-xs text-gray-500 mt-1">Ảnh hiện khi chia sẻ link lên Facebook / Zalo. Khi đăng, ảnh được tải lên thư viện của website.</div>
        </WpBox>
      </div>
    </div>
  )
}
