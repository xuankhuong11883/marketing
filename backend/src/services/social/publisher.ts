/**
 * Đăng một bài lên mọi tài khoản đã chọn — dùng chung cho nút "Đăng ngay" và
 * cron hẹn giờ (`jobs/socialPublisher.ts`). Cả hai chỉ XẾP HÀNG (`enqueuePost`);
 * hàng đợi đăng lần lượt từng trang, xen kẽ nền tảng, cách nhau 2–5 phút.
 *
 * Mỗi tài khoản (`social_post_targets`) thành/bại RIÊNG: Facebook lên được mà
 * Instagram hỏng thì bài ở trạng thái `partial`, bấm "Đăng lại" chỉ chạy lại
 * các đích còn hỏng — không bao giờ đăng trùng lên đích đã thành công.
 *
 * ⚠️ Khuyến cáo nối bằng CODE ở đây, theo câu của TỪNG thương hiệu
 * (`effectiveDisclaimer`): bài của shop bán TPCN cũng là "quảng cáo" theo NĐ 15/2018.
 */
import pool from '../db'
import { appendDisclaimer } from '../compliance'
import { brandHost, effectiveDisclaimer, getBrand, requireBrand, type Brand } from '../brands'
import { getSocialConfig, isPublicBase, publicApiBase, type SocialPlatform } from './config'
import { getAccountWithToken, isManualAccount, noteAccountError, type SocialAccountRow } from './accounts'
import { composeSocialPost } from './writer'
import { prepareImages } from './media'
import { publishFacebook, publishInstagram } from './meta'
import { publishZaloArticle } from './zalo'
import { publishTikTok } from './tiktok'
import { publishYoutube } from './youtube'
import { publishThreads } from './threads'
import { publishLinkedin } from './linkedin'
import { publishX } from './x'
import { errorText, isTokenExpiredError } from './http'
import { TOKEN_REFRESHERS } from './tokenRefresh'
import { PLATFORM_CAPS } from './config'
import { withAffiliateDisclosure } from './disclosure'
import { sendTelegramHtml, escapeTelegramHtml, adminBaseUrl } from '../telegram'

interface PostRow {
  id:         number
  brand_id:   number
  title:      string
  content:    string
  media_urls: string[]
  video_url:  string | null
  link_url:   string | null
  status:     string
}

interface TargetRow {
  id:         number
  account_id: number
  caption:    string | null
  /** Link riêng của tài khoản (tiếp thị liên kết) — NULL = dùng link chung của bài */
  link_url:   string | null
  status:     string
}

/** Link + nội dung thật sự đăng lên một tài khoản */
interface TargetContent {
  caption: string
  link:    string | null
}

/** Đích "đăng tay" (Facebook cá nhân/Group): không gọi API, chờ người đăng */
interface ManualResult { manual: true }
type PublishResult = { externalPostId: string; permalink: string | null; note?: string } | ManualResult

/** Đọc các đích của bài — `link_url` qua to_jsonb để DB chưa apply 048 không vỡ */
const TARGETS_SQL = `
  SELECT id, account_id, caption, status, to_jsonb(t)->>'link_url' AS link_url
    FROM social_post_targets t WHERE post_id = $1 ORDER BY id`

/** Nối khuyến cáo của thương hiệu vào văn bản thuần (bài mạng xã hội không có Markdown/HTML) */
export function withSocialDisclaimer(text: string, brand: Brand): string {
  return appendDisclaimer(text, effectiveDisclaimer(brand))
}

function requirePublicBase(platform: SocialPlatform): void {
  if (!isPublicBase()) {
    throw new Error(
      `${PLATFORM_CAPS[platform].label} tự tải ảnh/video từ URL, ` +
      `nhưng BACKEND_URL đang là ${publicApiBase()} — máy chủ của họ không với tới được. ` +
      `Chỉ đăng được từ máy chủ có domain công khai.`,
    )
  }
}

/** Nối link vào cuối chữ (nền tảng không có thẻ link) — bỏ qua nếu chữ đã có link đó */
const withLinkText = (text: string, link: string | null) =>
  link && !text.includes(link) ? `${text}\n\n${link}` : text

/** Dòng đầu của nội dung — làm tiêu đề khi bài không đặt tiêu đề */
const firstLine = (s: string) => s.split('\n').map((x) => x.trim()).find(Boolean) ?? ''

/**
 * Tự động làm mới hoặc xoay sang Token mới của tài khoản khi phát hiện hết hạn giữa chừng
 * để tiếp tục đăng bài ngay lập tức mà không phải làm lại từ đầu.
 */
async function tryRefreshAccountTokenOnExpiry(account: SocialAccountRow): Promise<SocialAccountRow | null> {
  try {
    // 1. Gọi cơ chế refresh_token của nền tảng tương ứng
    await TOKEN_REFRESHERS[account.platform]?.(account)
    // 2. Đọc lại từ DB (có thể vừa được refresh ở bước 1 hoặc người dùng vừa dán Token/Cookie mới)
    return await getAccountWithToken(account.id)
  } catch {
    return null
  }
}

