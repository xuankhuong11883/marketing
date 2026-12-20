'use client'

import { useCallback, useEffect, useState } from 'react'
import { Badge, Notice, PageTitle, useApp } from '@/components/Shell'
import { api, errMsg, fmtTime, fmtVnd } from '@/lib/api'

interface Variant { label: string; price: number | string; discount_price: number | string | null }
interface Product {
  id: number; brand_id: number; brand_name: string; source: 'manual' | 'website'; name: string; url: string | null
  short_description: string | null; description?: string | null; images: string[]; base_price: string | null; discount_price: string | null
  variants: Variant[]; active: boolean; synced_at: string | null
}

const EMPTY = { name: '', url: '', short_description: '', description: '', images: '', base_price: '', discount_price: '', variants: [] as Variant[], active: true }
type Form = typeof EMPTY

export default function ProductsPage() {
  const { brandId, brands } = useApp()
  const [rows, setRows] = useState<Product[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [search, setSearch] = useState('')
  const [editing, setEditing] = useState<{ id: number | null; brand_id: number; form: Form } | null>(null)
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)

  const load = useCallback(async () => {
    const q = new URLSearchParams({ page: String(page), limit: '30' })
    if (brandId) q.set('brand_id', String(brandId))
    if (search.trim()) q.set('search', search.trim())
    const r = await api<{ data: Product[]; total: number }>(`/admin/products?${q}`)
    setRows(r.data)
    setTotal(r.total)
  }, [brandId, page, search])

  useEffect(() => {
    const t = setTimeout(() => { load().catch((e) => setMsg({ kind: 'error', text: errMsg(e) })) }, 250)
    return () => clearTimeout(t)
  }, [load])

  async function edit(p: Product | null) {
    setMsg(null)
    if (!p) {
      if (!brandId) { setMsg({ kind: 'error', text: 'Chọn một thương hiệu ở thanh bên trước khi thêm sản phẩm.' }); return }
      setEditing({ id: null, brand_id: brandId, form: { ...EMPTY } })
      return
    }
    const full = (await api<{ data: Product }>(`/admin/products/${p.id}`)).data
    setEditing({
      id: p.id, brand_id: p.brand_id,
      form: {
        name: full.name, url: full.url ?? '', short_description: full.short_description ?? '', description: full.description ?? '',
        images: (full.images ?? []).join('\n'), base_price: full.base_price ?? '', discount_price: full.discount_price ?? '',
        variants: full.variants ?? [], active: full.active,
      },
    })
  }

  async function save() {
    if (!editing) return
    const f = editing.form
    const body = {
      brand_id: editing.brand_id, name: f.name, url: f.url, short_description: f.short_description, description: f.description,
      images: f.images.split('\n').map((s) => s.trim()).filter(Boolean),
      base_price: f.base_price === '' ? null : f.base_price, discount_price: f.discount_price, variants: f.variants, active: f.active,
    }
    try {
      await api(editing.id ? `/admin/products/${editing.id}` : '/admin/products', { method: editing.id ? 'PUT' : 'POST', body })
      setEditing(null)
      setMsg({ kind: 'ok', text: 'Đã lưu sản phẩm.' })
      await load()
    } catch (e) {
      setMsg({ kind: 'error', text: errMsg(e) })
    }
  }

  async function toggle(p: Product) {
    try {
      await api(`/admin/products/${p.id}`, { method: 'PUT', body: p.source === 'website' ? { active: !p.active } : { ...(await api<{ data: Product }>(`/admin/products/${p.id}`)).data, active: !p.active } })
      await load()
    } catch (e) { setMsg({ kind: 'error', text: errMsg(e) }) }
  }

  async function remove(p: Product) {
    if (!confirm(`Xoá "${p.name}"?`)) return
    try { await api(`/admin/products/${p.id}`, { method: 'DELETE' }); await load() } catch (e) { setMsg({ kind: 'error', text: errMsg(e) }) }
  }

  const f = editing?.form
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setEditing((e) => e && { ...e, form: { ...e.form, [k]: v } })
  const pages = Math.max(1, Math.ceil(total / 30))

  return (
    <div className="max-w-6xl">
      <PageTitle title="Sản phẩm" sub="Nguồn dữ kiện cho AI soạn bài. Sản phẩm đồng bộ từ website chỉ bật/tắt được ở đây — sửa trên website."
        actions={<button className="btn btn-primary" onClick={() => edit(null)}>+ Thêm tay</button>} />
      {msg && <Notice kind={msg.kind}>{msg.text}</Notice>}

      {editing && f && (
        <div className="card p-5 mb-5">
          <div className="font-semibold mb-4">{editing.id ? 'Sửa sản phẩm' : `Sản phẩm mới — ${brands.find((b) => b.id === editing.brand_id)?.name}`}</div>
          <div className="grid grid-cols-2 gap-4">
            <div><label className="label">Tên *</label><input className="input" value={f.name} onChange={(e) => set('name', e.target.value)} /></div>
            <div><label className="label">Link trang sản phẩm / link tiếp thị liên kết</label><input className="input" value={f.url} onChange={(e) => set('url', e.target.value)} /></div>
            <div><label className="label">Giá bán</label><input className="input" inputMode="numeric" value={f.base_price} onChange={(e) => set('base_price', e.target.value.replace(/\D/g, ''))} /></div>
            <div><label className="label">Giá khuyến mãi (trống = không giảm)</label><input className="input" inputMode="numeric" value={f.discount_price} onChange={(e) => set('discount_price', e.target.value.replace(/\D/g, ''))} /></div>
            <div className="col-span-2"><label className="label">Mô tả ngắn</label><textarea className="input" rows={2} value={f.short_description} onChange={(e) => set('short_description', e.target.value)} /></div>
            <div className="col-span-2"><label className="label">Mô tả chi tiết (AI chỉ dùng dữ kiện có ở đây)</label><textarea className="input" rows={5} value={f.description} onChange={(e) => set('description', e.target.value)} /></div>
            <div className="col-span-2"><label className="label">Link ảnh (mỗi dòng một link)</label><textarea className="input" rows={3} value={f.images} onChange={(e) => set('images', e.target.value)} /></div>
            <div className="col-span-2">
              <label className="label">Quy cách (không bắt buộc)</label>
              {f.variants.map((v, i) => (
                <div key={i} className="flex gap-2 mb-2">
                  <input className="input" placeholder="Hộp 30 viên" value={v.label} onChange={(e) => set('variants', f.variants.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))} />
                  <input className="input w-40" placeholder="Giá" inputMode="numeric" value={v.price} onChange={(e) => set('variants', f.variants.map((x, j) => (j === i ? { ...x, price: e.target.value.replace(/\D/g, '') } : x)))} />
                  <input className="input w-40" placeholder="Giá KM" inputMode="numeric" value={v.discount_price ?? ''} onChange={(e) => set('variants', f.variants.map((x, j) => (j === i ? { ...x, discount_price: e.target.value.replace(/\D/g, '') } : x)))} />
                  <button className="btn btn-sm btn-danger" onClick={() => set('variants', f.variants.filter((_, j) => j !== i))}>✕</button>
                </div>
              ))}
              <button className="btn btn-sm" onClick={() => set('variants', [...f.variants, { label: '', price: '', discount_price: '' }])}>+ Thêm quy cách</button>
            </div>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.active} onChange={(e) => set('active', e.target.checked)} /> Đang bán</label>
          </div>
          <div className="flex gap-2 mt-5">
            <button className="btn btn-primary" disabled={!f.name.trim()} onClick={save}>Lưu</button>
            <button className="btn" onClick={() => setEditing(null)}>Huỷ</button>
          </div>
        </div>
      )}

      <input className="input mb-3 max-w-sm" placeholder="Tìm sản phẩm…" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1) }} />
      <div className="card overflow-hidden">
        <table className="table">
          <thead><tr><th className="w-14"></th><th>Sản phẩm</th><th className="w-36">Giá</th><th className="w-32">Nguồn</th><th className="w-44"></th></tr></thead>
          <tbody>
            {rows.length === 0 && <tr><td colSpan={5} className="text-gray-500">Chưa có sản phẩm.</td></tr>}
            {rows.map((p) => (
              <tr key={p.id} className={p.active ? '' : 'opacity-60'}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <td>{p.images?.[0] ? <img src={p.images[0]} alt="" className="w-10 h-10 object-cover rounded" /> : <div className="w-10 h-10 bg-gray-100 rounded" />}</td>
                <td>
                  <div className="font-medium">{p.name}</div>
                  {!brandId && <div className="text-xs text-gray-500">{p.brand_name}</div>}
                  {p.url && <a href={p.url} target="_blank" rel="noreferrer" className="text-xs text-blue-700 underline truncate block max-w-md">{p.url}</a>}
                </td>
                <td className="text-sm">
                  {p.variants?.length ? `${p.variants.length} quy cách` : p.base_price ? (
                    p.discount_price ? <><span className="line-through text-gray-400 text-xs">{fmtVnd(p.base_price)}</span> {fmtVnd(p.discount_price)}</> : fmtVnd(p.base_price)
                  ) : <span className="text-gray-400">—</span>}
                </td>
                <td>{p.source === 'website' ? <Badge label="Website" color="#1f6feb" /> : <Badge label="Nhập tay" color="#6b7280" />}
                  {p.synced_at && <div className="text-[11px] text-gray-500 mt-0.5">{fmtTime(p.synced_at)}</div>}</td>
                <td className="text-right whitespace-nowrap">
                  {p.source === 'manual' && <button className="btn btn-sm mr-1" onClick={() => edit(p)}>Sửa</button>}
                  <button className="btn btn-sm mr-1" onClick={() => toggle(p)}>{p.active ? 'Tắt' : 'Bật'}</button>
                  {p.source === 'manual' && <button className="btn btn-sm btn-danger" onClick={() => remove(p)}>Xoá</button>}
                </td>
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
