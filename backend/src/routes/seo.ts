/**
 * /api/admin/seo — giám sát website theo 5 trụ (SEO · AEO · GEO · AIO · SXO).
 * Xem: mọi vai trò. Quét: biên tập trở lên. Thêm / sửa / xoá site: admin.
 */
import { Router } from 'express'
import pool from '../services/db'
import { requireRole, type AuthedRequest } from '../middleware/auth'
import { checkUrl, SafeFetchError } from '../services/seo/safeFetch'
import { PILLAR_ORDER, RULES, RULES_VERSION } from '../services/seo/scorer'
import { AI_BOTS } from '../services/seo/audit'
import { CATEGORIES, ISSUE_CATEGORY, RULE_CATEGORY, categoryOf } from '../services/seo/categories'
import { ScanBusyError, startScan } from '../services/seo/scan'
import { HttpError, idParam, pageParams, toId } from './util'

const router = Router()
const admin = requireRole('admin')
const editor = requireRole('admin', 'editor')

const PILLAR_AVG = PILLAR_ORDER.map((p) => `ROUND(AVG(p.score_${p}) FILTER (WHERE p.status_code = 200))::int AS avg_${p}`).join(', ')

const LAST_RUN = `(SELECT row_to_json(r) FROM (
    SELECT id, status, pages_found, pages_fetched, pages_changed, pages_skipped, error, started_at, finished_at
      FROM seo_scan_runs WHERE site_id = s.id ORDER BY started_at DESC LIMIT 1) r) AS last_run`

const ISSUE_COUNTS = `(SELECT json_build_object(
    'critical', COUNT(*) FILTER (WHERE severity = 'critical'),
    'warning',  COUNT(*) FILTER (WHERE severity = 'warning'),
    'info',     COUNT(*) FILTER (WHERE severity = 'info'))
   FROM seo_issues i WHERE i.site_id = s.id) AS issue_counts`

function cleanSite(body: any, partial: boolean): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  const has = (k: string) => body?.[k] !== undefined
  if (!partial || has('name')) {
    const name = String(body?.name ?? '').trim()
    if (!name) throw new HttpError(400, 'Nhập tên site.')
    out.name = name.slice(0, 120)
  }
  if (!partial || has('base_url')) {
    let raw = String(body?.base_url ?? '').trim()
    if (!raw) throw new HttpError(400, 'Nhập địa chỉ website.')
    if (!/^https?:\/\//i.test(raw)) raw = `https://${raw}`
    try {
      out.base_url = checkUrl(raw).origin
    } catch (e) {
      throw new HttpError(400, e instanceof SafeFetchError ? e.message : 'Địa chỉ website không hợp lệ.')
    }
  }
  if (has('sitemap_url')) {
    const raw = String(body.sitemap_url ?? '').trim()
    if (!raw) out.sitemap_url = null
    else {
      try { out.sitemap_url = checkUrl(raw).toString() } catch (e) { throw new HttpError(400, `Sitemap: ${(e as Error).message}`) }
    }
  }
  if (!partial || has('tier')) {
    const tier = String(body?.tier ?? 'monitor')
    if (tier !== 'main' && tier !== 'monitor') throw new HttpError(400, 'Hạng site không hợp lệ.')
    out.tier = tier
  }
  if (has('max_pages')) {
    const n = Number(body.max_pages)
    if (!Number.isInteger(n) || n < 1 || n > 2000) throw new HttpError(400, 'Số trang tối đa từ 1 đến 2000.')
    out.max_pages = n
  }
  if (has('brand_id')) out.brand_id = toId(body.brand_id)
  const list = (v: unknown) => (Array.isArray(v) ? v : String(v ?? '').split(/[,\n]/)).map((x) => String(x).trim()).filter(Boolean).slice(0, 50)
  if (has('brand_terms')) out.brand_terms = list(body.brand_terms)
  if (has('ai_bots_blocked_ok')) {
    const known = new Map(AI_BOTS.map((b) => [b.token.toLowerCase(), b.token]))
    out.ai_bots_blocked_ok = list(body.ai_bots_blocked_ok).map((b) => known.get(b.toLowerCase())).filter(Boolean)
  }
  if (has('is_active')) out.is_active = !!body.is_active
  return out
}