async function publishPlatformOnce(account: SocialAccountRow, post: PostRow, c: TargetContent): Promise<PublishResult> {
  const { caption, link } = c
  switch (account.platform) {
    case 'facebook': {
      const imgs = post.video_url ? [] : await prepareImages(post.media_urls.slice(0, 30))
      return publishFacebook(account, { message: caption, link, images: imgs.map((i) => i.buffer), videoUrl: post.video_url })
    }
    case 'instagram': {
      requirePublicBase('instagram')
      const imgs = post.video_url ? [] : await prepareImages(post.media_urls.slice(0, 10), true)
      // linkPlacement 'first_comment': link chữ trong chú thích IG không bấm được ⇒ chỉ thả ở bình luận đầu tiên
      return publishInstagram(account, {
        caption: caption.slice(0, 2200),
        imageUrls: imgs.map((i) => i.publicUrl),
        videoUrl: post.video_url,
        link,
      })
    }
    case 'zalo': {
      requirePublicBase('zalo')
      const imgs = await prepareImages(post.media_urls.slice(0, 10))
      return publishZaloArticle(account, { title: post.title, content: caption, imageUrls: imgs.map((i) => i.publicUrl), link })
    }
    case 'tiktok': {
      requirePublicBase('tiktok')
      const imgs = post.video_url ? [] : await prepareImages(post.media_urls.slice(0, 35))
      // Link trong chú thích TikTok không bấm được ⇒ không gắn (link affiliate để ở bio/giỏ hàng TikTok Shop)
      return publishTikTok(account, {
        caption, title: post.title || firstLine(caption),
        imageUrls: imgs.map((i) => i.publicUrl), videoUrl: post.video_url,
      })
    }
    case 'youtube':
      // Link trong mô tả YouTube BẤM ĐƯỢC — chỗ đặt link affiliate tốt nhất của nền tảng này
      return publishYoutube(account, {
        title: post.title || firstLine(caption),
        description: withLinkText(caption, link),
        videoUrl: post.video_url,
      })
    case 'threads': {
      const imgs = post.video_url ? [] : await prepareImages(post.media_urls.slice(0, 20))
      if (post.video_url || imgs.length) requirePublicBase('threads')
      // Bài có ảnh/video không gắn được thẻ link ⇒ đưa link vào chữ
      const text = post.video_url || imgs.length ? withLinkText(caption, link) : caption
      return publishThreads(account, { text: text.slice(0, 500), imageUrls: imgs.map((i) => i.publicUrl), videoUrl: post.video_url, link })
    }
    case 'linkedin': {
      const imgs = await prepareImages(post.media_urls.slice(0, 20))
      return publishLinkedin(account, { text: caption, title: post.title, images: imgs.map((i) => i.buffer), link })
    }
    case 'x': {
      const imgs = await prepareImages(post.media_urls.slice(0, 4))
      return publishX(account, { text: withLinkText(caption, link), images: imgs.map((i) => i.buffer) })
    }
    case 'facebook_personal':
      return { manual: true }
  }
}

async function publishToAccount(account: SocialAccountRow, post: PostRow, c: TargetContent): Promise<PublishResult> {
  // Tài khoản cá nhân / Group: không có API ⇒ chờ người đăng tay (không tự đăng nhập nick)
  if (isManualAccount(account)) return { manual: true }

  try {
    return await publishPlatformOnce(account, post, c)
  } catch (err) {
    // Nếu Token hết hạn giữa chừng ⇒ tự động làm mới Token và thử đăng lại ngay mà không phải làm lại từ đầu
    if (isTokenExpiredError(err)) {
      const refreshed = await tryRefreshAccountTokenOnExpiry(account)
      if (refreshed && refreshed.access_token !== account.access_token) {
        return await publishPlatformOnce(refreshed, post, c)
      }
    }
    throw err
  }
}

/** Nội dung cuối cùng của một đích — đúng thứ sẽ đăng (dùng cả cho "Sao chép" khi đăng tay) */
export async function buildTargetContent(post: Pick<PostRow, 'content' | 'link_url' | 'brand_id'>, t: Pick<TargetRow, 'caption' | 'link_url'>): Promise<TargetContent> {
  const brand = await requireBrand(post.brand_id)
  const link = t.link_url?.trim() || post.link_url || null
  // Link ra NGOÀI website của thương hiệu ⇒ tự gắn nhãn minh bạch tiếp thị liên kết
  const withLabel = await withAffiliateDisclosure((t.caption?.trim() || post.content).trim(), link, brandHost(brand))
  return {
    caption: withSocialDisclaimer(withLabel, brand),
    link,
  }
}

