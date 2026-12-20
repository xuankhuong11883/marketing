/**
 * Thương hiệu — mỗi thương hiệu có tài khoản mạng xã hội, sản phẩm, bài viết và
 * câu khuyến cáo riêng. Cache 60s vì bài nào lúc đăng cũng đọc khuyến cáo.
 */
import pool from './db'

export type Industry = 'general' | 'supplement' | 'cosmetic' | 'food'

export interface Brand {
  id:                 number
  name:               string
  slug:               string
  website_url:        string | null
  sync_type:          'none' | 'nocovy'
  api_url:            string | null
  last_synced_at:     string | null
  last_sync_error:    string | null
  disclaimer_enabled: boolean
  disclaimer_text:    string | null
  industry:           Industry
  voice_notes:        string | null
  hotline:            string | null
  color:              string
  is_active:          boolean
  created_at:         string
  updated_at:         string
}

/** Câu khuyến cáo mặc định cho thực phẩm bảo vệ sức khoẻ (NĐ 15/2018, điều 27) */
export const SUPPLEMENT_DISCLAIMER = 'Thực phẩm này không phải là thuốc và không có tác dụng thay thế thuốc chữa bệnh.'

const TTL_MS = 60_000
let cache: { at: number; map: Map<number, Brand> } | null = null

export function invalidateBrandCache(): void {
  cache = null
}

async function loadAll(): Promise<Map<number, Brand>> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.map
  const { rows } = await pool.query<Brand>('SELECT * FROM brands ORDER BY name, id')
  const map = new Map(rows.map((b) => [b.id, b]))
  cache = { at: Date.now(), map }
  return map
}

export async function listBrands(): Promise<Brand[]> {
  return [...(await loadAll()).values()]
}

export async function getBrand(id: number): Promise<Brand | null> {
  return (await loadAll()).get(id) ?? null
}

export async function requireBrand(id: number): Promise<Brand> {
  const b = await getBrand(id)
  if (!b) throw new Error('Không tìm thấy thương hiệu.')
  return b
}

/** Thương hiệu của một tài khoản / một bài — cho các đường không mang sẵn brand_id */
export async function brandOfPost(postId: number): Promise<Brand | null> {
  const { rows: [r] } = await pool.query<{ brand_id: number }>('SELECT brand_id FROM social_posts WHERE id = $1', [postId])
  return r ? getBrand(r.brand_id) : null
}

export async function brandOfAccount(accountId: number): Promise<Brand | null> {
  const { rows: [r] } = await pool.query<{ brand_id: number }>('SELECT brand_id FROM social_accounts WHERE id = $1', [accountId])
  return r ? getBrand(r.brand_id) : null
}

/** Câu khuyến cáo thực sự áp cho thương hiệu, null = không nối */
export function effectiveDisclaimer(b: Brand): string | null {
  if (!b.disclaimer_enabled) return null
  const t = b.disclaimer_text?.trim()
  if (t) return t
  // Bật mà để trống: TPCN dùng câu luật định — quên nhập phải nghiêng về phía tuân thủ
  return b.industry === 'supplement' ? SUPPLEMENT_DISCLAIMER : null
}

/** Host của website thương hiệu — link về chính site này không phải link tiếp thị liên kết */
export function brandHost(b: Brand): string | null {
  try { return b.website_url ? new URL(b.website_url).host.replace(/^www\./, '') : null } catch { return null }
}