function rethrowDuplicate(e: unknown): never {
  if ((e as { code?: string })?.code === '23505') throw new HttpError(400, 'Website này đã có trong danh sách.')
  throw e
}

router.get('/meta', (_req, res) => {
  res.json({
    success: true,
    data: {
      rules_version: RULES_VERSION,
      rules: RULES.map((r) => ({ id: r.id, pillar: r.pillar, label: r.label, weight: r.weight, blocking: !!r.blocking })),
      ai_bots: AI_BOTS.map((b) => b.token),
      categories: CATEGORIES,
      rule_category: RULE_CATEGORY,
    },
  })
})

router.get('/sites', async (req, res) => {
  const brandId = toId(req.query.brand_id)
  const { rows } = await pool.query(
    `SELECT s.*, b.name AS brand_name,
            (SELECT COUNT(*)::int FROM seo_pages p WHERE p.site_id = s.id) AS page_count,
            (SELECT json_build_object(${PILLAR_ORDER.map((p) => `'${p}', avg_${p}`).join(', ')})
               FROM (SELECT ${PILLAR_AVG} FROM seo_pages p WHERE p.site_id = s.id) a) AS averages,
            ${ISSUE_COUNTS}, ${LAST_RUN}
       FROM seo_sites s LEFT JOIN brands b ON b.id = s.brand_id
      WHERE ($1::int IS NULL OR s.brand_id = $1)
      ORDER BY s.tier, s.name`,
    [brandId],
  )
  res.json({ success: true, data: rows })
})

router.get('/sites/:id', async (req, res) => {
  const id = idParam(req)
  const { rows: [site] } = await pool.query(
    `SELECT s.*, b.name AS brand_name,
            (SELECT json_build_object(${PILLAR_ORDER.map((p) => `'${p}', avg_${p}`).join(', ')}, 'pages', n, 'blocked', blocked, 'errors', errors)
               FROM (SELECT ${PILLAR_AVG}, COUNT(*)::int AS n,
                            COUNT(*) FILTER (WHERE p.blocked)::int AS blocked,
                            COUNT(*) FILTER (WHERE p.status_code IS DISTINCT FROM 200)::int AS errors
                       FROM seo_pages p WHERE p.site_id = s.id) a) AS averages,
            ${ISSUE_COUNTS}, ${LAST_RUN}
       FROM seo_sites s LEFT JOIN brands b ON b.id = s.brand_id WHERE s.id = $1`,
    [id],
  )
  if (!site) throw new HttpError(404, 'Không tìm thấy site.')
  res.json({ success: true, data: site })
})

router.post('/sites', admin, async (req, res) => {
  const f = cleanSite(req.body, false)
  const cols = Object.keys(f)
  try {
    const { rows: [s] } = await pool.query(
      `INSERT INTO seo_sites (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING *`,
      cols.map((c) => f[c]),
    )
    res.status(201).json({ success: true, data: s })
  } catch (e) {
    rethrowDuplicate(e)
  }
})

router.put('/sites/:id', admin, async (req, res) => {
  const id = idParam(req)
  const f = cleanSite(req.body, true)
  const cols = Object.keys(f)
  if (!cols.length) throw new HttpError(400, 'Không có gì để lưu.')
  try {
    const { rows: [s] } = await pool.query(
      `UPDATE seo_sites SET ${cols.map((c, i) => `${c} = $${i + 2}`).join(', ')} WHERE id = $1 RETURNING *`,
      [id, ...cols.map((c) => f[c])],
    )
    if (!s) throw new HttpError(404, 'Không tìm thấy site.')
    res.json({ success: true, data: s })
  } catch (e) {
    rethrowDuplicate(e)
  }
})