// ════════════════════════════════════════════════════════════════════════════
//  Hàng đợi đăng bài — lần lượt từng tài khoản, xen kẽ nền tảng, cách 2–5 phút
// ════════════════════════════════════════════════════════════════════════════
//
// Bấm "Đăng" (hay bài hẹn giờ tới giờ) chỉ XẾP LỊCH: mỗi đích nhận `run_at`.
// Cron (`runQueueStep`, mỗi 30 giây) đăng MỘT đích mỗi lượt. Lý do:
//   · Đăng dồn chục trang trong một phút là dấu hiệu tự động hoá — nền tảng hay
//     siết (checkpoint, hạ phân phối). Khoảng cách áp cho TOÀN HỆ THỐNG, không
//     riêng một bài: hai bài bấm đăng cùng lúc vẫn lên cách nhau.
//   · 10 tài khoản × 2–5 phút ≈ nửa giờ — quá dài cho một vòng lặp trong tiến
//     trình (restart là mất). Hàng đợi nằm trong DB nên restart thì chạy tiếp.

/** Khoá advisory riêng của hàng đợi — PM2 nhiều tiến trình chỉ một cái được đăng */
const QUEUE_LOCK = 735_118_001
/** Một đích "đang đăng" quá lâu (YouTube tải video tối đa 15 phút) ⇒ coi như kẹt */
const STUCK_MINUTES = 20

/** Thứ tự nền tảng khi xen kẽ — khớp PLATFORM_ORDER ở frontend/src/lib/social.ts */
const ROTATION: SocialPlatform[] = ['facebook', 'instagram', 'tiktok', 'youtube', 'zalo', 'threads', 'x', 'linkedin', 'facebook_personal']

export interface SafetyLimits {
  minMs:                 number
  maxMs:                 number
  maxPostsPerAccountDay: number
  accountMinGapMs:       number
  /** Phút từ 00:00 giờ VN (vd 07:00 = 420) */
  activeStartMins:       number
  /** Phút từ 00:00 giờ VN (vd 22:30 = 1350) */
  activeEndMins:         number
}

/** Đọc "HH:MM" → tổng số phút trong ngày (0..1439) */
export function parseHhMm(val: string | undefined, fallbackMins: number): number {
  const m = /^(\d{1,2}):(\d{2})$/.exec((val ?? '').trim())
  if (!m) return fallbackMins
  const hh = Number(m[1])
  const mm = Number(m[2])
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return fallbackMins
  return hh * 60 + mm
}

export async function getPostGap(): Promise<{ minMs: number; maxMs: number }> {
  const cfg = await getSocialConfig()
  const min = Math.min(60, Math.max(1, Number(cfg.SOCIAL_POST_GAP_MIN) || 2))
  const max = Math.min(120, Math.max(min, Number(cfg.SOCIAL_POST_GAP_MAX) || 5))
  return { minMs: min * 60_000, maxMs: max * 60_000 }
}

export async function getSafetyLimits(): Promise<SafetyLimits> {
  const cfg = await getSocialConfig()
  const min = Math.min(60, Math.max(1, Number(cfg.SOCIAL_POST_GAP_MIN) || 2))
  const max = Math.min(120, Math.max(min, Number(cfg.SOCIAL_POST_GAP_MAX) || 5))
  const maxPerDay = Math.min(50, Math.max(1, Number(cfg.SOCIAL_MAX_POSTS_PER_ACCOUNT_DAY) || 3))
  const accGapMins = Math.min(1440, Math.max(0, Number(cfg.SOCIAL_ACCOUNT_MIN_GAP_MINS || '180')))
  const activeStartMins = parseHhMm(cfg.SOCIAL_ACTIVE_HOURS_START, 7 * 60)
  const activeEndMins = parseHhMm(cfg.SOCIAL_ACTIVE_HOURS_END, 22 * 60 + 30)
  return {
    minMs: min * 60_000,
    maxMs: max * 60_000,
    maxPostsPerAccountDay: maxPerDay,
    accountMinGapMs: accGapMins * 60_000,
    activeStartMins,
    activeEndMins: activeEndMins > activeStartMins ? activeEndMins : 22 * 60 + 30,
  }
}

const randomGap = (g: { minMs: number; maxMs: number }) => g.minMs + Math.random() * (g.maxMs - g.minMs)

const VN_OFFSET_MS = 7 * 3600_000
const DAY_MS = 86_400_000

/** Khóa ngày YYYY-MM-DD theo múi giờ Việt Nam (UTC+7) */
export function vnDayKey(ms: number): string {
  return new Date(ms + VN_OFFSET_MS).toISOString().slice(0, 10)
}

/**
 * Nếu thời điểm `ms` rơi ra ngoài khung giờ người thật hoạt động (vd 22:30–07:00
 * giờ VN), tự động dời sang đầu khung giờ hoạt động tiếp theo + `jitterMs`.
 */
