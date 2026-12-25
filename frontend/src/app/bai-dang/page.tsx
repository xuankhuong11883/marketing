'use client'

/**
 * Danh sách bài đăng kiểu "Tất cả bài viết" của WordPress: dòng trạng thái
 * "Tất cả (n) | Nháp (n) | …", ô tìm bài, thao tác nhanh hiện khi rê chuột
 * vào dòng (Sửa | Xoá), cột Ngày ghi rõ "Đã đăng / Lên lịch / Sửa lần cuối".
 */
import Link from 'next/link'
import { useEffect, useState } from 'react'
import { Badge, Notice, useApp } from '@/components/Shell'
import { api, errMsg, fmtTime, PLATFORM_COLOR, POST_STATUS, TARGET_STATUS } from '@/lib/api'

const FILTERS = ['draft', 'scheduled', 'publishing', 'partial', 'published', 'failed']
const LIMIT = 20

export default function PostsPage() {
  const { brandId } = useApp()
  const [status, setStatus] = useState('')
  const [q, setQ] = useState('')
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [data, setData] = useState<{ rows: any[]; total: number; counts: Record<string, number> } | null>(null)
  const [error, setError] = useState('')
  const [tick, setTick] = useState(0)

  useEffect(() => {
    const qs = new URLSearchParams({ page: String(page), limit: String(LIMIT) })
    if (brandId) qs.set('brand_id', String(brandId))
    if (status) qs.set('status', status)
    if (search) qs.set('q', search)
    api<{ data: any[]; total: number; counts?: Record<string, number> }>(`/admin/social/posts?${qs}`)
      .then((r) => setData({ rows: r.data, total: r.total, counts: r.counts ?? {} }))
      .catch((e) => setError(errMsg(e)))
  }, [brandId, status, search, page, tick])

  // Bài đang đăng: hỏi lại để thấy tiến độ hàng đợi
  useEffect(() => {
    if (!data?.rows.some((p) => p.status === 'publishing')) return
    const t = setTimeout(() => setTick((n) => n + 1), 15_000)
    return () => clearTimeout(t)
  }, [data])

  async function remove(id: number) {
    if (!confirm('Xoá bài này?')) return
    try {
      await api(`/admin/social/posts/${id}`, { method: 'DELETE' })
      setTick((n) => n + 1)
    } catch (e) { setError(errMsg(e)) }
  }

  const counts = data?.counts ?? {}
  const all = Object.values(counts).reduce((s, n) => s + n, 0)
  const pages = data ? Math.max(1, Math.ceil(data.total / LIMIT)) : 1

  return (
    <div className="max-w-6xl">
      <div className="flex items-center gap-3 mb-3 flex-wrap">
        <h1 className="text-2xl font-semibold">Bài đăng mạng xã hội</h1>
        <Link href="/bai-dang/moi" className="btn btn-sm border-[#2271b1] text-[#2271b1]">Soạn bài mới</Link>
      </div>
      {error && <Notice kind="error">{error}</Notice>}

      <div className="flex items-center justify-between gap-3 mb-3 flex-wrap">
        <div className="wp-subsub">
          <button className={status === '' ? 'current' : ''} onClick={() => { setStatus(''); setPage(1) }}>Tất cả <span className="text-gray-500">({all})</span></button>
          {FILTERS.filter((s) => counts[s]).map((s) => (
            <span key={s}>
              <span className="text-gray-400 mr-1">|</span>
              <button className={status === s ? 'current' : ''} onClick={() => { setStatus(s); setPage(1) }}>
                {POST_STATUS[s].label} <span className="text-gray-500">({counts[s]})</span>
              </button>
            </span>
          ))}
        </div>
        <form className="flex gap-1" onSubmit={(e) => { e.preventDefault(); setSearch(q.trim()); setPage(1) }}>
          <input className="input !py-1 max-w-[14rem]" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Tiêu đề hoặc nội dung" />
          <button className="btn btn-sm">Tìm bài</button>
        </form>
      </div>
      {search && <div className="text-sm text-gray-600 mb-2">Kết quả tìm cho “{search}” · <button className="wp-link" onClick={() => { setQ(''); setSearch('') }}>bỏ tìm</button></div>}

      <div className="wp-box overflow-x-auto">
        <table className="table">
          <thead><tr><th>Tiêu đề</th><th>Nơi đăng</th><th className="w-40">Ngày</th><th className="w-28">Trạng thái</th></tr></thead>
          <tbody>
            {data?.rows.length === 0 && <tr><td colSpan={4} className="text-gray-500">Không tìm thấy bài nào.</td></tr>}
            {data?.rows.map((p) => (
              <tr key={p.id} className="hover:bg-[#f6f7f7]">
                <td>
                  <Link href={`/bai-dang/${p.id}`} className="font-semibold text-[#2271b1] hover:underline">
                    {p.title || '(không tiêu đề)'}
                  </Link>
                  {p.status === 'draft' && <span className="text-gray-500 font-semibold"> — Bản nháp</span>}
                  <div className="text-xs text-gray-500 line-clamp-1">{p.excerpt}</div>
                  <div className="text-[11px] mt-0.5" style={{ color: p.brand_color }}>{p.brand_name}</div>
                  <div className="wp-row-actions">
                    <Link href={`/bai-dang/${p.id}`} className="wp-link">Sửa</Link>
                    {p.status !== 'publishing' && <> <span className="text-gray-400">|</span> <button className="wp-link wp-link-danger" onClick={() => remove(p.id)}>Xoá</button></>}
                  </div>
                </td>
                <td>
                  <div className="flex gap-1 flex-wrap">
                    {p.targets.map((t: any, i: number) => (
                      <span key={i} title={TARGET_STATUS[t.status]?.label} className="text-[11px] px-1.5 py-0.5 rounded border"
                        style={{ borderColor: TARGET_STATUS[t.status]?.color, color: PLATFORM_COLOR[t.platform] }}>{t.name}</span>
                    ))}
                  </div>
                </td>
                <td className="text-xs text-gray-600">
                  <div>{p.status === 'scheduled' ? 'Lên lịch' : p.published_at ? 'Đã đăng' : 'Sửa lần cuối'}</div>
                  <div>{fmtTime(p.status === 'scheduled' ? p.scheduled_at : p.published_at ?? p.updated_at)}</div>
                </td>
                <td><Badge {...POST_STATUS[p.status]} /></td>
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
