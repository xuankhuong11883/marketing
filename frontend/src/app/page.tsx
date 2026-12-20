'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'
import { Badge, Notice, PageTitle, useApp } from '@/components/Shell'
import { api, errMsg, fmtTime, PLATFORM_COLOR, PLATFORM_LABEL, POST_STATUS } from '@/lib/api'

interface Overview {
  accounts: Array<{ id: number; brand_id: number; platform: string; name: string; is_active: boolean; last_error: string | null; today_posts?: number }>
  kill_switch: boolean
  public_base_ok: boolean
}

export default function Dashboard() {
  const { brandId, brands } = useApp()
  const [ov, setOv] = useState<Overview | null>(null)
  const [posts, setPosts] = useState<any[]>([])
  const [inbox, setInbox] = useState<{ unread: number; highlighted: number } | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    const q = brandId ? `brand_id=${brandId}` : ''
    Promise.all([
      api<{ data: Overview }>(`/admin/social/overview?${q}`),
      api<{ data: any[] }>(`/admin/social/posts?limit=8&${q}`),
      api<{ unread: number; highlighted: number }>(`/admin/social/inbox?limit=1&${q}`),
    ]).then(([o, p, i]) => { setOv(o.data); setPosts(p.data); setInbox(i) }).catch((e) => setError(errMsg(e)))
  }, [brandId])

  const broken = ov?.accounts.filter((a) => a.is_active && a.last_error) ?? []

  return (
    <div className="max-w-6xl">
      <PageTitle title="Tổng quan" sub={brandId ? brands.find((b) => b.id === brandId)?.name : 'Tất cả thương hiệu'}
        actions={<Link href="/bai-dang/moi" className="btn btn-primary">+ Soạn bài</Link>} />
      {error && <Notice kind="error">{error}</Notice>}
      {ov?.kill_switch && <Notice kind="error">⛔ Kill Switch đang BẬT — hàng đợi đăng bài đứng im. Tắt ở trang Cài đặt.</Notice>}
      {brands.length === 0 && <Notice kind="warn">Bắt đầu bằng việc <Link className="underline" href="/thuong-hieu">tạo thương hiệu</Link>, rồi <Link className="underline" href="/ket-noi">kết nối tài khoản</Link>.</Notice>}

      <div className="grid grid-cols-4 gap-3 mb-5">
        <Stat label="Tài khoản đang bật" value={ov?.accounts.filter((a) => a.is_active).length} />
        <Stat label="Bài đăng hôm nay" value={ov?.accounts.reduce((s, a) => s + (a.today_posts ?? 0), 0)} />
        <Stat label="Hội thoại chưa đọc" value={inbox?.unread} href="/hop-thu" />
        <Stat label="Cần chú ý" value={inbox?.highlighted} href="/hop-thu" warn={(inbox?.highlighted ?? 0) > 0} />
      </div>

      {broken.length > 0 && (
        <div className="card p-4 mb-5">
          <div className="font-semibold mb-2 text-red-700">Tài khoản đang lỗi</div>
          {broken.map((a) => (
            <div key={a.id} className="text-sm py-1"><b>{a.name}</b> ({PLATFORM_LABEL[a.platform]}): {a.last_error}</div>
          ))}
          <Link href="/ket-noi" className="text-sm underline">Mở trang kết nối</Link>
        </div>
      )}

      <div className="card">
        <div className="px-4 py-3 border-b border-[var(--line)] flex justify-between items-center">
          <div className="font-semibold">Bài đăng gần đây</div>
          <Link href="/bai-dang" className="text-sm underline">Xem tất cả</Link>
        </div>
        {posts.length === 0 && <div className="p-4 text-sm text-gray-500">Chưa có bài đăng.</div>}
        {posts.map((p) => (
          <Link key={p.id} href={`/bai-dang/${p.id}`} className="flex items-center gap-3 px-4 py-3 border-b border-[var(--line)] last:border-0 hover:bg-gray-50">
            <span className="w-2 h-2 rounded-full shrink-0" style={{ background: p.brand_color }} />
            <div className="flex-1 min-w-0">
              <div className="text-sm font-medium truncate">{p.title || p.excerpt || '(không tiêu đề)'}</div>
              <div className="flex gap-1 mt-1 flex-wrap">
                {p.targets.map((t: any, i: number) => (
                  <span key={i} className="text-[11px] px-1.5 rounded" style={{ background: `${PLATFORM_COLOR[t.platform]}14`, color: PLATFORM_COLOR[t.platform] }}>{t.name}</span>
                ))}
              </div>
            </div>
            <div className="text-xs text-gray-500 w-28 text-right">{fmtTime(p.scheduled_at ?? p.published_at ?? p.created_at)}</div>
            <Badge {...(POST_STATUS[p.status] ?? { label: p.status, color: '#888' })} />
          </Link>
        ))}
      </div>
    </div>
  )
}

function Stat({ label, value, href, warn }: { label: string; value: number | undefined; href?: string; warn?: boolean }) {
  const body = (
    <div className={`card p-4 ${warn ? 'border-amber-300 bg-amber-50' : ''}`}>
      <div className="text-xs text-gray-500">{label}</div>
      <div className="text-2xl font-bold mt-1">{value ?? '—'}</div>
    </div>
  )
  return href ? <Link href={href}>{body}</Link> : body
}
