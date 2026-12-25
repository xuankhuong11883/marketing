'use client'

/**
 * Soạn / sửa một bài đăng cho MỘT thương hiệu — bố cục kiểu WordPress:
 * cột chính (tiêu đề lớn, trình soạn có thanh công cụ + thanh trạng thái, hộp
 * ảnh/video/link, tiến độ đăng) và cột phải (hộp "Đăng bài", "Tài khoản đăng"
 * như hộp chuyên mục, "AI soạn bài").
 *
 * Mỗi tài khoản được chọn có bản chữ + link RIÊNG (để trống = dùng nội dung
 * chung). AI soạn mỗi tài khoản một góc viết khác nhau — hai Page cùng nền
 * tảng mà đăng chữ giống hệt nhau thì nền tảng hạ phân phối cả hai.
 *
 * Định dạng chữ (đậm / nghiêng) là ký tự Unicode vì mạng xã hội chỉ nhận chữ
 * thuần — xem lib/textFormat.ts. Thao tác trên thanh công cụ đi qua
 * `execCommand('insertText')` để Ctrl+Z vẫn hoàn tác được.
 *
 * "Đăng ngay" không đăng liền một mạch: máy chủ xếp hàng, mỗi tài khoản cách
 * nhau vài phút, xen kẽ nền tảng.
 */
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Badge, Notice } from '@/components/Shell'
import { WpBox } from '@/components/Wp'
import { api, errMsg, fmtTime, fmtVnd, PLATFORM_COLOR, PLATFORM_LABEL, POST_STATUS, TARGET_STATUS } from '@/lib/api'
import { finalText, firstCommentText, LINK_PLACEMENT_LABEL, mediaProblem, xWeightedLength, type PlatformCaps } from '@/lib/social'
import { countWords, toggleList, toggleStyle, toPlain } from '@/lib/textFormat'

interface Account { id: number; platform: string; name: string; is_active: boolean; meta: Record<string, any>; today_posts?: number }
interface Target {
  id: number; account_id: number; platform: string; account_name: string; caption: string | null; link_url: string | null
  status: string; run_at: string | null; error: string | null; permalink: string | null; published_at: string | null
}

const GOALS = [
  { v: 'sell', l: 'Bán hàng' }, { v: 'educate', l: 'Chia sẻ kiến thức' }, { v: 'engage', l: 'Tăng tương tác' }, { v: 'announce', l: 'Thông báo' },
]
const STYLES = [
  { v: '', l: 'Tự chọn' }, { v: 'review', l: 'Review trải nghiệm' }, { v: 'storytelling', l: 'Kể chuyện' }, { v: 'pas', l: 'Nỗi đau → giải pháp' },
  { v: 'tips', l: 'Mẹo hay' }, { v: 'comparison', l: 'So sánh trước–sau' }, { v: 'video_script', l: 'Kịch bản video ngắn' },
  { v: 'deal', l: 'Săn deal / quà tặng' }, { v: 'question', l: 'Câu hỏi kéo bình luận' },
]
const EMOJIS = ['🔥', '✨', '✅', '👉', '📌', '🎁', '💯', '❤️', '🌿', '💪', '⭐', '📣', '🛒', '📞', '⏰', '🎉', '👍', '🙏', '💡', '⚠️', '➡️', '🔹', '🌸', '😍']

const toLocalInput = (iso: string | null) => {
  if (!iso) return ''
  const d = new Date(iso)
  const off = d.getTimezoneOffset() * 60_000
  return new Date(d.getTime() - off).toISOString().slice(0, 16)
}

