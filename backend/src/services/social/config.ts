/**
 * Cấu hình dùng chung cho tích hợp mạng xã hội.
 *
 * App ID / secret của Meta, Zalo, TikTok… sống trong `system_configs` và DÙNG
 * CHUNG cho mọi thương hiệu (một Meta App quản lý được Page của mọi thương hiệu).
 * Đọc qua `getSocialConfig()` (cache 60s). Ghi qua `setConfig()` (services/settings.ts)
 * — hàm đó tự xoá cache này.
 */
import pool from '../db'

export const SOCIAL_PLATFORMS = [
  'facebook', 'instagram', 'zalo', 'tiktok', 'youtube', 'threads', 'linkedin', 'x', 'facebook_personal',
] as const
export type SocialPlatform = typeof SOCIAL_PLATFORMS[number]

export function isSocialPlatform(v: unknown): v is SocialPlatform {
  return typeof v === 'string' && (SOCIAL_PLATFORMS as readonly string[]).includes(v)
}

/**
 * Yêu cầu về ảnh/video của từng nền tảng:
 *   optional       — chữ thuần cũng đăng được
 *   image          — bắt buộc ≥ 1 ảnh
 *   image_or_video — ≥ 1 ảnh, hoặc có video_url
 *   video          — bắt buộc video_url (YouTube)
 */
export type MediaRule = 'optional' | 'image' | 'image_or_video' | 'video'

/**
 * Chỗ đặt link của bài:
 *   card          — gửi link riêng cho API, nền tảng tự hiện thẻ link (bài có ảnh/video
 *                   của Threads thì không gắn được thẻ ⇒ nối vào chữ)
 *   caption       — nối link vào cuối chữ (X, mô tả YouTube — bấm được)
 *   first_comment — bài chính KHÔNG có link, link thả ở bình luận đầu tiên
 *                   (Facebook hạ phân phối bài có link ra ngoài; link chữ IG không bấm được)
 *   none          — không gắn (link trong chú thích TikTok không bấm được)
 */
export type LinkPlacement = 'card' | 'caption' | 'first_comment' | 'none'

/** Câu bình luận đầu tiên chứa link — MỘT câu cho mọi nơi thả link (Page, IG, nick cá nhân, nút sao chép) */
export function firstCommentText(link: string): string {
  return `👉 Link xem chi tiết & đặt mua mình để ở đây nhé:\n${link}`
}

