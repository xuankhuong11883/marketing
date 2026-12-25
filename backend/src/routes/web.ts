/**
 * /api/admin/web — BÀI VIẾT WEBSITE (tách khỏi bài đăng mạng xã hội ở /social).
 *   Website đã kết nối: xem = biên tập trở lên, thêm / sửa / xoá = admin.
 *   Bài viết: biên tập trở lên.
 * Mật khẩu tài khoản website KHÔNG BAO GIỜ trả ra API.
 */
import { Router } from 'express'
import pool from '../services/db'
import { requireRole, type AuthedRequest } from '../middleware/auth'
import { forgetSession, listCategories, SITE_KINDS, testConnection, WebSiteError, type SiteKind } from '../services/web/connectors'
import { loadSite, postProblems, pushWebPost, slugify } from '../services/web/publish'
import { HttpError, idParam, pageParams, toId } from './util'

const router = Router()
const admin = requireRole('admin')
const editor = requireRole('admin', 'editor')

const SITE_COLS = `s.id, s.brand_id, b.name AS brand_name, s.name, s.kind, s.api_url, s.site_url, s.username, s.lang,
  s.is_active, s.last_ok_at, s.last_error, s.created_at, s.updated_at`

const asWebError = (e: unknown): never => {
  if (e instanceof WebSiteError) throw new HttpError(e.status === 404 ? 404 : e.status === 409 ? 409 : e.status === 400 ? 400 : 502, e.message)
  throw e
}

function httpUrl(v: unknown, field: string): string {
  const s = String(v ?? '').trim().replace(/\/+$/, '')
  let u: URL
  try { u = new URL(s) } catch { throw new HttpError(400, `${field} không hợp lệ.`) }
  if (!['http:', 'https:'].includes(u.protocol)) throw new HttpError(400, `${field} phải bắt đầu bằng http:// hoặc https://.`)
  return `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, '')}`
}

function cleanSite(body: any, partial: boolean): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  const has = (k: string) => body?.[k] !== undefined
  if (!partial || has('name')) {
    const name = String(body?.name ?? '').trim()
    if (!name) throw new HttpError(400, 'Nhập tên website.')
    out.name = name.slice(0, 120)
  }
  if (!partial || has('kind')) {
    if (!(body?.kind in SITE_KINDS)) throw new HttpError(400, 'Chọn loại website.')
    out.kind = body.kind
  }
  if (!partial || has('api_url')) out.api_url = httpUrl(body?.api_url, 'Địa chỉ API')
  if (!partial || has('site_url')) out.site_url = httpUrl(body?.site_url, 'Địa chỉ website')
  if (!partial || has('username')) {
    const u = String(body?.username ?? '').trim()
    if (!u) throw new HttpError(400, 'Nhập tên đăng nhập.')
    out.username = u.slice(0, 120)
  }
  // Để trống khi sửa = giữ mật khẩu cũ
  if (!partial || (has('password') && String(body.password) !== '')) {
    const p = String(body?.password ?? '')
    if (!p) throw new HttpError(400, 'Nhập mật khẩu.')
    out.password = p.slice(0, 200)
  }
  if (has('lang')) out.lang = ['vi', 'en'].includes(body.lang) ? body.lang : 'vi'
  if (has('brand_id')) out.brand_id = toId(body.brand_id)
  if (has('is_active')) out.is_active = Boolean(body.is_active)
  return out
}

// ── Website đã kết nối ──────────────────────────────────────────────────────

router.get('/meta', editor, (_req, res) => {
  res.json({ success: true, data: { kinds: SITE_KINDS } })
})

router.get('/sites', editor, async (req, res) => {
  const brandId = toId(req.query.brand_id)
  const { rows } = await pool.query(
    `SELECT ${SITE_COLS} FROM web_sites s LEFT JOIN brands b ON b.id = s.brand_id
      WHERE ($1::int IS NULL OR s.brand_id = $1) ORDER BY s.name`,
    [brandId],
  )
  res.json({ success: true, data: rows })
})

router.post('/sites', admin, async (req, res) => {
  const v = cleanSite(req.body, false)
  const keys = Object.keys(v)
  const { rows: [row] } = await pool.query(
    `INSERT INTO web_sites (${keys.join(', ')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`,
    Object.values(v),
  )
  res.status(201).json({ success: true, data: { id: row.id } })
})

router.put('/sites/:id', admin, async (req, res) => {
  const id = idParam(req)
  const v = cleanSite(req.body, true)
  const keys = Object.keys(v)
  if (!keys.length) throw new HttpError(400, 'Không có gì để lưu.')
  const { rowCount } = await pool.query(
    `UPDATE web_sites SET ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE id = $1`,
    [id, ...Object.values(v)],
  )
  if (!rowCount) throw new HttpError(404, 'Không tìm thấy website.')
  forgetSession(id)
  res.json({ success: true })
})

