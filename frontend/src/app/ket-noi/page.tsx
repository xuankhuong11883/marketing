'use client'

import Link from 'next/link'
import { useCallback, useEffect, useState } from 'react'
import { NeedBrand, Notice, PageTitle, useApp } from '@/components/Shell'
import { api, errMsg, fmtTime, PLATFORM_COLOR, PLATFORM_LABEL } from '@/lib/api'

interface Account {
  id: number
  platform: string
  name: string
  avatar_url: string | null
  is_active: boolean
  last_error: string | null
  token_expires_at: string | null
  today_posts?: number
  last_post_at?: string | null
  meta: Record<string, any>
}

const OAUTH = ['facebook', 'zalo', 'tiktok', 'youtube', 'threads', 'linkedin', 'x']

const HELP: Record<string, string> = {
  facebook: 'Kết nối một lần là lấy được mọi Facebook Page bạn quản lý, kèm tài khoản Instagram Business gắn với Page.',
  zalo: 'Đăng bài viết trên Zalo OA và nhận tin nhắn.',
  tiktok: 'Đăng ảnh / video lên TikTok. Cần xác minh tên miền trong app TikTok.',
  youtube: 'Đăng video (Shorts) — chỉ nhận video, không đăng ảnh.',
  threads: 'Đăng bài Threads, đọc + trả lời bình luận.',
  linkedin: 'Đăng lên trang cá nhân LinkedIn.',
  x: 'Đăng tweet (280 ký tự tính trọng số).',
}

export default function ConnectPage() {
  return <NeedBrand><Connect /></NeedBrand>
}