export function clampToActiveHoursVn(ms: number, startMins: number, endMins: number, jitterMs = 0): number {
  if (startMins >= endMins) return ms
  const vnMs = ms + VN_OFFSET_MS
  const dayStartVnMs = Math.floor(vnMs / DAY_MS) * DAY_MS
  const minsOfDay = (vnMs - dayStartVnMs) / 60_000
  if (minsOfDay < startMins) {
    return dayStartVnMs + startMins * 60_000 - VN_OFFSET_MS + jitterMs
  }
  if (minsOfDay > endMins) {
    return dayStartVnMs + DAY_MS + startMins * 60_000 - VN_OFFSET_MS + jitterMs
  }
  return ms
}

export interface AccountScheduleHistory {
  lastAtMs:     number | null
  countByVnDay: Map<string, number>
}

/**
 * Thuật toán xếp lịch chống Checkpoint cho danh sách đích đã xen kẽ nền tảng:
 *   1. Cách nhau tối thiểu `minMs`–`maxMs` trên toàn hệ thống
 *   2. Giữa 2 bài của CÙNG 1 tài khoản phải cách tối thiểu `accountMinGapMs`
 *   3. Mỗi tài khoản không vượt quá `maxPostsPerAccountDay` bài trong 1 ngày (giờ VN);
 *      vượt ngưỡng tự dời sang sáng hôm sau
 *   4. Chỉ xếp trong khung giờ người thật (`activeStartMins`..`activeEndMins` giờ VN)
 */
export function computeSafeSchedule<T extends { id: number; account_id: number }>(
  items: T[],
  baseStartMs: number,
  history: Map<number, AccountScheduleHistory>,
  limits: SafetyLimits,
  rng: () => number = Math.random,
): Array<{ id: number; account_id: number; runAtMs: number }> {
  const randBetween = (lo: number, hi: number) => lo + rng() * Math.max(0, hi - lo)
  let prevGlobalMs = baseStartMs
  const out: Array<{ id: number; account_id: number; runAtMs: number }> = []

  for (let i = 0; i < items.length; i++) {
    const it = items[i]
    const h = history.get(it.account_id) ?? { lastAtMs: null, countByVnDay: new Map<string, number>() }
    history.set(it.account_id, h)

    let candidateMs = i === 0 ? prevGlobalMs : prevGlobalMs + randBetween(limits.minMs, limits.maxMs)
    if (h.lastAtMs !== null && limits.accountMinGapMs > 0) {
      const minNextAccMs = h.lastAtMs + limits.accountMinGapMs + randBetween(30_000, 5 * 60_000)
      if (candidateMs < minNextAccMs) candidateMs = minNextAccMs
    }

    // Đảm bảo nằm trong khung giờ người thật VÀ chưa vượt trần số bài/ngày của tài khoản đó
    for (let guard = 0; guard < 30; guard++) {
      candidateMs = clampToActiveHoursVn(
        candidateMs,
        limits.activeStartMins,
        limits.activeEndMins,
        Math.round(randBetween(2 * 60_000, 15 * 60_000)),
      )
      const day = vnDayKey(candidateMs)
      const usedToday = h.countByVnDay.get(day) ?? 0
      if (usedToday < limits.maxPostsPerAccountDay) {
        h.countByVnDay.set(day, usedToday + 1)
        break
      }
      // Đã đủ số bài tối đa trong ngày `day` ⇒ nhảy sang đầu khung giờ sáng hôm sau
      const vnMs = candidateMs + VN_OFFSET_MS
      const nextDayStartVnMs = (Math.floor(vnMs / DAY_MS) + 1) * DAY_MS
      candidateMs = nextDayStartVnMs + limits.activeStartMins * 60_000 - VN_OFFSET_MS + Math.round(randBetween(3 * 60_000, 20 * 60_000))
    }

    h.lastAtMs = candidateMs
    prevGlobalMs = Math.max(prevGlobalMs, candidateMs)
    out.push({ id: it.id, account_id: it.account_id, runAtMs: Math.round(candidateMs) })
  }
  return out
}

/**
 * Xen kẽ theo nền tảng: tài khoản thứ 1 của mọi nền tảng, rồi tài khoản thứ 2
 * của mọi nền tảng… — hai trang cùng nền tảng không bao giờ lên sát nhau nếu
 * còn nền tảng khác để chen vào.
 */
export function interleaveByPlatform<T extends { platform: string }>(items: T[]): T[] {
  const groups = new Map<string, T[]>()
  const rank = (p: string) => { const i = ROTATION.indexOf(p as SocialPlatform); return i < 0 ? ROTATION.length : i }
  for (const it of [...items].sort((a, b) => rank(a.platform) - rank(b.platform))) {
    if (!groups.has(it.platform)) groups.set(it.platform, [])
    groups.get(it.platform)!.push(it)
  }
  const out: T[] = []
  const lists = [...groups.values()]
  for (let i = 0; out.length < items.length; i++) {
    for (const l of lists) if (l[i]) out.push(l[i])
  }
  return out
}

