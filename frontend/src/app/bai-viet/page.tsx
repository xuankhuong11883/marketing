'use client'

/**
 * Bài viết WEBSITE — danh sách kiểu "Tất cả bài viết" của WordPress. Tách hẳn
 * khỏi bài đăng mạng xã hội (/bai-dang).
 */
import Link from 'next/link'
import { useEffect, useState } from 'react'
import { Badge, Notice, useApp } from '@/components/Shell'
import { api, errMsg, fmtTime } from '@/lib/api'
import { WEB_STATUS, type WebSite } from '@/lib/web'

const FILTERS = ['draft', 'scheduled', 'remote_draft', 'published', 'failed']
const LIMIT = 20

export default function WebPostsPage() {
  const { brandId, user } = useApp()
  const [status, setStatus] = useState('')
  const [siteId, setSiteId] = useState('')
  const [q, setQ] = useState('')
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [sites, setSites] = useState<WebSite[]>([])
  const [data, setData] = useState<{ rows: any[]; total: number; counts: Record<string, number> } | null>(null)
  const [error, setError] = useState('')
  const [tick, setTick] = useState(0)

  useEffect(() => {
    api<{ data: WebSite[] }>(`/admin/web/sites${brandId ? `?brand_id=${brandId}` : ''}`).then((r) => setSites(r.data)).catch(() => {})
  }, [brandId])

  useEffect(() => {
    const qs = new URLSearchParams({ page: String(page), limit: String(LIMIT) })
    if (brandId) qs.set('brand_id', String(brandId))
    if (status) qs.set('status', status)
    if (siteId) qs.set('site_id', siteId)
    if (search) qs.set('q', search)
    api<{ data: any[]; total: number; counts: Record<string, number> }>(`/admin/web/posts?${qs}`)
      .then((r) => setData({ rows: r.data, total: r.total, counts: r.counts }))
      .catch((e) => setError(errMsg(e)))
  }, [brandId, status, siteId, search, page, tick])

  async function remove(p: any) {
    if (!confirm(p.remote_url ? 'Xoá bài khỏi Hub? Bài trên website KHÔNG bị xoá.' : 'Xoá bài này?')) return
    try { await api(`/admin/web/posts/${p.id}`, { method: 'DELETE' }); setTick((n) => n + 1) } catch (e) { setError(errMsg(e)) }
  }

  const counts = data?.counts ?? {}
  const all = Object.values(counts).reduce((s, n) => s + n, 0)
  const pages = data ? Math.max(1, Math.ceil(data.total / LIMIT)) : 1

  return (
    <div className="max-w-6xl">
      <div className="flex items-center gap-3 mb-1 flex-wrap">
        <h1 className="text-2xl font-semibold">Bài viết website</h1>
        <Link href="/bai-viet/moi" className="btn btn-sm border-[#2271b1] text-[#2271b1]">Viết bài mới</Link>
        {user.role === 'admin' && <Link href="/bai-viet/website" className="btn btn-sm">Website đã kết nối</Link>}
      </div>
      <p className="text-sm text-gray-500 mb-3">Soạn bài rồi đăng lên website của thương hiệu. Bài đăng Facebook / Instagram / TikTok… ở mục <Link className="wp-link" href="/bai-dang">Mạng xã hội</Link>.</p>
      {error && <Notice kind="error">{error}</Notice>}

      <div className="flex items-center justify-between gap-3 mb-3 flex-wrap">
        <div className="wp-subsub">
          <button className={status === '' ? 'current' : ''} onClick={() => { setStatus(''); setPage(1) }}>Tất cả <span className="text-gray-500">({all})</span></button>
          {FILTERS.filter((s) => counts[s]).map((s) => (
            <span key={s}>
              <span className="text-gray-400 mr-1">|</span>
              <button className={status === s ? 'current' : ''} onClick={() => { setStatus(s); setPage(1) }}>
                {WEB_STATUS[s]!.label} <span className="text-gray-500">({counts[s]})</span>
              </button>
            </span>
          ))}
        </div>
        <div className="flex gap-1 flex-wrap">
          {sites.length > 1 && (
            <select className="input !py-1 !w-auto" value={siteId} onChange={(e) => { setSiteId(e.target.value); setPage(1) }}>
              <option value="">Mọi website</option>
              {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          )}
          <form className="flex gap-1" onSubmit={(e) => { e.preventDefault(); setSearch(q.trim()); setPage(1) }}>
            <input className="input !py-1 max-w-[14rem]" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Tìm theo tiêu đề" />
            <button className="btn btn-sm">Tìm bài</button>
          </form>
        </div>
      </div>
      {search && <div className="text-sm text-gray-600 mb-2">Kết quả tìm cho “{search}” · <button className="wp-link" onClick={() => { setQ(''); setSearch('') }}>bỏ tìm</button></div>}

      <div className="wp-box overflow-x-auto">
        <table className="table">
          <thead><tr><th>Tiêu đề</th><th>Website</th><th>Tác giả</th><th className="w-40">Ngày</th><th className="w-36">Trạng thái</th></tr></thead>
          <tbody>
            {data?.rows.length === 0 && <tr><td colSpan={5} className="text-gray-500">Chưa có bài viết nào.</td></tr>}
            {data?.rows.map((p) => (
              <tr key={p.id} className="hover:bg-[#f6f7f7]">
                <td>
                  <Link href={`/bai-viet/${p.id}`} className="font-semibold text-[#2271b1] hover:underline">{p.title || '(không tiêu đề)'}</Link>
                  {p.last_error && <div className="text-xs text-red-700 line-clamp-1" title={p.last_error}>⚠ {p.last_error}</div>}
                  <div className="text-[11px] mt-0.5" style={{ color: p.brand_color }}>{p.brand_name}</div>
                  <div className="wp-row-actions">
                    <Link href={`/bai-viet/${p.id}`} className="wp-link">Sửa</Link>
                    {p.remote_url && <> <span className="text-gray-400">|</span> <a className="wp-link" href={p.remote_url} target="_blank" rel="noreferrer">Xem trên web</a></>}
                    {p.status !== 'publishing' && <> <span className="text-gray-400">|</span> <button className="wp-link wp-link-danger" onClick={() => remove(p)}>Xoá</button></>}
                  </div>
                </td>
                <td className="text-sm">{p.site_name ?? <span className="text-gray-400">—</span>}</td>
                <td className="text-sm">{p.author_name || '—'}</td>
                <td className="text-xs text-gray-600">
                  <div>{p.status === 'scheduled' ? 'Lên lịch' : p.published_at ? 'Đã đăng' : 'Sửa lần cuối'}</div>
                  <div>{fmtTime(p.status === 'scheduled' ? p.scheduled_at : p.published_at ?? p.updated_at)}</div>
                </td>
                <td><Badge {...(WEB_STATUS[p.status] ?? { label: p.status, color: '#888' })} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex gap-2 items-center justify-end mt-3 text-sm text-gray-600">
        {data && <span>{data.total} bài</span>}
        {pages > 1 && <>
          <button className="btn btn-sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>‹</button>
          Trang {page}/{pages}
          <button className="btn btn-sm" disabled={page >= pages} onClick={() => setPage(page + 1)}>›</button>
        </>}
      </div>
    </div>
  )
}
