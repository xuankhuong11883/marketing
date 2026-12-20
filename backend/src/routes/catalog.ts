/**
 * Thương hiệu + sản phẩm + bài viết + media — /api/admin/*
 *
 * Sản phẩm/bài viết có HAI nguồn: `website` (đồng bộ từ site của thương hiệu,
 * lần đồng bộ sau ghi đè ⇒ chỉ được bật/tắt) và `manual` (nhập tay, sửa tự do).
 */
import { Router } from 'express'
import multer from 'multer'
import pool from '../services/db'
import { requireRole } from '../middleware/auth'
import { HttpError, idParam, pageParams, toId } from './util'
import { getBrand, invalidateBrandCache, listBrands, type Industry } from '../services/brands'
import { syncBrandCatalog } from '../services/catalogSync'
import { normalizeDiscount, type Variant } from '../services/pricing'
import { deleteMedia, saveUploadedImage } from '../services/uploads'

const router = Router()
const admin = requireRole('admin')
const editor = requireRole('admin', 'editor')
const staff = requireRole('admin', 'editor', 'staff')

const str = (v: unknown, max = 255): string | null => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null)
const isHttp = (s: string | null) => !s || /^https?:\/\/\S+$/i.test(s)

const slugify = (s: string) =>
  s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 100)

// ── Thương hiệu ──────────────────────────────────────────────────────────────

const INDUSTRIES: Industry[] = ['general', 'supplement', 'cosmetic', 'food']

function parseBrand(body: any) {
  const name = str(body?.name, 120)
  if (!name) throw new HttpError(400, 'Nhập tên thương hiệu.')
  const website = str(body?.website_url, 500)
  const api = str(body?.api_url, 500)
  if (!isHttp(website) || !isHttp(api)) throw new HttpError(400, 'Link website / API phải bắt đầu bằng http(s)://')
  const syncType = body?.sync_type === 'nocovy' ? 'nocovy' : 'none'
  if (syncType === 'nocovy' && !api) throw new HttpError(400, 'Đồng bộ từ website cần địa chỉ API (vd https://api.nocovy.com).')
  const industry = INDUSTRIES.includes(body?.industry) ? body.industry as Industry : 'general'
  const color = /^#[0-9a-f]{6}$/i.test(String(body?.color ?? '')) ? String(body.color) : '#1f6feb'
  return {
    name, slug: str(body?.slug, 100) ? slugify(body.slug) : slugify(name),
    website_url: website?.replace(/\/+$/, '') ?? null, sync_type: syncType, api_url: api?.replace(/\/+$/, '') ?? null,
    industry, disclaimer_enabled: body?.disclaimer_enabled !== false,
    disclaimer_text: str(body?.disclaimer_text, 1000), voice_notes: str(body?.voice_notes, 3000),
    hotline: str(body?.hotline, 30), color, is_active: body?.is_active !== false,
  }
}

const BRAND_COLS = ['name', 'slug', 'website_url', 'sync_type', 'api_url', 'industry', 'disclaimer_enabled', 'disclaimer_text', 'voice_notes', 'hotline', 'color', 'is_active'] as const

router.get('/brands', staff, async (_req, res) => {
  const brands = await listBrands()
  const { rows } = await pool.query<{ brand_id: number; accounts: number; products: number; posts: number }>(
    `SELECT b.id AS brand_id,
            (SELECT COUNT(*)::int FROM social_accounts a WHERE a.brand_id = b.id AND a.is_active) AS accounts,
            (SELECT COUNT(*)::int FROM products p WHERE p.brand_id = b.id AND p.active) AS products,
            (SELECT COUNT(*)::int FROM social_posts s WHERE s.brand_id = b.id) AS posts
       FROM brands b`,
  )
  const stats = new Map(rows.map((r) => [r.brand_id, r]))
  res.json({ success: true, data: brands.map((b) => ({ ...b, stats: stats.get(b.id) ?? null })) })
})

router.post('/brands', admin, async (req, res) => {
  const b = parseBrand(req.body)
  try {
    const { rows: [row] } = await pool.query(
      `INSERT INTO brands (${BRAND_COLS.join(', ')}) VALUES (${BRAND_COLS.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING *`,
      BRAND_COLS.map((c) => b[c]),
    )
    invalidateBrandCache()
    res.json({ success: true, data: row })
  } catch (err: any) {
    if (err?.code === '23505') throw new HttpError(409, 'Đã có thương hiệu cùng đường dẫn (slug).')
    throw err
  }
})

router.put('/brands/:id', admin, async (req, res) => {
  const id = idParam(req)
  const b = parseBrand(req.body)
  try {
    const { rows: [row] } = await pool.query(
      `UPDATE brands SET ${BRAND_COLS.map((c, i) => `${c} = $${i + 2}`).join(', ')} WHERE id = $1 RETURNING *`,
      [id, ...BRAND_COLS.map((c) => b[c])],
    )
    if (!row) throw new HttpError(404, 'Không tìm thấy thương hiệu.')
    invalidateBrandCache()
    res.json({ success: true, data: row })
  } catch (err: any) {
    if (err?.code === '23505') throw new HttpError(409, 'Đã có thương hiệu cùng đường dẫn (slug).')
    throw err
  }
})

