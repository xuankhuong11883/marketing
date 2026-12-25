/**
 * Một lượt quét site: robots.txt → sitemap → tải từng trang (HTML thô) → chấm 5
 * trụ → đo cả site (SSL, https, bot AI qua tường lửa, Core Web Vitals) → thay bộ
 * "Việc cần sửa". Chỉ ĐỌC website, không ghi gì lên đó.
 *
 *   · Chạy NỀN: route trả 202 ngay, trang hỏi lại tiến độ. Site 200 trang mất vài
 *     phút — vượt timeout của proxy.
 *   · Mỗi site chỉ một lượt `running` (unique index một phần trong DB).
 *   · Lịch sự với site: 3 luồng song song, nghỉ 300ms giữa hai request mỗi luồng,
 *     tôn trọng robots.txt cho chính bot của mình.
 *   · Ghi DB theo LÔ (`jsonb_to_recordset`), không một câu INSERT mỗi trang.
 */
import crypto from 'crypto'
import tls from 'tls'
import pool from '../db'
import { getConfig } from '../settings'
import { CRAWLER_UA, guardedLookup, safeFetch } from './safeFetch'
import { normalizeUrl, parseHtml } from './html'
import { RULES_VERSION, scorePage, type Finding } from './scorer'
import { fetchSitemapUrls, isAllowed, parseRobots, type Robots } from './robots'
import { AI_BOTS, computeIssues, type PageFact, type SiteFacts, type Vitals } from './audit'

export interface SeoSiteRow {
  id: number
  brand_id: number | null
  name: string
  base_url: string
  tier: 'main' | 'monitor'
  sitemap_url: string | null
  max_pages: number
  brand_terms: string[]
  ai_bots_blocked_ok: string[]
  is_active: boolean
}

export class ScanBusyError extends Error {}

const CONCURRENCY = 3
const GAP_MS = 300
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e))

/** Bắt đầu một lượt quét (chạy nền). Ném ScanBusyError nếu site đang quét. */
export async function startScan(siteId: number, userId: number | null): Promise<number> {
  const { rows: [site] } = await pool.query<SeoSiteRow>('SELECT * FROM seo_sites WHERE id = $1', [siteId])
  if (!site) throw new Error('Không tìm thấy site.')
  // Lượt "running" quá 2 giờ là lượt chết (máy chủ khởi động lại giữa chừng)
  await pool.query(`UPDATE seo_scan_runs SET status = 'failed', finished_at = NOW(), error = 'Bị gián đoạn — quá 2 giờ không xong.'
                     WHERE site_id = $1 AND status = 'running' AND started_at < NOW() - INTERVAL '2 hours'`, [siteId])
  let runId: number
  try {
    const { rows: [r] } = await pool.query<{ id: number }>(
      'INSERT INTO seo_scan_runs (site_id, triggered_by) VALUES ($1, $2) RETURNING id', [siteId, userId],
    )
    runId = r!.id
  } catch (err) {
    if ((err as { code?: string }).code === '23505') throw new ScanBusyError('Site này đang được quét — chờ lượt hiện tại xong.')
    throw err
  }
  void runScan(runId, site).catch(async (err) => {
    console.error(`[SEO] Lượt quét #${runId} (${site.name}) lỗi:`, errText(err))
    await pool.query(`UPDATE seo_scan_runs SET status = 'failed', finished_at = NOW(), error = $2 WHERE id = $1`, [runId, errText(err).slice(0, 1000)]).catch(() => {})
  })
  return runId
}

/** Cron hằng tuần: quét lần lượt mọi site đang bật */
export async function scanAllSites(): Promise<void> {
  const { rows } = await pool.query<{ id: number; name: string }>('SELECT id, name FROM seo_sites WHERE is_active ORDER BY id')
  for (const s of rows) {
    try {
      const runId = await startScan(s.id, null)
      // Chờ xong rồi mới sang site sau — không quét song song cả chục site
      for (let i = 0; i < 360; i++) {
        await sleep(10_000)
        const { rows: [r] } = await pool.query<{ status: string }>('SELECT status FROM seo_scan_runs WHERE id = $1', [runId])
        if (r?.status !== 'running') break
      }
    } catch (err) {
      console.error(`[SEO] Không quét được "${s.name}":`, errText(err))
    }
  }
}

