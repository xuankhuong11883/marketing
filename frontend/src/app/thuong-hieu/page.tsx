'use client'

import { useState } from 'react'
import { Notice, PageTitle, useApp } from '@/components/Shell'
import { api, errMsg, fmtTime, type Brand } from '@/lib/api'

const INDUSTRY = [
  { v: 'general', l: 'Hàng tiêu dùng chung' },
  { v: 'supplement', l: 'Thực phẩm bảo vệ sức khoẻ (TPCN)' },
  { v: 'cosmetic', l: 'Mỹ phẩm' },
  { v: 'food', l: 'Thực phẩm thường' },
]

const EMPTY = {
  name: '', website_url: '', sync_type: 'none', api_url: '', industry: 'general', disclaimer_enabled: true,
  disclaimer_text: '', voice_notes: '', hotline: '', color: '#1f6feb', is_active: true,
}

type Form = typeof EMPTY

export default function BrandsPage() {
  const { brands, reloadBrands, user } = useApp()
  const isAdmin = user.role === 'admin'
  const [editing, setEditing] = useState<{ id: number | null; form: Form } | null>(null)
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)
  const [busy, setBusy] = useState<string | null>(null)

  function edit(b: Brand | null) {
    setMsg(null)
    setEditing(b ? {
      id: b.id,
      form: {
        name: b.name, website_url: b.website_url ?? '', sync_type: b.sync_type, api_url: b.api_url ?? '', industry: b.industry,
        disclaimer_enabled: b.disclaimer_enabled, disclaimer_text: b.disclaimer_text ?? '', voice_notes: b.voice_notes ?? '',
        hotline: b.hotline ?? '', color: b.color, is_active: b.is_active,
      },
    } : { id: null, form: { ...EMPTY } })
  }

  async function save() {
    if (!editing) return
    setBusy('save')
    try {
      await api(editing.id ? `/admin/brands/${editing.id}` : '/admin/brands', { method: editing.id ? 'PUT' : 'POST', body: editing.form })
      await reloadBrands()
      setEditing(null)
      setMsg({ kind: 'ok', text: 'Đã lưu thương hiệu.' })
    } catch (e) {
      setMsg({ kind: 'error', text: errMsg(e) })
    } finally {
      setBusy(null)
    }
  }

  async function sync(b: Brand) {
    setBusy(`sync${b.id}`)
    setMsg(null)
    try {
      const r = await api<{ data: { products: number; deactivated: number; articles: number } }>(`/admin/brands/${b.id}/sync`, { body: {} })
      setMsg({ kind: 'ok', text: `${b.name}: đồng bộ ${r.data.products} sản phẩm, ${r.data.articles} bài viết${r.data.deactivated ? `, ẩn ${r.data.deactivated} sản phẩm không còn trên website` : ''}.` })
      await reloadBrands()
    } catch (e) {
      setMsg({ kind: 'error', text: errMsg(e) })
      await reloadBrands()
    } finally {
      setBusy(null)
    }
  }

  async function remove(b: Brand) {
    if (!confirm(`Xoá thương hiệu "${b.name}" cùng toàn bộ sản phẩm và bài đăng của nó?`)) return
    try {
      await api(`/admin/brands/${b.id}`, { method: 'DELETE' })
      await reloadBrands()
    } catch (e) {
      setMsg({ kind: 'error', text: errMsg(e) })
    }
  }

  const f = editing?.form
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setEditing((e) => e && { ...e, form: { ...e.form, [k]: v } })

  return (
    <div className="max-w-5xl">
      <PageTitle title="Thương hiệu" sub="Mỗi thương hiệu có tài khoản mạng xã hội, sản phẩm và câu khuyến cáo riêng."
        actions={isAdmin && <button className="btn btn-primary" onClick={() => edit(null)}>+ Thêm thương hiệu</button>} />
      {msg && <Notice kind={msg.kind}>{msg.text}</Notice>}

      {editing && f && (
        <div className="card p-5 mb-5">
          <div className="font-semibold mb-4">{editing.id ? 'Sửa thương hiệu' : 'Thương hiệu mới'}</div>
          <div className="grid grid-cols-2 gap-4">
            <div><label className="label">Tên *</label><input className="input" value={f.name} onChange={(e) => set('name', e.target.value)} /></div>
            <div className="flex gap-3">
              <div className="flex-1"><label className="label">Hotline</label><input className="input" value={f.hotline} onChange={(e) => set('hotline', e.target.value)} /></div>
              <div><label className="label">Màu</label><input type="color" className="h-[38px] w-14 rounded border border-[var(--line)]" value={f.color} onChange={(e) => set('color', e.target.value)} /></div>
            </div>
            <div><label className="label">Website</label><input className="input" placeholder="https://nocovy.com" value={f.website_url} onChange={(e) => set('website_url', e.target.value)} /></div>
            <div>
              <label className="label">Ngành hàng (quyết định luật quảng cáo AI phải theo)</label>
              <select className="input" value={f.industry} onChange={(e) => set('industry', e.target.value)}>
                {INDUSTRY.map((i) => <option key={i.v} value={i.v}>{i.l}</option>)}
              </select>
            </div>
            <div>
              <label className="label">Nguồn sản phẩm</label>
              <select className="input" value={f.sync_type} onChange={(e) => set('sync_type', e.target.value)}>
                <option value="none">Chỉ nhập tay</option>
                <option value="nocovy">Đồng bộ từ website (API kiểu Nocovy) + nhập tay</option>
              </select>
            </div>
            <div>
              <label className="label">Địa chỉ API của website {f.sync_type === 'nocovy' && '*'}</label>
              <input className="input" placeholder="https://api.nocovy.com" disabled={f.sync_type === 'none'} value={f.api_url} onChange={(e) => set('api_url', e.target.value)} />
            </div>
            <div className="col-span-2">
              <label className="flex items-center gap-2 text-sm mb-2">
                <input type="checkbox" checked={f.disclaimer_enabled} onChange={(e) => set('disclaimer_enabled', e.target.checked)} />
                Tự nối câu khuyến cáo vào cuối mọi bài đăng
              </label>
              <textarea className="input" rows={2} disabled={!f.disclaimer_enabled} value={f.disclaimer_text} onChange={(e) => set('disclaimer_text', e.target.value)}
                placeholder={f.industry === 'supplement' ? 'Để trống = câu luật định: "Thực phẩm này không phải là thuốc và không có tác dụng thay thế thuốc chữa bệnh."' : 'Câu khuyến cáo (để trống = không nối)'} />
            </div>
            <div className="col-span-2">
              <label className="label">Giọng văn / ghi chú cho AI</label>
              <textarea className="input" rows={3} value={f.voice_notes} onChange={(e) => set('voice_notes', e.target.value)}
                placeholder="VD: Xưng 'Nocovy', gọi khách 'anh/chị'. Giọng ấm áp, chân thật, không phóng đại." />
            </div>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={f.is_active} onChange={(e) => set('is_active', e.target.checked)} /> Đang hoạt động
            </label>
          </div>
          <div className="flex gap-2 mt-5">
            <button className="btn btn-primary" disabled={busy === 'save' || !f.name.trim()} onClick={save}>{busy === 'save' ? 'Đang lưu…' : 'Lưu'}</button>
            <button className="btn" onClick={() => setEditing(null)}>Huỷ</button>
          </div>
        </div>
      )}

      <div className="grid gap-3">
        {brands.length === 0 && !editing && <div className="card p-6 text-sm text-gray-500">Chưa có thương hiệu nào.</div>}
        {brands.map((b) => (
          <div key={b.id} className="card p-4 flex items-start gap-4">
            <span className="w-3 h-3 rounded-full mt-1.5 shrink-0" style={{ background: b.color }} />
            <div className="flex-1 min-w-0">
              <div className="font-semibold">{b.name} {!b.is_active && <span className="text-xs text-gray-500 font-normal">(đang tắt)</span>}</div>
              <div className="text-xs text-gray-500 mt-0.5">
                {INDUSTRY.find((i) => i.v === b.industry)?.l}
                {b.website_url && <> · <a className="underline" href={b.website_url} target="_blank" rel="noreferrer">{b.website_url}</a></>}
              </div>
              {b.stats && <div className="text-xs text-gray-600 mt-1">{b.stats.accounts} tài khoản · {b.stats.products} sản phẩm · {b.stats.posts} bài đăng</div>}
              {b.sync_type === 'nocovy' && (
                <div className="text-xs mt-1">
                  Đồng bộ lần cuối: {fmtTime(b.last_synced_at)}
                  {b.last_sync_error && <span className="text-red-700"> — lỗi: {b.last_sync_error}</span>}
                </div>
              )}
            </div>
            {isAdmin && (
              <div className="flex gap-2 shrink-0">
                {b.sync_type === 'nocovy' && (
                  <button className="btn btn-sm" disabled={busy === `sync${b.id}`} onClick={() => sync(b)}>{busy === `sync${b.id}` ? 'Đang đồng bộ…' : '↻ Đồng bộ'}</button>
                )}
                <button className="btn btn-sm" onClick={() => edit(b)}>Sửa</button>
                <button className="btn btn-sm btn-danger" onClick={() => remove(b)}>Xoá</button>
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  )
}