/**
 * Xếp các đích chưa đăng (`pending`/`failed`) của bài vào hàng đợi. Gọi khi bài
 * ĐÃ được "nhận" sang `publishing` (`claimPostForPublishing` / `claimDuePosts`).
 * Đích `manual` (đang chờ đăng tay) và `published` giữ nguyên.
 */
export async function enqueuePost(postId: number): Promise<{ queued: number; startAt: string | null; finishAt: string | null }> {
  const { rows } = await pool.query<{
    id: number
    account_id: number
    platform: SocialPlatform
    caption: string | null
    link_url: string | null
    name: string
    access_token: string
    meta: Record<string, unknown>
  }>(
    `SELECT t.id, t.account_id, a.platform, t.caption, t.link_url, a.name, a.access_token, a.meta
       FROM social_post_targets t JOIN social_accounts a ON a.id = t.account_id
      WHERE t.post_id = $1 AND t.status IN ('pending', 'failed') ORDER BY t.id`,
    [postId],
  )
  if (rows.length === 0) {
    await finalizePost(postId)
    return { queued: 0, startAt: null, finishAt: null }
  }

  // Nếu có tài khoản chưa có bài viết riêng (caption trống) mà bài đăng đã có nội dung gợi ý hoặc nguồn,
  // tự động gọi AI viết riêng cho từng tài khoản đó trước khi xếp hàng đăng lần lượt
  const missingTargets = rows.filter((r) => !r.caption?.trim())
  if (missingTargets.length > 0) {
    const { rows: [postInfo] } = await pool.query<{
      brand_id: number
      title: string
      content: string
      link_url: string | null
      source_type: 'product' | 'article' | null
      source_id: number | null
    }>(
      `SELECT brand_id, title, content, link_url, source_type, source_id FROM social_posts WHERE id = $1`,
      [postId],
    )
    if (postInfo && (postInfo.content?.trim() || postInfo.source_id)) {
      try {
        const aiResult = await composeSocialPost({
          brandId: postInfo.brand_id,
          targets: missingTargets.map((t) => ({
            key: `a${t.account_id}`,
            name: t.name,
            platform: t.platform,
            link: t.link_url || postInfo.link_url || null,
            isManual: isManualAccount({ platform: t.platform, access_token: t.access_token, meta: t.meta }),
            persona: typeof t.meta?.persona === 'string' ? t.meta.persona : null,
          })),
          brief: postInfo.title || '',
          baseContent: postInfo.content?.trim() || null,
          sourceType: postInfo.source_type ?? null,
          sourceId: postInfo.source_id ?? null,
          linkUrl: postInfo.link_url ?? null,
        })
        const filled = missingTargets.flatMap((t) => {
          const generated = aiResult.captions[`a${t.account_id}`]?.trim()
          return generated ? [{ id: t.id, caption: generated }] : []
        })
        if (filled.length > 0) {
          await pool.query(
            `UPDATE social_post_targets t SET caption = x.c FROM UNNEST($1::int[], $2::text[]) AS x(id, c) WHERE t.id = x.id`,
            [filled.map((f) => f.id), filled.map((f) => f.caption)],
          )
        }
        await pool.query(`UPDATE social_posts SET ai_generated = TRUE, title = COALESCE(NULLIF(title, ''), $1) WHERE id = $2`, [
          aiResult.title || postInfo.title,
          postId,
        ])
      } catch (err) {
        console.warn(`[SocialQueue] Không tự sinh được bài riêng cho post #${postId}, dùng nội dung gốc:`, errorText(err))
      }
    }
  }

  const limits = await getSafetyLimits()
  // Bắt đầu sau đích cuối đang chờ trong hàng đợi CHUNG, và cách lần đăng gần nhất
  const { rows: [b] } = await pool.query<{ last_queued: Date | null; last_done: Date | null; now: Date }>(
    `SELECT (SELECT MAX(run_at) FROM social_post_targets WHERE status IN ('pending', 'publishing') AND run_at IS NOT NULL) AS last_queued,
            (SELECT MAX(finished_at) FROM social_post_targets) AS last_done,
            NOW() AS now`,
  )
  let baseAt = new Date(b.now).getTime()
  if (b.last_queued) baseAt = Math.max(baseAt, new Date(b.last_queued).getTime() + randomGap(limits))
  if (b.last_done) baseAt = Math.max(baseAt, new Date(b.last_done).getTime() + randomGap(limits))

  // Tải lịch sử đăng / xếp lịch gần đây của các tài khoản này để giữ khoảng nghỉ & giới hạn bài/ngày
  const accountIds = [...new Set(rows.map((r) => r.account_id))]
  const history = new Map<number, AccountScheduleHistory>()
  const { rows: histRows } = await pool.query<{ account_id: number; ts: Date }>(
    `SELECT account_id, COALESCE(published_at, finished_at, run_at) AS ts
       FROM social_post_targets
      WHERE account_id = ANY($1::int[])
        AND id <> ALL($2::int[])
        AND (status IN ('published', 'manual', 'publishing') OR (status = 'pending' AND run_at IS NOT NULL))
        AND COALESCE(published_at, finished_at, run_at) >= NOW() - INTERVAL '2 days'`,
    [accountIds, rows.map((r) => r.id)],
  )
  for (const r of histRows) {
    if (!r.ts) continue
    const ms = new Date(r.ts).getTime()
    const h = history.get(r.account_id) ?? { lastAtMs: null, countByVnDay: new Map<string, number>() }
    if (h.lastAtMs === null || ms > h.lastAtMs) h.lastAtMs = ms
    const day = vnDayKey(ms)
    h.countByVnDay.set(day, (h.countByVnDay.get(day) ?? 0) + 1)
    history.set(r.account_id, h)
  }

  const ordered = interleaveByPlatform(rows)
  const scheduled = computeSafeSchedule(ordered, baseAt, history, limits)
  const ids = scheduled.map((s) => s.id)
  const times = scheduled.map((s) => new Date(s.runAtMs).toISOString())
  await pool.query(
    `UPDATE social_post_targets t SET status = 'pending', error = NULL, run_at = x.r
       FROM UNNEST($1::int[], $2::timestamptz[]) AS x(id, r) WHERE t.id = x.id`,
    [ids, times],
  )
  const sortedTimes = [...times].sort()
  return { queued: ids.length, startAt: sortedTimes[0], finishAt: sortedTimes[sortedTimes.length - 1] }
}

