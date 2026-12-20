'use client'

/**
 * Soạn / sửa một bài đăng cho MỘT thương hiệu.
 *
 * Mỗi tài khoản được chọn có bản chữ + link RIÊNG (để trống = dùng nội dung
 * chung). AI soạn mỗi tài khoản một góc viết khác nhau — hai Page cùng nền
 * tảng mà đăng chữ giống hệt nhau thì nền tảng hạ phân phối cả hai.
 *
 * "Đăng ngay" không đăng liền một mạch: máy chủ xếp hàng, mỗi tài khoản cách
 * nhau vài phút, xen kẽ nền tảng.
 */
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Badge, Notice } from '@/components/Shell'
import { api, errMsg, fmtTime, fmtVnd, PLATFORM_COLOR, PLATFORM_LABEL, POST_STATUS, TARGET_STATUS } from '@/lib/api'
import { finalText, firstCommentText, LINK_PLACEMENT_LABEL, mediaProblem, xWeightedLength, type PlatformCaps } from '@/lib/social'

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

  const [post, setPost] = useState<{ status: string; targets: Target[] } | null>(null)
  const [ai, setAi] = useState({ brief: '', goal: 'sell', post_style: '', tone: '', custom_prompt: '' })
  const [videoScript, setVideoScript] = useState('')
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error' | 'warn' | 'info'; text: string } | null>(null)
  const [busy, setBusy] = useState<string | null>(null)

  const loadPost = useCallback(async () => {
    if (!postId) return
    const r = await api<{ data: any }>(`/admin/social/posts/${postId}`)
    const p = r.data
    setTitle(p.title); setContent(p.content); setMedia(p.media_urls ?? []); setVideoUrl(p.video_url ?? ''); setLinkUrl(p.link_url ?? '')
    setScheduledAt(toLocalInput(p.scheduled_at)); setSource({ type: p.source_type, id: p.source_id }); setAiGenerated(p.ai_generated)
    setSelected(p.targets.map((t: Target) => t.account_id))
    setPerAcc(Object.fromEntries(p.targets.map((t: Target) => [t.account_id, { caption: t.caption ?? '', link: t.link_url ?? '' }])))
    setPost({ status: p.status, targets: p.targets })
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

  function toggleAccount(id: number) {
    setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]))
  }

  // Kiểm tra từng tài khoản giống máy chủ: ảnh/video bắt buộc, giới hạn ký tự kể cả khuyến cáo
  const problems = useMemo(() => {
    const out: Record<number, string> = {}
    for (const a of selAccounts) {
      const c = caps[a.platform]
      if (!c) continue
      const own = perAcc[a.id]
      const cap = own?.caption.trim() || content.trim()
      const link = own?.link.trim() || linkUrl.trim() || a.meta?.default_link || null
      const media_ = a.meta?.manual ? null : mediaProblem(c, media.length, Boolean(videoUrl.trim()))
      if (media_) { out[a.id] = media_; continue }
      if (!cap && media.length === 0) { out[a.id] = 'bài đang trống'; continue }
      const txt = finalText(cap, disclaimer, link, a.platform === 'x')
      const len = c.weighted ? xWeightedLength(txt) : txt.length
      if (len > c.maxChars) out[a.id] = `${len}/${c.maxChars} ký tự (kể cả khuyến cáo) — quá giới hạn`
    }
    return out
  }, [selAccounts, caps, perAcc, content, linkUrl, media, videoUrl, disclaimer])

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

  function body(status: 'draft' | 'scheduled') {
    return {
      brand_id: brandId, title, content, media_urls: media, video_url: videoUrl, link_url: linkUrl,
      status, scheduled_at: status === 'scheduled' && scheduledAt ? new Date(scheduledAt).toISOString() : null,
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
    setMsg({ kind: 'ok', text: status === 'scheduled' ? `Đã hẹn giờ đăng lúc ${fmtTime(new Date(scheduledAt).toISOString())}.` : 'Đã lưu nháp.' })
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
      : { kind: 'ok', text: `AI đã viết ${Object.keys(caps_).length} bản. Đọc lại từng tab trước khi đăng.${r.data.videoScript ? ' Kịch bản video ở cuối khung AI.' : ''}` })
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

  return (
    <div className="grid grid-cols-[1fr_340px] gap-5 items-start">
      <div className="min-w-0">
        {msg && <Notice kind={msg.kind}>{msg.text}</Notice>}
        {killSwitch && <Notice kind="error">⛔ Kill Switch đang bật — bài chỉ lưu được, chưa đăng được.</Notice>}

        {post && (
          <div className="card p-4 mb-4">
            <div className="flex items-center gap-2 mb-2">
              <span className="font-semibold text-sm">Trạng thái:</span> <Badge {...POST_STATUS[post.status]} />
            </div>
            <table className="table">
              <tbody>
                {post.targets.map((t) => (
                  <tr key={t.id}>
                    <td className="w-48"><span style={{ color: PLATFORM_COLOR[t.platform] }}>●</span> {t.account_name}</td>
                    <td className="w-28"><Badge {...(TARGET_STATUS[t.status] ?? { label: t.status, color: '#888' })} /></td>
                    <td className="text-xs text-gray-600">
                      {t.status === 'pending' && t.run_at && `Dự kiến ${fmtTime(t.run_at)}`}
                      {t.permalink && <a className="underline text-blue-700" href={t.permalink} target="_blank" rel="noreferrer">Xem bài</a>}
                      {t.error && <span className="text-red-700">{t.error}</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {manualTargets.map((t) => <ManualKit key={t.id} postId={postId!} target={t} onDone={loadPost} />)}

        <div className="card p-4 mb-4">
          <div className="font-semibold text-sm mb-2">Đăng lên tài khoản nào</div>
          {accounts.length === 0 && <div className="text-sm text-gray-500">Thương hiệu này chưa có tài khoản — <Link className="underline" href="/ket-noi">kết nối</Link>.</div>}
          <div className="flex flex-wrap gap-2">
            {accounts.filter((a) => a.is_active).map((a) => (
              <label key={a.id} className={`flex items-center gap-2 border rounded-lg px-3 py-1.5 text-sm cursor-pointer ${selected.includes(a.id) ? 'border-blue-500 bg-blue-50' : 'border-[var(--line)]'}`}>
                <input type="checkbox" disabled={!editable} checked={selected.includes(a.id)} onChange={() => toggleAccount(a.id)} />
                <span style={{ color: PLATFORM_COLOR[a.platform] }}>●</span>{a.name}
                <span className="text-xs text-gray-500">{PLATFORM_LABEL[a.platform]}{(a.today_posts ?? 0) > 0 && ` · hôm nay ${a.today_posts}`}</span>
              </label>
            ))}
          </div>
        </div>

        <div className="card p-4 mb-4">
          <label className="label">Tiêu đề (nội bộ; YouTube dùng làm tiêu đề video)</label>
          <input className="input mb-3" disabled={!editable} value={title} onChange={(e) => setTitle(e.target.value)} />

          <div className="flex gap-1 border-b border-[var(--line)] mb-3 overflow-x-auto">
            <TabBtn active={tab === 'all'} onClick={() => setTab('all')}>Nội dung chung</TabBtn>
            {selAccounts.map((a) => (
              <TabBtn key={a.id} active={tab === a.id} onClick={() => setTab(a.id)} warn={Boolean(problems[a.id])}>
                <span style={{ color: PLATFORM_COLOR[a.platform] }}>●</span> {a.name}{perAcc[a.id]?.caption.trim() ? '' : ' (dùng chung)'}
              </TabBtn>
            ))}
          </div>

          <textarea className="input font-[inherit]" rows={12} disabled={!editable} value={tabText} onChange={(e) => setTabText(e.target.value)}
            placeholder={tabAcc ? `Để trống = dùng nội dung chung cho ${tabAcc.name}` : 'Nội dung bài…'} />

          {tabAcc && tabCaps && (
            <div className="mt-2 text-xs text-gray-600 space-y-1">
              <div>
                {(() => {
                  const own = perAcc[tabAcc.id]
                  const link = own?.link.trim() || linkUrl.trim() || tabAcc.meta?.default_link || null
                  const t = finalText(own?.caption.trim() || content.trim(), disclaimer, link, tabAcc.platform === 'x')
                  const len = tabCaps.weighted ? xWeightedLength(t) : t.length
                  return <span className={len > tabCaps.maxChars ? 'text-red-700 font-semibold' : ''}>{len}/{tabCaps.maxChars} ký tự kể cả khuyến cáo{tabCaps.weighted && ' (đếm kiểu X)'}</span>
                })()}
                {' · '}{LINK_PLACEMENT_LABEL[tabCaps.linkPlacement]}
              </div>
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

        <div className="card p-4 mb-4">
          <div className="font-semibold text-sm mb-2">Ảnh / video / link</div>
          <div className="flex flex-wrap gap-2 mb-3">
            {media.map((u, i) => (
              <div key={u + i} className="relative w-24 h-24">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={u} alt="" className="w-24 h-24 object-cover rounded-lg border border-[var(--line)]" />
                {editable && <button className="absolute -top-2 -right-2 w-6 h-6 rounded-full bg-white border text-xs" onClick={() => setMedia(media.filter((_, j) => j !== i))}>✕</button>}
              </div>
            ))}
            {editable && (
              <label className="w-24 h-24 rounded-lg border-2 border-dashed border-[var(--line)] grid place-items-center text-xs text-gray-500 cursor-pointer text-center">
                {busy === 'upload' ? 'Đang tải…' : '+ Thêm ảnh'}
                <input type="file" accept="image/*" multiple className="hidden" onChange={(e) => { upload(e.target.files); e.target.value = '' }} />
              </label>
            )}
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div><label className="label">Link chung (trang sản phẩm / link tiếp thị liên kết)</label><input className="input" disabled={!editable} value={linkUrl} onChange={(e) => setLinkUrl(e.target.value)} placeholder="https://…" /></div>
            <div><label className="label">Link video .mp4 (YouTube, Reels, TikTok)</label><input className="input" disabled={!editable} value={videoUrl} onChange={(e) => setVideoUrl(e.target.value)} placeholder="https://…/video.mp4" /></div>
          </div>
          {linkUrl && <div className="text-xs text-gray-500 mt-2">Facebook / Instagram: link được thả ở bình luận đầu tiên — “{firstCommentText(linkUrl).split('\n')[0]}”</div>}
        </div>

        {duplicates.length > 0 && <Notice kind="warn">Chữ giống hệt nhau giữa: {duplicates.join('; ')}. Nền tảng hạ phân phối nội dung trùng — viết riêng từng tab hoặc dùng AI.</Notice>}
      </div>

      <div className="space-y-4 sticky top-4">
        <div className="card p-4">
          <div className="font-semibold text-sm mb-3">Đăng bài</div>
          {editable && <>
            <button className="btn btn-primary w-full mb-2" disabled={busy !== null || blocked || selected.length === 0 || killSwitch} onClick={onPublish}>
              {busy === 'publish' ? 'Đang xếp hàng…' : post?.status === 'partial' || post?.status === 'failed' ? 'Đăng lại phần lỗi' : 'Đăng ngay'}
            </button>
            <label className="label mt-2">Hoặc hẹn giờ</label>
            <input type="datetime-local" className="input mb-2" value={scheduledAt} onChange={(e) => setScheduledAt(e.target.value)} />
            <button className="btn w-full mb-2" disabled={busy !== null || blocked || !scheduledAt || selected.length === 0} onClick={() => onSave('scheduled')}>Hẹn giờ</button>
            <button className="btn w-full" disabled={busy !== null} onClick={() => onSave('draft')}>{busy === 'draft' ? 'Đang lưu…' : 'Lưu nháp'}</button>
            {blocked && <div className="text-xs text-red-700 mt-2">Còn {Object.keys(problems).length} tài khoản chưa đăng được — xem tab có dấu ⚠.</div>}
          </>}
          {post?.status === 'publishing' && <button className="btn w-full" disabled={busy !== null} onClick={onCancel}>Dừng phần chưa đăng</button>}
          {postId && post?.status !== 'publishing' && <button className="btn btn-danger w-full mt-2" disabled={busy !== null} onClick={onDelete}>Xoá bài</button>}
        </div>

        {editable && (
          <div className="card p-4">
            <div className="font-semibold text-sm mb-3">✨ AI soạn bài</div>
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
            <button className="btn btn-primary w-full" disabled={busy !== null || (!ai.brief.trim() && !source.type)} onClick={onCompose}>
              {busy === 'ai' ? 'AI đang viết…' : selected.length > 1 ? `Viết ${selected.length} bản riêng` : 'Viết bài'}
            </button>
            <p className="text-xs text-gray-500 mt-2">Mỗi tài khoản một góc viết khác nhau. Khuyến cáo được hệ thống tự nối lúc đăng.</p>
            {videoScript && <details className="mt-3 text-sm"><summary className="cursor-pointer font-semibold">Kịch bản video</summary><pre className="whitespace-pre-wrap text-xs mt-2">{videoScript}</pre></details>}
          </div>
        )}
      </div>
    </div>
  )
}

function TabBtn({ active, onClick, warn, children }: { active: boolean; onClick: () => void; warn?: boolean; children: React.ReactNode }) {
  return (
    <button onClick={onClick}
      className={`px-3 py-2 text-sm whitespace-nowrap border-b-2 -mb-px ${active ? 'border-blue-600 font-semibold' : 'border-transparent text-gray-600'}`}>
      {warn && <span className="text-red-600">⚠ </span>}{children}
    </button>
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
    <div className="card p-4 mb-4 border-amber-300 bg-amber-50">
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
