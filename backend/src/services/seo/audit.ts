/**
 * Audit kỹ thuật CẢ SITE → danh sách "Việc cần sửa". Hàm thuần: nhận dữ kiện
 * đã đo (scan.ts đi đo), trả danh sách việc — test được không cần mạng.
 *
 * Việc lặp ở nhiều trang được GOM thành một dòng ("23 trang thiếu mô tả") kèm
 * trang mẫu; việc nghiêm trọng (noindex, lỗi 5xx, nội dung chỉ có sau JS) thì
 * mỗi trang một dòng, vì từng trang đều cần người mở ra xem.
 */
import type { Finding, Pillar } from './scorer'

/**
 * Bot AI kiểm trong robots.txt. `ua` = user-agent thật để thử tường lửa
 * (chỉ bot thật sự đi thu thập). `Google-Extended` / `Applebot-Extended` chỉ là
 * TOKEN trong robots.txt (Google vẫn thu thập bằng Googlebot) — không có bot
 * nào mang tên đó, nên không gọi thử bằng user-agent.
 */
export const AI_BOTS: Array<{ token: string; ua?: string }> = [
  { token: 'GPTBot', ua: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2; +https://openai.com/gptbot)' },
  { token: 'OAI-SearchBot' },
  { token: 'ChatGPT-User' },
  { token: 'ClaudeBot', ua: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; ClaudeBot/1.0; +claudebot@anthropic.com)' },
  { token: 'Claude-SearchBot' },
  { token: 'PerplexityBot', ua: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; PerplexityBot/1.0; +https://perplexity.ai/perplexitybot)' },
  { token: 'Google-Extended' },
  { token: 'Applebot-Extended' },
]

export type Severity = 'critical' | 'warning' | 'info'

export interface Issue {
  code:     string
  severity: Severity
  pillar:   Pillar
  message:  string
  hint?:    string
  url?:     string
  pageId?:  number
  affected: number
  samples:  Array<{ id: number; url: string }>
}

export interface PageFact {
  id:              number
  url:             string
  isHome:          boolean
  status:          number | null
  finalUrl:        string | null
  error:           string | null
  title:           string | null
  metaDescription: string | null
  internalLinks:   string[]
  findings:        Finding[]
}

export interface Vitals {
  lcp: number | null; inp: number | null; cls: number | null
  scope: 'origin'; fetched_at: string; error?: string
}

export interface SiteFacts {
  baseUrl:          string
  homeStatus:       number | null
  homeError:        string | null
  robotsFound:      boolean
  googlebotBlocked: boolean
  aiBotsBlocked:    string[]                       // token bị robots.txt chặn ở "/" (đã trừ danh sách cố ý)
  firewallBlocked:  Array<{ token: string; status: number }>
  sitemapUrls:      number
  sitemapErrors:    string[]
  skippedByRobots:  number
  truncated:        number                         // URL bị bỏ vì vượt max_pages
  ssl:              { daysLeft: number | null; authorized: boolean; error?: string } | null
  httpsRedirect:    boolean | null                 // http:// có tự chuyển sang https:// không
  llmsTxt:          boolean
  vitals:           Vitals | null
  cruxConfigured:   boolean
}

const MAX_SAMPLES = 20
const sample = (pages: PageFact[]) => pages.slice(0, MAX_SAMPLES).map((p) => ({ id: p.id, url: p.url }))

/** Trụ SEO trượt = cảnh báo; các trụ còn lại là giả thuyết ⇒ chỉ thông tin */
const severityOf = (pillar: Pillar): Severity => (pillar === 'seo' ? 'warning' : 'info')

export function computeIssues(site: SiteFacts, pages: PageFact[]): Issue[] {
  const out: Issue[] = []
  const add = (i: Omit<Issue, 'affected' | 'samples'> & Partial<Pick<Issue, 'affected' | 'samples'>>) =>
    out.push({ affected: 1, samples: [], ...i })

  // ── Cả site ──
  if (site.homeError || (site.homeStatus !== null && site.homeStatus >= 400)) {
    add({ code: 'site.down', severity: 'critical', pillar: 'seo', url: site.baseUrl,
      message: `Trang chủ không truy cập được: ${site.homeError ?? `HTTP ${site.homeStatus}`}.`,
      hint: 'Kiểm hosting / tên miền / chứng chỉ SSL ngay — khách và Google đều đang gặp lỗi này.' })
  }
  if (site.ssl) {
    if (site.ssl.error || !site.ssl.authorized) {
      add({ code: 'site.ssl_invalid', severity: 'critical', pillar: 'sxo', message: `Chứng chỉ SSL không hợp lệ${site.ssl.error ? `: ${site.ssl.error}` : ''}.`, hint: 'Trình duyệt sẽ hiện cảnh báo "không an toàn". Gia hạn / cài lại chứng chỉ.' })
    } else if (site.ssl.daysLeft !== null && site.ssl.daysLeft < 14) {
      add({ code: 'site.ssl_expiring', severity: site.ssl.daysLeft < 3 ? 'critical' : 'warning', pillar: 'sxo', message: `Chứng chỉ SSL hết hạn sau ${Math.max(0, site.ssl.daysLeft)} ngày.`, hint: 'Kiểm chế độ tự gia hạn (Let\'s Encrypt / Cloudflare).' })
    }
  }
  if (site.httpsRedirect === false) {
    add({ code: 'site.no_https_redirect', severity: 'warning', pillar: 'seo', message: 'Bản http:// không tự chuyển sang https://.', hint: 'Bật chuyển hướng 301 sang https — không thì mỗi trang có hai bản trùng.' })
  }
  if (site.googlebotBlocked) {
    add({ code: 'robots.googlebot_blocked', severity: 'critical', pillar: 'seo', message: 'robots.txt đang chặn Googlebot vào trang chủ.', hint: 'Thường do quên tắt chế độ "ngăn công cụ tìm kiếm" sau khi dựng site. Sửa robots.txt ngay.' })
  }
  if (!site.robotsFound) {
    add({ code: 'robots.missing', severity: 'info', pillar: 'seo', message: 'Site chưa có robots.txt.', hint: 'Không bắt buộc, nhưng nên có để khai đường dẫn sitemap và chặn trang quản trị.' })
  }
  if (site.aiBotsBlocked.length) {
    add({ code: 'robots.ai_blocked', severity: 'warning', pillar: 'geo', message: `robots.txt chặn bot AI: ${site.aiBotsBlocked.join(', ')}.`,
      hint: 'Bị chặn thì ChatGPT / Claude / Perplexity / Gemini không đọc được site để trích dẫn. Nếu chặn có chủ đích, đánh dấu bot đó trong cài đặt site để ẩn cảnh báo.' })
  }
  if (site.firewallBlocked.length) {
    add({ code: 'firewall.ai_blocked', severity: 'warning', pillar: 'geo', message: `Tường lửa chặn bot AI dù robots.txt cho phép: ${site.firewallBlocked.map((b) => `${b.token} (HTTP ${b.status})`).join(', ')}.`,
      hint: 'Thường là Cloudflare "Block AI bots" / Bot Fight Mode hoặc plugin bảo mật. Tắt cho các bot muốn cho vào.' })
  }
  if (!site.sitemapUrls) {
    add({ code: 'sitemap.missing', severity: 'warning', pillar: 'seo', message: `Không đọc được sitemap${site.sitemapErrors.length ? ` (${site.sitemapErrors[0]})` : ''} — chỉ quét được trang chủ.`, hint: 'Bật sitemap (Yoast / Rank Math) và khai trong robots.txt hoặc ô sitemap của site này.' })
  } else if (site.sitemapErrors.length) {
    add({ code: 'sitemap.errors', severity: 'info', pillar: 'seo', message: `${site.sitemapErrors.length} file sitemap đọc lỗi: ${site.sitemapErrors.slice(0, 2).join('; ')}.` })
  }
  if (site.truncated > 0) {
    add({ code: 'scan.truncated', severity: 'info', pillar: 'seo', message: `Sitemap có thêm ${site.truncated} trang chưa quét (vượt giới hạn số trang mỗi lượt).`, hint: 'Tăng "Số trang tối đa" trong cài đặt site nếu cần quét hết. Kết quả "trang mồ côi" chỉ đúng khi quét hết.' })
  }
  if (site.skippedByRobots > 0) {
    add({ code: 'scan.robots_skipped', severity: 'info', pillar: 'seo', message: `${site.skippedByRobots} trang trong sitemap bị robots.txt cấm — không quét.`, hint: 'Trang đã cấm thu thập thì không nên nằm trong sitemap.' })
  }
  if (!site.llmsTxt) {
    add({ code: 'geo.no_llms_txt', severity: 'info', pillar: 'geo', message: 'Site chưa có /llms.txt.', hint: 'Chưa có bằng chứng llms.txt giúp được trích dẫn — chỉ ghi để biết, không cần làm gấp.' })
  }
  if (site.vitals && !site.vitals.error) {
    const v = site.vitals
    const poor: string[] = []
    const mid: string[] = []
    const grade = (name: string, val: number | null, good: number, bad: number, fmt: (n: number) => string) => {
      if (val === null) return
      if (val > bad) poor.push(`${name} ${fmt(val)}`)
      else if (val > good) mid.push(`${name} ${fmt(val)}`)
    }
    grade('LCP', v.lcp, 2500, 4000, (n) => `${(n / 1000).toFixed(1)}s`)
    grade('INP', v.inp, 200, 500, (n) => `${n}ms`)
    grade('CLS', v.cls, 0.1, 0.25, (n) => n.toFixed(2))
    if (poor.length) add({ code: 'cwv.poor', severity: 'warning', pillar: 'sxo', message: `Core Web Vitals trên điện thoại ở mức kém: ${poor.join(', ')}.`, hint: 'Số đo từ người dùng Chrome thật (28 ngày). Thường do ảnh nặng, plugin / script bên thứ ba, hosting chậm.' })
    else if (mid.length) add({ code: 'cwv.needs_improvement', severity: 'info', pillar: 'sxo', message: `Core Web Vitals cần cải thiện: ${mid.join(', ')}.` })
  } else if (!site.cruxConfigured) {
    add({ code: 'cwv.not_configured', severity: 'info', pillar: 'sxo', message: 'Chưa đo Core Web Vitals.', hint: 'Nhập khoá Chrome UX Report API (CRUX_API_KEY, miễn phí) ở trang Cài đặt để đo tốc độ thật của người dùng.' })
  }

  // ── Từng trang ──
  const ok = pages.filter((p) => p.status === 200 && !p.error)
  const errors = pages.filter((p) => p.error || (p.status !== null && p.status >= 400))
  for (const p of errors) {
    const server = p.error || (p.status ?? 0) >= 500
    add({ code: server ? 'page.error' : 'page.4xx', severity: server ? 'critical' : 'warning', pillar: 'seo', url: p.url, pageId: p.id,
      message: p.error ? `Không tải được: ${p.error}` : `Trang trong sitemap trả về HTTP ${p.status}.`,
      hint: server ? 'Lỗi máy chủ — kiểm log hosting.' : 'Gỡ khỏi sitemap, hoặc khôi phục / chuyển hướng 301 sang trang thay thế.' })
  }
  const redirected = pages.filter((p) => p.status === 200 && p.finalUrl && p.finalUrl !== p.url)
  if (redirected.length) {
    add({ code: 'page.redirect_in_sitemap', severity: 'warning', pillar: 'seo', affected: redirected.length, samples: sample(redirected),
      message: `${redirected.length} URL trong sitemap bị chuyển hướng.`, hint: 'Sitemap chỉ nên chứa URL đích cuối cùng.' })
  }

  // Tiêu chí CHẶN: mỗi trang một dòng. Tiêu chí còn lại: gom theo tiêu chí.
  const byRule = new Map<string, { f: Finding; pages: PageFact[] }>()
  for (const p of ok) {
    for (const f of p.findings) {
      if (f.points !== 0) continue
      if (f.blocking) {
        add({ code: f.id, severity: 'critical', pillar: f.pillar, url: p.url, pageId: p.id, message: f.message, hint: f.hint })
        continue
      }
      const g = byRule.get(f.id) ?? { f, pages: [] }
      g.pages.push(p)
      byRule.set(f.id, g)
    }
  }
  for (const { f, pages: ps } of byRule.values()) {
    add({ code: f.id, severity: severityOf(f.pillar), pillar: f.pillar, affected: ps.length, samples: sample(ps),
      message: ps.length === 1 ? `${f.label}: ${f.message}` : `${ps.length} trang chưa đạt "${f.label}".`, hint: f.hint,
      ...(ps.length === 1 ? { url: ps[0]!.url, pageId: ps[0]!.id } : {}) })
  }

  // Trùng tiêu đề / mô tả — mỗi nhóm trùng một dòng
  const dupes = (key: (p: PageFact) => string | null, code: string, what: string) => {
    const groups = new Map<string, PageFact[]>()
    for (const p of ok) {
      const k = key(p)?.trim().toLowerCase()
      if (!k) continue
      groups.set(k, [...(groups.get(k) ?? []), p])
    }
    for (const [val, ps] of groups) {
      if (ps.length < 2) continue
      add({ code, severity: 'warning', pillar: 'seo', affected: ps.length, samples: sample(ps),
        message: `${ps.length} trang trùng ${what}: "${val.slice(0, 80)}".`, hint: `Mỗi trang cần ${what} riêng — trùng là Google khó biết trang nào trả lời truy vấn nào (ăn thịt từ khoá).` })
    }
  }
  dupes((p) => p.title, 'page.duplicate_title', 'tiêu đề')
  dupes((p) => p.metaDescription, 'page.duplicate_meta', 'mô tả')

  // Trang mồ côi: không trang nào khác trong lượt quét link tới (thẩm quyền chủ đề cần link nội bộ)
  if (ok.length >= 5 && site.truncated === 0) {
    const linked = new Set<string>()
    for (const p of ok) for (const l of p.internalLinks) if (l !== p.url) linked.add(l)
    const orphans = ok.filter((p) => !p.isHome && !linked.has(p.url) && !(p.finalUrl && linked.has(p.finalUrl)))
    if (orphans.length) {
      add({ code: 'page.orphan', severity: 'warning', pillar: 'seo', affected: orphans.length, samples: sample(orphans),
        message: `${orphans.length} trang mồ côi — không trang nào trong site link tới.`, hint: 'Google và người đọc chỉ tới được qua sitemap. Thêm link từ trang trụ cột / bài cùng chủ đề — đó là cách xây thẩm quyền chủ đề.' })
    }
  }

  const rank: Record<Severity, number> = { critical: 0, warning: 1, info: 2 }
  return out.sort((a, b) => rank[a.severity] - rank[b.severity] || b.affected - a.affected)
}