/**
 * Một lượt cron: nếu đã đủ khoảng cách kể từ lần đăng trước và không có đích
 * nào đang đăng dở ⇒ lấy ĐÚNG MỘT đích tới giờ và đăng. Trả true nếu đã đăng.
 */
export async function runQueueStep(): Promise<boolean> {
  const gap = await getPostGap()
  const client = await pool.connect()
  let picked: { id: number; post_id: number } | undefined
  try {
    await client.query('BEGIN')
    const { rows: [lock] } = await client.query<{ ok: boolean }>('SELECT pg_try_advisory_xact_lock($1) AS ok', [QUEUE_LOCK])
    if (!lock.ok) { await client.query('ROLLBACK'); return false }
    // Khoảng cách tối thiểu tính từ lúc đăng XONG bài trước, đo bằng đồng hồ DB
    const { rows: [busy] } = await client.query<{ blocked: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM social_post_targets WHERE status = 'publishing')
              OR COALESCE((SELECT MAX(finished_at) FROM social_post_targets) > NOW() - make_interval(secs => $1), FALSE) AS blocked`,
      [gap.minMs / 1000],
    )
    if (busy.blocked) { await client.query('ROLLBACK'); return false }
    const { rows } = await client.query<{ id: number; post_id: number }>(
      `UPDATE social_post_targets SET status = 'publishing', attempts = attempts + 1, attempted_at = NOW(), error = NULL
        WHERE id = (
          SELECT t.id FROM social_post_targets t JOIN social_posts p ON p.id = t.post_id
           WHERE t.status = 'pending' AND t.run_at IS NOT NULL AND t.run_at <= NOW() AND p.status = 'publishing'
           ORDER BY t.run_at, t.id LIMIT 1
           FOR UPDATE OF t SKIP LOCKED
        )
        RETURNING id, post_id`,
    )
    await client.query('COMMIT')
    picked = rows[0]
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {})
    throw err
  } finally {
    client.release()
  }
  if (!picked) return false

  await publishTarget(picked.id)
  await finalizePost(picked.post_id)
  await pushBackQueue(gap)
  return true
}

/** Đăng một đích (đã ở `publishing`). Không bao giờ ném — lỗi ghi vào đích. */
async function publishTarget(targetId: number): Promise<void> {
  const { rows: [t] } = await pool.query<TargetRow & { post_id: number }>(
    `SELECT id, post_id, account_id, caption, status, to_jsonb(t)->>'link_url' AS link_url FROM social_post_targets t WHERE id = $1`,
    [targetId],
  )
  if (!t) return
  try {
    const { rows: [post] } = await pool.query<PostRow>('SELECT * FROM social_posts WHERE id = $1', [t.post_id])
    if (!post) throw new Error('Không tìm thấy bài đăng.')
    const account = await getAccountWithToken(t.account_id)
    if (!account) throw new Error('Tài khoản đã bị xoá khỏi CMS.')
    if (!account.is_active) throw new Error('Tài khoản đang bị tắt trong CMS.')
    const r = await publishToAccount(account, post, await buildTargetContent(post, t))
    if ('manual' in r) {
      await pool.query(`UPDATE social_post_targets SET status = 'manual', error = NULL, finished_at = NOW() WHERE id = $1`, [t.id])
      notifyManual(post.id, post.brand_id, post.title, [account.name])
      return
    }
    await pool.query(
      `UPDATE social_post_targets SET status = 'published', external_post_id = $2, permalink = $3, error = $4,
              published_at = NOW(), finished_at = NOW() WHERE id = $1`,
      [t.id, r.externalPostId, r.permalink, r.note ?? null],
    )
    noteAccountError(account.id, null)
  } catch (err) {
    const msg = errorText(err)
    await pool.query(`UPDATE social_post_targets SET status = 'failed', error = $2, finished_at = NOW() WHERE id = $1`, [t.id, msg])
    noteAccountError(t.account_id, `Đăng bài #${t.post_id}: ${msg}`)
  }
}

