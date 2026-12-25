/**
 * Bộ nối tới API QUẢN TRỊ của website thương hiệu — mỗi loại site một bộ.
 * Marketing Hub đăng nhập bằng một tài khoản biên tập trên chính website đó
 * (nên làm tài khoản riêng cho Hub, KHÔNG bật xác thực 2 lớp — Hub không nhập
 * được mã 6 số), rồi gọi đúng các endpoint mà trang quản trị của site dùng.
 *
 *   Nocovy  : POST /api/admin/auth/login → cookie `nocovy_admin_token`, gửi lại
 *             dạng `Authorization: Bearer`. Bài = /api/admin/knowledge,
 *             chuyên mục = /api/admin/categories/blog, ảnh = /api/admin/upload.
 *   Phật Thủ: POST /api/admin/login → cookie `pt_admin`; mọi request ghi phải
 *             có `X-Requested-With: phatthu-admin` (chống CSRF của site).
 *             Bài = /api/admin/articles, chuyên mục = /api/admin/terms,
 *             ảnh = /api/admin/media (body là file thô).
 *
 * Đổi API phía website thì sửa ở đây — không có chỗ thứ hai.
 */
export type SiteKind = 'nocovy' | 'phatthu'

export interface SiteConn {
  id: number
  kind: SiteKind
  api_url: string
  site_url: string
  username: string
  password: string
  lang: string
}

export interface RemoteCategory { id: number; name: string; parent_id: number | null }

export interface PushInput {
  title: string
  slug: string
  content: string            // HTML, ảnh đã đổi sang URL của site
  excerpt: string
  meta_title: string
  meta_description: string
  focus_keyword: string
  cover_image: string | null // URL của site
  category_ids: number[]
  tags: string[]
  publish: boolean           // false = bản nháp trên site
  published_at: string | null
}

export class WebSiteError extends Error {
  constructor(message: string, public status = 502) { super(message) }
}

export const SITE_KINDS: Record<SiteKind, { label: string; tags: boolean; langs: string[]; help: string }> = {
  nocovy: {
    label: 'Nocovy', tags: false, langs: ['vi'],
    help: 'Địa chỉ API, vd. https://api.nocovy.com (máy dev: http://localhost:5000). Tài khoản biên tập ở /admin/users của Nocovy, không bật 2FA.',
  },
  phatthu: {
    label: 'Trà Phật Thủ', tags: true, langs: ['vi', 'en'],
    help: 'Địa chỉ API (cùng host với website nếu Next chuyển tiếp /api), vd. https://phatthu.vn (máy dev: http://localhost:4000). Tài khoản có quyền "Nội dung" và "Media".',
  },
}

const TIMEOUT_MS = 30_000
const SESSION_TTL_MS = 6 * 3600_000 // Nocovy cấp token 8 giờ, Phật Thủ 7 ngày — làm mới sớm cho chắc

// Phiên đăng nhập theo site, trong bộ nhớ: restart là đăng nhập lại (đúng ý).
const sessions = new Map<number, { key: string; token: string; at: number }>()
export function forgetSession(siteId: number): void { sessions.delete(siteId) }

const base = (s: SiteConn) => s.api_url.replace(/\/+$/, '')

async function call(s: SiteConn, path: string, init: RequestInit & { auth?: string } = {}): Promise<{ status: number; body: any; headers: Headers }> {
  const headers = new Headers(init.headers)
  if (s.kind === 'nocovy' && init.auth) headers.set('Authorization', `Bearer ${init.auth}`)
  if (s.kind === 'phatthu') {
    headers.set('X-Requested-With', 'phatthu-admin')
    if (init.auth) headers.set('Cookie', `pt_admin=${init.auth}`)
  }
  let res: Response
  try {
    res = await fetch(base(s) + path, { ...init, headers, redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) })
  } catch (e) {
    const msg = e instanceof Error && e.name === 'TimeoutError' ? 'quá 30 giây không phản hồi' : (e as Error).message
    throw new WebSiteError(`Không gọi được website (${msg}). Kiểm tra địa chỉ API.`)
  }
  const text = await res.text()
  let body: any = text
  try { body = text ? JSON.parse(text) : null } catch { /* không phải JSON */ }
  return { status: res.status, body, headers: res.headers }
}

function errText(r: { status: number; body: any }): string {
  const b = r.body
  const msg = typeof b === 'object' && b
    ? b.message ?? b.error ?? (Array.isArray(b.issues) ? b.issues.map((i: any) => i.message).join('; ') : null)
    : null
  if (msg) return `[${r.status}] ${msg}`
  if (typeof b === 'string' && b.trim().startsWith('<')) return `[${r.status}] website trả về trang HTML — địa chỉ API có đúng không?`
  return `[${r.status}] ${String(b ?? '').slice(0, 200) || 'lỗi không rõ'}`
}

function cookieValue(h: Headers, name: string): string | null {
  for (const c of h.getSetCookie()) {
    const m = c.match(new RegExp(`^${name}=([^;]+)`))
    if (m) return m[1]!
  }
  return null
}

