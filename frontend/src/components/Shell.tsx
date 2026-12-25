'use client'

/**
 * Khung trang quản trị: thanh bên + bộ chọn thương hiệu. Kiểm phiên bằng
 * `/api/auth/me` — chưa đăng nhập thì đưa về /dang-nhap.
 *
 * Thương hiệu đang chọn lưu ở localStorage; `0` = tất cả thương hiệu (chỉ có
 * nghĩa ở trang xem — trang soạn bài / kết nối bắt buộc chọn một thương hiệu).
 */
import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { api, type Brand, type User } from '@/lib/api'

interface Ctx {
  user: User
  brands: Brand[]
  brandId: number
  brand: Brand | null
  setBrandId: (id: number) => void
  reloadBrands: () => Promise<void>
}

const AppCtx = createContext<Ctx | null>(null)

export function useApp(): Ctx {
  const c = useContext(AppCtx)
  if (!c) throw new Error('useApp phải nằm trong <Shell>')
  return c
}

const NAV: Array<{ href: string; label: string; icon: string; adminOnly?: boolean }> = [
  { href: '/', label: 'Tổng quan', icon: '◧' },
  { href: '/bai-dang', label: 'Mạng xã hội', icon: '✎' },
  { href: '/bai-viet', label: 'Bài viết website', icon: '✍' },
  { href: '/hop-thu', label: 'Hộp thư', icon: '✉' },
  { href: '/ket-noi', label: 'Kết nối tài khoản', icon: '⇄' },
  { href: '/seo', label: 'Websites SEO', icon: '◎' },
  { href: '/san-pham', label: 'Sản phẩm', icon: '▦' },
  { href: '/thuong-hieu', label: 'Thương hiệu', icon: '★' },
  { href: '/nguoi-dung', label: 'Người dùng', icon: '☺', adminOnly: true },
  { href: '/cai-dat', label: 'Cài đặt', icon: '⚙' },
]

const BRAND_KEY = 'mkt_brand'

export default function Shell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname()
  const router = useRouter()
  const isLogin = pathname === '/dang-nhap'
  const [user, setUser] = useState<User | null>(null)
  const [brands, setBrands] = useState<Brand[]>([])
  const [brandId, setBrandIdState] = useState(0)
  const [booting, setBooting] = useState(!isLogin)

  const reloadBrands = useCallback(async () => {
    const r = await api<{ data: Brand[] }>('/admin/brands')
    setBrands(r.data)
  }, [])

  useEffect(() => {
    if (isLogin) return
    let alive = true
    ;(async () => {
      try {
        const me = await api<{ data: User }>('/auth/me')
        if (!alive) return
        setUser(me.data)
        await reloadBrands()
        const saved = Number(localStorage.getItem(BRAND_KEY) || 0)
        setBrandIdState(saved)
      } catch {
        router.replace('/dang-nhap')
      } finally {
        if (alive) setBooting(false)
      }
    })()
    return () => { alive = false }
  }, [isLogin, reloadBrands, router])

  // Thương hiệu đã lưu bị xoá ⇒ về "tất cả"
  useEffect(() => {
    if (brandId && brands.length && !brands.some((b) => b.id === brandId)) setBrandIdState(0)
  }, [brands, brandId])

  const setBrandId = useCallback((id: number) => {
    setBrandIdState(id)
    localStorage.setItem(BRAND_KEY, String(id))
  }, [])

  const value = useMemo<Ctx | null>(() => user && {
    user, brands, brandId, brand: brands.find((b) => b.id === brandId) ?? null, setBrandId, reloadBrands,
  }, [user, brands, brandId, setBrandId, reloadBrands])

  if (isLogin) return <>{children}</>
  if (booting || !value) {
    return <div className="min-h-screen grid place-items-center text-sm text-gray-500">Đang tải…</div>
  }

  async function logout() {
    await api('/auth/logout', { body: {} }).catch(() => {})
    router.replace('/dang-nhap')
  }

  return (
    <AppCtx.Provider value={value}>
      <div className="min-h-screen flex">
        <aside className="w-60 shrink-0 border-r border-[var(--line)] bg-white flex flex-col">
          <div className="px-5 py-4 border-b border-[var(--line)]">
            <div className="font-bold text-lg">Marketing Hub</div>
            <div className="text-xs text-gray-500">Đăng bài đa nền tảng</div>
          </div>
          <div className="p-3 border-b border-[var(--line)]">
            <label className="label">Thương hiệu</label>
            <select className="input" value={brandId} onChange={(e) => setBrandId(Number(e.target.value))}>
              <option value={0}>Tất cả thương hiệu</option>
              {brands.map((b) => (
                <option key={b.id} value={b.id}>{b.name}{b.is_active ? '' : ' (đang tắt)'}</option>
              ))}
            </select>
          </div>
          <nav className="flex-1 p-2">
            {NAV.filter((n) => !n.adminOnly || user!.role === 'admin').map((n) => {
              const active = n.href === '/' ? pathname === '/' : pathname.startsWith(n.href)
              return (
                <Link key={n.href} href={n.href}
                  className={`flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm mb-0.5 ${active ? 'bg-blue-50 text-blue-700 font-semibold' : 'text-gray-700 hover:bg-gray-50'}`}>
                  <span className="w-4 text-center">{n.icon}</span>{n.label}
                </Link>
              )
            })}
          </nav>
          <div className="p-3 border-t border-[var(--line)] text-sm">
            <div className="font-semibold truncate">{user!.fullname || user!.username}</div>
            <div className="text-xs text-gray-500 mb-2">{ROLE_LABEL[user!.role]}</div>
            <button className="btn btn-sm w-full" onClick={logout}>Đăng xuất</button>
          </div>
        </aside>
        <main className="flex-1 min-w-0 p-6">{children}</main>
      </div>
    </AppCtx.Provider>
  )
}