function Connect() {
  const { brand, user } = useApp()
  const isAdmin = user.role === 'admin'
  const [accounts, setAccounts] = useState<Account[]>([])
  const [configured, setConfigured] = useState<Record<string, boolean>>({})
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error' | 'warn'; text: string } | null>(null)
  const [manual, setManual] = useState<{ name: string; profile_url: string; default_link: string; persona: string } | null>(null)
  const [busy, setBusy] = useState<string | null>(null)

  const load = useCallback(async () => {
    const r = await api<{ data: { accounts: Account[]; configured: Record<string, boolean> } }>(`/admin/social/overview?brand_id=${brand!.id}`)
    setAccounts(r.data.accounts)
    setConfigured(r.data.configured)
  }, [brand])

  useEffect(() => { load().catch((e) => setMsg({ kind: 'error', text: errMsg(e) })) }, [load])

  // Quay về từ OAuth: ?connected=facebook&saved=2 | ?error=…
  useEffect(() => {
    const q = new URLSearchParams(window.location.search)
    if (q.get('error')) setMsg({ kind: 'error', text: q.get('error')! })
    else if (q.get('connected')) {
      const warn = q.get('warn')
      setMsg({ kind: warn ? 'warn' : 'ok', text: `Đã kết nối ${PLATFORM_LABEL[q.get('connected')!] ?? q.get('connected')}: lưu ${q.get('saved') ?? 0} tài khoản.${warn ? ` Lưu ý: ${warn}` : ''}` })
    }
    if (q.toString()) window.history.replaceState(null, '', '/ket-noi')
  }, [])

  async function connect(platform: string) {
    setBusy(platform)
    try {
      const r = await api<{ data: { url: string } }>(`/admin/social/accounts/connect/${platform}`, { body: { brand_id: brand!.id } })
      window.location.href = r.data.url
    } catch (e) {
      setMsg({ kind: 'error', text: errMsg(e) })
      setBusy(null)
    }
  }

  async function addManual() {
    if (!manual) return
    setBusy('manual')
    try {
      await api('/admin/social/accounts/manual', { body: { brand_id: brand!.id, ...manual } })
      setManual(null)
      await load()
    } catch (e) {
      setMsg({ kind: 'error', text: errMsg(e) })
    } finally {
      setBusy(null)
    }
  }

  async function toggle(a: Account) {
    try {
      await api(`/admin/social/accounts/${a.id}`, { method: 'PATCH', body: { is_active: !a.is_active } })
      await load()
    } catch (e) { setMsg({ kind: 'error', text: errMsg(e) }) }
  }

  async function editLink(a: Account) {
    const v = prompt(`Link mặc định gắn vào bài của "${a.name}" (link tiếp thị liên kết, để trống = không):`, a.meta?.default_link ?? '')
    if (v === null) return
    try {
      await api(`/admin/social/accounts/${a.id}`, { method: 'PATCH', body: { default_link: v } })
      await load()
    } catch (e) { setMsg({ kind: 'error', text: errMsg(e) }) }
  }

  async function remove(a: Account) {
    if (!confirm(`Gỡ "${a.name}" khỏi ${brand!.name}? Hội thoại của tài khoản này cũng bị xoá.`)) return
    try {
      await api(`/admin/social/accounts/${a.id}`, { method: 'DELETE' })
      await load()
    } catch (e) { setMsg({ kind: 'error', text: errMsg(e) }) }
  }

  async function sync(a: Account) {
    setBusy(`sync${a.id}`)
    try {
      const r = await api<{ data: { messages: number; comments: number } }>(`/admin/social/accounts/${a.id}/sync`, { body: {} })
      setMsg({ kind: 'ok', text: `${a.name}: kéo về ${r.data.messages} tin nhắn, ${r.data.comments} bình luận.` })
    } catch (e) { setMsg({ kind: 'error', text: errMsg(e) }) } finally { setBusy(null) }
  }

  return (
    <div className="max-w-5xl">
      <PageTitle title={`Kết nối tài khoản — ${brand!.name}`} sub="Tài khoản kết nối ở đây chỉ đăng bài của thương hiệu này." />
      {msg && <Notice kind={msg.kind}>{msg.text}</Notice>}

      <div className="card mb-6">
        <div className="px-4 py-3 border-b border-[var(--line)] font-semibold">Tài khoản đã kết nối ({accounts.length})</div>
        {accounts.length === 0 && <div className="p-4 text-sm text-gray-500">Chưa có tài khoản nào — kết nối ở bên dưới.</div>}
        {accounts.map((a) => (
          <div key={a.id} className="flex items-start gap-3 px-4 py-3 border-b border-[var(--line)] last:border-0">
            {a.avatar_url
              // eslint-disable-next-line @next/next/no-img-element
              ? <img src={a.avatar_url} alt="" className="w-9 h-9 rounded-full object-cover" />
              : <div className="w-9 h-9 rounded-full grid place-items-center text-white text-sm font-bold" style={{ background: PLATFORM_COLOR[a.platform] }}>{a.name.slice(0, 1)}</div>}
            <div className="flex-1 min-w-0">
              <div className="text-sm font-semibold">{a.name} {!a.is_active && <span className="text-xs text-gray-500 font-normal">(đang tắt)</span>}</div>
              <div className="text-xs text-gray-500">
                {PLATFORM_LABEL[a.platform]}{a.meta?.manual && ' · đăng tay'}
                {' · '}hôm nay {a.today_posts ?? 0} bài{a.last_post_at && ` · bài gần nhất ${fmtTime(a.last_post_at)}`}
                {a.token_expires_at && ` · token hết hạn ${fmtTime(a.token_expires_at)}`}
              </div>
              {a.meta?.default_link && <div className="text-xs text-blue-700 truncate">Link mặc định: {a.meta.default_link}</div>}
              {a.last_error && <div className="text-xs text-red-700 mt-0.5">Lỗi gần nhất: {a.last_error}</div>}
            </div>
            <div className="flex gap-1.5 shrink-0">
              {!a.meta?.manual && <button className="btn btn-sm" disabled={busy === `sync${a.id}`} onClick={() => sync(a)}>Đồng bộ hộp thư</button>}
              {isAdmin && <>
                <button className="btn btn-sm" onClick={() => editLink(a)}>Link</button>
                <button className="btn btn-sm" onClick={() => toggle(a)}>{a.is_active ? 'Tắt' : 'Bật'}</button>
                {a.last_error && !a.meta?.manual && OAUTH.includes(a.platform === 'instagram' ? 'facebook' : a.platform) && (
                  <button className="btn btn-sm" onClick={() => connect(a.platform === 'instagram' ? 'facebook' : a.platform)}>Kết nối lại</button>
                )}
                <button className="btn btn-sm btn-danger" onClick={() => remove(a)}>Gỡ</button>
              </>}
            </div>
          </div>
        ))}
      </div>

      {isAdmin && <>
        <div className="font-semibold mb-3">Thêm tài khoản</div>
        <div className="grid grid-cols-2 gap-3 mb-6">
          {OAUTH.map((p) => (
            <div key={p} className="card p-4 flex gap-3">
              <div className="w-2 rounded-full" style={{ background: PLATFORM_COLOR[p] }} />
              <div className="flex-1">
                <div className="font-semibold text-sm">{p === 'facebook' ? 'Facebook Page + Instagram' : PLATFORM_LABEL[p]}</div>
                <p className="text-xs text-gray-500 my-1">{HELP[p]}</p>
                {configured[p]
                  ? <button className="btn btn-sm btn-primary" disabled={busy === p} onClick={() => connect(p)}>{busy === p ? 'Đang mở…' : 'Kết nối'}</button>
                  : <span className="text-xs text-amber-700">Chưa nhập App ID / secret — <Link className="underline" href="/cai-dat">mở Cài đặt</Link></span>}
              </div>
            </div>
          ))}
          <div className="card p-4 flex gap-3">
            <div className="w-2 rounded-full" style={{ background: PLATFORM_COLOR.facebook_personal }} />
            <div className="flex-1">
              <div className="font-semibold text-sm">Facebook cá nhân / Nhóm (đăng tay)</div>
              <p className="text-xs text-gray-500 my-1">
                Facebook không có API cho nick cá nhân và Nhóm. Đến giờ, hệ thống báo bạn + chuẩn bị sẵn nội dung để sao chép,
                bạn đăng tay rồi dán link bài lại.
              </p>
              <button className="btn btn-sm" onClick={() => setManual({ name: '', profile_url: '', default_link: '', persona: '' })}>+ Thêm</button>
            </div>
          </div>
        </div>
      </>}

      {manual && (
        <div className="card p-5 mb-6">
          <div className="font-semibold mb-3">Tài khoản đăng tay mới</div>
          <div className="grid grid-cols-2 gap-3">
            <div><label className="label">Tên hiển thị *</label><input className="input" value={manual.name} onChange={(e) => setManual({ ...manual, name: e.target.value })} placeholder="Nhóm Sống khoẻ mỗi ngày" /></div>
            <div><label className="label">Link trang cá nhân / nhóm</label><input className="input" value={manual.profile_url} onChange={(e) => setManual({ ...manual, profile_url: e.target.value })} /></div>
            <div><label className="label">Link mặc định gắn vào bài</label><input className="input" value={manual.default_link} onChange={(e) => setManual({ ...manual, default_link: e.target.value })} /></div>
            <div><label className="label">Giọng văn của nick</label><input className="input" value={manual.persona} onChange={(e) => setManual({ ...manual, persona: e.target.value })} placeholder="Xưng 'mình', mẹ bỉm sữa 30 tuổi…" /></div>
          </div>
          <div className="flex gap-2 mt-4">
            <button className="btn btn-primary" disabled={!manual.name.trim() || busy === 'manual'} onClick={addManual}>Lưu</button>
            <button className="btn" onClick={() => setManual(null)}>Huỷ</button>
          </div>
        </div>
      )}
    </div>
  )
}