export default function PostEditor({ postId, brandId }: { postId: number | null; brandId: number }) {
  const router = useRouter()
  const [accounts, setAccounts] = useState<Account[]>([])
  const [caps, setCaps] = useState<Record<string, PlatformCaps>>({})
  const [disclaimer, setDisclaimer] = useState<string | null>(null)
  const [killSwitch, setKillSwitch] = useState(false)
  const [products, setProducts] = useState<any[]>([])
  const [articles, setArticles] = useState<any[]>([])

  const [title, setTitle] = useState('')
  const [content, setContent] = useState('')
  const [media, setMedia] = useState<string[]>([])
  const [videoUrl, setVideoUrl] = useState('')
  const [linkUrl, setLinkUrl] = useState('')
  const [scheduledAt, setScheduledAt] = useState('')
  const [source, setSource] = useState<{ type: 'product' | 'article' | null; id: number | null }>({ type: null, id: null })
  const [selected, setSelected] = useState<number[]>([])
  const [perAcc, setPerAcc] = useState<Record<number, { caption: string; link: string }>>({})
  const [tab, setTab] = useState<number | 'all'>('all')
  const [aiGenerated, setAiGenerated] = useState(false)

  const [post, setPost] = useState<{ status: string; targets: Target[]; updated_at: string | null } | null>(null)
  const [ai, setAi] = useState({ brief: '', goal: 'sell', post_style: '', tone: '', custom_prompt: '' })
  const [videoScript, setVideoScript] = useState('')
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error' | 'warn' | 'info'; text: string } | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [editSchedule, setEditSchedule] = useState(false)
  const [scheduleDraft, setScheduleDraft] = useState('')
  const [preview, setPreview] = useState(false)

  const loadPost = useCallback(async () => {
    if (!postId) return
    const r = await api<{ data: any }>(`/admin/social/posts/${postId}`)
    const p = r.data
    setTitle(p.title); setContent(p.content); setMedia(p.media_urls ?? []); setVideoUrl(p.video_url ?? ''); setLinkUrl(p.link_url ?? '')
    setScheduledAt(toLocalInput(p.scheduled_at)); setSource({ type: p.source_type, id: p.source_id }); setAiGenerated(p.ai_generated)
    setSelected(p.targets.map((t: Target) => t.account_id))
    setPerAcc(Object.fromEntries(p.targets.map((t: Target) => [t.account_id, { caption: t.caption ?? '', link: t.link_url ?? '' }])))
    setPost({ status: p.status, targets: p.targets, updated_at: p.updated_at ?? null })
  }, [postId])

  useEffect(() => {
    Promise.all([
      api<{ data: any }>(`/admin/social/overview?brand_id=${brandId}`),
      api<{ data: any[] }>(`/admin/products?brand_id=${brandId}&active=1&limit=100`),
      api<{ data: any[] }>(`/admin/articles?brand_id=${brandId}&limit=100`),
      loadPost(),
    ]).then(([o, p, a]) => {
      setAccounts(o.data.accounts)
      setCaps(o.data.caps)
      setDisclaimer(o.data.disclaimers[brandId] ?? null)
      setKillSwitch(o.data.kill_switch)
      setProducts(p.data)
      setArticles(a.data)
    }).catch((e) => setMsg({ kind: 'error', text: errMsg(e) }))
  }, [brandId, loadPost])

  // Đang đăng: hỏi lại tiến độ hàng đợi
  useEffect(() => {
    if (post?.status !== 'publishing') return
    const t = setInterval(() => { loadPost().catch(() => {}) }, 10_000)
    return () => clearInterval(t)
  }, [post?.status, loadPost])

  const editable = !post || ['draft', 'scheduled', 'failed', 'partial'].includes(post.status)
  const selAccounts = accounts.filter((a) => selected.includes(a.id))
  const activeAccounts = accounts.filter((a) => a.is_active)

  function toggleAccount(id: number) {
    setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]))
  }

  /** Chữ + link cuối cùng của một tài khoản (đã nối khuyến cáo), giống máy chủ sẽ đăng. */
  const finalFor = useCallback((a: Account) => {
    const own = perAcc[a.id]
    const link = own?.link.trim() || linkUrl.trim() || a.meta?.default_link || null
    return { text: finalText(own?.caption.trim() || content.trim(), disclaimer, link, a.platform === 'x'), link }
  }, [perAcc, linkUrl, content, disclaimer])

  // Kiểm tra từng tài khoản giống máy chủ: ảnh/video bắt buộc, giới hạn ký tự kể cả khuyến cáo
  const problems = useMemo(() => {
    const out: Record<number, string> = {}
    for (const a of selAccounts) {
      const c = caps[a.platform]
      if (!c) continue
      const cap = perAcc[a.id]?.caption.trim() || content.trim()
      const media_ = a.meta?.manual ? null : mediaProblem(c, media.length, Boolean(videoUrl.trim()))
      if (media_) { out[a.id] = media_; continue }
      if (!cap && media.length === 0) { out[a.id] = 'bài đang trống'; continue }
      const txt = finalFor(a).text
      const len = c.weighted ? xWeightedLength(txt) : txt.length
      if (len > c.maxChars) out[a.id] = `${len}/${c.maxChars} ký tự (kể cả khuyến cáo) — quá giới hạn`
    }
    return out
  }, [selAccounts, caps, perAcc, content, media, videoUrl, finalFor])

  // Hai tài khoản cùng nền tảng mà chữ giống hệt ⇒ nhắc
  const duplicates = useMemo(() => {
    const seen = new Map<string, string>()
    const dup: string[] = []
    for (const a of selAccounts) {
      const t = (perAcc[a.id]?.caption.trim() || content.trim())
      if (!t) continue
      const k = `${a.platform}::${t}`
      if (seen.has(k)) dup.push(`${seen.get(k)} và ${a.name}`)
      else seen.set(k, a.name)
    }
    return dup
  }, [selAccounts, perAcc, content])

  function body(status: 'draft' | 'scheduled', when = scheduledAt) {
    return {
      brand_id: brandId, title, content, media_urls: media, video_url: videoUrl, link_url: linkUrl,
      status, scheduled_at: status === 'scheduled' && when ? new Date(when).toISOString() : null,
      source_type: source.type, source_id: source.id, ai_generated: aiGenerated,
      targets: selected.map((id) => ({ account_id: id, caption: perAcc[id]?.caption ?? '', link_url: perAcc[id]?.link ?? '' })),
    }
  }

  async function save(status: 'draft' | 'scheduled'): Promise<number | null> {
    setMsg(null)
    if (status === 'scheduled' && !scheduledAt) { setMsg({ kind: 'error', text: 'Chọn thời điểm đăng.' }); return null }
    const r = postId
      ? await api<{ data: { id: number } }>(`/admin/social/posts/${postId}`, { method: 'PUT', body: body(status) })
      : await api<{ data: { id: number } }>('/admin/social/posts', { body: body(status) })
    return r.data.id
  }

  async function run(name: string, fn: () => Promise<void>) {
    setBusy(name)
    try { await fn() } catch (e) { setMsg({ kind: 'error', text: errMsg(e) }) } finally { setBusy(null) }
  }

  const onSave = (status: 'draft' | 'scheduled') => run(status, async () => {
    const id = await save(status)
    if (!id) return
    if (!postId) { router.replace(`/bai-dang/${id}`); return }
    await loadPost()
    setMsg({ kind: 'ok', text: status === 'scheduled' ? `Đã lên lịch đăng lúc ${fmtTime(new Date(scheduledAt).toISOString())}.` : 'Đã lưu nháp.' })
  })

  const onPublish = () => run('publish', async () => {
    if (selected.length === 0) { setMsg({ kind: 'error', text: 'Chọn ít nhất một tài khoản.' }); return }
    const id = editable ? await save('draft') : postId
    if (!id) return
    const r = await api<{ data: { queued: number; finishAt: string | null } }>(`/admin/social/posts/${id}/publish`, { body: {} })
    if (!postId) { router.replace(`/bai-dang/${id}`); return }
    await loadPost()
    setMsg({ kind: 'ok', text: `Đã xếp hàng ${r.data.queued} tài khoản — các tài khoản đăng cách nhau vài phút, dự kiến xong ${fmtTime(r.data.finishAt)}.` })
  })

  const onCancel = () => run('cancel', async () => {
    const r = await api<{ data: { cancelled: number } }>(`/admin/social/posts/${postId}/cancel`, { body: {} })
    await loadPost()
    setMsg({ kind: 'ok', text: `Đã dừng ${r.data.cancelled} tài khoản chưa tới lượt.` })
  })

  const onDelete = () => run('delete', async () => {
    if (!confirm('Xoá bài này?')) return
    await api(`/admin/social/posts/${postId}`, { method: 'DELETE' })
    router.replace('/bai-dang')
  })

  const onCompose = () => run('ai', async () => {
    const r = await api<{ data: { title: string; captions: Record<string, string>; hashtags: string[]; partialError?: string; videoScript?: string } }>(
      '/admin/social/ai/compose',
      { body: { brand_id: brandId, account_ids: selected, ...ai, link_url: linkUrl, source_type: source.type, source_id: source.id } },
    )
    const caps_ = r.data.captions
    if (!title.trim() && r.data.title) setTitle(r.data.title)
    if (selected.length === 0) {
      setContent(Object.values(caps_)[0] ?? '')
    } else {
      setPerAcc((cur) => {
        const next = { ...cur }
        for (const id of selected) if (caps_[`a${id}`]) next[id] = { caption: caps_[`a${id}`], link: cur[id]?.link ?? '' }
        return next
      })
      if (!content.trim()) setContent(caps_[`a${selected[0]}`] ?? '')
      setTab(selected[0])
    }
    setAiGenerated(true)
    setMsg(r.data.partialError
      ? { kind: 'warn', text: r.data.partialError }
      : { kind: 'ok', text: `AI đã viết ${Object.keys(caps_).length} bản. Đọc lại từng tab trước khi đăng.${r.data.videoScript ? ' Kịch bản video ở hộp AI bên phải.' : ''}` })
    setVideoScript(r.data.videoScript ?? '')
  })

  async function upload(files: FileList | null) {
    if (!files?.length) return
    setBusy('upload')
    try {
      for (const f of Array.from(files)) {
        const fd = new FormData()
        fd.append('file', f)
        fd.append('brand_id', String(brandId))
        const r = await api<{ data: { url: string } }>('/admin/media', { form: fd })
        setMedia((m) => [...m, r.data.url])
      }
    } catch (e) {
      setMsg({ kind: 'error', text: errMsg(e) })
    } finally {
      setBusy(null)
    }
  }

  function pickSource(v: string) {
    if (!v) { setSource({ type: null, id: null }); return }
    const [type, id] = v.split(':')
    setSource({ type: type as 'product' | 'article', id: Number(id) })
    // Sản phẩm có link + ảnh ⇒ điền sẵn khi còn trống
    if (type === 'product') {
      const p = products.find((x) => x.id === Number(id))
      if (p?.url && !linkUrl) setLinkUrl(p.url)
      if (p?.images?.length && media.length === 0) setMedia(p.images.slice(0, 4))
    } else {
      const a = articles.find((x) => x.id === Number(id))
      if (a?.url && !linkUrl) setLinkUrl(a.url)
      if (a?.cover_image_url && media.length === 0) setMedia([a.cover_image_url])
    }
  }

  const tabAcc = tab === 'all' ? null : accounts.find((a) => a.id === tab) ?? null
  const tabCaps = tabAcc ? caps[tabAcc.platform] : null
  const tabText = tabAcc ? (perAcc[tabAcc.id]?.caption ?? '') : content
  const setTabText = (v: string) => {
    if (!tabAcc) setContent(v)
    else setPerAcc((c) => ({ ...c, [tabAcc.id]: { caption: v, link: c[tabAcc.id]?.link ?? '' } }))
  }

  const blocked = Object.keys(problems).length > 0
  const manualTargets = post?.targets.filter((t) => t.status === 'manual') ?? []
  const statusLabel = post ? POST_STATUS[post.status]?.label ?? post.status : 'Chưa lưu'
  const isFutureSchedule = !!scheduledAt && new Date(scheduledAt).getTime() > Date.now()

  // Bộ đếm ở thanh trạng thái: tab tài khoản ⇒ đếm đúng chữ sẽ đăng (kể cả khuyến cáo + link)
  const counter = (() => {
    if (!tabAcc || !tabCaps) return { text: `${[...tabText].length} ký tự`, over: false }
    const t = finalFor(tabAcc).text
    const len = tabCaps.weighted ? xWeightedLength(t) : t.length
    return { text: `${len}/${tabCaps.maxChars} ký tự kể cả khuyến cáo${tabCaps.weighted ? ' (đếm kiểu X)' : ''}`, over: len > tabCaps.maxChars }
  })()

  return (
    <div className="grid lg:grid-cols-[1fr_300px] gap-5 items-start">
      {/* ── Cột chính ── */}
      <div className="min-w-0 space-y-4">
        {msg && <Notice kind={msg.kind}>{msg.text}</Notice>}
        {killSwitch && <Notice kind="error">⛔ Kill Switch đang bật — bài chỉ lưu được, chưa đăng được.</Notice>}
        {manualTargets.map((t) => <ManualKit key={t.id} postId={postId!} target={t} onDone={loadPost} />)}

        <div>
          <input className="wp-title" disabled={!editable} value={title} onChange={(e) => setTitle(e.target.value)}
            placeholder="Thêm tiêu đề" aria-label="Tiêu đề" />
          <div className="text-xs text-gray-500 mt-1">Tiêu đề dùng nội bộ để tìm bài; YouTube dùng làm tiêu đề video.</div>
        </div>

        <div>
          <div className="wp-tabs">
            <button className={`wp-tab ${tab === 'all' ? 'active' : ''}`} onClick={() => setTab('all')}>Nội dung chung</button>
            {selAccounts.map((a) => (
              <button key={a.id} className={`wp-tab ${tab === a.id ? 'active' : ''}`} onClick={() => setTab(a.id)}>
                {problems[a.id] && <span className="text-red-600">⚠ </span>}
                <span style={{ color: PLATFORM_COLOR[a.platform] }}>●</span> {a.name}
                {!perAcc[a.id]?.caption.trim() && <span className="text-gray-400"> (dùng chung)</span>}
              </button>
            ))}
          </div>
          <TextEditor
            value={tabText} onChange={setTabText} disabled={!editable}
            placeholder={tabAcc ? `Để trống = dùng nội dung chung cho ${tabAcc.name}` : 'Bắt đầu viết nội dung bài…'}
            status={
              <>
                <span>Số từ: {countWords(tabText)}</span>
                <span className={counter.over ? 'text-red-700 font-semibold' : ''}>{counter.text}</span>
                <span className="hidden sm:inline">{post?.updated_at ? `Lưu lần cuối ${fmtTime(post.updated_at)}` : 'Chưa lưu'}</span>
              </>
            }
          />
          {tabAcc && tabCaps && (
            <div className="mt-2 text-xs text-gray-600 space-y-1">
              <div>{LINK_PLACEMENT_LABEL[tabCaps.linkPlacement]}</div>
              <div>
                <label className="label mt-2">Link riêng cho tài khoản này</label>
                <input className="input" disabled={!editable} value={perAcc[tabAcc.id]?.link ?? ''}
                  placeholder={tabAcc.meta?.default_link || linkUrl || 'Để trống = dùng link chung'}
                  onChange={(e) => setPerAcc((c) => ({ ...c, [tabAcc.id]: { caption: c[tabAcc.id]?.caption ?? '', link: e.target.value } }))} />
              </div>
              {problems[tabAcc.id] && <div className="text-red-700">⚠ {problems[tabAcc.id]}</div>}
              <div className="text-gray-500">{tabCaps.note}</div>
            </div>
          )}
          {tab === 'all' && disclaimer && <div className="mt-2 text-xs text-gray-500">Khi đăng, tự nối vào cuối: “⚠️ {disclaimer}”</div>}
        </div>

        {duplicates.length > 0 && <Notice kind="warn">Chữ giống hệt nhau giữa: {duplicates.join('; ')}. Nền tảng hạ phân phối nội dung trùng — viết riêng từng tab hoặc dùng AI.</Notice>}

        <WpBox title="Ảnh, video & link">
          <div className="flex flex-wrap gap-2 mb-3">
            {media.map((u, i) => (
              <div key={u + i} className="relative w-24 h-24">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={u} alt="" className="w-24 h-24 object-cover border border-[#c3c4c7]" />
                {i === 0 && <span className="absolute bottom-0 left-0 right-0 bg-black/60 text-white text-[10px] text-center">Ảnh chính</span>}
                {editable && <button className="absolute -top-2 -right-2 w-6 h-6 rounded-full bg-white border text-xs" title="Bỏ ảnh" onClick={() => setMedia(media.filter((_, j) => j !== i))}>✕</button>}
              </div>
            ))}
            {editable && (
              <label className="w-24 h-24 border-2 border-dashed border-[#c3c4c7] grid place-items-center text-xs text-[#2271b1] cursor-pointer text-center hover:bg-[#f6f7f7]">
                {busy === 'upload' ? 'Đang tải…' : '+ Thêm ảnh'}
                <input type="file" accept="image/*" multiple className="hidden" onChange={(e) => { upload(e.target.files); e.target.value = '' }} />
              </label>
            )}
          </div>
          <div className="grid sm:grid-cols-2 gap-3">
            <div><label className="label">Link chung (trang sản phẩm / link tiếp thị liên kết)</label><input className="input" disabled={!editable} value={linkUrl} onChange={(e) => setLinkUrl(e.target.value)} placeholder="https://…" /></div>
            <div><label className="label">Link video .mp4 (YouTube, Reels, TikTok)</label><input className="input" disabled={!editable} value={videoUrl} onChange={(e) => setVideoUrl(e.target.value)} placeholder="https://…/video.mp4" /></div>
          </div>
          {linkUrl && <div className="text-xs text-gray-500 mt-2">Facebook / Instagram: link được thả ở bình luận đầu tiên — “{firstCommentText(linkUrl).split('\n')[0]}”</div>}
        </WpBox>

        {post && post.targets.length > 0 && (
          <WpBox title="Tiến độ đăng">
            <table className="table">
              <tbody>
                {post.targets.map((t) => (
                  <tr key={t.id}>
                    <td className="w-48"><span style={{ color: PLATFORM_COLOR[t.platform] }}>●</span> {t.account_name}</td>
                    <td className="w-28"><Badge {...(TARGET_STATUS[t.status] ?? { label: t.status, color: '#888' })} /></td>
                    <td className="text-xs text-gray-600">
                      {t.status === 'pending' && t.run_at && `Dự kiến ${fmtTime(t.run_at)}`}
                      {t.permalink && <a className="wp-link" href={t.permalink} target="_blank" rel="noreferrer">Xem bài</a>}
                      {t.error && <span className="text-red-700">{t.error}</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </WpBox>
        )}
      </div>

      {/* ── Cột phải ── */}
      <div className="space-y-4 lg:sticky lg:top-4">
        <WpBox title="Đăng bài" footer={
          <>
            {postId && post?.status !== 'publishing'
              ? <button className="wp-link wp-link-danger text-sm" disabled={busy !== null} onClick={onDelete}>Xoá bài</button>
              : <span />}
            {editable && (
              isFutureSchedule
                ? <button className="btn wp-btn-primary" disabled={busy !== null || blocked || selected.length === 0} onClick={() => onSave('scheduled')}>
                    {busy === 'scheduled' ? 'Đang lưu…' : post?.status === 'scheduled' ? 'Cập nhật' : 'Lên lịch'}
                  </button>
                : <button className="btn wp-btn-primary" disabled={busy !== null || blocked || selected.length === 0 || killSwitch} onClick={onPublish}>
                    {busy === 'publish' ? 'Đang xếp hàng…' : post?.status === 'partial' || post?.status === 'failed' ? 'Đăng lại phần lỗi' : 'Đăng ngay'}
                  </button>
            )}
            {post?.status === 'publishing' && <button className="btn" disabled={busy !== null} onClick={onCancel}>Dừng phần chưa đăng</button>}
          </>
        }>
          {editable && (
            <div className="flex justify-between gap-2 mb-3">
              <button className="btn btn-sm" disabled={busy !== null} onClick={() => onSave('draft')}>{busy === 'draft' ? 'Đang lưu…' : 'Lưu nháp'}</button>
              <button className="btn btn-sm" disabled={selected.length === 0} onClick={() => setPreview(true)} title={selected.length ? '' : 'Chọn tài khoản để xem trước'}>Xem trước</button>
            </div>
          )}
          <div className="wp-misc"><span>📌 Trạng thái:</span><b>{statusLabel}</b></div>
          <div className="wp-misc"><span>👁 Nơi đăng:</span><b>{selected.length ? `${selected.length} tài khoản` : 'chưa chọn'}</b></div>
          <div className="wp-misc flex-wrap">
            <span>📅</span>
            {post?.status === 'published' || post?.status === 'publishing'
              ? <span>Đã đăng</span>
              : <span>{isFutureSchedule ? <>Lên lịch: <b>{fmtTime(new Date(scheduledAt).toISOString())}</b></> : <>Đăng <b>ngay</b></>}</span>}
            {editable && !editSchedule && (
              <button className="wp-link text-sm" onClick={() => { setScheduleDraft(scheduledAt); setEditSchedule(true) }}>Chỉnh sửa</button>
            )}
          </div>
          {editable && editSchedule && (
            <div className="mt-1 mb-2">
              <input type="datetime-local" className="input mb-2" value={scheduleDraft} onChange={(e) => setScheduleDraft(e.target.value)} />
              <div className="flex gap-2 items-center">
                <button className="btn btn-sm" onClick={() => { setScheduledAt(scheduleDraft); setEditSchedule(false) }}>OK</button>
                <button className="wp-link text-sm" onClick={() => setEditSchedule(false)}>Huỷ</button>
                {scheduledAt && <button className="wp-link text-sm ml-auto" onClick={() => { setScheduledAt(''); setEditSchedule(false) }}>Đăng ngay</button>}
              </div>
              {scheduleDraft && new Date(scheduleDraft).getTime() <= Date.now() && <div className="text-xs text-amber-700 mt-1">Giờ này đã qua — bấm OK sẽ coi như đăng ngay.</div>}
            </div>
          )}
          {blocked && <div className="text-xs text-red-700 mt-2">Còn {Object.keys(problems).length} tài khoản chưa đăng được — xem tab có dấu ⚠.</div>}
        </WpBox>

        <WpBox title="Tài khoản đăng">
          {accounts.length === 0 && <div className="text-gray-500">Thương hiệu này chưa có tài khoản — <Link className="wp-link" href="/ket-noi">kết nối</Link>.</div>}
          {activeAccounts.length > 0 && (
            <>
              <div className="max-h-64 overflow-y-auto border border-[#dcdcde] p-2 space-y-2">
                {Object.entries(groupBy(activeAccounts, (a) => a.platform)).map(([platform, list]) => (
                  <div key={platform}>
                    <div className="text-xs font-semibold text-gray-500 mb-0.5">{PLATFORM_LABEL[platform] ?? platform}</div>
                    {list.map((a) => (
                      <label key={a.id} className="flex items-center gap-2 py-0.5 cursor-pointer">
                        <input type="checkbox" disabled={!editable} checked={selected.includes(a.id)} onChange={() => toggleAccount(a.id)} />
                        <span style={{ color: PLATFORM_COLOR[a.platform] }}>●</span>
                        <span className="truncate">{a.name}</span>
                        {(a.today_posts ?? 0) > 0 && <span className="text-xs text-gray-400 shrink-0">hôm nay {a.today_posts}</span>}
                        {problems[a.id] && <span className="text-red-600 shrink-0" title={problems[a.id]}>⚠</span>}
                      </label>
                    ))}
                  </div>
                ))}
              </div>
              {editable && (
                <div className="flex gap-3 mt-2 text-sm">
                  <button className="wp-link" onClick={() => setSelected(activeAccounts.map((a) => a.id))}>Chọn tất cả</button>
                  <button className="wp-link" onClick={() => setSelected([])}>Bỏ chọn</button>
                </div>
              )}
            </>
          )}
        </WpBox>

        {editable && (
          <WpBox title="✨ AI soạn bài">
            <label className="label">Nguồn (AI chỉ dùng dữ kiện từ đây)</label>
            <select className="input mb-2" value={source.type ? `${source.type}:${source.id}` : ''} onChange={(e) => pickSource(e.target.value)}>
              <option value="">— Không chọn —</option>
              {products.length > 0 && <optgroup label="Sản phẩm">
                {products.map((p) => <option key={p.id} value={`product:${p.id}`}>{p.name}{p.base_price ? ` — ${fmtVnd(p.discount_price ?? p.base_price)}` : ''}</option>)}
              </optgroup>}
              {articles.length > 0 && <optgroup label="Bài viết">
                {articles.map((a) => <option key={a.id} value={`article:${a.id}`}>{a.title}</option>)}
              </optgroup>}
            </select>
            <label className="label">Ý chính / yêu cầu</label>
            <textarea className="input mb-2" rows={3} value={ai.brief} onChange={(e) => setAi({ ...ai, brief: e.target.value })} placeholder="VD: giới thiệu combo quà Tết, nhấn mạnh hộp quà sang trọng" />
            <div className="grid grid-cols-2 gap-2 mb-2">
              <div><label className="label">Mục tiêu</label>
                <select className="input" value={ai.goal} onChange={(e) => setAi({ ...ai, goal: e.target.value })}>{GOALS.map((g) => <option key={g.v} value={g.v}>{g.l}</option>)}</select></div>
              <div><label className="label">Dạng bài</label>
                <select className="input" value={ai.post_style} onChange={(e) => setAi({ ...ai, post_style: e.target.value })}>{STYLES.map((s) => <option key={s.v} value={s.v}>{s.l}</option>)}</select></div>
            </div>
            <label className="label">Giọng văn</label>
            <input className="input mb-3" value={ai.tone} onChange={(e) => setAi({ ...ai, tone: e.target.value })} placeholder="ấm áp, gần gũi" />
            <button className="btn wp-btn-primary w-full" disabled={busy !== null || (!ai.brief.trim() && !source.type)} onClick={onCompose}>
              {busy === 'ai' ? 'AI đang viết…' : selected.length > 1 ? `Viết ${selected.length} bản riêng` : 'Viết bài'}
            </button>
            <p className="text-xs text-gray-500 mt-2">Mỗi tài khoản một góc viết khác nhau. Khuyến cáo được hệ thống tự nối lúc đăng.</p>
            {videoScript && <details className="mt-3"><summary className="cursor-pointer font-semibold">Kịch bản video</summary><pre className="whitespace-pre-wrap text-xs mt-2">{videoScript}</pre></details>}
          </WpBox>
        )}
      </div>

      {preview && (
        <PreviewModal onClose={() => setPreview(false)} media={media}
          items={selAccounts.map((a) => ({ account: a, caps: caps[a.platform], problem: problems[a.id], ...finalFor(a) }))} />
      )}
    </div>
  )
}

function groupBy<T>(list: T[], key: (x: T) => string): Record<string, T[]> {
  const out: Record<string, T[]> = {}
  for (const x of list) (out[key(x)] ??= []).push(x)
  return out
}

/**
 * Ô soạn chữ có thanh công cụ. Chỉ chữ thuần (mạng xã hội không nhận HTML), nên
 * đậm / nghiêng là ký tự Unicode. Thay chữ bằng execCommand('insertText') để
 * trình duyệt giữ lịch sử hoàn tác (Ctrl+Z); trình duyệt không hỗ trợ thì ghi thẳng.
 */
function TextEditor({ value, onChange, disabled, placeholder, status }: {
  value: string; onChange: (v: string) => void; disabled: boolean; placeholder: string; status: React.ReactNode
}) {
  const ref = useRef<HTMLTextAreaElement>(null)
  const [emojiOpen, setEmojiOpen] = useState(false)

  function replaceRange(start: number, end: number, text: string, selectInserted = true) {
    const el = ref.current
    if (!el) return
    el.focus()
    el.setSelectionRange(start, end)
    const ok = typeof document.execCommand === 'function' && document.execCommand('insertText', false, text)
    if (!ok) onChange(value.slice(0, start) + text + value.slice(end))
    requestAnimationFrame(() => {
      if (selectInserted) el.setSelectionRange(start, start + text.length)
      else el.setSelectionRange(start + text.length, start + text.length)
    })
  }

  /** Áp lên vùng đang chọn; không chọn gì thì áp lên dòng chứa con trỏ. */
  function transform(fn: (s: string) => string, wholeLines = false) {
    const el = ref.current
    if (!el) return
    let { selectionStart: s, selectionEnd: e } = el
    if (s === e || wholeLines) {
      s = value.lastIndexOf('\n', s - 1) + 1
      const nl = value.indexOf('\n', e)
      e = nl === -1 ? value.length : nl
    }
    const out = fn(value.slice(s, e))
    if (out !== value.slice(s, e)) replaceRange(s, e, out)
  }

  function insert(text: string) {
    const el = ref.current
    if (!el) return
    replaceRange(el.selectionStart, el.selectionEnd, text, false)
  }

  const tools: Array<{ label: React.ReactNode; title: string; run: () => void }> = [
    { label: <b>B</b>, title: 'Đậm (Unicode) — bấm lại để bỏ. Không chọn chữ thì áp cho cả dòng. Trình đọc màn hình đọc sai, X tính 2 ký tự mỗi chữ: chỉ dùng cho vài chữ cần nhấn.', run: () => transform((t) => toggleStyle(t, 'bold')) },
    { label: <i>I</i>, title: 'Nghiêng (Unicode) — bấm lại để bỏ.', run: () => transform((t) => toggleStyle(t, 'italic')) },
    { label: '•', title: 'Danh sách gạch đầu dòng', run: () => transform((t) => toggleList(t, 'bullet'), true) },
    { label: '1.', title: 'Danh sách đánh số', run: () => transform((t) => toggleList(t, 'number'), true) },
    { label: '#', title: 'Chèn hashtag', run: () => insert('#') },
    { label: '—', title: 'Chèn đường kẻ ngăn đoạn', run: () => insert('\n━━━━━━━━━━\n') },
    { label: 'Tx', title: 'Bỏ định dạng (đổi chữ đậm / nghiêng về chữ thường). Không chọn gì thì áp cho cả bài.', run: () => {
      const el = ref.current
      if (el && el.selectionStart === el.selectionEnd) { const out = toPlain(value); if (out !== value) replaceRange(0, value.length, out, false) }
      else transform(toPlain)
    } },
  ]

  return (
    <div className="wp-editor">
      <div className="wp-toolbar relative">
        {tools.map((t, i) => (
          <button key={i} type="button" className="wp-tool" title={t.title} disabled={disabled}
            onMouseDown={(e) => e.preventDefault() /* giữ vùng chọn trong ô soạn */} onClick={t.run}>{t.label}</button>
        ))}
        <button type="button" className="wp-tool" title="Chèn biểu tượng cảm xúc" disabled={disabled}
          onMouseDown={(e) => e.preventDefault()} onClick={() => setEmojiOpen(!emojiOpen)}>☺</button>
        {emojiOpen && (
          <div className="absolute z-20 top-full left-0 mt-1 bg-white border border-[#c3c4c7] shadow p-1 grid grid-cols-8 gap-0.5">
            {EMOJIS.map((em) => (
              <button key={em} type="button" className="wp-tool text-base" onMouseDown={(e) => e.preventDefault()}
                onClick={() => { insert(em); setEmojiOpen(false) }}>{em}</button>
            ))}
          </div>
        )}
      </div>
      <textarea ref={ref} className="wp-textarea" disabled={disabled} value={value} placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)} />
      <div className="wp-status">{status}</div>
    </div>
  )
}

/** Xem trước chữ cuối cùng từng tài khoản sẽ đăng (đã kèm khuyến cáo + link), như khung bài trên mạng xã hội. */
function PreviewModal({ items, media, onClose }: {
  items: Array<{ account: Account; caps?: PlatformCaps; problem?: string; text: string; link: string | null }>
  media: string[]; onClose: () => void
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  return (
    <div className="fixed inset-0 z-40 bg-black/40 flex justify-center overflow-y-auto p-4" onClick={onClose}>
      <div className="bg-[#f0f2f5] w-full max-w-xl h-fit rounded-lg p-4 space-y-4" onClick={(e) => e.stopPropagation()}>
        <div className="flex justify-between items-center">
          <div className="font-semibold">Xem trước — {items.length} tài khoản</div>
          <button className="btn btn-sm" onClick={onClose}>Đóng</button>
        </div>
        {items.map(({ account: a, caps, problem, text, link }) => (
          <div key={a.id} className="bg-white rounded-lg shadow-sm">
            <div className="flex items-center gap-2 p-3">
              <div className="w-9 h-9 rounded-full grid place-items-center text-white font-bold" style={{ background: PLATFORM_COLOR[a.platform] ?? '#888' }}>
                {a.name.slice(0, 1).toUpperCase()}
              </div>
              <div>
                <div className="font-semibold text-sm">{a.name}</div>
                <div className="text-xs text-gray-500">{PLATFORM_LABEL[a.platform] ?? a.platform}</div>
              </div>
            </div>
            {problem && <div className="mx-3 mb-2 text-xs text-red-700">⚠ {problem}</div>}
            <div className="px-3 pb-3 text-sm whitespace-pre-wrap break-words">{text || <span className="text-gray-400">(không có chữ)</span>}</div>
            {media.length > 0 && (
              <div className={`grid gap-0.5 ${media.length > 1 ? 'grid-cols-2' : ''}`}>
                {media.slice(0, 4).map((u, i) => (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img key={i} src={u} alt="" className={`w-full object-cover ${media.length > 1 ? 'aspect-square' : 'max-h-80'}`} />
                ))}
              </div>
            )}
            {caps && link && <div className="px-3 py-2 text-xs text-gray-500 border-t">{LINK_PLACEMENT_LABEL[caps.linkPlacement]}: {link}</div>}
          </div>
        ))}
      </div>
    </div>
  )
}

/** Đích đăng tay: sao chép chữ (đã kèm khuyến cáo + link), đăng trên Facebook, dán link bài lại */
function ManualKit({ postId, target, onDone }: { postId: number; target: Target; onDone: () => Promise<void> }) {
  const [kit, setKit] = useState<{ text: string; profileUrl: string | null; images: string[] } | null>(null)
  const [permalink, setPermalink] = useState('')
  const [err, setErr] = useState('')
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    api<{ data: any }>(`/admin/social/posts/${postId}/targets/${target.id}/manual-kit`).then((r) => setKit(r.data)).catch((e) => setErr(errMsg(e)))
  }, [postId, target.id])

  async function done() {
    try {
      await api(`/admin/social/posts/${postId}/targets/${target.id}/manual-done`, { body: { permalink } })
      await onDone()
    } catch (e) { setErr(errMsg(e)) }
  }

  return (
    <div className="card p-4 border-amber-300 bg-amber-50">
      <div className="font-semibold text-sm mb-2">📋 Chờ đăng tay: {target.account_name}</div>
      {err && <div className="text-sm text-red-700 mb-2">{err}</div>}
      {kit && <>
        <pre className="whitespace-pre-wrap text-sm bg-white border border-[var(--line)] rounded-lg p-3 mb-2 max-h-60 overflow-auto">{kit.text}</pre>
        <div className="flex gap-2 mb-3 flex-wrap">
          <button className="btn btn-sm" onClick={async () => { await navigator.clipboard.writeText(kit.text); setCopied(true) }}>{copied ? '✓ Đã sao chép' : 'Sao chép nội dung'}</button>
          {kit.profileUrl && <a className="btn btn-sm" href={kit.profileUrl} target="_blank" rel="noreferrer">Mở trang / nhóm</a>}
          {kit.images.map((u, i) => <a key={i} className="btn btn-sm" href={u} target="_blank" rel="noreferrer" download>Ảnh {i + 1}</a>)}
        </div>
        <div className="flex gap-2">
          <input className="input" placeholder="Dán link bài vừa đăng (không bắt buộc)" value={permalink} onChange={(e) => setPermalink(e.target.value)} />
          <button className="btn btn-primary shrink-0" onClick={done}>Đã đăng</button>
        </div>
      </>}
    </div>
  )
}
