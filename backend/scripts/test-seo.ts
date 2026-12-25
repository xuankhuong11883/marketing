/**
 * Test bộ chấm SEO 5 trụ + robots/sitemap + chặn SSRF + audit. Thuần tuý: không
 * mạng, không DB.  Chạy: npm run test:seo
 *
 * Không có test runner nên tự đếm ca hỏng rồi process.exit(1) — `console.assert`
 * của Node không đổi mã thoát.
 */
import { checkUrl, isBlockedIp } from '../src/services/seo/safeFetch'
import { parseHtml, normalizeUrl } from '../src/services/seo/html'
import { isQuestionHeading, scorePage, BLOCK_CAP, PILLAR_ORDER, RULES } from '../src/services/seo/scorer'
import { CATEGORIES, ISSUE_CATEGORY, RULE_CATEGORY, categoryOf } from '../src/services/seo/categories'
import { isAllowed, parseRobots, parseSitemap } from '../src/services/seo/robots'
import { computeIssues, type PageFact, type SiteFacts } from '../src/services/seo/audit'

let failed = 0
let passed = 0
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) { passed++; return }
  failed++
  console.error(`✗ ${name}`, detail ?? '')
}
const throws = (fn: () => unknown) => { try { fn(); return false } catch { return true } }

// ── Chặn SSRF ──
for (const ip of ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '169.254.169.254', '0.0.0.0', '100.64.0.1', '::1', '::ffff:127.0.0.1', 'fd00::1', 'fe80::1']) {
  check(`chặn IP ${ip}`, isBlockedIp(ip))
}
for (const ip of ['8.8.8.8', '104.16.1.1', '2606:4700::1111']) check(`cho IP ${ip}`, !isBlockedIp(ip))
check('chặn ftp://', throws(() => checkUrl('ftp://example.com/')))
check('chặn cổng 8080', throws(() => checkUrl('http://example.com:8080/')))
check('chặn localhost', throws(() => checkUrl('http://localhost/')))
check('chặn IP nội bộ trong URL', throws(() => checkUrl('http://127.0.0.1/')))
check('chặn URL có mật khẩu', throws(() => checkUrl('https://a:b@example.com/')))
check('cho https thường', !throws(() => checkUrl('https://nocovy.com/san-pham')))

// ── robots.txt ──
const robots = parseRobots(`
User-agent: *
Disallow: /wp-admin/
Allow: /wp-admin/admin-ajax.php
Disallow: /*?s=
Disallow: /*.pdf$

User-agent: GPTBot
User-agent: CCBot
Disallow: /

User-agent: PerplexityBot
Allow: /

Sitemap: https://ex.com/sitemap_index.xml
`)
check('robots: đọc sitemap', robots.sitemaps[0] === 'https://ex.com/sitemap_index.xml')
check('robots: * bị chặn /wp-admin/', !isAllowed(robots, 'Googlebot', '/wp-admin/x'))
check('robots: Allow dài hơn thắng', isAllowed(robots, 'Googlebot', '/wp-admin/admin-ajax.php'))
check('robots: wildcard ?s=', !isAllowed(robots, 'Googlebot', '/abc?s=x'))
check('robots: $ cuối', !isAllowed(robots, 'Googlebot', '/file.pdf') && isAllowed(robots, 'Googlebot', '/file.pdf?x=1'))
check('robots: GPTBot nhóm riêng chặn hết', !isAllowed(robots, 'GPTBot', '/'))
check('robots: nhóm 2 user-agent dùng chung luật', !isAllowed(robots, 'CCBot', '/bai-viet'))
check('robots: nhóm riêng KHÔNG thừa hưởng luật *', isAllowed(robots, 'PerplexityBot', '/wp-admin/x'))
check('robots: bot không nhắc tên dùng *', isAllowed(robots, 'ClaudeBot', '/'))
check('robots: rỗng = cho hết', isAllowed(parseRobots(''), 'GPTBot', '/'))
check('robots: Disallow trống = cho hết', isAllowed(parseRobots('User-agent: *\nDisallow:'), 'x', '/a'))

// ── sitemap ──
const idx = parseSitemap('<sitemapindex><sitemap><loc>https://ex.com/post-sitemap.xml</loc></sitemap></sitemapindex>')
check('sitemap index', idx.children[0] === 'https://ex.com/post-sitemap.xml' && idx.pages.length === 0)
const set = parseSitemap('<urlset><url><loc><![CDATA[https://ex.com/a?x=1&amp;y=2]]></loc><lastmod>2026-12-01</lastmod></url><url><loc>https://ex.com/b</loc></url></urlset>')
check('sitemap urlset + CDATA + &amp;', set.pages.length === 2 && set.pages[0]!.url === 'https://ex.com/a?x=1&y=2' && set.pages[0]!.lastmod === '2026-12-01', set)

