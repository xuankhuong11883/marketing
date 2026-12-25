'use client'

/**
 * Website đã kết nối để đăng BÀI VIẾT (Nocovy, Trà Phật Thủ). Chỉ quản trị viên.
 * Hub đăng nhập vào trang quản trị của website bằng một tài khoản biên tập — mật
 * khẩu lưu ở máy chủ Hub và không bao giờ hiện lại; để trống khi sửa = giữ nguyên.
 */
import Link from 'next/link'
import { useCallback, useEffect, useState } from 'react'
import { Notice, PageTitle, useApp } from '@/components/Shell'
import { api, errMsg, fmtTime } from '@/lib/api'
import type { SiteKindInfo, WebSite } from '@/lib/web'

const EMPTY = { name: '', kind: 'nocovy', api_url: '', site_url: '', username: '', password: '', lang: 'vi', brand_id: '' as number | '', is_active: true }

export default function WebSitesPage() {
  const { user, brands, brandId } = useApp()
  const [sites, setSites] = useState<WebSite[] | null>(null)
  const [kinds, setKinds] = useState<Record<string, SiteKindInfo>>({})
  const [form, setForm] = useState<typeof EMPTY | null>(null)
  const [editId, setEditId] = useState<number | null>(null)
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)
  const [busy, setBusy] = useState<number | 'save' | null>(null)

  const load = useCallback(async () => {
    const [s, m] = await Promise.all([
      api<{ data: WebSite[] }>('/admin/web/sites'),
      api<{ data: { kinds: Record<string, SiteKindInfo> } }>('/admin/web/meta'),
    ])
    setSites(s.data); setKinds(m.data.kinds)
  }, [])
  useEffect(() => { load().catch((e) => setMsg({ kind: 'error', text: errMsg(e) })) }, [load])

  if (user.role !== 'admin') return <Notice kind="warn">Chỉ quản trị viên quản lý kết nối website.</Notice>

  function startNew() {
    setEditId(null)
    setForm({ ...EMPTY, brand_id: brandId || '' })
  }
  function startEdit(s: WebSite) {
    setEditId(s.id)
    setForm({ name: s.name, kind: s.kind, api_url: s.api_url, site_url: s.site_url, username: s.username, password: '', lang: s.lang, brand_id: s.brand_id ?? '', is_active: s.is_active })
  }

  async function save() {
    if (!form) return
    setBusy('save'); setMsg(null)
    try {
      const body = { ...form, brand_id: form.brand_id || null }
      if (editId) await api(`/admin/web/sites/${editId}`, { method: 'PUT', body })
      else await api('/admin/web/sites', { body })
      setForm(null); setEditId(null)
      await load()
      setMsg({ kind: 'ok', text: 'Đã lưu. Bấm "Kiểm tra kết nối" để chắc Hub đăng nhập được.' })
    } catch (e) { setMsg({ kind: 'error', text: errMsg(e) }) } finally { setBusy(null) }
  }

  async function test(id: number) {
    setBusy(id); setMsg(null)
    try {
      const r = await api<{ data: { categories: number } }>(`/admin/web/sites/${id}/test`, { body: {} })
      setMsg({ kind: 'ok', text: `Kết nối được — website có ${r.data.categories} chuyên mục.` })
    } catch (e) { setMsg({ kind: 'error', text: errMsg(e) }) } finally { setBusy(null); load().catch(() => {}) }
  }

  async function remove(s: WebSite) {
    if (!confirm(`Bỏ kết nối "${s.name}"? Bài đã soạn ở Hub vẫn giữ; bài trên website không bị đụng tới.`)) return
    try { await api(`/admin/web/sites/${s.id}`, { method: 'DELETE' }); await load() } catch (e) { setMsg({ kind: 'error', text: errMsg(e) }) }
  }

  const k = form ? kinds[form.kind] : null
  return (
    <div className="max-w-5xl">
      <PageTitle title="Website đã kết nối" sub="Website nhận bài viết từ Hub."
        actions={<><Link href="/bai-viet" className="btn">← Bài viết website</Link><button className="btn btn-primary" onClick={startNew}>+ Kết nối website</button></>} />
      {msg && <Notice kind={msg.kind}>{msg.text}</Notice>}

      {form && (
        <div className="wp-box mb-5">
          <div className="wp-box-h cursor-default">{editId ? 'Sửa kết nối' : 'Kết nối website mới'}</div>
          <div className="wp-box-b grid sm:grid-cols-2 gap-3">
            <div><label className="label">Tên hiển thị</label><input className="input" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Website Nocovy" /></div>
            <div>
              <label className="label">Loại website</label>
              <select className="input" value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value, lang: 'vi' })}>
                {Object.entries(kinds).map(([v, x]) => <option key={v} value={v}>{x.label}</option>)}
              </select>
            </div>
            <div><label className="label">Địa chỉ API</label><input className="input" value={form.api_url} onChange={(e) => setForm({ ...form, api_url: e.target.value })} placeholder="https://api.nocovy.com" /></div>
            <div><label className="label">Địa chỉ website (để dựng link bài)</label><input className="input" value={form.site_url} onChange={(e) => setForm({ ...form, site_url: e.target.value })} placeholder="https://nocovy.com" /></div>
            <div><label className="label">Tên đăng nhập (tài khoản biên tập trên website)</label><input className="input" autoComplete="off" value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} /></div>
            <div><label className="label">Mật khẩu{editId && ' (để trống = giữ nguyên)'}</label><input className="input" type="password" autoComplete="new-password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} /></div>
            <div>
              <label className="label">Thương hiệu</label>
              <select className="input" value={form.brand_id} onChange={(e) => setForm({ ...form, brand_id: e.target.value ? Number(e.target.value) : '' })}>
                <option value="">— Không gắn —</option>
                {brands.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              </select>
            </div>
            {k && k.langs.length > 1 && (
              <div>
                <label className="label">Ngôn ngữ bài</label>
                <select className="input" value={form.lang} onChange={(e) => setForm({ ...form, lang: e.target.value })}>
                  {k.langs.map((l) => <option key={l} value={l}>{l === 'vi' ? 'Tiếng Việt' : 'English'}</option>)}
                </select>
              </div>
            )}
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={form.is_active} onChange={(e) => setForm({ ...form, is_active: e.target.checked })} /> Đang dùng</label>
            {k && <div className="sm:col-span-2 text-xs text-gray-600 bg-[#f6f7f7] p-2">{k.help}</div>}
          </div>
          <div className="wp-box-f">
            <button className="wp-link" onClick={() => { setForm(null); setEditId(null) }}>Huỷ</button>
            <button className="btn wp-btn-primary" disabled={busy !== null} onClick={save}>{busy === 'save' ? 'Đang lưu…' : 'Lưu'}</button>
          </div>
        </div>
      )}

      <div className="wp-box overflow-x-auto">
        <table className="table">
          <thead><tr><th>Website</th><th>Loại</th><th>Thương hiệu</th><th>Tình trạng</th><th /></tr></thead>
          <tbody>
            {sites?.length === 0 && <tr><td colSpan={5} className="text-gray-500">Chưa kết nối website nào.</td></tr>}
            {sites?.map((s) => (
              <tr key={s.id}>
                <td>
                  <div className="font-semibold">{s.name}{!s.is_active && <span className="text-gray-500 font-normal"> — đang tắt</span>}</div>
                  <div className="text-xs text-gray-500">{s.site_url} · API {s.api_url} · {s.username}{s.lang !== 'vi' ? ` · ${s.lang}` : ''}</div>
                </td>
                <td className="text-sm">{kinds[s.kind]?.label ?? s.kind}</td>
                <td className="text-sm">{s.brand_name ?? '—'}</td>
                <td className="text-xs">
                  {s.last_error ? <span className="text-red-700">{s.last_error}</span>
                    : s.last_ok_at ? <span className="text-green-700">Kết nối tốt · {fmtTime(s.last_ok_at)}</span>
                    : <span className="text-gray-500">Chưa kiểm tra</span>}
                </td>
                <td className="whitespace-nowrap text-sm">
                  <button className="wp-link" disabled={busy !== null} onClick={() => test(s.id)}>{busy === s.id ? 'Đang kiểm…' : 'Kiểm tra kết nối'}</button>
                  {' · '}<button className="wp-link" onClick={() => startEdit(s)}>Sửa</button>
                  {' · '}<button className="wp-link wp-link-danger" onClick={() => remove(s)}>Xoá</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-gray-500 mt-3">
        Nên tạo một tài khoản biên tập RIÊNG cho Hub trên mỗi website (không bật xác thực 2 lớp — Hub không nhập được mã).
        Khoá tài khoản đó trên website là cắt quyền đăng bài của Hub ngay.
      </p>
    </div>
  )
}