router.delete('/brands/:id', admin, async (req, res) => {
  const id = idParam(req)
  const { rows: [r] } = await pool.query<{ n: number }>(
    'SELECT COUNT(*)::int AS n FROM social_accounts WHERE brand_id = $1', [id],
  )
  if (r.n > 0) throw new HttpError(409, `Thương hiệu còn ${r.n} tài khoản mạng xã hội — gỡ hết trước, hoặc tắt thương hiệu thay vì xoá.`)
  await pool.query('DELETE FROM brands WHERE id = $1', [id])
  invalidateBrandCache()
  res.json({ success: true })
})

router.post('/brands/:id/sync', admin, async (req, res) => {
  const id = idParam(req)
  const b = await getBrand(id)
  if (!b) throw new HttpError(404, 'Không tìm thấy thương hiệu.')
  if (b.sync_type === 'none') throw new HttpError(400, 'Thương hiệu này chưa bật đồng bộ từ website.')
  try {
    const r = await syncBrandCatalog(id)
    res.json({ success: true, data: r })
  } catch (err: any) {
    throw new HttpError(502, `Đồng bộ thất bại: ${err?.message ?? err}`)
  }
})

// ── Sản phẩm ─────────────────────────────────────────────────────────────────

function parseVariants(raw: unknown): Variant[] {
  if (!Array.isArray(raw)) return []
  const out: Variant[] = []
  for (const v of raw) {
    const label = str(v?.label, 120)
    const price = Number(v?.price)
    if (!label && !price) continue
    if (!label) throw new HttpError(400, 'Mỗi quy cách cần có tên.')
    if (!Number.isFinite(price) || price <= 0) throw new HttpError(400, `Quy cách "${label}": nhập giá bán > 0.`)
    const d = normalizeDiscount(price, v?.discount_price)
    if (d.error) throw new HttpError(400, `Quy cách "${label}": ${d.error}`)
    out.push({ label, price, discount_price: d.value })
  }
  return out
}

function parseProduct(body: any) {
  const name = str(body?.name)
  if (!name) throw new HttpError(400, 'Nhập tên sản phẩm.')
  const url = str(body?.url, 1000)
  if (!isHttp(url)) throw new HttpError(400, 'Link sản phẩm phải bắt đầu bằng http(s)://')
  const images = Array.isArray(body?.images) ? body.images.map((u: unknown) => str(u, 1000)).filter(Boolean).slice(0, 20) : []
  const variants = parseVariants(body?.variants)
  const basePrice = body?.base_price === '' || body?.base_price == null ? null : Number(body.base_price)
  if (basePrice !== null && (!Number.isFinite(basePrice) || basePrice < 0)) throw new HttpError(400, 'Giá không hợp lệ.')
  const d = basePrice ? normalizeDiscount(basePrice, body?.discount_price) : { value: null }
  if ('error' in d && d.error) throw new HttpError(400, d.error)
  return {
    name, slug: slugify(str(body?.slug) ?? name), url,
    short_description: str(body?.short_description, 1000), description: typeof body?.description === 'string' ? body.description : null,
    images, variants, base_price: basePrice, discount_price: d.value, active: body?.active !== false,
  }
}

