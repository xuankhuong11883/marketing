/** Bài viết WEBSITE (khác bài đăng mạng xã hội) — kiểu dữ liệu + nhãn trạng thái. */

export const WEB_STATUS: Record<string, { label: string; color: string }> = {
  draft:        { label: 'Bản nháp', color: '#646970' },
  scheduled:    { label: 'Lên lịch', color: '#9a6700' },
  publishing:   { label: 'Đang đẩy lên', color: '#1f6feb' },
  remote_draft: { label: 'Nháp trên website', color: '#8250df' },
  published:    { label: 'Đã đăng', color: '#1a7f37' },
  failed:       { label: 'Lỗi', color: '#c62828' },
}

export interface WebSite {
  id: number
  brand_id: number | null
  brand_name: string | null
  name: string
  kind: 'nocovy' | 'phatthu'
  api_url: string
  site_url: string
  username: string
  lang: string
  is_active: boolean
  last_ok_at: string | null
  last_error: string | null
}

export interface SiteKindInfo { label: string; tags: boolean; langs: string[]; help: string }

export interface WebPost {
  id: number
  brand_id: number
  site_id: number | null
  site_name?: string | null
  site_kind?: 'nocovy' | 'phatthu' | null
  site_url?: string | null
  title: string
  slug: string
  content: string
  excerpt: string
  meta_title: string
  meta_description: string
  focus_keyword: string
  cover_image: string | null
  category_ids: number[]
  tags: string[]
  status: string
  scheduled_at: string | null
  remote_id: number | null
  remote_url: string | null
  published_at: string | null
  pushed_at: string | null
  last_error: string | null
  updated_at: string
}

export interface RemoteCategory { id: number; name: string; parent_id: number | null }

/** Giống slugify của backend (services/web/publish.ts) — chỉ để xem trước đường dẫn. */
export function slugify(s: string): string {
  return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 120).replace(/-+$/, '')
}

/** Đường dẫn bài trên site, khớp connectors.ts (Nocovy: /{slug}; Phật Thủ: /bai-viet/{slug}, /en/blog/{slug}). */
export function postPath(kind: string | null | undefined, lang: string | undefined, slug: string): string {
  if (kind === 'phatthu') return lang === 'en' ? `/en/blog/${slug}` : `/bai-viet/${slug}`
  return `/${slug}`
}
