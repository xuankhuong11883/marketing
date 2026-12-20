/**
 * Đồng bộ sản phẩm + bài viết từ website của thương hiệu về trung tâm.
 *
 * Kiểu `nocovy`: API công khai của Nocovy (và mọi site cùng khuôn):
 *   GET {api_url}/api/products?page&limit     → { data, total_pages }
 *   GET {api_url}/api/knowledge?full=1&page   → { data }
 *
 * Sản phẩm nhập tay (`source='manual'`) không bao giờ bị đụng tới. Sản phẩm
 * website biến mất khỏi API (bị ẩn/xoá trên web) thì TẮT chứ không xoá — bài
 * đăng cũ còn trỏ `source_id` vào nó.
 *
 * ⚠️ Ảnh: production Nocovy lưu `media.url` theo `BACKEND_URL` NỘI BỘ
 * (`http://127.0.0.1:5000/uploads/…`). Đem URL đó đi đăng là Instagram/TikTok
 * không tải được ảnh ⇒ đổi host của mọi ảnh `/uploads/` sang host của `api_url`.
 */
import pool from './db'
import { invalidateBrandCache, requireBrand, type Brand } from './brands'

const PAGE_LIMIT = 100
const MAX_PAGES = 20
const ARTICLE_PAGE_LIMIT = 50
const ARTICLE_MAX_PAGES = 6

async function getJson(url: string): Promise<any> {
  const res = await fetch(url, { signal: AbortSignal.timeout(20_000), headers: { Accept: 'application/json' } })
  const text = await res.text()
  if (!res.ok) throw new Error(`[${res.status}] ${url}: ${text.slice(0, 200)}`)
  try { return JSON.parse(text) } catch { throw new Error(`${url} không trả về JSON: ${text.slice(0, 120)}`) }
}

export function fixImageUrl(raw: unknown, apiBase: string): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null
  const u = raw.trim()
  if (/youtube\.com|youtu\.be/.test(u)) return null
  try {
    const parsed = new URL(u, apiBase)
    if (parsed.pathname.startsWith('/uploads/')) {
      const base = new URL(apiBase)
      parsed.protocol = base.protocol
      parsed.host = base.host
    }
    return parsed.toString()
  } catch {
    return null
  }
}

const num = (v: unknown): number | null => {
  const n = Number(v)
  return Number.isFinite(n) && n > 0 ? n : null
}

function pageUrl(b: Brand, slug: string | null): string | null {
  if (!b.website_url || !slug) return null
  return `${b.website_url.replace(/\/$/, '')}/${encodeURIComponent(slug)}`
}

