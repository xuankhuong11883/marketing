/**
 * robots.txt + sitemap. Hàm thuần (trừ `fetchSitemapUrls`) — test không cần mạng.
 *
 * Luật đọc robots.txt theo RFC 9309 (cách Google làm):
 *   · bot chỉ dùng MỘT nhóm: nhóm có tên khớp bot (dài nhất), không có thì nhóm `*`
 *     — vì vậy nhóm riêng cho GPTBot mà quên Disallow thì GPTBot không thấy luật của `*`;
 *   · trong nhóm, luật có đường dẫn khớp DÀI NHẤT thắng; hoà thì Allow thắng;
 *   · hỗ trợ `*` và `$` trong đường dẫn.
 */
import { safeFetch } from './safeFetch'
import { normalizeUrl } from './html'

export interface RobotsGroup { agents: string[]; rules: Array<{ allow: boolean; path: string }> }
export interface Robots { groups: RobotsGroup[]; sitemaps: string[] }

export function parseRobots(txt: string): Robots {
  const groups: RobotsGroup[] = []
  const sitemaps: string[] = []
  let cur: RobotsGroup | null = null
  let lastWasAgent = false
  for (const raw of txt.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim()
    const m = line.match(/^([a-z-]+)\s*:\s*(.*)$/i)
    if (!m) continue
    const key = m[1]!.toLowerCase()
    const val = m[2]!.trim()
    if (key === 'sitemap') { if (val) sitemaps.push(val); continue }
    if (key === 'user-agent') {
      if (!cur || !lastWasAgent) { cur = { agents: [], rules: [] }; groups.push(cur) }
      cur.agents.push(val.toLowerCase())
      lastWasAgent = true
      continue
    }
    lastWasAgent = false
    if (!cur) continue
    if (key === 'allow' || key === 'disallow') {
      if (key === 'disallow' && !val) continue // "Disallow:" trống = cho phép hết
      cur.rules.push({ allow: key === 'allow', path: val })
    }
  }
  return { groups, sitemaps }
}

function groupFor(robots: Robots, userAgent: string): RobotsGroup | null {
  const ua = userAgent.toLowerCase()
  let best: RobotsGroup | null = null
  let bestLen = 0
  for (const g of robots.groups) {
    for (const a of g.agents) {
      if (a !== '*' && ua.includes(a) && a.length > bestLen) { best = g; bestLen = a.length }
    }
  }
  if (best) return best
  return robots.groups.find((g) => g.agents.includes('*')) ?? null
}

function patternMatch(pattern: string, path: string): boolean {
  const anchored = pattern.endsWith('$')
  const body = (anchored ? pattern.slice(0, -1) : pattern).split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')
  return new RegExp(`^${body}${anchored ? '$' : ''}`).test(path)
}

/** Bot `userAgent` có được vào `pathAndQuery` không */
export function isAllowed(robots: Robots, userAgent: string, pathAndQuery: string): boolean {
  const g = groupFor(robots, userAgent)
  if (!g) return true
  let best: { allow: boolean; len: number } | null = null
  for (const r of g.rules) {
    if (!patternMatch(r.path, pathAndQuery)) continue
    const len = r.path.length
    if (!best || len > best.len || (len === best.len && r.allow)) best = { allow: r.allow, len }
  }
  return best ? best.allow : true
}

/** Có nhóm khai ĐÍCH DANH bot này không (phân biệt "chặn có chủ đích" với "chặn lây từ *") */
export function hasNamedGroup(robots: Robots, token: string): boolean {
  const t = token.toLowerCase()
  return robots.groups.some((g) => g.agents.includes(t))
}

// ── Sitemap ────────────────────────────────────────────────────────────────

export interface SitemapEntry { url: string; lastmod: string | null }

/** Đọc một file sitemap: trả URL trang + URL sitemap con (nếu là sitemap index) */
export function parseSitemap(xml: string): { pages: SitemapEntry[]; children: string[] } {
  const loc = (block: string) => block.match(/<loc>\s*(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?\s*<\/loc>/i)?.[1]?.trim().replace(/&amp;/g, '&') ?? null
  const children = [...xml.matchAll(/<sitemap\b[^>]*>([\s\S]*?)<\/sitemap>/gi)].map((m) => loc(m[1]!)).filter((x): x is string => !!x)
  const pages = [...xml.matchAll(/<url\b[^>]*>([\s\S]*?)<\/url>/gi)].map((m) => ({
    url: loc(m[1]!) ?? '',
    lastmod: m[1]!.match(/<lastmod>\s*([^<]+?)\s*<\/lastmod>/i)?.[1] ?? null,
  })).filter((e) => e.url)
  return { pages, children }
}

/**
 * Gom URL từ sitemap (đi tiếp sitemap index, tối đa `maxFiles` file). Chỉ giữ URL
 * cùng site. Trả kèm lỗi đọc từng file để audit báo.
 */
export async function fetchSitemapUrls(startUrls: string[], siteUrl: string, maxFiles = 30): Promise<{ entries: SitemapEntry[]; errors: string[]; files: number }> {
  const queue = [...new Set(startUrls)]
  const seenFiles = new Set<string>()
  const byUrl = new Map<string, SitemapEntry>()
  const errors: string[] = []
  const siteHost = new URL(siteUrl).hostname.replace(/^www\./, '')
  while (queue.length && seenFiles.size < maxFiles) {
    const file = queue.shift()!
    if (seenFiles.has(file)) continue
    seenFiles.add(file)
    try {
      const r = await safeFetch(file, { accept: 'application/xml,text/xml;q=0.9,*/*;q=0.5', maxBytes: 20_000_000 })
      if (r.status !== 200) { errors.push(`${file}: HTTP ${r.status}`); continue }
      if (!/<(urlset|sitemapindex)\b/i.test(r.body)) { errors.push(`${file}: không phải sitemap XML`); continue }
      const { pages, children } = parseSitemap(r.body)
      queue.push(...children)
      for (const p of pages) {
        const u = normalizeUrl(p.url)
        if (!u) continue
        if (new URL(u).hostname.replace(/^www\./, '') !== siteHost) continue
        if (!byUrl.has(u)) byUrl.set(u, { url: u, lastmod: p.lastmod })
      }
    } catch (err) {
      errors.push(`${file}: ${(err as Error).message}`)
    }
  }
  return { entries: [...byUrl.values()], errors, files: seenFiles.size }
}
