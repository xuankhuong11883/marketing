/**
 * Gọi API backend qua đường chuyển tiếp `/api` (next.config.ts) — cookie đăng
 * nhập tự đi kèm. Lỗi nghiệp vụ ném `ApiError` mang câu tiếng Việt của máy chủ.
 */
export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message)
  }
}

export async function api<T = any>(path: string, init: { method?: string; body?: unknown; form?: FormData } = {}): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method: init.method ?? (init.body !== undefined || init.form ? 'POST' : 'GET'),
    credentials: 'include',
    headers: init.form ? undefined : init.body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: init.form ?? (init.body !== undefined ? JSON.stringify(init.body) : undefined),
    cache: 'no-store',
  })
  let json: any = null
  try { json = await res.json() } catch { /* không phải JSON */ }
  if (res.status === 401 && typeof window !== 'undefined' && !path.startsWith('/auth/')) {
    window.location.href = '/dang-nhap'
  }
  if (!res.ok || json?.success === false) {
    throw new ApiError(res.status, json?.message || `Lỗi ${res.status} — máy chủ không phản hồi đúng.`)
  }
  return json as T
}

export const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e))

export const fmtVnd = (n: number | string | null | undefined) =>
  n == null || n === '' ? '' : `${Math.round(Number(n)).toLocaleString('vi-VN')}đ`

export function fmtTime(s: string | null | undefined): string {
  if (!s) return '—'
  return new Date(s).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' })
}

export interface Brand {
  id: number
  name: string
  slug: string
  website_url: string | null
  sync_type: 'none' | 'nocovy'
  api_url: string | null
  last_synced_at: string | null
  last_sync_error: string | null
  disclaimer_enabled: boolean
  disclaimer_text: string | null
  industry: 'general' | 'supplement' | 'cosmetic' | 'food'
  voice_notes: string | null
  hotline: string | null
  color: string
  is_active: boolean
  stats?: { accounts: number; products: number; posts: number } | null
}

export interface User { id: number; username: string; fullname: string; role: 'admin' | 'editor' | 'staff' }

export const PLATFORM_LABEL: Record<string, string> = {
  facebook: 'Facebook Page', instagram: 'Instagram', zalo: 'Zalo OA', tiktok: 'TikTok',
  youtube: 'YouTube', threads: 'Threads', linkedin: 'LinkedIn', x: 'X (Twitter)',
  facebook_personal: 'FB cá nhân / Nhóm',
}

export const PLATFORM_COLOR: Record<string, string> = {
  facebook: '#1877f2', instagram: '#d62976', zalo: '#0068ff', tiktok: '#111', youtube: '#ff0000',
  threads: '#333', linkedin: '#0a66c2', x: '#000', facebook_personal: '#4b6584',
}

export const POST_STATUS: Record<string, { label: string; color: string }> = {
  draft:      { label: 'Nháp', color: '#8892a0' },
  scheduled:  { label: 'Hẹn giờ', color: '#b26a00' },
  publishing: { label: 'Đang đăng', color: '#1f6feb' },
  published:  { label: 'Đã đăng', color: '#1a7f37' },
  partial:    { label: 'Một phần', color: '#9a6700' },
  failed:     { label: 'Lỗi', color: '#c62828' },
}

export const TARGET_STATUS: Record<string, { label: string; color: string }> = {
  pending:    { label: 'Chờ', color: '#8892a0' },
  publishing: { label: 'Đang đăng', color: '#1f6feb' },
  published:  { label: 'Đã lên', color: '#1a7f37' },
  failed:     { label: 'Lỗi', color: '#c62828' },
  manual:     { label: 'Chờ đăng tay', color: '#9a6700' },
}
