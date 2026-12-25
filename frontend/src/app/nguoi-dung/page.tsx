'use client'

/**
 * Quản lý tài khoản — chỉ admin. API: /api/admin/users (backend/src/routes/users.ts).
 * Dòng của chính mình ẩn nút Khoá / Xoá / Đặt lại mật khẩu và khoá ô vai trò —
 * backend cũng chặn, ẩn ở đây để không ai bấm vào một nút chắc chắn báo lỗi.
 */
import Link from 'next/link'
import { useCallback, useEffect, useState } from 'react'
import { Badge, Notice, PageTitle, useApp } from '@/components/Shell'
import { api, errMsg, fmtTime, type User } from '@/lib/api'

type Role = User['role']

interface Row extends User {
  status: 'active' | 'locked'
  created_at: string
}

const ROLES: Array<{ v: Role; label: string; help: string; color: string }> = [
  { v: 'admin', label: 'Quản trị viên', help: 'Toàn quyền: kết nối tài khoản, cài đặt, thương hiệu, người dùng.', color: '#c62828' },
  { v: 'editor', label: 'Biên tập', help: 'Soạn và đăng bài, quản lý sản phẩm, hộp thư. Không vào được cài đặt và người dùng.', color: '#1f6feb' },
  { v: 'staff', label: 'Chăm sóc khách', help: 'Hộp thư: đọc và trả lời tin nhắn / bình luận; xem sản phẩm. Không soạn / đăng bài.', color: '#1a7f37' },
]
const ROLE_OF = Object.fromEntries(ROLES.map((r) => [r.v, r])) as Record<Role, (typeof ROLES)[number]>

const USERNAME_RE = /^[a-zA-Z0-9._-]{3,60}$/ // khớp backend/src/routes/users.ts

const EMPTY = { username: '', fullname: '', password: '', role: 'staff' as Role }