check('normalizeUrl bỏ # / utm / gạch cuối', normalizeUrl('https://EX.com/a/?utm_source=x#top') === 'https://ex.com/a')
check('normalizeUrl giữ trang gốc', normalizeUrl('https://ex.com') === 'https://ex.com/')

// ── Câu hỏi ──
for (const q of ['Đông trùng hạ thảo là gì?', '2. Cách chọn tấm tiêu âm', 'Giá bao nhiêu', 'Có nên dùng hằng ngày', 'Tại sao phòng bị vang']) {
  check(`câu hỏi: ${q}`, isQuestionHeading(q))
}
for (const q of ['Thành phần chính', 'Kết luận', 'Bảng giá tham khảo 2026']) check(`không phải câu hỏi: ${q}`, !isQuestionHeading(q))

// ── Trang mẫu ──
const para = (n: number, w = 'nội dung') => Array.from({ length: n }, () => w).join(' ')
const GOOD = `<!doctype html><html lang="vi"><head>
<title>Tấm tiêu âm phòng karaoke: cách chọn đúng loại cho gia đình</title>
<meta name="description" content="${'Hướng dẫn chọn tấm tiêu âm cho phòng karaoke gia đình: vật liệu, độ dày, cách lắp và chi phí tham khảo để phòng hết vang.'.padEnd(140, ' x')}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="canonical" href="https://remak.vn/tam-tieu-am-karaoke">
<script type="application/ld+json">{"@context":"https://schema.org","@graph":[
 {"@type":"Organization","name":"Remak","url":"https://remak.vn"},
 {"@type":"BlogPosting","headline":"Tấm tiêu âm phòng karaoke","datePublished":"2026-11-01","dateModified":"2026-12-01","image":"https://remak.vn/a.jpg",
  "author":{"@type":"Person","name":"Nguyễn An","url":"https://remak.vn/tac-gia/an"},"publisher":{"@id":"https://remak.vn/#org"}},
 {"@type":"FAQPage","mainEntity":[{"@type":"Question","name":"Tấm tiêu âm là gì?"},{"@type":"Question","name":"Giá tấm tiêu âm bao nhiêu?"}]}]}</script>
</head><body><header><nav><a href="/">Trang chủ</a></nav></header>
<article>
<h1>Tấm tiêu âm phòng karaoke gia đình</h1>
<p>Tấm tiêu âm phòng karaoke gia đình là tấm vật liệu xốp hoặc sợi hút bớt âm phản xạ để giọng hát rõ, không vang và không lọt ra ngoài; với phòng 15–20 m² nên dùng tấm dày 5 cm phủ khoảng 30% diện tích tường, ưu tiên mảng tường đối diện loa và trần.</p>
<ul><li>Ý chính: chọn tấm dày 5 cm</li><li>Phủ 30% tường</li><li>Ưu tiên tường đối diện loa</li></ul>
<a href="#tieu-am-la-gi">Mục 1</a><a href="#gia">Mục 2</a><a href="#cach-lap">Mục 3</a>
<h2 id="tieu-am-la-gi">Tấm tiêu âm là gì?</h2>
<p>Tấm tiêu âm là vật liệu hút năng lượng âm thanh. ${para(60)}</p>
<h2 id="gia">Giá tấm tiêu âm bao nhiêu?</h2>
<p>Giá phổ biến từ 150.000 đồng mỗi m². ${para(60)} Theo <a href="https://www.acoustics.org/bao-cao">báo cáo của hiệp hội</a>, 30% tiếng vang giảm khi phủ 20% diện tích, đo trong 12 tháng với 5 phòng.</p>
<h3>Bảng giá tham khảo theo độ dày tấm</h3>
<p>${para(50)}</p>
<h2 id="cach-lap">Cách lắp tấm tiêu âm cho phòng karaoke</h2>
<p>Tấm tiêu âm phòng karaoke lắp bằng keo hoặc khung gỗ. ${para(70)} Xem thêm <a href="/xop-trung-cach-am">xốp trứng</a> và <a href="/bong-khoang-cach-nhiet">bông khoáng</a>.</p>
<img src="/a.jpg" alt="Tấm tiêu âm lắp trên tường phòng karaoke">
<h2>Câu hỏi thường gặp về tấm tiêu âm</h2>
<p>${para(45)}</p>
<a href="tel:0901234567">Gọi ngay</a>
</article></body></html>`

const good = parseHtml(GOOD, 'https://remak.vn/tam-tieu-am-karaoke')
check('html: title', good.title?.startsWith('Tấm tiêu âm phòng karaoke') === true)
check('html: JSON-LD @graph làm phẳng', good.jsonLd.length === 3, good.jsonLd.length)
check('html: link nội bộ trong <article>', good.links.filter((l) => l.internal).length === 2, good.links)
check('html: link menu nằm ngoài vùng chính nhưng vẫn tính cho mồ côi', good.allInternalLinks.includes('https://remak.vn/'))
check('html: CTA tel', good.hasTel)
check('html: mục lục', good.tocLinks === 3)

