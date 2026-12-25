/**
 * 25 hạng mục của "cụm SEO hiện đại" (5 trụ × 5 hạng mục), đúng như ảnh trong
 * tài liệu thiết kế. Mỗi tiêu chí chấm trang (scorer.ts) và mỗi mã lỗi audit
 * (audit.ts) thuộc ĐÚNG MỘT hạng mục — test `npm run test:seo` canh việc này,
 * và canh hạng mục phải cùng trụ với tiêu chí.
 *
 * Hạng mục chưa có cách đo (off-page, hiện diện trên AI, GA4…) vẫn được liệt kê
 * với `note` nói rõ cần gì — để màn hình cho thấy đúng phần nào CHƯA đo, thay vì
 * lặng lẽ bỏ đi rồi điểm trụ trông như đã phủ đủ.
 */
import type { Pillar } from './scorer'

export interface Category {
  key:    string
  pillar: Pillar
  name:   string          // tên gốc trong ảnh
  vi:     string          // tên tiếng Việt cho người dùng
  /** Hạng mục đo được một phần / chưa đo: câu giải thích hiện cạnh hạng mục. */
  note?:  string
  /** true = chưa có cách đo nào trong bản hiện tại. */
  unmeasured?: boolean
}

export const CATEGORIES: Category[] = [
  // SEO — Search Engine Optimization
  { key: 'seo.technical', pillar: 'seo', name: 'Technical SEO', vi: 'Kỹ thuật' },
  { key: 'seo.onpage', pillar: 'seo', name: 'On-Page SEO', vi: 'Tối ưu trên trang' },
  { key: 'seo.topical', pillar: 'seo', name: 'Topical Authority', vi: 'Độ phủ chủ đề',
    note: 'Mới đo liên kết nội bộ và trang mồ côi. Cụm chủ đề / trang trụ cột chưa có.' },
  { key: 'seo.entity', pillar: 'seo', name: 'Entity & Semantic SEO', vi: 'Thực thể & ngữ nghĩa' },
  { key: 'seo.offpage', pillar: 'seo', name: 'Off-Page SEO', vi: 'Ngoài trang (backlink)', unmeasured: true,
    note: 'Chưa đo. Cần nhập file "Liên kết" xuất từ Search Console (giai đoạn sau).' },

  // AEO — Answer Engine Optimization
  { key: 'aeo.snippets', pillar: 'aeo', name: 'Featured Snippets', vi: 'Đoạn trích nổi bật' },
  { key: 'aeo.questions', pillar: 'aeo', name: 'Question-Based Content', vi: 'Nội dung theo câu hỏi' },
  { key: 'aeo.voice', pillar: 'aeo', name: 'Voice Search', vi: 'Tìm kiếm bằng giọng nói' },
  { key: 'aeo.faq', pillar: 'aeo', name: 'FAQ Optimization', vi: 'Câu hỏi thường gặp' },
  { key: 'aeo.ai_overview', pillar: 'aeo', name: 'AI Overview Optimization', vi: 'Tối ưu cho AI Overview', unmeasured: true,
    note: 'Đo ở trụ AIO → "AI Overview", không chấm lại ở đây để khỏi tính điểm hai lần.' },

  // GEO — Generative Engine Optimization
  { key: 'geo.citations', pillar: 'geo', name: 'AI Citations', vi: 'Được AI trích dẫn' },
  { key: 'geo.llm_visibility', pillar: 'geo', name: 'LLM Visibility', vi: 'Bot AI đọc được site',
    note: 'Đo việc bot AI vào được site. Tần suất site xuất hiện trong câu trả lời AI chưa đo (giai đoạn 3).' },
  { key: 'geo.brand_mentions', pillar: 'geo', name: 'Brand Mentions', vi: 'Nhắc tên thương hiệu',
    note: 'Chỉ đo cách viết tên thương hiệu trên site. Được nhắc trên báo / diễn đàn chưa đo.' },
  { key: 'geo.entity_signals', pillar: 'geo', name: 'Entity Signals', vi: 'Tín hiệu thực thể' },
  { key: 'geo.ai_reco', pillar: 'geo', name: 'AI Recommendations', vi: 'Được AI gợi ý', unmeasured: true,
    note: 'Chưa đo. Cần hỏi thử ChatGPT / Gemini / Perplexity theo bộ câu hỏi cố định (giai đoạn 3).' },

  // AIO — AI Search Optimization
  { key: 'aio.visibility', pillar: 'aio', name: 'AI Search Visibility', vi: 'Hiện diện trên tìm kiếm AI', unmeasured: true,
    note: 'Chưa đo. Cùng bộ câu hỏi thử với "Được AI gợi ý" (giai đoạn 3).' },
  { key: 'aio.content', pillar: 'aio', name: 'AI Content Optimization', vi: 'Nội dung dễ cho AI dùng' },
  { key: 'aio.overview', pillar: 'aio', name: 'AI Overview', vi: 'AI Overview' },
  { key: 'aio.mode', pillar: 'aio', name: 'AI Mode Optimization', vi: 'Tối ưu cho AI Mode' },
  { key: 'aio.analytics', pillar: 'aio', name: 'AI Search Analytics', vi: 'Số liệu truy cập từ AI', unmeasured: true,
    note: 'Chưa đo. Cần nối GA4 để đếm lượt vào từ chatgpt.com, perplexity.ai, gemini… (giai đoạn 3).' },

  // SXO — Search Experience Optimization
  { key: 'sxo.intent', pillar: 'sxo', name: 'Search Intent', vi: 'Ý định tìm kiếm' },
  { key: 'sxo.ux', pillar: 'sxo', name: 'UX & Page Experience', vi: 'Trải nghiệm trang' },
  { key: 'sxo.cro', pillar: 'sxo', name: 'Conversion Rate Optimization', vi: 'Chuyển đổi' },
  { key: 'sxo.content_exp', pillar: 'sxo', name: 'Content Experience', vi: 'Trải nghiệm đọc' },
  { key: 'sxo.engagement', pillar: 'sxo', name: 'Engagement & Retention', vi: 'Tương tác & quay lại', unmeasured: true,
    note: 'Chưa đo. Cần nối GA4 (thời gian đọc, tỷ lệ quay lại).' },
]

