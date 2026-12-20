'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'
import { Badge, Notice, PageTitle, useApp } from '@/components/Shell'
import { api, errMsg, fmtTime, PLATFORM_COLOR, POST_STATUS, TARGET_STATUS } from '@/lib/api'

const FILTERS = ['', 'draft', 'scheduled', 'publishing', 'partial', 'published', 'failed']

export default function PostsPage() {
  const { brandId } = useApp()
  const [status, setStatus] = useState('')
  const [page, setPage] = useState(1)
  const [data, setData] = useState<{ rows: any[]; total: number } | null>(null)
  const [error, setError] = useState('')
  const [tick, setTick] = useState(0)

  useEffect(() => {
    const q = new URLSearchParams({ page: String(page), limit: '20' })
    if (brandId) q.set('brand_id', String(brandId))
    if (status) q.set('status', status)
    api<{ data: any[]; total: number }>(`/admin/social/posts?${q}`)
      .then((r) => setData({ rows: r.data, total: r.total }))
      .catch((e) => setError(errMsg(e)))
  }, [brandId, status, page, tick])

  // Bài đang đăng: hỏi lại để thấy tiến độ hàng đợi
  useEffect(() => {
    if (!data?.rows.some((p) => p.status === 'publishing')) return
    const t = setTimeout(() => setTick((n) => n + 1), 15_000)
    return () => clearTimeout(t)
  }, [data])

  const pages = data ? Math.max(1, Math.ceil(data.total / 20)) : 1

  return (
    <div className="max-w-6xl">
      <PageTitle title="Bài đăng" sub="Bài đã soạn, hẹn giờ và đã đăng."
        actions={<Link href="/bai-dang/moi" className="btn btn-primary">+ Soạn bài</Link>} />
      {error && <Notice kind="error">{error}</Notice>}
      <div className="flex gap-1.5 mb-4 flex-wrap">
        {FILTERS.map((s) => (
          <button key={s} className={`btn btn-sm ${status === s ? 'btn-primary' : ''}`} onClick={() => { setStatus(s); setPage(1) }}>
            {s ? POST_STATUS[s].label : 'Tất cả'}
          </button>
        ))}
      </div>
      <div className="card overflow-hidden">
        <table className="table">
          <thead><tr><th>Bài</th><th>Nơi đăng</th><th className="w-32">Thời gian</th><th className="w-28">Trạng thái</th></tr></thead>
          <tbody>
            {data?.rows.length === 0 && <tr><td colSpan={4} className="text-gray-500">Không có bài nào.</td></tr>}
            {data?.rows.map((p) => (
              <tr key={p.id} className="hover:bg-gray-50">
                <td>
                  <Link href={`/bai-dang/${p.id}`} className="font-medium hover:underline">{p.title || '(không tiêu đề)'}</Link>
                  <div className="text-xs text-gray-500 line-clamp-1">{p.excerpt}</div>
                  <div className="text-[11px] mt-0.5" style={{ color: p.brand_color }}>{p.brand_name}</div>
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
                  {p.status === 'scheduled' ? `Hẹn ${fmtTime(p.scheduled_at)}` : fmtTime(p.published_at ?? p.updated_at)}
                </td>
                <td><Badge {...POST_STATUS[p.status]} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {pages > 1 && (
        <div className="flex gap-2 items-center mt-3 text-sm">
          <button className="btn btn-sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>‹ Trước</button>
          Trang {page}/{pages}
          <button className="btn btn-sm" disabled={page >= pages} onClick={() => setPage(page + 1)}>Sau ›</button>
        </div>
      )}
    </div>
  )
}