/**
 * Sau mỗi lần đăng xong: đích kế tiếp phải cách BÂY GIỜ một khoảng ngẫu nhiên.
 * Lần đăng vừa rồi lâu (YouTube tải video vài phút) hay máy chủ vừa bật lại sau
 * khi tắt lâu thì cả hàng đợi bị dời lùi cùng một lượng — giữ nguyên thứ tự và
 * khoảng cách giữa các đích, không dồn các đích quá hạn lên sát nhau.
 */
async function pushBackQueue(gap: { minMs: number; maxMs: number }): Promise<void> {
  await pool.query(
    `WITH nxt AS (SELECT MIN(run_at) AS m FROM social_post_targets WHERE status = 'pending' AND run_at IS NOT NULL)
     UPDATE social_post_targets SET run_at = run_at + ((NOW() + make_interval(secs => $1)) - (SELECT m FROM nxt))
      WHERE status = 'pending' AND run_at IS NOT NULL
        AND (SELECT m FROM nxt) < NOW() + make_interval(secs => $1)`,
    [randomGap(gap) / 1000],
  )
}

/**
 * Bài hết đích đang chờ / đang đăng ⇒ chốt trạng thái: tất cả đã đăng →
 * `published`; có cái lên hoặc đang chờ đăng tay → `partial`; không cái nào → `failed`.
 */
export async function finalizePost(postId: number): Promise<void> {
  await pool.query(
    `UPDATE social_posts p SET
       status = CASE
         WHEN NOT EXISTS (SELECT 1 FROM social_post_targets t WHERE t.post_id = p.id AND t.status <> 'published') THEN 'published'
         WHEN EXISTS (SELECT 1 FROM social_post_targets t WHERE t.post_id = p.id AND t.status IN ('published', 'manual')) THEN 'partial'
         ELSE 'failed' END,
       published_at = CASE WHEN EXISTS (SELECT 1 FROM social_post_targets t WHERE t.post_id = p.id AND t.status = 'published')
                           THEN COALESCE(p.published_at, NOW()) ELSE p.published_at END
     WHERE p.id = $1 AND p.status = 'publishing'
       AND NOT EXISTS (SELECT 1 FROM social_post_targets t WHERE t.post_id = p.id
                        AND (t.status = 'publishing' OR (t.status = 'pending' AND t.run_at IS NOT NULL)))`,
    [postId],
  )
}

/**
 * "Dừng đăng phần còn lại": rút các đích CHƯA tới lượt khỏi hàng đợi. Đích đang
 * đăng dở thì để nó xong. Bài về `partial` nếu đã có trang lên, ngược lại về nháp.
 */
export async function cancelQueue(postId: number): Promise<number> {
  const { rowCount } = await pool.query(
    `UPDATE social_post_targets SET run_at = NULL WHERE post_id = $1 AND status = 'pending' AND run_at IS NOT NULL`,
    [postId],
  )
  await pool.query(
    `UPDATE social_posts p SET status = CASE
         WHEN EXISTS (SELECT 1 FROM social_post_targets t WHERE t.post_id = p.id AND t.status IN ('published', 'manual')) THEN 'partial'
         ELSE 'draft' END
      WHERE p.id = $1 AND p.status = 'publishing'
        AND NOT EXISTS (SELECT 1 FROM social_post_targets t WHERE t.post_id = p.id AND t.status = 'publishing')`,
    [postId],
  )
  return rowCount ?? 0
}

/** Báo Telegram khi tới lượt đăng tay — bài xếp hàng lúc 20h không ai ngồi canh CMS */
function notifyManual(postId: number, brandId: number, title: string, names: string[]): void {
  const esc = escapeTelegramHtml
  const link = `${adminBaseUrl()}/bai-dang/${postId}`
  void getBrand(brandId).then((b) => sendTelegramHtml(
    [
      `📝 <b>ĐẾN GIỜ ĐĂNG TAY</b> — ${esc(b?.name ?? '')} · bài #${postId}${title ? ` "${esc(title)}"` : ''}`,
      `Lên: ${esc(names.join(', '))}`,
      `<a href="${esc(link)}">Mở bài để sao chép nội dung</a>`,
    ].join('\n'),
    `đăng tay bài #${postId}`,
  ))
}