router.get('/products', staff, async (req, res) => {
  const { page, limit, offset } = pageParams(req)
  const where: string[] = []
  const params: unknown[] = []
  const brandId = toId(req.query.brand_id)
  if (brandId) { params.push(brandId); where.push(`p.brand_id = $${params.length}`) }
  const search = str(req.query.search, 100)
  if (search) { params.push(`%${search}%`); where.push(`p.name ILIKE $${params.length}`) }
  if (req.query.active === '1') where.push('p.active')
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : ''
  const [{ rows }, { rows: [{ total }] }] = await Promise.all([
    pool.query(
      `SELECT p.id, p.brand_id, b.name AS brand_name, p.source, p.name, p.slug, p.url, p.short_description, p.images,
              p.base_price, p.discount_price, p.variants, p.active, p.synced_at, p.updated_at
         FROM products p JOIN brands b ON b.id = p.brand_id ${whereSql}
        ORDER BY p.active DESC, p.name LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset],
    ),
    pool.query<{ total: number }>(`SELECT COUNT(*)::int AS total FROM products p ${whereSql}`, params),
  ])
  res.json({ success: true, data: rows, total, page, limit })
})

router.get('/products/:id', staff, async (req, res) => {
  const { rows: [row] } = await pool.query('SELECT * FROM products WHERE id = $1', [idParam(req)])
  if (!row) throw new HttpError(404, 'Không tìm thấy sản phẩm.')
  res.json({ success: true, data: row })
})

router.post('/products', editor, async (req, res) => {
  const brandId = toId(req.body?.brand_id)
  if (!brandId || !(await getBrand(brandId))) throw new HttpError(400, 'Chọn thương hiệu.')
  const p = parseProduct(req.body)
  const { rows: [row] } = await pool.query(
    `INSERT INTO products (brand_id, source, name, slug, url, short_description, description, images, base_price, discount_price, variants, active)
     VALUES ($1, 'manual', $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11) RETURNING *`,
    [brandId, p.name, p.slug, p.url, p.short_description, p.description, p.images, p.base_price, p.discount_price, JSON.stringify(p.variants), p.active],
  )
  res.json({ success: true, data: row })
})

router.put('/products/:id', editor, async (req, res) => {
  const id = idParam(req)
  const { rows: [cur] } = await pool.query<{ source: string }>('SELECT source FROM products WHERE id = $1', [id])
  if (!cur) throw new HttpError(404, 'Không tìm thấy sản phẩm.')
  // Sản phẩm từ website: lần đồng bộ sau ghi đè mọi trường — chỉ cho bật/tắt để không ai sửa rồi mất
  if (cur.source === 'website') {
    const { rows: [row] } = await pool.query('UPDATE products SET active = $2 WHERE id = $1 RETURNING *', [id, req.body?.active !== false])
    res.json({ success: true, data: row })
    return
  }
  const p = parseProduct(req.body)
  const { rows: [row] } = await pool.query(
    `UPDATE products SET name = $2, slug = $3, url = $4, short_description = $5, description = $6, images = $7,
            base_price = $8, discount_price = $9, variants = $10::jsonb, active = $11
      WHERE id = $1 RETURNING *`,
    [id, p.name, p.slug, p.url, p.short_description, p.description, p.images, p.base_price, p.discount_price, JSON.stringify(p.variants), p.active],
  )
  res.json({ success: true, data: row })
})

router.delete('/products/:id', editor, async (req, res) => {
  const { rowCount } = await pool.query(`DELETE FROM products WHERE id = $1 AND source = 'manual'`, [idParam(req)])
  if (!rowCount) throw new HttpError(409, 'Sản phẩm đồng bộ từ website không xoá được (lần đồng bộ sau sẽ tạo lại) — hãy tắt nó.')
  res.json({ success: true })
})

// ── Bài viết (chỉ đọc — đồng bộ từ website, làm nguồn cho AI soạn bài) ──────

router.get('/articles', staff, async (req, res) => {
  const { page, limit, offset } = pageParams(req)
  const params: unknown[] = []
  const where: string[] = []
  const brandId = toId(req.query.brand_id)
  if (brandId) { params.push(brandId); where.push(`brand_id = $${params.length}`) }
  const search = str(req.query.search, 100)
  if (search) { params.push(`%${search}%`); where.push(`title ILIKE $${params.length}`) }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : ''
  const [{ rows }, { rows: [{ total }] }] = await Promise.all([
    pool.query(
      `SELECT id, brand_id, source, title, slug, url, summary, cover_image_url, published_at
         FROM articles ${whereSql} ORDER BY published_at DESC NULLS LAST, id DESC
        LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset],
    ),
    pool.query<{ total: number }>(`SELECT COUNT(*)::int AS total FROM articles ${whereSql}`, params),
  ])
  res.json({ success: true, data: rows, total, page, limit })
})

// ── Media ────────────────────────────────────────────────────────────────────

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, cb) => cb(null, /^image\//.test(file.mimetype)),
})

router.post('/media', editor, upload.single('file'), async (req, res) => {
  if (!req.file) throw new HttpError(400, 'Chọn một file ảnh (JPG, PNG, WebP…).')
  try {
    const row = await saveUploadedImage(req.file.buffer, req.file.originalname, toId(req.body?.brand_id))
    res.json({ success: true, data: row })
  } catch (err: any) {
    throw new HttpError(400, `Không đọc được ảnh: ${err?.message ?? err}`)
  }
})

router.get('/media', staff, async (req, res) => {
  const { page, limit, offset } = pageParams(req, 60)
  const brandId = toId(req.query.brand_id)
  const params: unknown[] = brandId ? [brandId] : []
  const whereSql = brandId ? 'WHERE brand_id = $1 OR brand_id IS NULL' : ''
  const [{ rows }, { rows: [{ total }] }] = await Promise.all([
    pool.query(`SELECT * FROM media ${whereSql} ORDER BY id DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`, [...params, limit, offset]),
    pool.query<{ total: number }>(`SELECT COUNT(*)::int AS total FROM media ${whereSql}`, params),
  ])
  res.json({ success: true, data: rows, total, page, limit })
})

router.delete('/media/:id', editor, async (req, res) => {
  if (!(await deleteMedia(idParam(req)))) throw new HttpError(404, 'Không tìm thấy ảnh.')
  res.json({ success: true })
})

export default router