export async function syncBrandCatalog(brandId: number): Promise<{ products: number; deactivated: number; articles: number }> {
  const b = await requireBrand(brandId)
  if (b.sync_type !== 'nocovy' || !b.api_url) throw new Error('Thương hiệu này chưa cấu hình nguồn đồng bộ (kiểu + địa chỉ API).')
  const api = b.api_url.replace(/\/$/, '')
  try {
    // ── Sản phẩm ──
    const products: any[] = []
    for (let page = 1; page <= MAX_PAGES; page++) {
      const body = await getJson(`${api}/api/products?page=${page}&limit=${PAGE_LIMIT}`)
      const rows = Array.isArray(body?.data) ? body.data : []
      products.push(...rows)
      if (rows.length < PAGE_LIMIT || page >= (Number(body?.total_pages) || 1)) break
    }
    const seen: string[] = []
    for (const p of products) {
      if (!p?.id || !p?.name) continue
      const externalId = String(p.id)
      seen.push(externalId)
      const variants = (Array.isArray(p.variants) ? p.variants : [])
        .map((v: any) => ({
          label: String(v?.label || (v?.weight_g ? `${v.weight_g}g` : 'Quy cách')).slice(0, 120),
          price: num(v?.price) ?? 0,
          discount_price: num(v?.discount_price),
        }))
        .filter((v: { price: number }) => v.price > 0)
      const images = (Array.isArray(p.images) ? p.images : []).map((i: unknown) => fixImageUrl(i, api)).filter(Boolean)
      const base = num(p.base_price)
      let discount = num(p.discount_price)
      if (discount && base && discount >= base) discount = null
      await pool.query(
        `INSERT INTO products (brand_id, source, external_id, name, slug, url, short_description, description,
                               images, base_price, discount_price, variants, active, synced_at)
         VALUES ($1,'website',$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,TRUE,NOW())
         ON CONFLICT (brand_id, external_id) WHERE external_id IS NOT NULL DO UPDATE SET
           name = EXCLUDED.name, slug = EXCLUDED.slug, url = EXCLUDED.url,
           short_description = EXCLUDED.short_description, description = EXCLUDED.description,
           images = EXCLUDED.images, base_price = EXCLUDED.base_price, discount_price = EXCLUDED.discount_price,
           variants = EXCLUDED.variants, active = TRUE, synced_at = NOW()`,
        [b.id, externalId, String(p.name).slice(0, 255), p.slug ?? null, pageUrl(b, p.slug ?? null),
          p.short_description ?? null, p.description ?? null, images, base, discount, JSON.stringify(variants)],
      )
    }
    const { rowCount: deactivated } = await pool.query(
      `UPDATE products SET active = FALSE
        WHERE brand_id = $1 AND source = 'website' AND active AND NOT (external_id = ANY($2::text[]))`,
      [b.id, seen],
    )

    // ── Bài viết (không bắt buộc: site không có /api/knowledge thì bỏ qua) ──
    let articleCount = 0
    try {
      for (let page = 1; page <= ARTICLE_MAX_PAGES; page++) {
        const body = await getJson(`${api}/api/knowledge?full=1&page=${page}&limit=${ARTICLE_PAGE_LIMIT}`)
        const rows = Array.isArray(body?.data) ? body.data : []
        for (const a of rows) {
          if (!a?.id || !a?.title) continue
          await pool.query(
            `INSERT INTO articles (brand_id, source, external_id, title, slug, url, summary, content, cover_image_url, published_at, synced_at)
             VALUES ($1,'website',$2,$3,$4,$5,$6,$7,$8,$9,NOW())
             ON CONFLICT (brand_id, external_id) WHERE external_id IS NOT NULL DO UPDATE SET
               title = EXCLUDED.title, slug = EXCLUDED.slug, url = EXCLUDED.url, summary = EXCLUDED.summary,
               content = EXCLUDED.content, cover_image_url = EXCLUDED.cover_image_url,
               published_at = EXCLUDED.published_at, synced_at = NOW()`,
            [b.id, String(a.id), String(a.title).slice(0, 500), a.slug ?? null, pageUrl(b, a.slug ?? null),
              a.meta_description ?? null, a.content ?? null, fixImageUrl(a.cover_image_url, api), a.published_at ?? null],
          )
          articleCount++
        }
        if (rows.length < ARTICLE_PAGE_LIMIT) break
      }
    } catch (err) {
      console.warn(`[Sync] ${b.name}: bỏ qua bài viết — ${err instanceof Error ? err.message : err}`)
    }

    await pool.query('UPDATE brands SET last_synced_at = NOW(), last_sync_error = NULL WHERE id = $1', [b.id])
    invalidateBrandCache()
    return { products: seen.length, deactivated: deactivated ?? 0, articles: articleCount }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    await pool.query('UPDATE brands SET last_sync_error = $2 WHERE id = $1', [b.id, msg.slice(0, 1000)]).catch(() => {})
    invalidateBrandCache()
    throw err
  }
}

/** Cron: đồng bộ mọi thương hiệu có nguồn (6 giờ/lần) — giá trên web đổi thì AI báo đúng giá mới */
export async function syncAllBrands(): Promise<void> {
  const { rows } = await pool.query<{ id: number; name: string }>(
    `SELECT id, name FROM brands WHERE is_active AND sync_type <> 'none' AND api_url IS NOT NULL`,
  )
  for (const r of rows) {
    try {
      const out = await syncBrandCatalog(r.id)
      console.log(`[Sync] ${r.name}: ${out.products} sản phẩm, ${out.articles} bài viết, tắt ${out.deactivated}`)
    } catch (err) {
      console.error(`[Sync] ${r.name} lỗi:`, err instanceof Error ? err.message : err)
    }
  }
}
