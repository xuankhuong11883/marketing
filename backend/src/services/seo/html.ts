/**
 * Đọc HTML THÔ của một trang thành mô hình dữ liệu cho bộ chấm. Không chạy
 * JavaScript — đúng thứ Googlebot lượt đầu và phần lớn bot AI nhìn thấy. Nội
 * dung chỉ hiện sau khi chạy JS sẽ thiếu ở đây, và đó chính là lỗi GEO cần báo.
 *
 * Không dùng thư viện DOM: các trường cần lấy đều là thẻ phẳng (title, meta,
 * heading, đoạn văn, ảnh, link, JSON-LD). Hàm thuần — test được không cần mạng.
 */

export type BlockType = 'h' | 'p' | 'li'

export interface Block {
  type:   BlockType
  level?: number     // heading 1..6
  text:   string
}

export interface PageLink {
  href:     string    // tuyệt đối, đã chuẩn hoá
  text:     string
  internal: boolean
  rel:      string
}

export interface PageModel {
  url:             string
  lang:            string | null
  title:           string | null
  metaDescription: string | null
  metaRobots:      string
  canonical:       string | null
  viewport:        string | null
  ogType:          string | null
  metaAuthor:      string | null
  publishedTime:   string | null
  modifiedTime:    string | null
  hasTimeTag:      boolean
  headings:        Array<{ level: number; text: string }>
  blocks:          Block[]           // theo thứ tự, trong vùng nội dung chính
  images:          Array<{ src: string; alt: string | null }>
  links:           PageLink[]        // trong vùng nội dung chính
  allInternalLinks: string[]         // toàn trang (kể cả menu) — để tìm trang mồ côi
  jsonLd:          any[]             // đã làm phẳng @graph
  jsonLdErrors:    number
  text:            string            // văn bản vùng chính
  wordCount:       number
  scriptCount:     number
  hasAppRoot:      boolean           // khung SPA rỗng (#root, #__next, #app)
  tables:          number
  tocLinks:        number            // link nhảy tới #mục trong trang
  hasTel:          boolean
  hasZalo:         boolean
  hasForm:         boolean
  ctaTexts:        string[]
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…', laquo: '«', raquo: '»' }

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m
    }
    return ENTITIES[e.toLowerCase()] ?? m
  })
}