async function login(s: SiteConn): Promise<string> {
  const key = `${s.api_url}|${s.username}|${s.password}`
  const cached = sessions.get(s.id)
  if (cached && cached.key === key && Date.now() - cached.at < SESSION_TTL_MS) return cached.token

  const path = s.kind === 'nocovy' ? '/api/admin/auth/login' : '/api/admin/login'
  const r = await call(s, path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: s.username, password: s.password }),
  })
  if (r.status >= 400) throw new WebSiteError(`Đăng nhập website thất bại: ${errText(r)}`, r.status === 401 ? 400 : 502)
  if (r.body?.twoFactorRequired) {
    throw new WebSiteError('Tài khoản này bật xác thực 2 lớp — Marketing Hub không nhập được mã. Tạo một tài khoản biên tập riêng (không bật 2FA) cho Hub.', 400)
  }
  const token = cookieValue(r.headers, s.kind === 'nocovy' ? 'nocovy_admin_token' : 'pt_admin')
  if (!token) throw new WebSiteError('Website không trả phiên đăng nhập — địa chỉ API có đúng không?')
  sessions.set(s.id, { key, token, at: Date.now() })
  return token
}

/** Gọi API có phiên; phiên hết hạn (401) thì đăng nhập lại đúng một lần. */
async function authed(s: SiteConn, path: string, init: RequestInit = {}) {
  let r = await call(s, path, { ...init, auth: await login(s) })
  if (r.status === 401) {
    forgetSession(s.id)
    r = await call(s, path, { ...init, auth: await login(s) })
  }
  if (r.status >= 400) throw new WebSiteError(errText(r), r.status === 400 || r.status === 404 ? 400 : 502)
  return r.body
}

export async function testConnection(s: SiteConn): Promise<{ categories: number }> {
  forgetSession(s.id)
  return { categories: (await listCategories(s)).length }
}

export async function listCategories(s: SiteConn): Promise<RemoteCategory[]> {
  if (s.kind === 'nocovy') {
    const b = await authed(s, '/api/admin/categories/blog')
    return (b?.flat ?? []).map((c: any) => ({ id: c.id, name: c.name, parent_id: c.parent_id ?? null }))
  }
  const rows = await authed(s, `/api/admin/terms?taxonomy=category&lang=${encodeURIComponent(s.lang)}`)
  return (Array.isArray(rows) ? rows : []).map((c: any) => ({ id: c.id, name: c.name, parent_id: c.parentId ?? c.parent_id ?? null }))
}

/** Tải một ảnh lên thư viện media của site, trả URL dùng được trong bài trên site đó. */
export async function uploadImage(s: SiteConn, data: Buffer, filename: string, mime: string): Promise<string> {
  if (s.kind === 'nocovy') {
    const fd = new FormData()
    fd.append('file', new Blob([new Uint8Array(data)], { type: mime }), filename)
    const b = await authed(s, '/api/admin/upload', { method: 'POST', body: fd })
    const url = b?.data?.url
    if (!url) throw new WebSiteError('Website không trả URL ảnh sau khi tải lên.')
    return url
  }
  const b = await authed(s, '/api/admin/media', {
    method: 'POST', body: new Uint8Array(data),
    headers: { 'Content-Type': mime, 'X-File-Name': encodeURIComponent(filename) },
  })
  if (!b?.url) throw new WebSiteError('Website không trả URL ảnh sau khi tải lên.')
  return b.url // '/api/uploads/…' — site Phật Thủ chỉ nhận ảnh của chính nó hoặc https://
}

const clip = (v: string, n: number) => (v.length > n ? v.slice(0, n) : v)

/** Tạo bài (remoteId null) hoặc ghi đè bài đã có. Trả id + link công khai. */
export async function pushPost(s: SiteConn, remoteId: number | null, p: PushInput): Promise<{ remoteId: number; url: string | null }> {
  const site = s.site_url.replace(/\/+$/, '')
  if (s.kind === 'nocovy') {
    const body = {
      title: p.title, slug: p.slug, content: p.content,
      status: p.publish ? 'published' : 'draft',
      // Nocovy chặn cứng độ dài ⇒ cắt trước, không để cả lần đăng hỏng vì 1 ký tự thừa
      meta_title: clip(p.meta_title, 70) || null,
      meta_description: clip(p.meta_description, 160) || null,
      focus_keyword: clip(p.focus_keyword, 255) || null,
      category_ids: p.category_ids,
      cover_image_url: p.cover_image,
      published_at: p.published_at,
    }
    const b = remoteId
      ? await authed(s, `/api/admin/knowledge/${remoteId}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      : await authed(s, '/api/admin/knowledge', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    const d = b?.data
    if (!d?.id) throw new WebSiteError('Website không trả mã bài sau khi lưu.')
    return { remoteId: d.id, url: `${site}/${d.slug ?? p.slug}` }
  }

  const body = {
    lang: s.lang, title: p.title, slug: p.slug, content: p.content,
    excerpt: clip(p.excerpt, 400), status: p.publish ? 'publish' : 'draft',
    publishedAt: p.published_at, featuredImage: p.cover_image,
    metaDescription: clip(p.meta_description, 300),
    categoryIds: p.category_ids, tags: p.tags.slice(0, 30),
    seo: { title: clip(p.meta_title, 200), description: clip(p.meta_description, 320), focusKeyword: clip(p.focus_keyword, 100) },
  }
  const b = remoteId
    ? await authed(s, `/api/admin/articles/${remoteId}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    : await authed(s, '/api/admin/articles', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  if (!b?.id) throw new WebSiteError('Website không trả mã bài sau khi lưu.')
  const slug = b.slug ?? p.slug
  return { remoteId: b.id, url: s.lang === 'en' ? `${site}/en/blog/${slug}` : `${site}/bai-viet/${slug}` }
}
