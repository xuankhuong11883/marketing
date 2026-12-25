'use client'

/**
 * Websites — danh sách site đang theo dõi, điểm trung bình 5 trụ, số việc cần sửa.
 * Quét chỉ ĐỌC website (sitemap + HTML công khai), không cài gì lên site.
 */
import Link from 'next/link'
import { useCallback, useEffect, useState } from 'react'
import { Notice, PageTitle, useApp } from '@/components/Shell'
import { RunStatus, ScoreChip } from '@/components/Seo'
import { api, errMsg } from '@/lib/api'
import { PILLARS, SEVERITY, type SeoSite } from '@/lib/seo'

const EMPTY = { name: '', base_url: '', tier: 'monitor', sitemap_url: '', max_pages: 200, brand_id: 0, brand_terms: '', ai_bots_blocked_ok: [] as string[], is_active: true }
type Form = typeof EMPTY

export default function SeoSitesPage() {
  const { user, brands, brandId } = useApp()
  const isAdmin = user.role === 'admin'
  const canScan = user.role !== 'staff'
  const [sites, setSites] = useState<SeoSite[] | null>(null)
  const [bots, setBots] = useState<string[]>([])
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)
  const [editing, setEditing] = useState<{ id: number | null; form: Form } | null>(null)
  const [busy, setBusy] = useState<string | null>(null)

  const load = useCallback(async () => {
    const r = await api<{ data: SeoSite[] }>(`/admin/seo/sites${brandId ? `?brand_id=${brandId}` : ''}`)
    setSites(r.data)
  }, [brandId])
  useEffect(() => { load().catch((e) => setMsg({ kind: 'error', text: errMsg(e) })) }, [load])
  useEffect(() => { api<{ data: { ai_bots: string[] } }>('/admin/seo/meta').then((r) => setBots(r.data.ai_bots)).catch(() => {}) }, [])

  // Có site đang quét ⇒ hỏi lại mỗi 5 giây
  const running = sites?.some((s) => s.last_run?.status === 'running')
  useEffect(() => {
    if (!running) return
    const t = setInterval(() => { load().catch(() => {}) }, 5000)
    return () => clearInterval(t)
  }, [running, load])

  function edit(s: SeoSite | null) {
    setMsg(null)
    setEditing(s ? {
      id: s.id,
      form: { name: s.name, base_url: s.base_url, tier: s.tier, sitemap_url: s.sitemap_url ?? '', max_pages: s.max_pages, brand_id: s.brand_id ?? 0,
        brand_terms: s.brand_terms.join(', '), ai_bots_blocked_ok: s.ai_bots_blocked_ok, is_active: s.is_active },
    } : { id: null, form: { ...EMPTY, brand_id: brandId } })
  }

  async function save() {
    if (!editing) return
    setBusy('save')
    try {
      const body = { ...editing.form, brand_id: editing.form.brand_id || null }
      await api(editing.id ? `/admin/seo/sites/${editing.id}` : '/admin/seo/sites', { method: editing.id ? 'PUT' : 'POST', body })
      setEditing(null)
      await load()
      setMsg({ kind: 'ok', text: editing.id ? 'Đã lưu.' : 'Đã thêm website — bấm "Quét ngay" để chấm điểm lần đầu.' })
    } catch (e) {
      setMsg({ kind: 'error', text: errMsg(e) })
    } finally {
      setBusy(null)
    }
  }

  async function scan(s: SeoSite) {
    setBusy(`scan${s.id}`)
    setMsg(null)
    try {
      await api(`/admin/seo/sites/${s.id}/scan`, { body: {} })
      await load()
    } catch (e) {
      setMsg({ kind: 'error', text: errMsg(e) })
    } finally {
      setBusy(null)
    }
  }

  async function remove(s: SeoSite) {
    if (!confirm(`Bỏ theo dõi "${s.name}"? Điểm và danh sách việc của site này bị xoá. Website không bị ảnh hưởng.`)) return
    try {
      await api(`/admin/seo/sites/${s.id}`, { method: 'DELETE' })
      await load()
    } catch (e) {
      setMsg({ kind: 'error', text: errMsg(e) })
    }
  }

  const f = editing?.form
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setEditing((e) => e && { ...e, form: { ...e.form, [k]: v } })

  return (
    <div className="max-w-6xl">
      <PageTitle title="Websites" sub="Quét công khai theo sitemap, chấm 5 trụ SEO · AEO · GEO · AIO · SXO và liệt kê việc cần sửa. Tự quét lại mỗi thứ Hai."
        actions={isAdmin && !editing && <button className="btn btn-primary" onClick={() => edit(null)}>+ Thêm website</button>} />
      {msg && <Notice kind={msg.kind}>{msg.text}</Notice>}

      {editing && f && (
        <div className="card p-5 mb-5">
          <div className="font-semibold mb-4">{editing.id ? 'Sửa website' : 'Website mới'}</div>
          <div className="grid grid-cols-2 gap-4">
            <div><label className="label">Tên *</label><input className="input" value={f.name} onChange={(e) => set('name', e.target.value)} /></div>
            <div><label className="label">Địa chỉ *</label><input className="input" placeholder="https://nocovy.com" value={f.base_url} onChange={(e) => set('base_url', e.target.value)} /></div>
            <div>
              <label className="label">Hạng</label>
              <select className="input" value={f.tier} onChange={(e) => set('tier', e.target.value)}>
                <option value="main">Site chính</option>
                <option value="monitor">Chỉ giám sát</option>
              </select>
            </div>
            <div>
              <label className="label">Thương hiệu</label>
              <select className="input" value={f.brand_id} onChange={(e) => set('brand_id', Number(e.target.value))}>
                <option value={0}>— Không gắn —</option>
                {brands.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              </select>
            </div>
            <div>
              <label className="label">Sitemap (để trống = tự tìm qua robots.txt)</label>
              <input className="input" placeholder="https://nocovy.com/sitemap.xml" value={f.sitemap_url} onChange={(e) => set('sitemap_url', e.target.value)} />
            </div>
            <div>
              <label className="label">Số trang tối đa mỗi lượt quét</label>
              <input className="input" type="number" min={1} max={2000} value={f.max_pages} onChange={(e) => set('max_pages', Number(e.target.value))} />
            </div>
            <div className="col-span-2">
              <label className="label">Tên thương hiệu / sản phẩm viết đúng (cách nhau bằng dấu phẩy)</label>
              <input className="input" placeholder="Nocovy, Đông Trùng Hạ Thảo Nocovy" value={f.brand_terms} onChange={(e) => set('brand_terms', e.target.value)} />
              <div className="text-xs text-gray-500 mt-1">Trang viết lệch ("NoCovy", "No covy") sẽ bị nhắc — AI gộp thực thể theo tên. Viết IN HOA toàn bộ được coi là kiểu chữ, không tính lệch.</div>
            </div>
            <div className="col-span-2">
              <label className="label">Bot AI site CỐ Ý chặn (không báo lỗi cho các bot này)</label>
              <div className="flex flex-wrap gap-3">
                {bots.map((b) => (
                  <label key={b} className="flex items-center gap-1.5 text-sm">
                    <input type="checkbox" checked={f.ai_bots_blocked_ok.includes(b)}
                      onChange={(e) => set('ai_bots_blocked_ok', e.target.checked ? [...f.ai_bots_blocked_ok, b] : f.ai_bots_blocked_ok.filter((x) => x !== b))} />
                    {b}
                  </label>
                ))}
              </div>
            </div>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.is_active} onChange={(e) => set('is_active', e.target.checked)} /> Tự quét hằng tuần</label>
          </div>
          <div className="flex gap-2 mt-5">
            <button className="btn btn-primary" disabled={busy === 'save' || !f.name.trim() || !f.base_url.trim()} onClick={save}>{busy === 'save' ? 'Đang lưu…' : 'Lưu'}</button>
            <button className="btn" onClick={() => setEditing(null)}>Huỷ</button>
          </div>
        </div>
      )}

      {sites && sites.length === 0 && !editing && (
        <div className="card p-6 text-sm text-gray-600">
          Chưa theo dõi website nào{brandId ? ' của thương hiệu này' : ''}. {isAdmin ? 'Bấm "+ Thêm website" để bắt đầu.' : 'Nhờ quản trị viên thêm website.'}
        </div>
      )}

      {sites && sites.length > 0 && (
        <div className="card overflow-x-auto">
          <table className="table">
            <thead>
              <tr>
                <th>Website</th>
                {PILLARS.map((p) => <th key={p.key} className="text-center" title={`${p.sub}: ${p.help}`}>{p.name}</th>)}
                <th>Việc cần sửa</th>
                <th>Lượt quét</th>
                <th className="text-right">Thao tác</th>
              </tr>
            </thead>
            <tbody>
              {sites.map((s) => {
                const ic = s.issue_counts
                return (
                  <tr key={s.id} className={s.is_active ? '' : 'opacity-60'}>
                    <td>
                      <Link href={`/seo/${s.id}`} className="font-semibold text-blue-700 hover:underline">{s.name}</Link>
                      <div className="text-xs text-gray-500">
                        {s.base_url.replace(/^https?:\/\//, '')} · {s.tier === 'main' ? 'Site chính' : 'Giám sát'}{s.brand_name ? ` · ${s.brand_name}` : ''} · {s.page_count ?? 0} trang
                      </div>
                    </td>
                    {PILLARS.map((p) => <td key={p.key} className="text-center"><ScoreChip value={s.averages?.[p.key]} /></td>)}
                    <td className="text-xs whitespace-nowrap">
                      {ic && (ic.critical || ic.warning) ? (
                        <Link href={`/seo/${s.id}`} className="hover:underline">
                          {ic.critical > 0 && <span style={{ color: SEVERITY.critical!.color }} className="font-semibold">{ic.critical} nghiêm trọng</span>}
                          {ic.critical > 0 && ic.warning > 0 && ' · '}
                          {ic.warning > 0 && <span style={{ color: SEVERITY.warning!.color }}>{ic.warning} cần sửa</span>}
                        </Link>
                      ) : s.last_run ? <span className="text-green-700">Không có việc gấp</span> : '—'}
                    </td>
                    <td className="text-xs"><RunStatus run={s.last_run} /></td>
                    <td>
                      <div className="flex gap-1.5 justify-end">
                        {canScan && <button className="btn btn-sm" disabled={s.last_run?.status === 'running' || busy === `scan${s.id}`} onClick={() => scan(s)}>Quét ngay</button>}
                        {isAdmin && <button className="btn btn-sm" onClick={() => edit(s)}>Sửa</button>}
                        {isAdmin && <button className="btn btn-sm btn-danger" onClick={() => remove(s)}>Xoá</button>}
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      <div className="card p-4 mt-5 text-sm">
        <div className="font-semibold mb-2">Cách đọc điểm</div>
        <ul className="space-y-1 text-gray-600">
          {PILLARS.map((p) => <li key={p.key}><b className="text-gray-900">{p.name}</b> — {p.sub}: {p.help}</li>)}
        </ul>
        <p className="text-gray-500 mt-2">Điểm là trung bình các trang quét được. Chỉ trụ SEO và các lỗi chặn (noindex, nội dung chỉ hiện sau JavaScript) là điều kiện cứng; bốn trụ còn lại là giả thuyết, dùng để tìm việc nên làm chứ chưa phải điểm "đạt / trượt".</p>
      </div>
    </div>
  )
}