/** Nền tảng nào làm được gì — giới hạn API của chính họ. Frontend đọc lại từ đây. */
export const PLATFORM_CAPS: Record<SocialPlatform, {
  label:        string
  post:         boolean
  comments:     boolean
  messages:     boolean
  /** = media !== 'optional' — giữ cho code cũ */
  requiresMedia: boolean
  media:        MediaRule
  /** Giới hạn ký tự của chú thích/nội dung (X: tính theo trọng số, xem `captionLength`) */
  maxChars:     number
  /** Đếm ký tự kiểu X: chữ có dấu tiếng Việt, emoji = 2; link = 23 */
  weighted?:    boolean
  /** Không có API đăng — CMS soạn sẵn, người đăng tay rồi dán link bài */
  manual?:      boolean
  /** Kết nối bằng nút OAuth riêng (Instagram đi theo Facebook; đăng tay thì thêm bằng form) */
  oauth:        boolean
  /** Link của bài đặt ở đâu lúc đăng — `publisher.ts` làm theo, prompt AI viết câu điều hướng theo */
  linkPlacement: LinkPlacement
  /** `publisher.ts` đăng được `video_url` lên nền tảng này (FB video, IG Reels, TikTok, YouTube, Threads) */
  video:        boolean
  note:         string
}> = {
  facebook: {
    label: 'Facebook Page', post: true, comments: true, messages: true, requiresMedia: false, media: 'optional', maxChars: 63_206, oauth: true, linkPlacement: 'first_comment', video: true,
    note: 'Đăng bài, trả lời bình luận và tin nhắn Messenger. Tin nhắn chỉ trả lời tự do trong 24 giờ kể từ tin cuối của khách.',
  },
  instagram: {
    label: 'Instagram Business', post: true, comments: true, messages: true, requiresMedia: true, media: 'image_or_video', maxChars: 2_200, oauth: false, linkPlacement: 'first_comment', video: true,
    note: 'Bài đăng BẮT BUỘC có ảnh (tối đa 10 ảnh) hoặc video (đăng thành Reels). Link trong chú thích không bấm được — link đặt ở bình luận đầu tiên. Tài khoản IG phải là Business/Creator và liên kết với Page.',
  },
  zalo: {
    label: 'Zalo OA', post: true, comments: false, messages: true, requiresMedia: true, media: 'image', maxChars: 10_000, oauth: true, linkPlacement: 'card', video: false,
    note: 'Đăng "Bài viết" của OA (bắt buộc có ảnh bìa) và nhắn tin tư vấn. Zalo không mở API bình luận.',
  },
  tiktok: {
    label: 'TikTok', post: true, comments: false, messages: false, requiresMedia: true, media: 'image_or_video', maxChars: 2_200, oauth: true, linkPlacement: 'none', video: true,
    note: 'Đăng ảnh (carousel) hoặc video. App chưa qua kiểm duyệt (audit) của TikTok thì bài chỉ đăng ở chế độ "Chỉ mình tôi". TikTok không mở API bình luận/tin nhắn.',
  },
  youtube: {
    label: 'YouTube', post: true, comments: true, messages: false, requiresMedia: true, media: 'video', maxChars: 5_000, oauth: true, linkPlacement: 'caption', video: true,
    note: 'Đăng VIDEO (bắt buộc link video .mp4) — tiêu đề bài là tiêu đề video, nội dung là mô tả. Bình luận kéo về hộp thư mỗi 15 phút. Dự án Google Cloud chưa qua kiểm duyệt (audit) thì video bị khoá ở chế độ riêng tư. Mỗi ngày đăng được khoảng 6 video (hạn mức API mặc định).',
  },
  threads: {
    label: 'Threads', post: true, comments: true, messages: false, requiresMedia: false, media: 'optional', maxChars: 500, oauth: true, linkPlacement: 'card', video: true,
    note: 'Đăng chữ, ảnh (tối đa 20) hoặc video; tối đa 500 ký tự. Trả lời/ẩn bình luận ngay trong hộp thư (kéo về mỗi 15 phút). Threads không có API tin nhắn.',
  },
  linkedin: {
    label: 'LinkedIn', post: true, comments: false, messages: false, requiresMedia: false, media: 'optional', maxChars: 3_000, oauth: true, linkPlacement: 'card', video: false,
    note: 'Đăng lên trang cá nhân. Trang công ty (Company Page) chỉ hiện khi app được LinkedIn duyệt Community Management API. Token sống 60 ngày — hết hạn phải bấm "Kết nối lại".',
  },
  x: {
    label: 'X (Twitter)', post: true, comments: false, messages: false, requiresMedia: false, media: 'optional', maxChars: 280, weighted: true, oauth: true, linkPlacement: 'caption', video: false,
    note: 'Tối đa 280 ký tự TÍNH CẢ câu khuyến cáo; chữ có dấu tiếng Việt và emoji tính 2, link tính 23 — nên viết bản riêng ngắn cho X. Tối đa 4 ảnh. API X tính phí theo gói của bạn.',
  },
  facebook_personal: {
    label: 'Facebook cá nhân / Group', post: true, comments: false, messages: false, requiresMedia: false, media: 'optional', maxChars: 63_206, manual: true, oauth: false, linkPlacement: 'first_comment', video: false,
    note: 'ĐĂNG TAY: Meta không cho ứng dụng đăng lên trang cá nhân/Group. Đến giờ đăng, CMS soạn sẵn nội dung (đã kèm khuyến cáo) + ảnh; bạn bấm "Sao chép", đăng trên Facebook rồi dán link bài vào để đánh dấu đã đăng.',
  },
}

// ── Đếm ký tự ────────────────────────────────────────────────────────────────

/** Dải ký tự X tính trọng số 1 (twitter-text v3); ngoài dải = 2 — gồm cả chữ có dấu tiếng Việt U+1EA0–1EF9 */
const X_LIGHT_RANGES: Array<[number, number]> = [[0, 4351], [8192, 8205], [8208, 8223], [8242, 8247]]
// tsconfig của backend chưa có lib ES2022 ⇒ tự khai kiểu tối thiểu (Node ≥ 16 có sẵn Intl.Segmenter)
type GraphemeSegmenter = { segment(s: string): Iterable<{ segment: string }> }
const SegmenterCtor = (Intl as unknown as { Segmenter?: new (l: string, o: { granularity: 'grapheme' }) => GraphemeSegmenter }).Segmenter
const segmenter: GraphemeSegmenter | null = SegmenterCtor ? new SegmenterCtor('vi', { granularity: 'grapheme' }) : null

export function xWeightedLength(text: string): number {
  let total = 0
  const s = text.normalize('NFC').replace(/https?:\/\/\S+/gi, () => { total += 23; return '' })
  const graphemes = segmenter ? Array.from(segmenter.segment(s), (x) => x.segment) : Array.from(s)
  for (const g of graphemes) {
    if (/\p{Extended_Pictographic}/u.test(g)) { total += 2; continue }
    for (const ch of g) {
      const cp = ch.codePointAt(0) ?? 0
      total += X_LIGHT_RANGES.some(([a, b]) => cp >= a && cp <= b) ? 1 : 2
    }
  }
  return total
}

/** Độ dài theo đúng cách nền tảng đếm — so với `PLATFORM_CAPS[p].maxChars` */
export function captionLength(platform: SocialPlatform, text: string): number {
  return PLATFORM_CAPS[platform].weighted ? xWeightedLength(text) : text.length
}