export default function UsersPage() {
  const { user: me } = useApp()
  const [rows, setRows] = useState<Row[]>([])
  const [loading, setLoading] = useState(true)
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [creating, setCreating] = useState<typeof EMPTY | null>(null)
  const [editing, setEditing] = useState<{ id: number; username: string; fullname: string; role: Role } | null>(null)
  const [resetting, setResetting] = useState<{ id: number; name: string; password: string } | null>(null)

  const load = useCallback(async () => {
    const r = await api<{ data: Row[] }>('/admin/users')
    setRows(r.data)
  }, [])
  useEffect(() => {
    if (me.role !== 'admin') return
    load().catch((e) => setMsg({ kind: 'error', text: errMsg(e) })).finally(() => setLoading(false))
  }, [load, me.role])

  if (me.role !== 'admin') {
    return (
      <div className="max-w-3xl">
        <PageTitle title="Người dùng" />
        <Notice kind="warn">Chỉ quản trị viên mới quản lý được tài khoản. Đổi mật khẩu của bạn ở <Link className="underline" href="/cai-dat">Cài đặt</Link>.</Notice>
      </div>
    )
  }

  async function run(key: string, fn: () => Promise<unknown>, okText: string) {
    setBusy(key)
    setMsg(null)
    try {
      await fn()
      await load()
      setMsg({ kind: 'ok', text: okText })
      return true
    } catch (e) {
      setMsg({ kind: 'error', text: errMsg(e) })
      return false
    } finally {
      setBusy(null)
    }
  }

  async function create() {
    if (!creating) return
    const ok = await run('create', () => api('/admin/users', { body: creating }), `Đã tạo tài khoản "${creating.username.trim()}".`)
    if (ok) setCreating(null)
  }

  async function saveEdit() {
    if (!editing) return
    const old = rows.find((r) => r.id === editing.id)
    // Chỉ gửi vai trò khi thực sự đổi — sửa dòng của chính mình mà gửi role là backend từ chối cả request
    const body: Record<string, string> = { username: editing.username, fullname: editing.fullname }
    if (old && old.role !== editing.role) body.role = editing.role
    const ok = await run('edit', () => api(`/admin/users/${editing.id}`, { method: 'PUT', body }), 'Đã lưu thay đổi.')
    if (ok) setEditing(null)
  }

  async function resetPassword() {
    if (!resetting) return
    const ok = await run('reset', () => api(`/admin/users/${resetting.id}/reset-password`, { body: { password: resetting.password } }),
      `Đã đặt lại mật khẩu cho "${resetting.name}". Gửi mật khẩu mới cho họ và nhắc đổi ở trang Cài đặt.`)
    if (ok) setResetting(null)
  }

  function toggleLock(r: Row) {
    const lock = r.status === 'active'
    if (lock && !confirm(`Khoá tài khoản "${r.username}"? Người này bị đăng xuất ngay và không đăng nhập lại được cho tới khi mở khoá.`)) return
    run(`lock${r.id}`, () => api(`/admin/users/${r.id}`, { method: 'PUT', body: { status: lock ? 'locked' : 'active' } }),
      lock ? `Đã khoá "${r.username}".` : `Đã mở khoá "${r.username}".`)
  }

  function remove(r: Row) {
    if (!confirm(`Xoá hẳn tài khoản "${r.username}"?\n\nBài đăng và tin nhắn người này đã gửi vẫn giữ lại. Muốn tạm chặn thì dùng "Khoá" — xoá thì không khôi phục được.`)) return
    run(`del${r.id}`, () => api(`/admin/users/${r.id}`, { method: 'DELETE' }), `Đã xoá "${r.username}".`)
  }

  const c = creating
  const createInvalid = !c || !USERNAME_RE.test(c.username.trim()) || c.password.length < 8

  return (
    <div className="max-w-5xl">
      <PageTitle title="Người dùng" sub="Tài khoản đăng nhập Marketing Hub và quyền của từng người."
        actions={!creating && <button className="btn btn-primary" onClick={() => { setMsg(null); setEditing(null); setCreating({ ...EMPTY }) }}>+ Thêm người dùng</button>} />
      {msg && <Notice kind={msg.kind}>{msg.text}</Notice>}

      {c && (
        <div className="card p-5 mb-5">
          <div className="font-semibold mb-4">Tài khoản mới</div>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="label">Tên đăng nhập *</label>
              <input className="input" autoComplete="off" placeholder="vd: lan.cskh" value={c.username} onChange={(e) => setCreating({ ...c, username: e.target.value })} />
              {c.username && !USERNAME_RE.test(c.username.trim()) && <div className="text-xs text-red-700 mt-1">3–60 ký tự, chữ không dấu, số và . _ -</div>}
            </div>
            <div>
              <label className="label">Họ tên</label>
              <input className="input" value={c.fullname} onChange={(e) => setCreating({ ...c, fullname: e.target.value })} />
            </div>
            <div>
              <label className="label">Mật khẩu * (≥ 8 ký tự)</label>
              <input className="input" type="text" autoComplete="new-password" value={c.password} onChange={(e) => setCreating({ ...c, password: e.target.value })} />
              <div className="text-xs text-gray-500 mt-1">Hiện rõ để bạn chép gửi cho người dùng. Họ nên đổi lại ở trang Cài đặt.</div>
            </div>
            <RoleSelect value={c.role} onChange={(role) => setCreating({ ...c, role })} />
          </div>
          <div className="flex gap-2 mt-5">
            <button className="btn btn-primary" disabled={createInvalid || busy === 'create'} onClick={create}>{busy === 'create' ? 'Đang tạo…' : 'Tạo tài khoản'}</button>
            <button className="btn" onClick={() => setCreating(null)}>Huỷ</button>
          </div>
        </div>
      )}

      <div className="card overflow-x-auto">
        <table className="table">
          <thead>
            <tr><th>Tài khoản</th><th>Vai trò</th><th>Trạng thái</th><th>Tạo lúc</th><th className="text-right">Thao tác</th></tr>
          </thead>
          <tbody>
            {loading && <tr><td colSpan={5} className="text-gray-500">Đang tải…</td></tr>}
            {rows.map((r) => {
              const self = r.id === me.id
              if (editing?.id === r.id) {
                const e = editing
                return (
                  <tr key={r.id} className="bg-blue-50/40">
                    <td colSpan={5}>
                      <div className="grid grid-cols-3 gap-3">
                        <div><label className="label">Tên đăng nhập</label><input className="input" value={e.username} onChange={(ev) => setEditing({ ...e, username: ev.target.value })} /></div>
                        <div><label className="label">Họ tên</label><input className="input" value={e.fullname} onChange={(ev) => setEditing({ ...e, fullname: ev.target.value })} /></div>
                        {self
                          ? <div><label className="label">Vai trò</label><div className="text-sm pt-2 text-gray-600">{ROLE_OF[r.role].label} — không tự đổi được</div></div>
                          : <RoleSelect value={e.role} onChange={(role) => setEditing({ ...e, role })} />}
                      </div>
                      <div className="flex gap-2 mt-3">
                        <button className="btn btn-primary btn-sm" disabled={busy === 'edit' || !USERNAME_RE.test(e.username.trim())} onClick={saveEdit}>Lưu</button>
                        <button className="btn btn-sm" onClick={() => setEditing(null)}>Huỷ</button>
                      </div>
                    </td>
                  </tr>
                )
              }
              return (
                <tr key={r.id}>
                  <td>
                    <div className="font-semibold">{r.fullname || r.username}{self && <span className="text-xs font-normal text-gray-500"> (bạn)</span>}</div>
                    <div className="text-xs text-gray-500">{r.username}</div>
                  </td>
                  <td><Badge label={ROLE_OF[r.role]?.label ?? r.role} color={ROLE_OF[r.role]?.color ?? '#8892a0'} /></td>
                  <td>{r.status === 'active' ? <Badge label="Hoạt động" color="#1a7f37" /> : <Badge label="Đã khoá" color="#8892a0" />}</td>
                  <td className="text-gray-600">{fmtTime(r.created_at)}</td>
                  <td>
                    <div className="flex gap-1.5 justify-end flex-wrap">
                      <button className="btn btn-sm" onClick={() => { setMsg(null); setCreating(null); setResetting(null); setEditing({ id: r.id, username: r.username, fullname: r.fullname, role: r.role }) }}>Sửa</button>
                      {self ? (
                        <Link className="btn btn-sm" href="/cai-dat">Đổi mật khẩu</Link>
                      ) : (
                        <>
                          <button className="btn btn-sm" onClick={() => { setMsg(null); setEditing(null); setResetting({ id: r.id, name: r.username, password: '' }) }}>Đặt lại mật khẩu</button>
                          <button className="btn btn-sm" disabled={busy === `lock${r.id}`} onClick={() => toggleLock(r)}>{r.status === 'active' ? 'Khoá' : 'Mở khoá'}</button>
                          <button className="btn btn-sm btn-danger" disabled={busy === `del${r.id}`} onClick={() => remove(r)}>Xoá</button>
                        </>
                      )}
                    </div>
                    {resetting?.id === r.id && (
                      <div className="flex gap-2 mt-2 justify-end">
                        <input className="input max-w-[16rem]" type="text" autoComplete="new-password" placeholder="Mật khẩu mới (≥ 8 ký tự)" autoFocus
                          value={resetting.password} onChange={(e) => setResetting({ ...resetting, password: e.target.value })} />
                        <button className="btn btn-primary btn-sm shrink-0" disabled={resetting.password.length < 8 || busy === 'reset'} onClick={resetPassword}>Lưu</button>
                        <button className="btn btn-sm shrink-0" onClick={() => setResetting(null)}>Huỷ</button>
                      </div>
                    )}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      <div className="card p-4 mt-5 text-sm">
        <div className="font-semibold mb-2">Quyền theo vai trò</div>
        <ul className="space-y-1">
          {ROLES.map((r) => <li key={r.v}><Badge label={r.label} color={r.color} /> <span className="text-gray-600">{r.help}</span></li>)}
        </ul>
      </div>
    </div>
  )
}

function RoleSelect({ value, onChange }: { value: Role; onChange: (r: Role) => void }) {
  return (
    <div>
      <label className="label">Vai trò</label>
      <select className="input" value={value} onChange={(e) => onChange(e.target.value as Role)}>
        {ROLES.map((r) => <option key={r.v} value={r.v}>{r.label}</option>)}
      </select>
      <div className="text-xs text-gray-500 mt-1">{ROLE_OF[value].help}</div>
    </div>
  )
}
