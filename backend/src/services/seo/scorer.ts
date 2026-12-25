/**
 * Chấm một trang theo 5 trụ của "cụm SEO hiện đại":
 *   SEO (công cụ tìm kiếm) · AEO (công cụ trả lời) · GEO (AI tạo sinh)
 *   · AIO (tìm kiếm AI: AI Overview / AI Mode) · SXO (trải nghiệm tìm kiếm)
 *
 * Luật CỐ ĐỊNH, không gọi AI: cùng một trang luôn ra cùng một điểm, và mỗi lỗi
 * đi kèm cách sửa. Mỗi tiêu chí cho 0 / 1 / 2 điểm hoặc `null` (không áp dụng —
 * vd. "đoạn trả lời trực tiếp" không áp cho trang chủ) và chỉ thuộc MỘT trụ, để
 * không tính điểm hai lần cho cùng một việc.
 *
 *   điểm trụ = 100 × Σ(trọng số × điểm) / (2 × Σ trọng số)
 *
 * Tiêu chí CHẶN (trang bị noindex, nội dung chỉ có sau khi chạy JS) đặt trần
 * BLOCK_CAP cho trụ của nó. Chỉ trụ SEO + tiêu chí chặn là điều kiện cứng; AEO,
 * GEO, AIO, SXO là giả thuyết — hiển thị và cảnh báo cho tới khi số đo hiện
 * diện trên AI cho thấy tương quan thật.
 *
 * Đổi luật ⇒ tăng RULES_VERSION (điểm cũ ghi kèm phiên bản, lần quét sau chấm lại).
 * Hàm THUẦN — test: `npm run test:seo`.
 */
import { ldTypes, type Block, type PageModel } from './html'

export const RULES_VERSION = '2026.12.1'
export const BLOCK_CAP = 40

export type Pillar = 'seo' | 'aeo' | 'geo' | 'aio' | 'sxo'
export const PILLAR_ORDER: Pillar[] = ['seo', 'aeo', 'geo', 'aio', 'sxo']
export type PageKind = 'article' | 'product' | 'home' | 'other'

export interface Finding {
  id:       string
  pillar:   Pillar
  label:    string
  weight:   number
  points:   0 | 1 | 2 | null
  blocking: boolean          // tiêu chí chặn VÀ đang 0 điểm
  message:  string
  hint?:    string
}

export interface PageScore {
  kind:     PageKind
  scores:   Record<Pillar, number | null>
  blocked:  boolean
  findings: Finding[]
}

export interface ScoreContext {
  isHome:      boolean
  brandTerms:  string[]
  xRobotsTag?: string
}

type Result = { points: 0 | 1 | 2; message: string; hint?: string } | null
interface Rule {
  id:        string
  pillar:    Pillar
  label:     string
  weight:    number
  blocking?: boolean
  run:       (p: PageModel, kind: PageKind, ctx: ScoreContext) => Result
}

// ── Tiện ích ────────────────────────────────────────────────────────────────

const words = (s: string) => s.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length
const stripNumbering = (s: string) => s.replace(/^\s*(\d+(\.\d+)*\.?|[IVX]+\.)\s+/i, '').trim()

const Q_START = /^(cách|làm sao|làm thế nào|tại sao|vì sao|có nên|nên|bao nhiêu|bao lâu|khi nào|ở đâu|ai |có phải|liệu|what|how|why|when|where|which|who|can|should|is|are|does|do)\b/i
const Q_INSIDE = /(là gì|như thế nào|bao nhiêu|có nên|có tốt không|có được không|ra sao|thế nào|ở đâu|khi nào)/i
export function isQuestionHeading(text: string): boolean {
  const t = stripNumbering(text)
  return /\?\s*$/.test(t) || Q_START.test(t) || Q_INSIDE.test(t)
}

const firstSentence = (s: string) => (s.match(/^.*?[.!?…](\s|$)/)?.[0] ?? s).trim()

interface Section { heading: string; level: number; blocks: Block[] }
/** Chia nội dung theo H2 (và H3 nếu tách theo cấp 3) */
function sections(p: PageModel, maxLevel: 2 | 3): Section[] {
  const out: Section[] = []
  let cur: Section | null = null
  for (const b of p.blocks) {
    if (b.type === 'h' && b.level! >= 2 && b.level! <= maxLevel) {
      cur = { heading: b.text, level: b.level!, blocks: [] }
      out.push(cur)
    } else if (b.type === 'h' && b.level === 1) {
      cur = null
    } else if (cur) {
      cur.blocks.push(b)
    }
  }
  return out
}

/** Đoạn văn mở đầu: đoạn <p> đầu tiên đủ dài, sau H1 (nếu H1 nằm trong vùng chính) */
function leadParagraph(p: PageModel): string | null {
  const h1 = p.blocks.findIndex((b) => b.type === 'h' && b.level === 1)
  for (const b of p.blocks.slice(h1 + 1)) {
    if (b.type === 'h') break
    if (b.type === 'p' && words(b.text) >= 12) return b.text
  }
  return null
}