const sGood = scorePage(good, { isHome: false, brandTerms: ['Remak'] })
check('bài tốt: nhận là bài viết', sGood.kind === 'article', sGood.kind)
check('bài tốt: không bị chặn', !sGood.blocked)
const failing = sGood.findings.filter((f) => f.points === 0).map((f) => `${f.id}: ${f.message}`)
check('bài tốt: không tiêu chí nào 0 điểm', failing.length === 0, failing)
for (const pillar of ['seo', 'aeo', 'geo', 'aio', 'sxo'] as const) {
  check(`bài tốt: điểm ${pillar} ≥ 80`, (sGood.scores[pillar] ?? 0) >= 80, sGood.scores)
}

// noindex ⇒ chặn, trần điểm SEO
const noindex = parseHtml(GOOD.replace('<meta name="viewport"', '<meta name="robots" content="noindex, follow"><meta name="viewport"'), 'https://remak.vn/tam-tieu-am-karaoke')
const sNo = scorePage(noindex, { isHome: false, brandTerms: [] })
check('noindex: bị chặn', sNo.blocked)
check(`noindex: SEO ≤ ${BLOCK_CAP}`, (sNo.scores.seo ?? 100) <= BLOCK_CAP, sNo.scores)
check('X-Robots-Tag noindex cũng chặn', scorePage(good, { isHome: false, brandTerms: [], xRobotsTag: 'noindex' }).blocked)

// Khung SPA rỗng ⇒ GEO chặn
const spa = parseHtml(`<html><head><title>App</title>${'<script src="/x.js"></script>'.repeat(9)}</head><body><div id="root"></div></body></html>`, 'https://ex.com/sp')
const sSpa = scorePage(spa, { isHome: false, brandTerms: [] })
check('SPA rỗng: GEO chặn', sSpa.blocked && sSpa.findings.find((f) => f.id === 'geo.raw_html')?.points === 0)

// Tên thương hiệu viết lệch
const brand = parseHtml('<html><body><main><p>Sản phẩm của NoCovy và No covy rất tốt, Nocovy cam kết. ' + para(40) + '</p></main></body></html>', 'https://ex.com/x')
const bf = scorePage(brand, { isHome: false, brandTerms: ['Nocovy'] }).findings.find((f) => f.id === 'geo.brand_terms')!
check('thương hiệu viết lệch bị nhắc', bf.points === 0 && bf.message.includes('NoCovy') && bf.message.includes('No covy'), bf.message)

const caps = parseHtml('<html><body><main><p>NOCOVY — Nocovy chính hãng. ' + para(40) + '</p></main></body></html>', 'https://ex.com/x')
check('viết IN HOA tên thương hiệu không bị coi là lệch', scorePage(caps, { isHome: false, brandTerms: ['Nocovy'] }).findings.find((f) => f.id === 'geo.brand_terms')?.points === 2)

// Trang danh sách (CollectionPage) không bị chấm như bài viết dù dài
const listing = parseHtml(`<html><head><script type="application/ld+json">{"@type":"CollectionPage"}</script></head><body><main><h2>A</h2><p>${para(300)}</p><h2>B</h2><p>${para(300)}</p></main></body></html>`, 'https://ex.com/kien-thuc')
check('CollectionPage ⇒ không phải bài viết', scorePage(listing, { isHome: false, brandTerms: [] }).kind === 'other')

// Trang chủ: tiêu chí bài viết không áp dụng
const home = scorePage(parseHtml('<html lang="vi"><head><title>Remak – Vật liệu tiêu âm cách nhiệt chính hãng</title></head><body><main><p>' + para(120) + '</p></main></body></html>', 'https://remak.vn/'), { isHome: true, brandTerms: [] })
check('trang chủ: kind home', home.kind === 'home')
check('trang chủ: không chấm đoạn trả lời trực tiếp', home.findings.find((f) => f.id === 'aeo.direct_answer')?.points === null)
check('trang chủ: thiếu Organization bị nhắc', home.findings.find((f) => f.id === 'geo.schema')?.points === 0)

// FAQ schema lệch nội dung
const faqBad = parseHtml(GOOD.replace('"name":"Giá tấm tiêu âm bao nhiêu?"', '"name":"Câu hỏi không có trên trang?"').replace('"name":"Tấm tiêu âm là gì?"', '"name":"Một câu khác hẳn?"'), 'https://remak.vn/tam-tieu-am-karaoke')
check('FAQ schema lệch nội dung = 0 điểm', scorePage(faqBad, { isHome: false, brandTerms: [] }).findings.find((f) => f.id === 'aeo.faq_schema')?.points === 0)

