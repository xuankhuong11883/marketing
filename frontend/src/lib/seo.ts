/**
 * Nhãn + màu cho màn SEO. Năm trụ theo "cụm SEO hiện đại"; thứ tự và mã trụ khớp
 * backend/src/services/seo/scorer.ts (PILLAR_ORDER).
 */
export type Pillar = 'seo' | 'aeo' | 'geo' | 'aio' | 'sxo'
export const PILLARS: Array<{ key: Pillar; name: string; sub: string; help: string }> = [
  { key: 'seo', name: 'SEO', sub: 'Công cụ tìm kiếm', help: 'Kỹ thuật, on-page, thực thể & ngữ nghĩa. Trụ duy nhất là điều kiện cứng.' },
  { key: 'aeo', name: 'AEO', sub: 'Công cụ trả lời', help: 'Đoạn trích nổi bật, nội dung theo câu hỏi, giọng nói, FAQ.' },
  { key: 'geo', name: 'GEO', sub: 'AI tạo sinh', help: 'Được AI trích dẫn: nội dung trong HTML, tác giả, ngày, số liệu có nguồn, thực thể thương hiệu.' },
  { key: 'aio', name: 'AIO', sub: 'Tìm kiếm AI', help: 'AI Overview / AI Mode: tóm tắt ý chính, mỗi mục đọc độc lập, độ dài vừa để trích.' },
  { key: 'sxo', name: 'SXO', sub: 'Trải nghiệm tìm kiếm', help: 'Ý định tìm kiếm, di động, lời kêu gọi hành động, dễ đọc.' },
]
export const PILLAR_NAME = Object.fromEntries(PILLARS.map((p) => [p.key, p.name])) as Record<Pillar, string>

export function scoreColor(n: number | null | undefined): string {
  if (n == null) return '#8892a0'
  if (n >= 80) return '#1a7f37'
  if (n >= 60) return '#9a6700'
  return '#c62828'
}

export const SEVERITY: Record<string, { label: string; color: string }> = {
  critical: { label: 'Nghiêm trọng', color: '#c62828' },
  warning:  { label: 'Cần sửa', color: '#9a6700' },
  info:     { label: 'Nên biết', color: '#1f6feb' },
}

export const KIND_LABEL: Record<string, string> = { article: 'Bài viết', product: 'Sản phẩm', home: 'Trang chủ', other: 'Trang khác' }

export interface ScanRun {
  id: number
  status: 'running' | 'done' | 'failed'
  pages_found: number
  pages_fetched: number
  pages_changed: number
  pages_skipped: number
  error: string | null
  started_at: string
  finished_at: string | null
}

export interface SeoSite {
  id: number
  brand_id: number | null
  brand_name: string | null
  name: string
  base_url: string
  tier: 'main' | 'monitor'
  sitemap_url: string | null
  max_pages: number
  brand_terms: string[]
  ai_bots_blocked_ok: string[]
  is_active: boolean
  vitals: { lcp: number | null; inp: number | null; cls: number | null; fetched_at: string; error?: string } | null
  last_scan_at: string | null
  page_count?: number
  averages: (Record<Pillar, number | null> & { pages?: number; blocked?: number; errors?: number }) | null
  issue_counts: { critical: number; warning: number; info: number } | null
  last_run: ScanRun | null
}

export interface SeoIssue {
  id: number
  page_id: number | null
  code: string
  severity: 'critical' | 'warning' | 'info'
  pillar: Pillar
  message: string
  hint: string | null
  url: string | null
  affected: number
  samples: Array<{ id: number; url: string }>
  category: string | null
}

/** Một trong 25 hạng mục (5 trụ × 5) — khai ở backend/src/services/seo/categories.ts. */
export interface CategoryMeta {
  key: string
  pillar: Pillar
  name: string
  vi: string
  note?: string
  unmeasured?: boolean
}

export interface SeoMeta {
  rules_version: string
  categories: CategoryMeta[]
  rule_category: Record<string, string>
  ai_bots: string[]
}

/** Điểm một hạng mục trên cả site (GET /sites/:id/categories). */
export interface SeoCategory extends CategoryMeta {
  score: number | null
  issue_counts: { critical: number; warning: number; info: number }
  rules: Array<{ id: string; label: string; weight: number; blocking: boolean; score: number | null; pages: number; failing: number }>
}

export interface SeoPageRow {
  id: number
  url: string
  status_code: number | null
  final_url: string | null
  kind: string | null
  title: string | null
  word_count: number | null
  noindex: boolean
  blocked: boolean
  fetch_error: string | null
  score_seo: number | null
  score_aeo: number | null
  score_geo: number | null
  score_aio: number | null
  score_sxo: number | null
  content_changed_at: string | null
  fetched_at: string | null
}

export interface Finding {
  id: string
  pillar: Pillar
  label: string
  weight: number
  points: 0 | 1 | 2 | null
  blocking: boolean
  message: string
  hint?: string
}

export interface SeoPageDetail extends SeoPageRow {
  site_name: string
  meta_description: string | null
  canonical: string | null
  findings: Finding[]
  rules_version: string | null
}

/** Đường dẫn ngắn để hiển thị: bỏ giao thức + tên miền */
export function shortUrl(u: string): string {
  try {
    const x = new URL(u)
    return decodeURIComponent(x.pathname + x.search) || '/'
  } catch {
    return u
  }
}