const NUMBER_RE = /\b\d+(?:[.,]\d+)?\s?(?:%|phần trăm|triệu|tỷ|nghìn|ngàn|mg|mcg|kg|g|ml|lít|cm|mm|km|m²|năm|tháng|tuần|ngày|giờ|phút|người|lần|độ|calo|kcal)(?![\p{L}\p{N}])/giu
const SOCIAL_HOST = /(^|\.)(facebook|fb|zalo|youtube|youtu|tiktok|instagram|twitter|x|threads|shopee|lazada|tiki|pinterest|linkedin)\.(com|me|vn|be|net)$/i

function hostOf(u: string): string {
  try { return new URL(u).hostname.toLowerCase() } catch { return '' }
}

function findLd(p: PageModel, types: string[]): any | null {
  return p.jsonLd.find((n) => ldTypes(n).some((t) => types.includes(t))) ?? null
}
const ARTICLE_TYPES = ['article', 'blogposting', 'newsarticle', 'techarticle', 'medicalwebpage']
const ORG_TYPES = ['organization', 'localbusiness', 'corporation', 'store', 'onlinestore', 'medicalorganization']

export function detectKind(p: PageModel, isHome: boolean): PageKind {
  if (isHome) return 'home'
  if (findLd(p, ['product']) || p.ogType === 'product' || p.ogType === 'og:product') return 'product'
  if (findLd(p, ARTICLE_TYPES) || p.ogType === 'article') return 'article'
  // Trang danh sách (danh mục, kết quả tìm kiếm) không phải bài: chấm "đoạn trả lời trực tiếp" cho nó là bắt sửa sai thứ
  if (findLd(p, ['collectionpage', 'itemlist', 'searchresultspage'])) return 'other'
  // Đoán theo cấu trúc: nhiều văn xuôi, ít chữ nằm trong link (thẻ sản phẩm / thẻ bài là link)
  const prose = p.blocks.filter((b) => b.type === 'p').reduce((n, b) => n + words(b.text), 0)
  const linkWords = p.links.reduce((n, l) => n + words(l.text), 0)
  if (prose >= 400 && linkWords / Math.max(1, p.wordCount) < 0.3 && p.headings.filter((h) => h.level === 2).length >= 2) return 'article'
  return 'other'
}

const range = (n: number, okMin: number, okMax: number, softMin: number, softMax: number): 0 | 1 | 2 =>
  n >= okMin && n <= okMax ? 2 : n >= softMin && n <= softMax ? 1 : 0

// ── Bộ tiêu chí ─────────────────────────────────────────────────────────────