// ── Audit ──
const baseFacts: SiteFacts = {
  baseUrl: 'https://ex.com/', homeStatus: 200, homeError: null, robotsFound: true, googlebotBlocked: false,
  aiBotsBlocked: ['GPTBot'], firewallBlocked: [], sitemapUrls: 6, sitemapErrors: [], skippedByRobots: 0, truncated: 0,
  ssl: { daysLeft: 5, authorized: true }, httpsRedirect: true, llmsTxt: true, vitals: null, cruxConfigured: true,
}
const mkPage = (id: number, url: string, extra: Partial<PageFact> = {}): PageFact => ({
  id, url, isHome: url === 'https://ex.com/', status: 200, finalUrl: url, error: null, title: `T${id}`, metaDescription: `M${id}`, internalLinks: [], findings: [], ...extra,
})
const missingMeta = { id: 'seo.meta_desc', pillar: 'seo' as const, label: 'Mô tả trang', weight: 2, points: 0 as const, blocking: false, message: 'thiếu' }
const pages: PageFact[] = [
  mkPage(1, 'https://ex.com/', { internalLinks: ['https://ex.com/a', 'https://ex.com/b'] }),
  mkPage(2, 'https://ex.com/a', { findings: [missingMeta], title: 'Trùng' }),
  mkPage(3, 'https://ex.com/b', { findings: [missingMeta], title: 'Trùng' }),
  mkPage(4, 'https://ex.com/c', { findings: [missingMeta] }),
  mkPage(5, 'https://ex.com/d', { status: 404, finalUrl: 'https://ex.com/d' }),
  mkPage(6, 'https://ex.com/e', { findings: [{ ...missingMeta, id: 'seo.noindex', blocking: true, label: 'noindex' }] }),
]
const issues = computeIssues(baseFacts, pages)
const byCode = (c: string) => issues.filter((i) => i.code === c)
check('audit: gom 3 trang thiếu mô tả thành 1 dòng', byCode('seo.meta_desc').length === 1 && byCode('seo.meta_desc')[0]!.affected === 3)
check('audit: tiêu chí chặn mỗi trang một dòng, mức nghiêm trọng', byCode('seo.noindex')[0]?.severity === 'critical')
check('audit: 404 trong sitemap', byCode('page.4xx').length === 1)
check('audit: trùng tiêu đề', byCode('page.duplicate_title')[0]?.affected === 2)
check('audit: bot AI bị chặn', byCode('robots.ai_blocked')[0]?.message.includes('GPTBot') === true)
check('audit: SSL sắp hết hạn', byCode('site.ssl_expiring')[0]?.severity === 'warning')
check('audit: trang mồ côi (c, e — không ai link tới)', byCode('page.orphan')[0]?.affected === 2, byCode('page.orphan'))
check('audit: nghiêm trọng xếp đầu', issues[0]!.severity === 'critical')
check('audit: không báo mồ côi khi quét thiếu trang', computeIssues({ ...baseFacts, truncated: 10 }, pages).every((i) => i.code !== 'page.orphan'))

// ── 25 hạng mục (5 trụ × 5, theo ảnh "cụm SEO hiện đại") ──
const catByKey = new Map(CATEGORIES.map((c) => [c.key, c]))
check('25 hạng mục, không trùng khoá', CATEGORIES.length === 25 && catByKey.size === 25)
for (const p of PILLAR_ORDER) check(`trụ ${p} có đúng 5 hạng mục`, CATEGORIES.filter((c) => c.pillar === p).length === 5)
for (const r of RULES) {
  const c = catByKey.get(RULE_CATEGORY[r.id] ?? '')
  check(`tiêu chí ${r.id} có hạng mục cùng trụ`, !!c && c.pillar === r.pillar && !c.unmeasured, RULE_CATEGORY[r.id])
}
check('không có hạng mục trỏ tới tiêu chí không tồn tại', Object.keys(RULE_CATEGORY).every((id) => RULES.some((r) => r.id === id)))
check('mã lỗi audit trỏ tới hạng mục có thật', Object.values(ISSUE_CATEGORY).every((k) => catByKey.has(k) && !catByKey.get(k)!.unmeasured))
for (const i of issues) {
  const c = catByKey.get(categoryOf(i.code) ?? '')
  check(`lỗi ${i.code} có hạng mục cùng trụ`, !!c && c.pillar === i.pillar, categoryOf(i.code))
}
check('hạng mục chưa đo đều có ghi chú', CATEGORIES.filter((c) => c.unmeasured).every((c) => !!c.note))

console.log(`${passed} ca đạt, ${failed} ca hỏng`)
if (failed) process.exit(1)