router.delete('/sites/:id', admin, async (req, res) => {
  const id = idParam(req)
  // Bài đã soạn vẫn giữ (site_id → NULL); bài trên website không bị đụng tới.
  const { rowCount } = await pool.query('DELETE FROM web_sites WHERE id = $1', [id])
  if (!rowCount) throw new HttpError(404, 'Không tìm thấy website.')
  forgetSession(id)
  res.json({ success: true })
})

router.post('/sites/:id/test', admin, async (req, res) => {
  const id = idParam(req)
  try {
    const site = await loadSite(id)
    const r = await testConnection(site)
    await pool.query('UPDATE web_sites SET last_ok_at = NOW(), last_error = NULL WHERE id = $1', [id])
    res.json({ success: true, data: r })
  } catch (e) {
    await pool.query('UPDATE web_sites SET last_error = $2 WHERE id = $1', [id, (e as Error).message.slice(0, 500)]).catch(() => {})
    asWebError(e)
  }
})

router.get('/sites/:id/categories', editor, async (req, res) => {
  try {
    res.json({ success: true, data: await listCategories(await loadSite(idParam(req))) })
  } catch (e) { asWebError(e) }
})

// ── Bài viết ────────────────────────────────────────────────────────────────

const STATUSES = ['draft', 'scheduled', 'publishing', 'remote_draft', 'published', 'failed']

router.get('/posts', editor, async (req, res) => {
  const { page, limit, offset } = pageParams(req)
  const where: string[] = []
  const params: unknown[] = []
  const brandId = toId(req.query.brand_id)
  if (brandId) { params.push(brandId); where.push(`p.brand_id = $${params.length}`) }
  const siteId = toId(req.query.site_id)
  if (siteId) { params.push(siteId); where.push(`p.site_id = $${params.length}`) }
  const q = String(req.query.q ?? '').trim().slice(0, 100)
  if (q) { params.push(`%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`); where.push(`p.title ILIKE $${params.length}`) }
  const countWhere = where.length ? `WHERE ${where.join(' AND ')}` : ''
  const countParams = [...params]
  const status = String(req.query.status ?? '')
  if (STATUSES.includes(status)) { params.push(status); where.push(`p.status = $${params.length}`) }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : ''

  const [list, total, counts] = await Promise.all([
    pool.query(
      `SELECT p.id, p.brand_id, b.name AS brand_name, b.color AS brand_color, p.site_id, s.name AS site_name,
              p.title, p.status, p.scheduled_at, p.published_at, p.updated_at, p.remote_url, p.last_error, p.cover_image,
              u.fullname AS author_name
         FROM web_posts p
         LEFT JOIN brands b ON b.id = p.brand_id
         LEFT JOIN web_sites s ON s.id = p.site_id
         LEFT JOIN users u ON u.id = p.created_by
         ${whereSql}
        ORDER BY COALESCE(p.scheduled_at, p.updated_at) DESC, p.id DESC
        LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset],
    ),
    pool.query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM web_posts p ${whereSql}`, params),
    pool.query<{ status: string; n: number }>(`SELECT p.status, COUNT(*)::int AS n FROM web_posts p ${countWhere} GROUP BY 1`, countParams),
  ])
  res.json({
    success: true, data: list.rows, total: total.rows[0]!.n, page, limit,
    counts: Object.fromEntries(counts.rows.map((r) => [r.status, r.n])),
  })
})

router.get('/posts/:id', editor, async (req, res) => {
  const { rows: [p] } = await pool.query(
    `SELECT p.*, s.name AS site_name, s.kind AS site_kind, s.site_url FROM web_posts p
       LEFT JOIN web_sites s ON s.id = p.site_id WHERE p.id = $1`,
    [idParam(req)],
  )
  if (!p) throw new HttpError(404, 'Không tìm thấy bài viết.')
  delete p.remote_media
  res.json({ success: true, data: p })
})

const str = (v: unknown, max: number) => String(v ?? '').slice(0, max)

function cleanPost(body: any) {
  const ids = (v: unknown) => (Array.isArray(v) ? [...new Set(v.map(toId).filter((x): x is number => !!x))].slice(0, 20) : [])
  const tags = Array.isArray(body?.tags)
    ? [...new Set(body.tags.map((t: unknown) => String(t).trim().replace(/\s+/g, ' ')).filter(Boolean))].slice(0, 30).map((t) => String(t).slice(0, 50))
    : []
  const slugIn = slugify(String(body?.slug ?? ''))
  let scheduledAt: string | null = null
  if (body?.scheduled_at) {
    const d = new Date(body.scheduled_at)
    if (Number.isNaN(d.getTime())) throw new HttpError(400, 'Thời điểm đăng không hợp lệ.')
    scheduledAt = d.toISOString()
  }
  const cover = str(body?.cover_image, 500).trim()
  return {
    site_id: toId(body?.site_id),
    title: str(body?.title, 300),
    slug: slugIn,
    content: str(body?.content, 500_000),
    excerpt: str(body?.excerpt, 400),
    meta_title: str(body?.meta_title, 200),
    meta_description: str(body?.meta_description, 320),
    focus_keyword: str(body?.focus_keyword, 120),
    cover_image: cover || null,
    category_ids: ids(body?.category_ids),
    tags,
    scheduled_at: scheduledAt,
  }
}