export const RULES: Rule[] = [
  // ═══ SEO — công cụ tìm kiếm ═══
  {
    id: 'seo.noindex', pillar: 'seo', label: 'Cho phép Google lập chỉ mục', weight: 3, blocking: true,
    run: (p, _k, ctx) => {
      const robots = `${p.metaRobots},${(ctx.xRobotsTag ?? '').toLowerCase()}`
      return /noindex|\bnone\b/.test(robots)
        ? { points: 0, message: 'Trang đang gắn "noindex" — Google và bot AI sẽ bỏ qua trang này.', hint: 'Nếu trang cần lên Google: gỡ noindex trong cài đặt SEO của bài (Yoast/Rank Math) hoặc header X-Robots-Tag.' }
        : { points: 2, message: 'Trang được phép lập chỉ mục.' }
    },
  },
  {
    id: 'seo.title', pillar: 'seo', label: 'Tiêu đề trang (title)', weight: 3,
    run: (p) => {
      const t = p.title ?? ''
      if (!t) return { points: 0, message: 'Trang không có thẻ title.', hint: 'Đặt tiêu đề 30–60 ký tự, có từ khoá chính ở đầu.' }
      const n = [...t].length
      const pts = range(n, 30, 60, 20, 70)
      return { points: pts, message: `Tiêu đề dài ${n} ký tự${pts === 2 ? '.' : ', nên 30–60.'}`, hint: pts === 2 ? undefined : n > 60 ? 'Google cắt tiêu đề dài — rút gọn, đưa từ khoá lên đầu.' : 'Tiêu đề quá ngắn — thêm từ khoá và lợi ích chính.' }
    },
  },
  {
    id: 'seo.meta_desc', pillar: 'seo', label: 'Mô tả trang (meta description)', weight: 2,
    run: (p) => {
      const d = p.metaDescription ?? ''
      if (!d) return { points: 0, message: 'Trang chưa có mô tả (meta description).', hint: 'Viết 120–160 ký tự tóm tắt trang và lý do nên bấm vào.' }
      const n = [...d].length
      const pts = range(n, 120, 160, 70, 200)
      return { points: pts, message: `Mô tả dài ${n} ký tự${pts === 2 ? '.' : ', nên 120–160.'}` }
    },
  },
  {
    id: 'seo.h1', pillar: 'seo', label: 'Đúng một tiêu đề H1', weight: 3,
    run: (p) => {
      const n = p.headings.filter((h) => h.level === 1).length
      return n === 1 ? { points: 2, message: 'Có đúng một H1.' }
        : n === 0 ? { points: 0, message: 'Trang không có H1.', hint: 'Tiêu đề chính của trang phải là H1 (thường do giao diện tự đặt cho tên bài/sản phẩm).' }
        : { points: 1, message: `Trang có ${n} H1.`, hint: 'Chỉ giữ một H1; các tiêu đề còn lại đổi thành H2/H3.' }
    },
  },
  {
    id: 'seo.heading_order', pillar: 'seo', label: 'Heading đúng thứ bậc', weight: 1,
    run: (p) => {
      if (p.headings.length < 2) return null
      let jumps = 0
      for (let i = 1; i < p.headings.length; i++) if (p.headings[i]!.level > p.headings[i - 1]!.level + 1) jumps++
      return jumps === 0 ? { points: 2, message: 'Heading không nhảy cấp.' }
        : { points: jumps === 1 ? 1 : 0, message: `Có ${jumps} chỗ heading nhảy cấp (vd. H2 → H4).`, hint: 'Dưới H2 dùng H3, không bỏ cấp — bot đọc cấu trúc bài theo thứ bậc này.' }
    },
  },
  {
    id: 'seo.img_alt', pillar: 'seo', label: 'Ảnh có mô tả (alt)', weight: 2,
    run: (p) => {
      if (!p.images.length) return null
      const missing = p.images.filter((i) => !i.alt).length
      const ratio = 1 - missing / p.images.length
      return missing === 0 ? { points: 2, message: `Cả ${p.images.length} ảnh đều có alt.` }
        : { points: ratio >= 0.8 ? 1 : 0, message: `${missing}/${p.images.length} ảnh thiếu alt.`, hint: 'Mô tả ngắn nội dung ảnh trong thư viện media (ô "Văn bản thay thế").' }
    },
  },
  {
    id: 'seo.internal_links', pillar: 'seo', label: 'Liên kết nội bộ trong nội dung', weight: 2,
    run: (p, kind) => {
      if (kind !== 'article' && kind !== 'product') return null
      const n = new Set(p.links.filter((l) => l.internal && l.href !== p.url).map((l) => l.href)).size
      const need = kind === 'article' ? 2 : 1
      return n >= need ? { points: 2, message: `${n} liên kết nội bộ trong nội dung.` }
        : { points: n > 0 ? 1 : 0, message: `Chỉ có ${n} liên kết nội bộ trong nội dung, nên ít nhất ${need}.`, hint: 'Thêm link tới bài/sản phẩm liên quan, chữ neo mô tả đúng trang đích.' }
    },
  },
  {
    id: 'seo.canonical', pillar: 'seo', label: 'Canonical đúng', weight: 2,
    run: (p) => {
      if (!p.canonical) return { points: 1, message: 'Trang chưa khai canonical.', hint: 'Khai <link rel="canonical"> trỏ về chính URL này để tránh bản trùng (tham số, www/không www).' }
      if (p.canonical === p.url) return { points: 2, message: 'Canonical trỏ về chính trang.' }
      if (hostOf(p.canonical).replace(/^www\./, '') !== hostOf(p.url).replace(/^www\./, '')) {
        return { points: 0, message: `Canonical trỏ sang tên miền khác: ${p.canonical}`, hint: 'Google sẽ coi trang này là bản sao của trang kia. Kiểm lại cài đặt SEO.' }
      }
      return { points: 1, message: `Canonical trỏ sang trang khác: ${p.canonical}`, hint: 'Chỉ đúng khi trang này cố ý là bản trùng. Nếu không, sửa canonical về chính nó.' }
    },
  },
  {
    id: 'seo.lang', pillar: 'seo', label: 'Khai ngôn ngữ trang', weight: 1,
    run: (p) => p.lang ? { points: 2, message: `Ngôn ngữ: ${p.lang}.` }
      : { points: 0, message: 'Thẻ <html> thiếu thuộc tính lang.', hint: 'Đặt lang="vi" trong giao diện.' },
  },
  {
    id: 'seo.url', pillar: 'seo', label: 'Đường dẫn gọn, dễ đọc', weight: 1,
    run: (p) => {
      let u: URL
      try { u = new URL(p.url) } catch { return null }
      const path = decodeURIComponent(u.pathname)
      const bad: string[] = []
      if (path.length > 100) bad.push('quá dài')
      if (/[A-Z]/.test(path)) bad.push('có chữ hoa')
      if (/_/.test(path)) bad.push('dùng dấu gạch dưới')
      if (/[^\x00-\x7F]/.test(path)) bad.push('còn dấu tiếng Việt')
      if ([...u.searchParams.keys()].length > 1) bad.push('nhiều tham số')
      return bad.length ? { points: 1, message: `Đường dẫn ${bad.join(', ')}.`, hint: 'Dùng chữ thường không dấu, nối bằng gạch ngang, ngắn và có từ khoá.' }
        : { points: 2, message: 'Đường dẫn gọn.' }
    },
  },
  {
    id: 'seo.semantic', pillar: 'seo', label: 'Chủ đề nhất quán (thực thể & ngữ nghĩa)', weight: 1,
    run: (p, kind) => {
      if (kind !== 'article') return null
      const h1 = p.headings.find((h) => h.level === 1)?.text
      const lead = leadParagraph(p)
      if (!h1 || !lead) return null
      const STOP = new Set(['và', 'của', 'cho', 'các', 'những', 'với', 'là', 'có', 'không', 'nên', 'khi', 'trong', 'được', 'một', 'này', 'từ', 'cách', 'gì', 'bao', 'nhiêu', 'nào', 'the', 'and', 'for', 'how', 'what'])
      const terms = [...new Set(stripNumbering(h1).toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 2 && !STOP.has(w)))]
      if (terms.length < 2) return null
      const has = (s: string) => terms.filter((t) => s.toLowerCase().includes(t)).length / terms.length
      const inLead = has(lead)
      const h2s = p.headings.filter((h) => h.level === 2).map((h) => h.text).join(' ')
      const inH2 = has(h2s)
      const pts = inLead >= 0.6 && inH2 >= 0.4 ? 2 : inLead >= 0.4 || inH2 >= 0.3 ? 1 : 0
      return { points: pts, message: pts === 2 ? 'Từ chính của tiêu đề có mặt ở đoạn mở đầu và các mục.' : `Đoạn mở đầu chỉ nhắc ${Math.round(inLead * 100)}% từ chính của tiêu đề, các mục H2 nhắc ${Math.round(inH2 * 100)}%.`, hint: pts === 2 ? undefined : 'Nhắc lại chủ đề chính (và các khái niệm liên quan) ngay đoạn đầu và trong tiêu đề các mục.' }
    },
  },

  // ═══ AEO — công cụ trả lời ═══
  {
    id: 'aeo.direct_answer', pillar: 'aeo', label: 'Đoạn trả lời trực tiếp ở đầu bài', weight: 3,
    run: (p, kind) => {
      if (kind !== 'article') return null
      const lead = leadParagraph(p)
      if (!lead) return { points: 0, message: 'Bài không mở đầu bằng một đoạn văn.', hint: 'Mở bài bằng 40–60 từ trả lời thẳng câu hỏi chính — đoạn này hay được Google/AI trích nguyên văn.' }
      const n = words(lead)
      const pts = range(n, 40, 60, 25, 90)
      return { points: pts, message: `Đoạn mở đầu ${n} từ${pts === 2 ? '.' : ', nên 40–60.'}`, hint: pts === 2 ? undefined : 'Viết lại đoạn đầu: câu đầu trả lời luôn, không vòng vo dẫn dắt.' }
    },
  },
  {
    id: 'aeo.question_headings', pillar: 'aeo', label: 'Heading dạng câu hỏi', weight: 2,
    run: (p, kind) => {
      if (kind !== 'article') return null
      const n = p.headings.filter((h) => h.level >= 2 && h.level <= 3 && isQuestionHeading(h.text)).length
      return n >= 2 ? { points: 2, message: `${n} heading dạng câu hỏi.` }
        : { points: n === 1 ? 1 : 0, message: `${n} heading dạng câu hỏi.`, hint: 'Đặt vài mục H2/H3 đúng câu khách hay hỏi ("… là gì?", "… bao nhiêu?") — khớp "Mọi người cũng hỏi" và câu hỏi gửi AI.' }
    },
  },
  {
    id: 'aeo.short_answers', pillar: 'aeo', label: 'Trả lời ngắn ngay dưới câu hỏi (đoạn trích / giọng nói)', weight: 2,
    run: (p, kind) => {
      if (kind !== 'article') return null
      const qs = sections(p, 3).filter((s) => isQuestionHeading(s.heading))
      if (!qs.length) return null
      const ok = qs.filter((s) => {
        const first = s.blocks.find((b) => b.type === 'p')
        return first && words(firstSentence(first.text)) <= 40
      }).length
      const ratio = ok / qs.length
      return { points: ratio >= 0.7 ? 2 : ratio >= 0.4 ? 1 : 0, message: `${ok}/${qs.length} câu hỏi có câu trả lời ngắn (≤ 40 từ) ngay bên dưới.`, hint: ratio >= 0.7 ? undefined : 'Câu đầu tiên dưới mỗi heading câu hỏi phải tự trả lời được — trợ lý giọng nói và đoạn trích nổi bật đọc đúng câu đó.' }
    },
  },
  {
    id: 'aeo.faq_schema', pillar: 'aeo', label: 'Schema FAQ khớp nội dung hiển thị', weight: 2,
    run: (p) => {
      const faq = findLd(p, ['faqpage'])
      const visibleFaq = p.headings.some((h) => /câu hỏi thường gặp|hỏi đáp|faq/i.test(h.text))
      if (!faq) {
        return visibleFaq ? { points: 1, message: 'Có mục câu hỏi thường gặp nhưng chưa có schema FAQPage.', hint: 'Thêm FAQPage JSON-LD gồm đúng các câu hỏi đang hiển thị. (Google không còn hiện FAQ rich result cho site thương mại, nhưng AI đọc được cặp hỏi–đáp.)' } : null
      }
      const qs: string[] = (Array.isArray(faq.mainEntity) ? faq.mainEntity : [faq.mainEntity]).map((q: any) => String(q?.name ?? '')).filter(Boolean)
      if (!qs.length) return { points: 0, message: 'Schema FAQPage rỗng.', hint: 'Xoá schema hoặc điền đúng câu hỏi.' }
      const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
      const page = norm(p.text + ' ' + p.headings.map((h) => h.text).join(' '))
      const matched = qs.filter((q) => page.includes(norm(q))).length
      return matched / qs.length >= 0.8 ? { points: 2, message: `Schema FAQ khớp ${matched}/${qs.length} câu hỏi trên trang.` }
        : { points: 0, message: `Schema FAQ có ${qs.length - matched}/${qs.length} câu hỏi KHÔNG có trên trang.`, hint: 'Schema phải khớp nội dung người đọc thấy — lệch là vi phạm hướng dẫn dữ liệu có cấu trúc của Google.' }
    },
  },
  {
    id: 'aeo.lists_tables', pillar: 'aeo', label: 'Có danh sách hoặc bảng', weight: 1,
    run: (p, kind) => {
      if (kind !== 'article') return null
      const li = p.blocks.filter((b) => b.type === 'li').length
      return li >= 3 || p.tables > 0 ? { points: 2, message: `${li} mục danh sách, ${p.tables} bảng.` }
        : { points: 0, message: 'Bài toàn văn xuôi, không có danh sách hay bảng.', hint: 'Các bước, tiêu chí, so sánh nên trình bày dạng danh sách/bảng — dạng đoạn trích nổi bật hay lấy.' }
    },
  },

  // ═══ GEO — AI tạo sinh ═══
  {
    id: 'geo.raw_html', pillar: 'geo', label: 'Nội dung có sẵn trong HTML (không cần chạy JS)', weight: 3, blocking: true,
    run: (p, kind) => {
      if (p.wordCount < 50 && (p.hasAppRoot || p.scriptCount >= 8)) {
        return { points: 0, message: `HTML thô chỉ có ${p.wordCount} từ — nội dung hiện ra nhờ JavaScript.`, hint: 'Phần lớn bot AI không chạy JavaScript nên không đọc được trang. Cần render phía máy chủ (SSR) hoặc tạo trang tĩnh.' }
      }
      const need = kind === 'article' ? 300 : 100
      return p.wordCount >= need ? { points: 2, message: `${p.wordCount} từ có sẵn trong HTML.` }
        : { points: 1, message: `Chỉ ${p.wordCount} từ trong HTML thô (nên từ ${need}).`, hint: 'Trang mỏng ít khi được AI trích. Bổ sung nội dung thật, hoặc kiểm nội dung có bị nạp bằng JS không.' }
    },
  },
  {
    id: 'geo.dates', pillar: 'geo', label: 'Ngày đăng và ngày cập nhật', weight: 2,
    run: (p, kind) => {
      if (kind !== 'article') return null
      const art = findLd(p, ARTICLE_TYPES)
      const pub = art?.datePublished ?? p.publishedTime
      const mod = art?.dateModified ?? p.modifiedTime
      if (pub && mod && new Date(mod) < new Date(pub)) {
        return { points: 1, message: 'Ngày cập nhật sớm hơn ngày đăng.', hint: 'Sửa dateModified ≥ datePublished — cặp ngày vô lý làm hỏng tín hiệu "độ mới".' }
      }
      return pub && mod ? { points: 2, message: 'Có ngày đăng và ngày cập nhật.' }
        : pub || mod || p.hasTimeTag ? { points: 1, message: 'Chỉ có một trong hai ngày đăng / cập nhật.', hint: 'Khai cả datePublished lẫn dateModified trong schema Article.' }
        : { points: 0, message: 'Không tìm thấy ngày đăng.', hint: 'AI ưu tiên nguồn ghi rõ ngày — hiện ngày đăng/cập nhật trên trang và trong schema.' }
    },
  },
  {
    id: 'geo.author', pillar: 'geo', label: 'Tác giả rõ ràng (thực thể người viết)', weight: 2,
    run: (p, kind) => {
      if (kind !== 'article') return null
      const art = findLd(p, ARTICLE_TYPES)
      const authors = art?.author ? (Array.isArray(art.author) ? art.author : [art.author]) : []
      const person = authors.find((a: any) => ldTypes(a).includes('person'))
      if (person && (person.url || person.sameAs)) return { points: 2, message: `Tác giả: ${person.name ?? '—'} (có trang/hồ sơ).` }
      if (person || authors.length || p.metaAuthor) return { points: 1, message: 'Có tác giả nhưng chưa có trang hồ sơ (url / sameAs).', hint: 'Tác giả là người thật, có trang giới thiệu, schema Person kèm url và sameAs — tín hiệu E-E-A-T và thực thể.' }
      return { points: 0, message: 'Không có tác giả.', hint: 'Gán tác giả cho bài (đặc biệt bài sức khoẻ, tài chính).' }
    },
  },
  {
    id: 'geo.sourced_numbers', pillar: 'geo', label: 'Số liệu có nguồn dẫn', weight: 2,
    run: (p, kind) => {
      if (kind !== 'article') return null
      const nums = (p.text.match(NUMBER_RE) ?? []).length
      if (!nums) return null
      const sources = new Set(p.links.filter((l) => !l.internal && !SOCIAL_HOST.test(hostOf(l.href))).map((l) => hostOf(l.href))).size
      if (sources) return { points: 2, message: `${nums} số liệu, dẫn ${sources} nguồn ngoài.` }
      return { points: nums >= 3 ? 0 : 1, message: `${nums} số liệu nhưng không dẫn nguồn nào.`, hint: 'AI ưu tiên trích bài có số liệu kèm nguồn. Thêm link tới nghiên cứu / cơ quan / tài liệu gốc.' }
    },
  },
  {
    id: 'geo.brand_terms', pillar: 'geo', label: 'Tên thương hiệu viết nhất quán', weight: 1,
    run: (p, _k, ctx) => {
      if (!ctx.brandTerms.length) return null
      const wrong = new Set<string>()
      for (const term of ctx.brandTerms) {
        const letters = [...term.replace(/\s+/g, '')].map((c) => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
        if (letters.length < 3) continue
        // Viết IN HOA toàn bộ (logo, nút, tiêu đề kiểu chữ) là cách trình bày, không phải viết lệch
        for (const m of p.text.matchAll(new RegExp(letters.join('\\s?'), 'giu'))) if (m[0] !== term && m[0] !== term.toUpperCase()) wrong.add(m[0])
      }
      return wrong.size ? { points: 0, message: `Viết lệch tên: ${[...wrong].slice(0, 5).map((w) => `"${w}"`).join(', ')}.`, hint: `Thống nhất cách viết: ${ctx.brandTerms.join(', ')}. AI gộp thực thể theo tên — viết lệch là tách làm nhiều "thương hiệu".` }
        : { points: 2, message: 'Tên thương hiệu viết nhất quán.' }
    },
  },
  {
    id: 'geo.schema', pillar: 'geo', label: 'Dữ liệu có cấu trúc (JSON-LD) hợp lệ', weight: 2,
    run: (p, kind) => {
      if (p.jsonLdErrors) return { points: 0, message: `${p.jsonLdErrors} khối JSON-LD lỗi cú pháp.`, hint: 'Kiểm bằng Rich Results Test của Google; lỗi cú pháp là cả khối bị bỏ qua.' }
      if (kind === 'article') {
        const a = findLd(p, ARTICLE_TYPES)
        if (!a) return { points: 0, message: 'Không có schema Article.', hint: 'Thêm Article/BlogPosting (Yoast, Rank Math có sẵn) gồm headline, author, datePublished, image.' }
        const miss = ['headline', 'author', 'datePublished', 'image'].filter((k) => !a[k])
        return miss.length ? { points: 1, message: `Schema Article thiếu: ${miss.join(', ')}.` } : { points: 2, message: 'Schema Article đủ trường chính.' }
      }
      if (kind === 'product') {
        const pr = findLd(p, ['product'])
        if (!pr) return { points: 0, message: 'Không có schema Product.', hint: 'Thêm Product gồm name, image, offers (giá, tình trạng).' }
        const miss = ['name', 'image', 'offers'].filter((k) => !pr[k])
        return miss.length ? { points: 1, message: `Schema Product thiếu: ${miss.join(', ')}.` } : { points: 2, message: 'Schema Product đủ trường chính.' }
      }
      if (kind === 'home') {
        return findLd(p, ORG_TYPES) ? { points: 2, message: 'Trang chủ có schema Organization.' }
          : { points: 0, message: 'Trang chủ không có schema Organization.', hint: 'Khai Organization: tên, logo, liên hệ, sameAs tới các kênh chính thức — gốc của thực thể thương hiệu.' }
      }
      return null
    },
  },
  {
    id: 'geo.org_entity', pillar: 'geo', label: 'Gắn với thực thể thương hiệu', weight: 1,
    run: (p, kind) => {
      if (kind !== 'article' && kind !== 'product') return null
      const org = findLd(p, ORG_TYPES)
      const art = findLd(p, [...ARTICLE_TYPES, 'product'])
      const linked = org || art?.publisher || art?.brand || art?.manufacturer
      return linked ? { points: 2, message: 'Trang trỏ về thực thể thương hiệu (publisher / brand / Organization).' }
        : { points: 0, message: 'Schema của trang không nói trang thuộc thương hiệu nào.', hint: 'Thêm publisher (bài viết) hoặc brand (sản phẩm) trỏ tới Organization của site.' }
    },
  },

  // ═══ AIO — tìm kiếm AI (AI Overview, AI Mode) ═══
  {
    id: 'aio.summary', pillar: 'aio', label: 'Tóm tắt ý chính ở đầu bài', weight: 2,
    run: (p, kind) => {
      if (kind !== 'article' || p.wordCount < 600) return null
      const head = p.blocks.slice(0, Math.max(8, Math.ceil(p.blocks.length * 0.25)))
      const has = head.some((b) => b.type === 'h' && /tóm tắt|ý chính|điểm chính|nội dung chính|tóm lược|key takeaways|tl;?dr/i.test(b.text))
        || head.filter((b) => b.type === 'li').length >= 3
      return has ? { points: 2, message: 'Có phần tóm tắt / ý chính gần đầu bài.' }
        : { points: 0, message: 'Bài dài nhưng không có tóm tắt ở đầu.', hint: 'Thêm 3–5 gạch đầu dòng "Ý chính" ngay sau đoạn mở — AI Overview hay ghép câu trả lời từ những ý cô đọng.' }
    },
  },
  {
    id: 'aio.self_contained', pillar: 'aio', label: 'Mỗi mục đọc độc lập được', weight: 2,
    run: (p, kind) => {
      if (kind !== 'article') return null
      const secs = sections(p, 2)
      if (secs.length < 2) return null
      const BACKREF = /^(như (đã )?(nói|đề cập|trình bày|kể)|như trên|điều này|việc này|những điều (này|trên)|nó |chúng |ngoài ra|bên cạnh đó|tiếp theo|thêm vào đó|cũng như vậy)/i
      const bad = secs.filter((s) => {
        const first = s.blocks.find((b) => b.type === 'p')
        return first && BACKREF.test(first.text.trim())
      })
      return bad.length === 0 ? { points: 2, message: 'Các mục mở đầu không phụ thuộc mục trước.' }
        : { points: bad.length === 1 ? 1 : 0, message: `${bad.length} mục mở đầu bằng câu trỏ ngược ("điều này", "như đã nói"…): ${bad.slice(0, 3).map((s) => `"${s.heading}"`).join(', ')}.`, hint: 'AI cắt bài thành từng đoạn để trích. Câu đầu mỗi mục phải nêu lại chủ ngữ, đọc riêng vẫn hiểu.' }
    },
  },
  {
    id: 'aio.descriptive_headings', pillar: 'aio', label: 'Tiêu đề mục mô tả đúng nội dung', weight: 1,
    run: (p, kind) => {
      if (kind !== 'article') return null
      const h2 = p.headings.filter((h) => h.level === 2)
      if (h2.length < 2) return null
      const GENERIC = /^(giới thiệu|tổng quan|kết luận|lời kết|mở đầu|tóm lại|phần \d+|chương \d+|nội dung|thông tin|chi tiết|khác)$/i
      const bad = h2.filter((h) => GENERIC.test(stripNumbering(h.text).replace(/[:.!]+$/, '')) || words(h.text) < 2)
      return bad.length === 0 ? { points: 2, message: 'Tiêu đề mục đều mô tả nội dung.' }
        : { points: bad.length === 1 ? 1 : 0, message: `Tiêu đề chung chung: ${bad.map((h) => `"${h.text}"`).slice(0, 4).join(', ')}.`, hint: 'Đổi "Kết luận" thành câu nói đúng ý mục (vd. "Nên chọn loại nào cho phòng karaoke?").' }
    },
  },
  {
    id: 'aio.passage_length', pillar: 'aio', label: 'Độ dài mỗi mục vừa để trích', weight: 1,
    run: (p, kind) => {
      if (kind !== 'article') return null
      const secs = sections(p, 3).map((s) => words(s.blocks.map((b) => b.text).join(' '))).filter((n) => n > 0)
      if (secs.length < 2) return null
      const ok = secs.filter((n) => n >= 40 && n <= 350).length / secs.length
      return { points: ok >= 0.7 ? 2 : ok >= 0.4 ? 1 : 0, message: `${Math.round(ok * 100)}% mục dài 40–350 từ.`, hint: ok >= 0.7 ? undefined : 'Mục quá dài nên tách thêm H3; mục chỉ một câu nên gộp hoặc viết đủ ý.' }
    },
  },

  // ═══ SXO — trải nghiệm tìm kiếm ═══
  {
    id: 'sxo.viewport', pillar: 'sxo', label: 'Hiển thị tốt trên điện thoại', weight: 2,
    run: (p) => /width\s*=\s*device-width/i.test(p.viewport ?? '') ? { points: 2, message: 'Có thẻ viewport cho di động.' }
      : { points: 0, message: 'Thiếu thẻ viewport cho di động.', hint: 'Google xếp hạng theo bản di động. Thêm <meta name="viewport" content="width=device-width, initial-scale=1">.' },
  },
  {
    id: 'sxo.intent', pillar: 'sxo', label: 'Loại trang khớp ý định tìm kiếm', weight: 2,
    run: (p, kind) => {
      const s = `${p.title ?? ''} ${decodeURIComponent(p.url).replace(/[-/]/g, ' ')}`.toLowerCase()
      const commercial = /(giá|mua|bán|đặt hàng|địa chỉ|ở đâu bán|cửa hàng|khuyến mãi|giảm giá|báo giá|shop)/.test(s)
      const informational = /(là gì|cách |hướng dẫn|tại sao|vì sao|có nên|như thế nào|kinh nghiệm|bao lâu|lưu ý)/.test(s)
      if (commercial && !informational) {
        const offer = !!findLd(p, ['product', 'offer', 'aggregateoffer'])
        const cta = p.hasTel || p.hasZalo || p.hasForm || p.ctaTexts.length > 0
        return kind === 'product' || offer || cta ? { points: 2, message: 'Trang cho từ khoá mua hàng có giá / nút mua / liên hệ.' }
          : { points: 0, message: 'Tiêu đề nhắm khách muốn mua nhưng trang không có giá, nút mua hay cách liên hệ.', hint: 'Thêm giá, nút đặt hàng / gọi / Zalo, hoặc link rõ sang trang sản phẩm.' }
      }
      if (informational) {
        return kind === 'article' || p.wordCount >= 400 ? { points: 2, message: 'Trang cho câu hỏi thông tin có nội dung giải thích đủ dài.' }
          : { points: 1, message: 'Tiêu đề là câu hỏi thông tin nhưng trang ngắn / là trang bán hàng.', hint: 'Người hỏi "… là gì / cách …" cần bài giải thích — viết bài riêng rồi link sang sản phẩm.' }
      }
      return null
    },
  },
  {
    id: 'sxo.cta', pillar: 'sxo', label: 'Có lối hành động tiếp theo (chuyển đổi)', weight: 2,
    run: (p, kind) => {
      if (kind === 'other') return null
      const has = p.hasTel || p.hasZalo || p.hasForm || p.ctaTexts.length > 0
      if (has) return { points: 2, message: `Có ${[p.hasTel && 'nút gọi', p.hasZalo && 'Zalo', p.hasForm && 'form', p.ctaTexts.length && `nút "${p.ctaTexts[0]}"`].filter(Boolean).join(', ')}.` }
      return { points: kind === 'article' ? 1 : 0, message: 'Không thấy nút gọi, Zalo, form hay nút mua.', hint: 'Mỗi trang nên có một hành động chính rõ ràng: gọi, nhắn Zalo, đặt hàng, nhận tư vấn.' }
    },
  },
  {
    id: 'sxo.paragraphs', pillar: 'sxo', label: 'Đoạn văn dễ đọc (không quá dài)', weight: 2,
    run: (p, kind) => {
      if (kind !== 'article') return null
      const long = p.blocks.filter((b) => b.type === 'p' && words(b.text) > 150).length
      return long === 0 ? { points: 2, message: 'Không đoạn nào quá 150 từ.' }
        : { points: long <= 2 ? 1 : 0, message: `${long} đoạn dài hơn 150 từ.`, hint: 'Tách đoạn dài — trên điện thoại một đoạn 150 từ là cả màn hình chữ.' }
    },
  },
  {
    id: 'sxo.toc', pillar: 'sxo', label: 'Mục lục cho bài dài', weight: 1,
    run: (p, kind) => {
      if (kind !== 'article' || p.wordCount < 1500) return null
      return p.tocLinks >= 3 ? { points: 2, message: 'Có mục lục.' }
        : { points: 0, message: `Bài ${p.wordCount} từ nhưng không có mục lục.`, hint: 'Bật mục lục (Easy TOC, Rank Math TOC…) để người đọc nhảy tới đúng phần.' }
    },
  },
  {
    id: 'sxo.media', pillar: 'sxo', label: 'Có ảnh hoặc bảng minh hoạ', weight: 1,
    run: (p, kind) => {
      if (kind !== 'article') return null
      return p.images.length || p.tables ? { points: 2, message: `${p.images.length} ảnh, ${p.tables} bảng.` }
        : { points: 0, message: 'Bài không có ảnh hay bảng nào.', hint: 'Thêm ít nhất một ảnh thật (sản phẩm, minh hoạ bước làm) hoặc bảng so sánh.' }
    },
  },
]