/** Lỗi về ảnh/video của một nền tảng, null = ổn */
export function mediaProblem(platform: SocialPlatform, imageCount: number, hasVideo: boolean): string | null {
  switch (PLATFORM_CAPS[platform].media) {
    case 'image':          return imageCount > 0 ? null : 'bắt buộc có ảnh'
    case 'image_or_video': return imageCount > 0 || hasVideo ? null : 'bắt buộc có ảnh hoặc video'
    case 'video':          return hasVideo ? null : 'bắt buộc có link video (.mp4)'
    default:               return null
  }
}

export const SOCIAL_CONFIG_KEYS = [
  'META_APP_ID', 'META_APP_SECRET', 'META_WEBHOOK_VERIFY_TOKEN',
  'ZALO_APP_ID', 'ZALO_APP_SECRET', 'ZALO_OA_SECRET_KEY',
  'TIKTOK_CLIENT_KEY', 'TIKTOK_CLIENT_SECRET',
  'YOUTUBE_CLIENT_ID', 'YOUTUBE_CLIENT_SECRET', 'YOUTUBE_PRIVACY_STATUS',
  'THREADS_APP_ID', 'THREADS_APP_SECRET',
  'LINKEDIN_CLIENT_ID', 'LINKEDIN_CLIENT_SECRET', 'LINKEDIN_SCOPES',
  'X_CLIENT_ID', 'X_CLIENT_SECRET',
  'SOCIAL_DISCLAIMER_ENABLED',
  'SOCIAL_POST_GAP_MIN', 'SOCIAL_POST_GAP_MAX',
  'SOCIAL_MAX_POSTS_PER_ACCOUNT_DAY', 'SOCIAL_ACCOUNT_MIN_GAP_MINS',
  'SOCIAL_ACTIVE_HOURS_START', 'SOCIAL_ACTIVE_HOURS_END',
] as const
export type SocialConfigKey = typeof SOCIAL_CONFIG_KEYS[number]

/** Bí mật — che khi trả ra API. `routes/admin/config.ts` cũng che các key này. */
export const SOCIAL_SECRET_KEYS = new Set<string>([
  'META_APP_SECRET', 'META_WEBHOOK_VERIFY_TOKEN', 'ZALO_APP_SECRET', 'ZALO_OA_SECRET_KEY', 'TIKTOK_CLIENT_SECRET',
  'YOUTUBE_CLIENT_SECRET', 'THREADS_APP_SECRET', 'LINKEDIN_CLIENT_SECRET', 'X_CLIENT_SECRET',
])

export function isSocialConfigKey(key: string): key is SocialConfigKey {
  return (SOCIAL_CONFIG_KEYS as readonly string[]).includes(key)
}

const CONFIG_TTL_MS = 60_000
let cache: { at: number; map: Record<string, string> } | null = null

export function invalidateSocialConfigCache(): void {
  cache = null
}

export async function getSocialConfig(): Promise<Record<SocialConfigKey, string>> {
  if (cache && Date.now() - cache.at < CONFIG_TTL_MS) return cache.map as Record<SocialConfigKey, string>
  const map: Record<string, string> = {}
  for (const k of SOCIAL_CONFIG_KEYS) map[k] = ''
  try {
    const { rows } = await pool.query<{ key: string; value: string | null }>(
      'SELECT key, value FROM system_configs WHERE key = ANY($1::text[])',
      [SOCIAL_CONFIG_KEYS as unknown as string[]],
    )
    for (const r of rows) map[r.key] = (r.value ?? '').trim()
    cache = { at: Date.now(), map }
  } catch (err: any) {
    console.error('[Social] Không đọc được cấu hình:', err.message)
  }
  return map as Record<SocialConfigKey, string>
}

/**
 * URL công khai của API — nơi Meta/Zalo/TikTok gọi về (OAuth callback, webhook)
 * và nơi họ TẢI ẢNH khi đăng bài (Instagram, TikTok, Zalo chỉ nhận URL ảnh).
 *
 * Dùng `BACKEND_URL` — chính biến đã dựng URL công khai trong `media.url`.
 * ⚠️ Trên máy dev đây là `localhost`: OAuth vẫn chạy (trình duyệt của admin tự
 * chuyển hướng), nhưng webhook và việc nền tảng tải ảnh thì KHÔNG — họ không
 * với tới máy dev. Dùng nút "Đồng bộ" ở hộp thư thay cho webhook khi thử ở dev.
 */
export function publicApiBase(): string {
  return (process.env.BACKEND_URL || `http://localhost:${process.env.PORT || 5100}`).replace(/\/$/, '')
}

export function isPublicBase(): boolean {
  return !/\/\/(localhost|127\.|10\.|192\.168\.|0\.0\.0\.0)/.test(publicApiBase())
}

export type OAuthRedirectPlatform = 'facebook' | 'zalo' | 'tiktok' | 'youtube' | 'threads' | 'linkedin' | 'x'

export function oauthRedirectUri(platform: OAuthRedirectPlatform): string {
  return `${publicApiBase()}/api/social/oauth/${platform}/callback`
}

export function webhookUrl(platform: 'meta' | 'zalo'): string {
  return `${publicApiBase()}/api/social/webhook/${platform}`
}

export const isOn = (v?: string) => !!v && !['0', 'false', 'off', 'no', ''].includes(v.trim().toLowerCase())