const ROLE_LABEL = { admin: 'Quản trị viên', editor: 'Biên tập', staff: 'Chăm sóc khách' }

/** Trang cần đúng MỘT thương hiệu (soạn bài, kết nối) — nhắc chọn khi đang ở "tất cả" */
export function NeedBrand({ children }: { children: React.ReactNode }) {
  const { brand, brands, setBrandId } = useApp()
  if (brand) return <>{children}</>
  if (brands.length === 0) {
    return (
      <div className="card p-6 max-w-xl">
        <div className="font-semibold mb-1">Chưa có thương hiệu nào</div>
        <p className="text-sm text-gray-600 mb-3">Tạo thương hiệu trước — tài khoản mạng xã hội, sản phẩm và bài đăng đều thuộc về một thương hiệu.</p>
        <Link href="/thuong-hieu" className="btn btn-primary">Tạo thương hiệu</Link>
      </div>
    )
  }
  return (
    <div className="card p-6 max-w-xl">
      <div className="font-semibold mb-2">Chọn thương hiệu để tiếp tục</div>
      <div className="flex flex-wrap gap-2">
        {brands.map((b) => (
          <button key={b.id} className="btn" onClick={() => setBrandId(b.id)}>
            <span className="w-2.5 h-2.5 rounded-full" style={{ background: b.color }} />{b.name}
          </button>
        ))}
      </div>
    </div>
  )
}

export function PageTitle({ title, sub, actions }: { title: string; sub?: string; actions?: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4 mb-5">
      <div>
        <h1 className="text-xl font-bold">{title}</h1>
        {sub && <p className="text-sm text-gray-500 mt-0.5">{sub}</p>}
      </div>
      {actions && <div className="flex gap-2 shrink-0">{actions}</div>}
    </div>
  )
}

export function Notice({ kind = 'info', children }: { kind?: 'info' | 'error' | 'ok' | 'warn'; children: React.ReactNode }) {
  const cls = {
    info: 'bg-blue-50 border-blue-200 text-blue-900',
    error: 'bg-red-50 border-red-200 text-red-800',
    ok: 'bg-green-50 border-green-200 text-green-800',
    warn: 'bg-amber-50 border-amber-200 text-amber-900',
  }[kind]
  return <div className={`border rounded-lg px-3 py-2 text-sm mb-4 ${cls}`}>{children}</div>
}

export function Badge({ label, color }: { label: string; color: string }) {
  return <span className="badge" style={{ background: `${color}1a`, color }}>{label}</span>
}