/** `schedule: true` ⇒ lưu + hẹn giờ (Hub giữ lịch). Không thì lưu bản nháp ở Hub (không đổi bài trên site). */
async function siteForBrand(siteId: number | null, brandId: number | null) {
  if (!siteId) return
  const { rows: [s] } = await pool.query('SELECT brand_id FROM web_sites WHERE id = $1', [siteId])
  if (!s) throw new HttpError(400, 'Website không tồn tại.')
  if (s.brand_id && brandId && s.brand_id !== brandId) throw new HttpError(400, 'Website này thuộc thương hiệu khác.')
}

router.post('/posts', editor, async (req: AuthedRequest, res) => {
  const v = cleanPost(req.body)
  const brandId = toId(req.body?.brand_id)
  if (!brandId) throw new HttpError(400, 'Chọn thương hiệu.')
  await siteForBrand(v.site_id, brandId)
  const schedule = Boolean(req.body?.schedule)
  if (schedule) {
    if (!v.scheduled_at) throw new HttpError(400, 'Chọn thời điểm đăng.')
    const problem = postProblems(v)
    if (problem) throw new HttpError(400, problem)
  }
  const { rows: [row] } = await pool.query(
    `INSERT INTO web_posts (brand_id, site_id, title, slug, content, excerpt, meta_title, meta_description, focus_keyword,
                            cover_image, category_ids, tags, scheduled_at, status, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id`,
    [brandId, v.site_id, v.title, v.slug, v.content, v.excerpt, v.meta_title, v.meta_description, v.focus_keyword,
     v.cover_image, v.category_ids, v.tags, schedule ? v.scheduled_at : null, schedule ? 'scheduled' : 'draft', req.user!.id],
  )
  res.status(201).json({ success: true, data: { id: row.id } })
})

router.put('/posts/:id', editor, async (req, res) => {
  const id = idParam(req)
  const v = cleanPost(req.body)
  const { rows: [cur] } = await pool.query('SELECT status, brand_id, remote_id, site_id FROM web_posts WHERE id = $1', [id])
  if (!cur) throw new HttpError(404, 'Không tìm thấy bài viết.')
  if (cur.status === 'publishing') throw new HttpError(409, 'Bài đang được đẩy lên website — chờ xong rồi sửa.')
  if (cur.remote_id && v.site_id !== cur.site_id) throw new HttpError(400, 'Bài đã có trên một website — không đổi sang website khác được. Tạo bài mới.')
  await siteForBrand(v.site_id, cur.brand_id)
  const schedule = Boolean(req.body?.schedule)
  if (schedule) {
    if (!v.scheduled_at) throw new HttpError(400, 'Chọn thời điểm đăng.')
    if (cur.status === 'published') throw new HttpError(400, 'Bài đã đăng trên website — không hẹn giờ lại được.')
    const problem = postProblems(v)
    if (problem) throw new HttpError(400, problem)
  }
  // Lưu ở Hub không đổi trạng thái phía site: bài đã đăng vẫn là 'published'
  // (bấm "Cập nhật" để đẩy chỗ sửa lên). Bỏ lịch ⇒ về trạng thái trước lịch.
  const status = schedule ? 'scheduled'
    : cur.status === 'scheduled' ? (cur.remote_id ? 'remote_draft' : 'draft')
    : cur.status
  await pool.query(
    `UPDATE web_posts SET site_id=$2, title=$3, slug=$4, content=$5, excerpt=$6, meta_title=$7, meta_description=$8,
            focus_keyword=$9, cover_image=$10, category_ids=$11, tags=$12, scheduled_at=$13, status=$14
      WHERE id = $1`,
    [id, v.site_id, v.title, v.slug, v.content, v.excerpt, v.meta_title, v.meta_description, v.focus_keyword,
     v.cover_image, v.category_ids, v.tags, schedule ? v.scheduled_at : null, status],
  )
  res.json({ success: true, data: { id } })
})

router.delete('/posts/:id', editor, async (req, res) => {
  const id = idParam(req)
  const { rows: [p] } = await pool.query(`DELETE FROM web_posts WHERE id = $1 AND status <> 'publishing' RETURNING remote_url`, [id])
  if (!p) throw new HttpError(404, 'Không tìm thấy bài, hoặc bài đang được đẩy lên website.')
  res.json({ success: true, data: { remote_url: p.remote_url } })
})

/** body.mode: 'draft' = đẩy bản nháp lên site · 'publish' = đăng / cập nhật bài đang đăng. */
router.post('/posts/:id/push', editor, async (req, res) => {
  const mode = req.body?.mode === 'draft' ? 'draft' : 'publish'
  try {
    const p = await pushWebPost(idParam(req), mode)
    delete p.remote_media
    res.json({ success: true, data: p })
  } catch (e) { asWebError(e) }
})

export default router