router.delete('/sites/:id', admin, async (req, res) => {
  const { rowCount } = await pool.query('DELETE FROM seo_sites WHERE id = $1', [idParam(req)])
  if (!rowCount) throw new HttpError(404, 'Không tìm thấy site.')
  res.json({ success: true })
})

router.post('/sites/:id/scan', editor, async (req: AuthedRequest, res) => {
  try {
    const runId = await startScan(idParam(req), req.user!.id)
    res.status(202).json({ success: true, data: { run_id: runId }, message: 'Đã bắt đầu quét — vài phút sau xem kết quả.' })
  } catch (e) {
    if (e instanceof ScanBusyError) throw new HttpError(409, e.message)
    throw e
  }
})

/** Mọi mã (tiêu chí + lỗi audit) thuộc một hạng mục — dùng để lọc danh sách việc cần sửa. */
function codesOf(category: string): string[] {
  return [...Object.entries(RULE_CATEGORY), ...Object.entries(ISSUE_CATEGORY)]
    .filter(([, c]) => c === category).map(([code]) => code)
}

/**
 * Bảng 25 hạng mục (5 trụ × 5) của một site. Điểm hạng mục tính bằng đúng công
 * thức điểm trụ, trên điểm TRUNG BÌNH của từng tiêu chí qua mọi trang trả 200:
 *   100 × Σ(trọng số × điểm TB) / (2 × Σ trọng số)
 * Hạng mục chỉ có lỗi audit (vd. "Bot AI đọc được site") thì không có điểm, chỉ
 * có số lỗi. Hạng mục chưa đo được trả `unmeasured: true` kèm `note`.
 */
router.get('/sites/:id/categories', async (req, res) => {
  const id = idParam(req)
  const [stats, issues, site] = await Promise.all([
    pool.query<{ id: string; avg: string; pages: number; failing: number }>(
      `SELECT f->>'id' AS id, AVG((f->>'points')::numeric) AS avg, COUNT(*)::int AS pages,
              COUNT(*) FILTER (WHERE (f->>'points')::int = 0)::int AS failing
         FROM seo_pages p CROSS JOIN LATERAL jsonb_array_elements(p.findings) f
        WHERE p.site_id = $1 AND p.status_code = 200 AND jsonb_typeof(f->'points') = 'number'
        GROUP BY 1`,
      [id],
    ),
    pool.query<{ code: string; severity: string; n: number }>(
      `SELECT code, severity, COUNT(*)::int AS n FROM seo_issues WHERE site_id = $1 GROUP BY 1, 2`, [id],
    ),
    pool.query<{ last_scan_at: string | null }>(`SELECT last_scan_at FROM seo_sites WHERE id = $1`, [id]),
  ])
  if (!site.rows[0]) throw new HttpError(404, 'Không tìm thấy site.')

  const ruleStat = new Map(stats.rows.map((r) => [r.id, r]))
  const data = CATEGORIES.map((c) => {
    const rules = RULES.filter((r) => RULE_CATEGORY[r.id] === c.key).map((r) => {
      const st = ruleStat.get(r.id)
      return {
        id: r.id, label: r.label, weight: r.weight, blocking: !!r.blocking,
        score: st ? Math.round(50 * Number(st.avg)) : null,   // 0–2 điểm → 0–100
        pages: st?.pages ?? 0, failing: st?.failing ?? 0,
      }
    })
    const scored = rules.filter((r) => r.score !== null)
    const wSum = scored.reduce((s, r) => s + r.weight, 0)
    const counts = { critical: 0, warning: 0, info: 0 } as Record<string, number>
    for (const i of issues.rows) if (categoryOf(i.code) === c.key) counts[i.severity] = (counts[i.severity] ?? 0) + i.n
    return {
      ...c,
      score: wSum ? Math.round(scored.reduce((s, r) => s + r.weight * r.score!, 0) / wSum) : null,
      rules,
      issue_counts: counts,
    }
  })
  res.json({ success: true, data, scanned: !!site.rows[0].last_scan_at })
})