// ── Chấm ───────────────────────────────────────────────────────────────────

export function scorePage(p: PageModel, ctx: ScoreContext): PageScore {
  const kind = detectKind(p, ctx.isHome)
  const findings: Finding[] = []
  for (const r of RULES) {
    const res = r.run(p, kind, ctx)
    findings.push({
      id: r.id, pillar: r.pillar, label: r.label, weight: r.weight,
      points: res ? res.points : null,
      blocking: !!r.blocking && res?.points === 0,
      message: res?.message ?? 'Không áp dụng cho loại trang này.',
      ...(res?.hint ? { hint: res.hint } : {}),
    })
  }
  const scores = {} as Record<Pillar, number | null>
  for (const pillar of PILLAR_ORDER) {
    const fs = findings.filter((f) => f.pillar === pillar && f.points !== null)
    const wSum = fs.reduce((s, f) => s + f.weight, 0)
    if (!wSum) { scores[pillar] = null; continue }
    let score = Math.round((100 * fs.reduce((s, f) => s + f.weight * f.points!, 0)) / (2 * wSum))
    if (fs.some((f) => f.blocking)) score = Math.min(score, BLOCK_CAP)
    scores[pillar] = score
  }
  return { kind, scores, blocked: findings.some((f) => f.blocking), findings }
}