/** Tiêu chí chấm trang → hạng mục. */
export const RULE_CATEGORY: Record<string, string> = {
  'seo.noindex': 'seo.technical',
  'seo.canonical': 'seo.technical',
  'seo.lang': 'seo.technical',
  'seo.url': 'seo.technical',
  'seo.title': 'seo.onpage',
  'seo.meta_desc': 'seo.onpage',
  'seo.h1': 'seo.onpage',
  'seo.heading_order': 'seo.onpage',
  'seo.img_alt': 'seo.onpage',
  'seo.internal_links': 'seo.topical',
  'seo.semantic': 'seo.entity',

  'aeo.direct_answer': 'aeo.snippets',
  'aeo.lists_tables': 'aeo.snippets',
  'aeo.question_headings': 'aeo.questions',
  'aeo.short_answers': 'aeo.voice',
  'aeo.faq_schema': 'aeo.faq',

  'geo.raw_html': 'geo.citations',
  'geo.sourced_numbers': 'geo.citations',
  'geo.dates': 'geo.citations',
  'geo.brand_terms': 'geo.brand_mentions',
  'geo.author': 'geo.entity_signals',
  'geo.schema': 'geo.entity_signals',
  'geo.org_entity': 'geo.entity_signals',

  'aio.self_contained': 'aio.content',
  'aio.descriptive_headings': 'aio.content',
  'aio.summary': 'aio.overview',
  'aio.passage_length': 'aio.mode',

  'sxo.intent': 'sxo.intent',
  'sxo.viewport': 'sxo.ux',
  'sxo.cta': 'sxo.cro',
  'sxo.paragraphs': 'sxo.content_exp',
  'sxo.toc': 'sxo.content_exp',
  'sxo.media': 'sxo.content_exp',
}

/** Mã lỗi audit cấp site / nhiều trang → hạng mục. Lỗi gom từ tiêu chí dùng RULE_CATEGORY. */
export const ISSUE_CATEGORY: Record<string, string> = {
  'site.down': 'seo.technical',
  'site.no_https_redirect': 'seo.technical',
  'robots.googlebot_blocked': 'seo.technical',
  'robots.missing': 'seo.technical',
  'sitemap.missing': 'seo.technical',
  'sitemap.errors': 'seo.technical',
  'scan.truncated': 'seo.technical',
  'scan.robots_skipped': 'seo.technical',
  'page.error': 'seo.technical',
  'page.4xx': 'seo.technical',
  'page.redirect_in_sitemap': 'seo.technical',
  'page.duplicate_title': 'seo.onpage',
  'page.duplicate_meta': 'seo.onpage',
  'page.orphan': 'seo.topical',

  'robots.ai_blocked': 'geo.llm_visibility',
  'firewall.ai_blocked': 'geo.llm_visibility',
  'geo.no_llms_txt': 'geo.llm_visibility',

  'site.ssl_invalid': 'sxo.ux',
  'site.ssl_expiring': 'sxo.ux',
  'cwv.poor': 'sxo.ux',
  'cwv.needs_improvement': 'sxo.ux',
  'cwv.not_configured': 'sxo.ux',
}

export function categoryOf(code: string): string | null {
  return RULE_CATEGORY[code] ?? ISSUE_CATEGORY[code] ?? null
}