router.get('/sites/:id/issues', async (req, res) => {
  const id = idParam(req)
  const { page, limit, offset } = pageParams(req, 200)
  const severity = ['critical', 'warning', 'info'].includes(String(req.query.severity)) ? String(req.query.severity) : null
  const pillar = (PILLAR_ORDER as string[]).includes(String(req.query.pillar)) ? String(req.query.pillar) : null
  const category = CATEGORIES.some((c) => c.key === req.query.category) ? String(req.query.category) : null
  const codes = category ? codesOf(category) : null
  const where = `site_id = $1 AND ($2::text IS NULL OR severity = $2) AND ($3::text IS NULL OR pillar = $3)
                 AND ($4::text[] IS NULL OR code = ANY($4::text[]))`
  const [list, count] = await Promise.all([
    pool.query(
      `SELECT id, page_id, code, severity, pillar, message, hint, url, affected, samples, created_at FROM seo_issues
        WHERE ${where}
        ORDER BY CASE severity WHEN 'critical' THEN 0 WHEN 'warning' THEN 1 ELSE 2 END, affected DESC, id
        LIMIT $5 OFFSET $6`,
      [id, severity, pillar, codes, limit, offset],
    ),
    pool.query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM seo_issues WHERE ${where}`, [id, severity, pillar, codes]),
  ])
  const data = list.rows.map((r) => ({ ...r, category: categoryOf(r.code) }))
  res.json({ success: true, data, total: count.rows[0]!.n, page, limit })
})

const SORTS: Record<string, string> = {
  worst: 'p.blocked DESC, p.score_seo ASC NULLS FIRST',
  best: 'p.score_seo DESC NULLS LAST',
  url: 'p.url',
  changed: 'p.content_changed_at DESC NULLS LAST',
  ...Object.fromEntries(PILLAR_ORDER.map((x) => [x, `p.score_${x} ASC NULLS LAST`])),
}

router.get('/sites/:id/pages', async (req, res) => {
  const id = idParam(req)
  const { page, limit, offset } = pageParams(req, 100)
  const q = String(req.query.q ?? '').trim()
  const kind = ['article', 'product', 'home', 'other'].includes(String(req.query.kind)) ? String(req.query.kind) : null
  const order = SORTS[String(req.query.sort)] ?? SORTS.worst
  const where = `p.site_id = $1 AND ($2::text = '' OR p.url ILIKE '%' || $2 || '%' OR p.title ILIKE '%' || $2 || '%') AND ($3::text IS NULL OR p.kind = $3)`
  const [list, count] = await Promise.all([
    pool.query(
      `SELECT p.id, p.url, p.status_code, p.final_url, p.kind, p.title, p.word_count, p.noindex, p.blocked, p.fetch_error,
              p.score_seo, p.score_aeo, p.score_geo, p.score_aio, p.score_sxo, p.content_changed_at, p.fetched_at
         FROM seo_pages p WHERE ${where} ORDER BY ${order}, p.id LIMIT $4 OFFSET $5`,
      [id, q, kind, limit, offset],
    ),
    pool.query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM seo_pages p WHERE ${where}`, [id, q, kind]),
  ])
  res.json({ success: true, data: list.rows, total: count.rows[0]!.n, page, limit })
})

router.get('/pages/:id', async (req, res) => {
  const { rows: [p] } = await pool.query(
    `SELECT p.*, s.name AS site_name FROM seo_pages p JOIN seo_sites s ON s.id = p.site_id WHERE p.id = $1`, [idParam(req)],
  )
  if (!p) throw new HttpError(404, 'Không tìm thấy trang.')
  delete p.internal_links
  res.json({ success: true, data: p })
})

export default router