/** Lúc khởi động: lượt đang "running" của tiến trình trước đã chết theo nó */
export async function markInterruptedScans(): Promise<void> {
  await pool.query(`UPDATE seo_scan_runs SET status = 'failed', finished_at = NOW(), error = 'Máy chủ khởi động lại giữa lượt quét.' WHERE status = 'running'`)
    .catch((err) => console.error('[SEO] Không dọn được lượt quét dở:', errText(err)))
}

// ── Đo cả site ──────────────────────────────────────────────────────────────

function checkSsl(host: string): Promise<SiteFacts['ssl']> {
  return new Promise((resolve) => {
    const sock = tls.connect({ host, port: 443, servername: host, rejectUnauthorized: false, lookup: guardedLookup, timeout: 10_000 }, () => {
      const cert = sock.getPeerCertificate()
      const daysLeft = cert?.valid_to ? Math.floor((new Date(cert.valid_to).getTime() - Date.now()) / 86_400_000) : null
      resolve({ daysLeft, authorized: sock.authorized, ...(sock.authorized ? {} : { error: String(sock.authorizationError ?? '') }) })
      sock.end()
    })
    sock.on('timeout', () => { sock.destroy(); resolve({ daysLeft: null, authorized: false, error: 'Hết thời gian chờ' }) })
    sock.on('error', (e) => resolve({ daysLeft: null, authorized: false, error: e.message }))
  })
}