/**
 * Người đăng tay xong và dán link bài ⇒ đánh dấu đích đã đăng, rồi bài thành
 * 'published' nếu không còn đích nào dở dang.
 */
export async function markManualPublished(postId: number, targetId: number, permalink: string | null): Promise<boolean> {
  const { rowCount } = await pool.query(
    `UPDATE social_post_targets SET status = 'published', permalink = $3, error = NULL, published_at = NOW()
      WHERE id = $2 AND post_id = $1 AND status = 'manual'`,
    [postId, targetId, permalink],
  )
  if (!rowCount) return false
  await pool.query(
    `UPDATE social_posts p SET published_at = COALESCE(p.published_at, NOW()),
            status = CASE WHEN NOT EXISTS (SELECT 1 FROM social_post_targets t WHERE t.post_id = p.id AND t.status <> 'published')
                          THEN 'published' ELSE p.status END
      WHERE p.id = $1 AND p.status IN ('partial', 'failed')`,
    [postId],
  )
  return true
}

/** Nội dung để "Sao chép" cho đích đăng tay — đúng chữ (đã kèm khuyến cáo + link) sẽ đăng */
export async function manualKit(postId: number, targetId: number): Promise<{ text: string; captionOnly: string; link: string | null; profileUrl: string | null; images: string[] } | null> {
  const { rows: [post] } = await pool.query<PostRow>('SELECT * FROM social_posts WHERE id = $1', [postId])
  if (!post) return null
  const { rows } = await pool.query<TargetRow>(TARGETS_SQL, [postId])
  const t = rows.find((r) => r.id === targetId)
  if (!t) return null
  const acc = await getAccountWithToken(t.account_id).catch(() => null)
  const c = await buildTargetContent(post, t)
  const profileUrl = typeof acc?.meta?.profile_url === 'string' && acc.meta.profile_url.trim() ? acc.meta.profile_url.trim() : null
  return { text: withLinkText(c.caption, c.link), captionOnly: c.caption, link: c.link, profileUrl, images: post.media_urls }
}

/**
 * "Nhận" bài để đăng — câu UPDATE có điều kiện là thứ chống đăng TRÙNG khi cron
 * và nút "Đăng ngay" chạy cùng lúc (cùng cách webhook thanh toán chống ghi hai lần).
 */
export async function claimPostForPublishing(postId: number): Promise<boolean> {
  const { rowCount } = await pool.query(
    `UPDATE social_posts SET status = 'publishing'
      WHERE id = $1 AND status IN ('draft', 'scheduled', 'partial', 'failed')`,
    [postId],
  )
  return (rowCount ?? 0) > 0
}

/** Cron: nhận mọi bài đến giờ — FOR UPDATE SKIP LOCKED để nhiều tiến trình không nhận trùng */
export async function claimDuePosts(limit = 5): Promise<number[]> {
  const { rows } = await pool.query<{ id: number }>(
    `UPDATE social_posts SET status = 'publishing'
      WHERE id IN (
        SELECT id FROM social_posts
         WHERE status = 'scheduled' AND scheduled_at <= NOW()
         ORDER BY scheduled_at
         LIMIT $1
         FOR UPDATE SKIP LOCKED
      )
      RETURNING id`,
    [limit],
  )
  return rows.map((r) => r.id)
}

/**
 * Đích kẹt ở `publishing` quá 20 phút (máy chủ restart giữa chừng) ⇒ `failed`
 * để admin thấy và bấm đăng lại. KHÔNG tự đăng lại: có thể bài đã lên, tự đăng
 * lại là khách thấy hai bài giống nhau. Bài không còn đích nào chạy thì chốt
 * trạng thái — bài xếp hàng cả tiếng vẫn hợp lệ, không bị coi là kẹt.
 */
export async function releaseStuckPosts(): Promise<void> {
  await pool.query(
    `UPDATE social_post_targets SET status = 'failed', finished_at = NOW(),
            error = 'Bị gián đoạn khi đang đăng (máy chủ khởi động lại?). Kiểm tra trên nền tảng trước khi đăng lại để tránh trùng.'
      WHERE status = 'publishing' AND (attempted_at IS NULL OR attempted_at < NOW() - make_interval(mins => $1))`,
    [STUCK_MINUTES],
  )
  const { rows } = await pool.query<{ id: number }>(
    `SELECT p.id FROM social_posts p
      WHERE p.status = 'publishing' AND p.updated_at < NOW() - INTERVAL '2 minutes'
        AND NOT EXISTS (SELECT 1 FROM social_post_targets t WHERE t.post_id = p.id
                         AND (t.status = 'publishing' OR (t.status = 'pending' AND t.run_at IS NOT NULL)))`,
  )
  for (const r of rows) await finalizePost(r.id)
}