export function stripTags(html: string): string {
  return decodeEntities(html.replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim()
}

export function countWords(text: string): number {
  return text.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length
}

function attr(tag: string, name: string): string | null {
  const m = tag.match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'))
  return m ? decodeEntities(m[1] ?? m[2] ?? m[3] ?? '').trim() : null
}

function metaContent(html: string, key: string, by: 'name' | 'property' = 'name'): string | null {
  const re = /<meta\b[^>]*>/gi
  for (const m of html.matchAll(re)) {
    if ((attr(m[0], by) ?? '').toLowerCase() === key) return attr(m[0], 'content')
  }
  return null
}

/** Chuẩn hoá URL: bỏ #, bỏ tham số utm_*, bỏ / cuối (trừ trang gốc), host chữ thường */
export function normalizeUrl(raw: string, base?: string): string | null {
  try {
    const u = new URL(raw, base)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
    u.hash = ''
    u.hostname = u.hostname.toLowerCase()
    for (const k of [...u.searchParams.keys()]) if (/^(utm_|fbclid|gclid)/i.test(k)) u.searchParams.delete(k)
    let s = u.toString()
    if (u.pathname !== '/' && s.endsWith('/') && !u.search) s = s.slice(0, -1)
    return s
  } catch {
    return null
  }
}

/** Cùng site: so host bỏ "www." */
export function sameSite(a: string, b: string): boolean {
  try {
    const h = (x: string) => new URL(x).hostname.toLowerCase().replace(/^www\./, '')
    return h(a) === h(b)
  } catch {
    return false
  }
}

function flattenJsonLd(node: any, out: any[]): void {
  if (Array.isArray(node)) { node.forEach((n) => flattenJsonLd(n, out)); return }
  if (!node || typeof node !== 'object') return
  if (Array.isArray(node['@graph'])) { node['@graph'].forEach((n: any) => flattenJsonLd(n, out)); return }
  out.push(node)
}

/** Kiểu của một nút JSON-LD dạng mảng chữ thường ("@type" có thể là chuỗi hoặc mảng) */
export function ldTypes(node: any): string[] {
  const t = node?.['@type']
  return (Array.isArray(t) ? t : [t]).filter((x) => typeof x === 'string').map((x: string) => x.toLowerCase())
}

/** Chọn vùng nội dung chính: <article> dài nhất → <main> → <body> bỏ header/nav/footer/aside */
function mainScope(clean: string): string {
  const articles = [...clean.matchAll(/<article\b[^>]*>([\s\S]*?)<\/article>/gi)].map((m) => m[1]!)
  if (articles.length) {
    const best = articles.sort((a, b) => stripTags(b).length - stripTags(a).length)[0]!
    if (countWords(stripTags(best)) >= 50) return best
  }
  const main = clean.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i)
  if (main && countWords(stripTags(main[1]!)) >= 30) return main[1]!
  const body = clean.match(/<body\b[^>]*>([\s\S]*)<\/body>/i)?.[1] ?? clean
  return body.replace(/<(header|nav|footer|aside)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
}

const CTA_RE = /(mua ngay|đặt hàng|đặt mua|thêm vào giỏ|liên hệ|gọi ngay|nhận tư vấn|tư vấn miễn phí|đăng ký|báo giá|nhắn zalo|chat zalo|mua hàng|order)/i

export function parseHtml(html: string, pageUrl: string): PageModel {
  const scriptCount = (html.match(/<script\b/gi) ?? []).length

  // JSON-LD đọc TRƯỚC khi gỡ <script>
  const jsonLd: any[] = []
  let jsonLdErrors = 0
  for (const m of html.matchAll(/<script\b[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      flattenJsonLd(JSON.parse(m[1]!.trim()), jsonLd)
    } catch {
      jsonLdErrors++
    }
  }

  const head = html.match(/<head\b[^>]*>([\s\S]*?)<\/head>/i)?.[1] ?? html
  const clean = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|template|svg|iframe)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')

  const titleRaw = head.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1]
  const canonicalTag = [...head.matchAll(/<link\b[^>]*>/gi)].map((m) => m[0]).find((t) => (attr(t, 'rel') ?? '').toLowerCase().split(/\s+/).includes('canonical'))
  const canonicalHref = canonicalTag ? attr(canonicalTag, 'href') : null

  const scope = mainScope(clean)

  // Khối nội dung theo thứ tự: heading, đoạn văn, mục danh sách
  const blocks: Block[] = []
  for (const m of scope.matchAll(/<(h[1-6]|p|li)\b[^>]*>([\s\S]*?)<\/\1>/gi)) {
    const tag = m[1]!.toLowerCase()
    const text = stripTags(m[2]!)
    if (!text) continue
    if (tag[0] === 'h') blocks.push({ type: 'h', level: Number(tag[1]), text })
    else blocks.push({ type: tag as BlockType, text })
  }
  // Heading lấy TOÀN trang (đếm H1 phải tính cả H1 nằm ngoài <article>)
  const headings = [...clean.matchAll(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi)]
    .map((m) => ({ level: Number(m[1]), text: stripTags(m[2]!) }))
    .filter((h) => h.text)

  const images = [...scope.matchAll(/<img\b[^>]*>/gi)].map((m) => ({
    src: attr(m[0], 'src') ?? attr(m[0], 'data-src') ?? '',
    alt: attr(m[0], 'alt'),
  })).filter((i) => i.src && !i.src.startsWith('data:'))

  const linksIn = (src: string): PageLink[] => {
    const out: PageLink[] = []
    for (const m of src.matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gi)) {
      const openTag = m[0].match(/^<a\b[^>]*>/i)![0]
      const raw = attr(openTag, 'href')
      if (!raw || raw.startsWith('#') || /^(mailto|tel|javascript|sms|zalo):/i.test(raw)) continue
      const href = normalizeUrl(raw, pageUrl)
      if (!href) continue
      out.push({ href, text: stripTags(m[1]!), internal: sameSite(href, pageUrl), rel: (attr(openTag, 'rel') ?? '').toLowerCase() })
    }
    return out
  }
  const links = linksIn(scope)
  const allInternalLinks = [...new Set(linksIn(clean).filter((l) => l.internal).map((l) => l.href))]

  const text = stripTags(scope)
  const anchorsAll = [...clean.matchAll(/<a\b[^>]*>/gi)].map((m) => attr(m[0], 'href') ?? '')
  const buttons = [
    ...[...clean.matchAll(/<(a|button)\b[^>]*>([\s\S]*?)<\/\1>/gi)].map((m) => stripTags(m[2]!)),
    ...[...clean.matchAll(/<input\b[^>]*type\s*=\s*["']?submit[^>]*>/gi)].map((m) => attr(m[0], 'value') ?? ''),
  ].filter((t) => t && t.length <= 40)

  return {
    url: pageUrl,
    lang: attr(html.match(/<html\b[^>]*>/i)?.[0] ?? '', 'lang'),
    title: titleRaw != null ? stripTags(titleRaw) : null,
    metaDescription: metaContent(head, 'description'),
    metaRobots: [metaContent(head, 'robots'), metaContent(head, 'googlebot')].filter(Boolean).join(',').toLowerCase(),
    canonical: canonicalHref ? normalizeUrl(canonicalHref, pageUrl) : null,
    viewport: metaContent(head, 'viewport'),
    ogType: (metaContent(head, 'og:type', 'property') ?? '').toLowerCase() || null,
    metaAuthor: metaContent(head, 'author') ?? metaContent(head, 'article:author', 'property'),
    publishedTime: metaContent(head, 'article:published_time', 'property'),
    modifiedTime: metaContent(head, 'article:modified_time', 'property') ?? metaContent(head, 'og:updated_time', 'property'),
    hasTimeTag: /<time\b[^>]*datetime=/i.test(scope),
    headings,
    blocks,
    images,
    links,
    allInternalLinks,
    jsonLd,
    jsonLdErrors,
    text,
    wordCount: countWords(text),
    scriptCount,
    hasAppRoot: /<div\b[^>]*id\s*=\s*["'](root|__next|app|__nuxt)["'][^>]*>\s*<\/div>/i.test(html),
    tables: (scope.match(/<table\b/gi) ?? []).length,
    tocLinks: anchorsAll.filter((h) => /^#[\p{L}\p{N}_-]/u.test(h)).length,
    hasTel: anchorsAll.some((h) => /^tel:/i.test(h)),
    hasZalo: anchorsAll.some((h) => /zalo\.me|^zalo:/i.test(h)),
    hasForm: /<form\b/i.test(clean),
    ctaTexts: [...new Set(buttons.filter((t) => CTA_RE.test(t)))].slice(0, 10),
  }
}