async function fetchCrux(origin: string, key: string): Promise<Vitals> {
  const now = new Date().toISOString()
  try {
    const res = await fetch(`https://chromeuxreport.googleapis.com/v1/records:queryRecord?key=${encodeURIComponent(key)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ origin, formFactor: 'PHONE', metrics: ['largest_contentful_paint', 'interaction_to_next_paint', 'cumulative_layout_shift'] }),
      signal: AbortSignal.timeout(15_000),
    })
    const body: any = await res.json().catch(() => null)
    if (res.status === 404) return { lcp: null, inp: null, cls: null, scope: 'origin', fetched_at: now, error: 'Site chưa đủ lượt truy cập từ Chrome để có số đo.' }
    if (!res.ok) return { lcp: null, inp: null, cls: null, scope: 'origin', fetched_at: now, error: `[${res.status}] ${body?.error?.message ?? 'CrUX lỗi'}` }
    const p75 = (m: string) => {
      const v = body?.record?.metrics?.[m]?.percentiles?.p75
      return v == null ? null : Number(v)
    }
    return { lcp: p75('largest_contentful_paint'), inp: p75('interaction_to_next_paint'), cls: p75('cumulative_layout_shift'), scope: 'origin', fetched_at: now }
  } catch (err) {
    return { lcp: null, inp: null, cls: null, scope: 'origin', fetched_at: now, error: errText(err) }
  }
}

const isBlockedResponse = (status: number, body: string) =>
  [401, 403, 429, 503].includes(status) || /cf-chl|just a moment|attention required|captcha/i.test(body.slice(0, 5000))

// ── Lượt quét ───────────────────────────────────────────────────────────────

interface FetchedPage {
  url: string
  lastmod: string | null
  status: number | null
  finalUrl: string | null
  error: string | null
  xRobots: string
  html: string | null
}

async function runScan(runId: number, site: SeoSiteRow): Promise<void> {
  const homeUrl = normalizeUrl(site.base_url)!
  const origin = new URL(homeUrl).origin
  const okBots = new Set(site.ai_bots_blocked_ok.map((b) => b.toLowerCase()))
  const t0 = Date.now()

  // 1. robots.txt
  let robots: Robots = { groups: [], sitemaps: [] }
  let robotsFound = false
  try {
    const r = await safeFetch(`${origin}/robots.txt`, { accept: 'text/plain,*/*;q=0.5', maxBytes: 500_000 })
    if (r.status === 200 && !/<html/i.test(r.body.slice(0, 500))) { robots = parseRobots(r.body); robotsFound = true }
  } catch { /* coi như không có robots.txt */ }

  // 2. sitemap
  const starts = site.sitemap_url ? [site.sitemap_url] : robots.sitemaps.length ? robots.sitemaps : [`${origin}/sitemap.xml`]
  let sm = await fetchSitemapUrls(starts, homeUrl)
  if (!sm.entries.length && !site.sitemap_url) {
    for (const alt of [`${origin}/sitemap_index.xml`, `${origin}/wp-sitemap.xml`]) {
      if (starts.includes(alt)) continue
      const tryAlt = await fetchSitemapUrls([alt], homeUrl)
      if (tryAlt.entries.length) { sm = tryAlt; break }
    }
  }

  // 3. Danh sách URL: trang chủ trước, rồi theo lastmod mới nhất; tôn trọng robots.txt cho bot của mình
  let skippedByRobots = 0
  const candidates = sm.entries.filter((e) => {
    const u = new URL(e.url)
    if (isAllowed(robots, CRAWLER_UA, u.pathname + u.search)) return true
    skippedByRobots++
    return false
  }).filter((e) => e.url !== homeUrl)
  candidates.sort((a, b) => (Date.parse(b.lastmod ?? '') || 0) - (Date.parse(a.lastmod ?? '') || 0))
  const queue = [{ url: homeUrl, lastmod: null as string | null }, ...candidates.slice(0, Math.max(0, site.max_pages - 1))]
  const truncated = Math.max(0, candidates.length - (site.max_pages - 1))
  await pool.query('UPDATE seo_scan_runs SET pages_found = $2, pages_skipped = $3 WHERE id = $1', [runId, queue.length, skippedByRobots + truncated])

  // 4. Tải trang
  const fetched: FetchedPage[] = []
  let next = 0
  const worker = async () => {
    while (next < queue.length) {
      const item = queue[next++]!
      const fp: FetchedPage = { url: item.url, lastmod: item.lastmod, status: null, finalUrl: null, error: null, xRobots: '', html: null }
      try {
        const r = await safeFetch(item.url)
        fp.status = r.status
        fp.finalUrl = normalizeUrl(r.url)
        fp.xRobots = String(r.headers['x-robots-tag'] ?? '')
        const ct = String(r.headers['content-type'] ?? '')
        if (r.status === 200 && (/html/i.test(ct) || /^\s*<(!doctype html|html)/i.test(r.body))) fp.html = r.body
      } catch (err) {
        fp.error = errText(err)
      }
      fetched.push(fp)
      if (fetched.length % 10 === 0) await pool.query('UPDATE seo_scan_runs SET pages_fetched = $2 WHERE id = $1', [runId, fetched.length]).catch(() => {})
      await sleep(GAP_MS)
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker))

  // 5. Chấm + ghi trang (một lệnh cho mỗi lô 200 trang)
  const { rows: prev } = await pool.query<{ url: string; content_hash: string | null }>('SELECT url, content_hash FROM seo_pages WHERE site_id = $1', [site.id])
  const prevHash = new Map(prev.map((r) => [r.url, r.content_hash]))
  let changed = 0
  const records: Array<Record<string, unknown>> = []
  const findingsByUrl = new Map<string, Finding[]>()
  const meta = new Map<string, { title: string | null; meta: string | null; links: string[] }>()
  for (const fp of fetched) {
    const base: Record<string, unknown> = {
      url: fp.url, status_code: fp.status, final_url: fp.finalUrl, fetch_error: fp.error,
      sitemap_lastmod: fp.lastmod && !Number.isNaN(Date.parse(fp.lastmod)) ? new Date(fp.lastmod).toISOString() : null,
    }
    if (!fp.html) { records.push(base); continue }
    const model = parseHtml(fp.html, fp.finalUrl ?? fp.url)
    const sc = scorePage(model, { isHome: fp.url === homeUrl, brandTerms: site.brand_terms, xRobotsTag: fp.xRobots })
    const hash = crypto.createHash('sha256').update(`${model.title}\n${model.metaDescription}\n${model.text}`).digest('hex')
    if (prevHash.has(fp.url) && prevHash.get(fp.url) !== hash) changed++
    findingsByUrl.set(fp.url, sc.findings)
    meta.set(fp.url, { title: model.title, meta: model.metaDescription, links: model.allInternalLinks })
    records.push({
      ...base,
      kind: sc.kind, title: model.title?.slice(0, 1000) ?? null, meta_description: model.metaDescription?.slice(0, 2000) ?? null,
      word_count: model.wordCount, content_hash: hash, internal_links: model.allInternalLinks.slice(0, 500),
      noindex: sc.findings.some((f) => f.id === 'seo.noindex' && f.points === 0), canonical: model.canonical,
      score_seo: sc.scores.seo, score_aeo: sc.scores.aeo, score_geo: sc.scores.geo, score_aio: sc.scores.aio, score_sxo: sc.scores.sxo,
      blocked: sc.blocked, findings: sc.findings,
    })
  }
  const idByUrl = new Map<string, number>()
  for (let i = 0; i < records.length; i += 200) {
    const { rows } = await pool.query<{ id: number; url: string }>(
      `INSERT INTO seo_pages (site_id, url, status_code, final_url, kind, title, meta_description, word_count, content_hash,
                              content_changed_at, internal_links, noindex, canonical, score_seo, score_aeo, score_geo, score_aio, score_sxo,
                              blocked, findings, rules_version, sitemap_lastmod, fetch_error, last_seen_run, fetched_at)
       SELECT $1, x.url, x.status_code, x.final_url, x.kind, x.title, x.meta_description, x.word_count, x.content_hash,
              NOW(), COALESCE(x.internal_links, '{}'), COALESCE(x.noindex, FALSE), x.canonical, x.score_seo, x.score_aeo, x.score_geo, x.score_aio, x.score_sxo,
              COALESCE(x.blocked, FALSE), COALESCE(x.findings, '[]'), $2, x.sitemap_lastmod, x.fetch_error, $3, NOW()
         FROM jsonb_to_recordset($4::jsonb) AS x(
              url text, status_code int, final_url text, kind text, title text, meta_description text, word_count int, content_hash text,
              internal_links text[], noindex boolean, canonical text, score_seo smallint, score_aeo smallint, score_geo smallint,
              score_aio smallint, score_sxo smallint, blocked boolean, findings jsonb, sitemap_lastmod timestamptz, fetch_error text)
       ON CONFLICT (site_id, url) DO UPDATE SET
              status_code = EXCLUDED.status_code, final_url = EXCLUDED.final_url,
              kind = COALESCE(EXCLUDED.kind, seo_pages.kind), title = EXCLUDED.title, meta_description = EXCLUDED.meta_description,
              word_count = EXCLUDED.word_count,
              content_changed_at = CASE WHEN EXCLUDED.content_hash IS NOT NULL AND EXCLUDED.content_hash IS DISTINCT FROM seo_pages.content_hash
                                        THEN NOW() ELSE seo_pages.content_changed_at END,
              content_hash = COALESCE(EXCLUDED.content_hash, seo_pages.content_hash),
              internal_links = EXCLUDED.internal_links, noindex = EXCLUDED.noindex, canonical = EXCLUDED.canonical,
              score_seo = EXCLUDED.score_seo, score_aeo = EXCLUDED.score_aeo, score_geo = EXCLUDED.score_geo,
              score_aio = EXCLUDED.score_aio, score_sxo = EXCLUDED.score_sxo, blocked = EXCLUDED.blocked, findings = EXCLUDED.findings,
              rules_version = EXCLUDED.rules_version, sitemap_lastmod = EXCLUDED.sitemap_lastmod, fetch_error = EXCLUDED.fetch_error,
              last_seen_run = EXCLUDED.last_seen_run, fetched_at = EXCLUDED.fetched_at
       RETURNING id, url`,
      [site.id, RULES_VERSION, runId, JSON.stringify(records.slice(i, i + 200))],
    )
    for (const r of rows) idByUrl.set(r.url, r.id)
  }
  // Trang không còn trong sitemap (hoặc vượt giới hạn) ⇒ bỏ khỏi danh sách
  await pool.query('DELETE FROM seo_pages WHERE site_id = $1 AND last_seen_run IS DISTINCT FROM $2', [site.id, runId])

  // 6. Đo cả site
  const home = fetched.find((f) => f.url === homeUrl)
  const realOrigin = home?.finalUrl ? new URL(home.finalUrl).origin : origin
  const host = new URL(realOrigin).hostname
  const aiBotsBlocked = AI_BOTS.filter((b) => !okBots.has(b.token.toLowerCase()) && !isAllowed(robots, b.token, '/')).map((b) => b.token)
  const firewallBlocked: SiteFacts['firewallBlocked'] = []
  if (home?.status === 200) {
    for (const b of AI_BOTS) {
      if (!b.ua || okBots.has(b.token.toLowerCase()) || aiBotsBlocked.includes(b.token)) continue
      try {
        const r = await safeFetch(homeUrl, { userAgent: b.ua, maxBytes: 1_000_000 })
        if (isBlockedResponse(r.status, r.body)) firewallBlocked.push({ token: b.token, status: r.status })
      } catch { /* lỗi mạng không phải dấu hiệu bị chặn */ }
      await sleep(GAP_MS)
    }
  }
  let httpsRedirect: boolean | null = null
  if (realOrigin.startsWith('https:')) {
    try {
      const r = await safeFetch(`http://${host}/`, { maxBytes: 2_000_000 })
      httpsRedirect = r.url.startsWith('https:')
    } catch { httpsRedirect = null }
  }
  let llmsTxt = false
  try {
    const r = await safeFetch(`${realOrigin}/llms.txt`, { accept: 'text/plain,text/markdown,*/*;q=0.5', maxBytes: 200_000 })
    llmsTxt = r.status === 200 && !/<html/i.test(r.body.slice(0, 500))
  } catch { /* không có */ }
  const cruxKey = await getConfig('CRUX_API_KEY').catch(() => '')
  const vitals = cruxKey ? await fetchCrux(realOrigin, cruxKey) : null

  const facts: SiteFacts = {
    baseUrl: homeUrl,
    homeStatus: home?.status ?? null,
    homeError: home?.error ?? null,
    robotsFound,
    googlebotBlocked: !isAllowed(robots, 'Googlebot', '/'),
    aiBotsBlocked,
    firewallBlocked,
    sitemapUrls: sm.entries.length,
    sitemapErrors: sm.errors,
    skippedByRobots,
    truncated,
    ssl: realOrigin.startsWith('https:') ? await checkSsl(host) : null,
    httpsRedirect,
    llmsTxt,
    vitals,
    cruxConfigured: !!cruxKey,
  }
  const pageFacts: PageFact[] = fetched.filter((f) => idByUrl.has(f.url)).map((f) => ({
    id: idByUrl.get(f.url)!, url: f.url, isHome: f.url === homeUrl, status: f.status, finalUrl: f.finalUrl, error: f.error,
    title: meta.get(f.url)?.title ?? null, metaDescription: meta.get(f.url)?.meta ?? null,
    internalLinks: meta.get(f.url)?.links ?? [], findings: findingsByUrl.get(f.url) ?? [],
  }))
  const issues = computeIssues(facts, pageFacts)

  // 7. Thay bộ việc cần sửa + chốt lượt quét (một giao dịch: không có lúc site "trống việc")
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await client.query('DELETE FROM seo_issues WHERE site_id = $1', [site.id])
    if (issues.length) {
      await client.query(
        `INSERT INTO seo_issues (site_id, run_id, page_id, code, severity, pillar, message, hint, url, affected, samples)
         SELECT $1, $2, x.page_id, x.code, x.severity, x.pillar, x.message, x.hint, x.url, x.affected, x.samples
           FROM jsonb_to_recordset($3::jsonb) AS x(page_id int, code text, severity text, pillar text, message text, hint text, url text, affected int, samples jsonb)`,
        [site.id, runId, JSON.stringify(issues.map((i) => ({ ...i, page_id: i.pageId ?? null })))],
      )
    }
    await client.query(
      `UPDATE seo_scan_runs SET status = 'done', finished_at = NOW(), pages_fetched = $2, pages_changed = $3 WHERE id = $1`,
      [runId, fetched.length, changed],
    )
    await client.query('UPDATE seo_sites SET last_scan_at = NOW(), vitals = COALESCE($2, vitals) WHERE id = $1', [site.id, vitals ? JSON.stringify(vitals) : null])
    await client.query('COMMIT')
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {})
    throw err
  } finally {
    client.release()
  }
  console.log(`[SEO] Quét xong "${site.name}": ${fetched.length} trang, ${issues.length} việc, ${Math.round((Date.now() - t0) / 1000)}s`)
}
