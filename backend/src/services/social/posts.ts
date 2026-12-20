/**
 * Tạo / kiểm tra bài đăng mạng xã hội — MỘT đường duy nhất cho mọi nơi sinh bài:
 * trang soạn bài (`routes/admin/social.ts`), đăng link tiếp thị liên kết hằng ngày
 * (`dailyAffiliateScheduler.ts`) và lịch nội dung (`contentCalendar.ts`).
 *
 * Trước đây hai job tự viết câu INSERT riêng nên bỏ qua toàn bộ phần kiểm tra
 * (`PLATFORM_CAPS` bắt buộc ảnh/video, giới hạn ký tự, 280 ký tự tính trọng số
 * của X) — bài vào hàng đợi rồi mới hỏng lúc đăng, khi không còn ai ngồi xem.
 */
import pool from '../db'
import { PLATFORM_CAPS, mediaProblem, captionLength, type SocialPlatform } from './config'
import { isManualAccount } from './accounts'
import { withSocialDisclaimer } from './publisher'
import { requireBrand } from '../brands'

export interface TargetInput { account_id: number; caption?: string | null; link_url?: string | null }

export interface PostInput {
  brand_id:     number
  title:        string
  content:      string
  media_urls:   string[]
  video_url:    string | null
  link_url:     string | null
  status:       'draft' | 'scheduled'
  scheduled_at: string | null
  source_type:  'product' | 'article' | null
  source_id:    number | null
  ai_generated: boolean
  targets:      TargetInput[]
}

type Queryable = { query: (text: string, params?: unknown[]) => Promise<{ rows: any[] }> }

export const toId = (v: unknown): number | null => {
  const n = Number.parseInt(String(v), 10)
  return Number.isFinite(n) && n > 0 ? n : null
}

export const isHttpUrl = (s: string) => /^https?:\/\/\S+$/i.test(s)

/** Đọc + kiểm body của form soạn bài. `brandId` lấy từ route, KHÔNG từ body. */
export function parsePostInput(body: any, brandId: number): { ok: true; data: PostInput } | { ok: false; message: string } {
  const media = Array.isArray(body?.media_urls) ? body.media_urls.filter((u: unknown) => typeof u === 'string' && u.trim()).map(String) : []
  const targets: TargetInput[] = Array.isArray(body?.targets)
    ? body.targets
        .map((t: any) => ({
          account_id: toId(t?.account_id),
          caption: typeof t?.caption === 'string' ? t.caption : null,
          link_url: typeof t?.link_url === 'string' && t.link_url.trim() ? t.link_url.trim() : null,
        }))
        .filter((t: { account_id: number | null }) => t.account_id)
    : []
  const badLink = targets.find((t) => t.link_url && !isHttpUrl(t.link_url))
  if (badLink) return { ok: false, message: `Link riêng "${badLink.link_url}" phải bắt đầu bằng http:// hoặc https:// và không có dấu cách.` }
  const status = body?.status === 'scheduled' ? 'scheduled' : 'draft'
  let scheduledAt: string | null = null
  if (status === 'scheduled') {
    const d = new Date(String(body?.scheduled_at ?? ''))
    if (Number.isNaN(d.getTime())) return { ok: false, message: 'Chọn thời điểm đăng.' }
    if (d.getTime() < Date.now() - 60_000) return { ok: false, message: 'Thời điểm đăng đã qua — chọn giờ trong tương lai hoặc bấm "Đăng ngay".' }
    scheduledAt = d.toISOString()
  }
  if (status === 'scheduled' && targets.length === 0) return { ok: false, message: 'Chọn ít nhất một tài khoản để đăng.' }
  const link = typeof body?.link_url === 'string' && body.link_url.trim() ? body.link_url.trim() : null
  if (link && !/^https?:\/\//i.test(link)) return { ok: false, message: 'Link phải bắt đầu bằng http:// hoặc https://' }
  const video = typeof body?.video_url === 'string' && body.video_url.trim() ? body.video_url.trim() : null
  if (video && !/^https:\/\//i.test(video)) return { ok: false, message: 'Link video phải là https://' }
  return {
    ok: true,
    data: {
      brand_id: brandId,
      title: String(body?.title ?? '').slice(0, 255),
      content: String(body?.content ?? ''),
      media_urls: media.slice(0, 35),
      video_url: video,
      link_url: link,
      status,
      scheduled_at: scheduledAt,
      source_type: body?.source_type === 'product' || body?.source_type === 'article' ? body.source_type : null,
      source_id: toId(body?.source_id),
      ai_generated: Boolean(body?.ai_generated),
      targets: [...new Map(targets.map((t) => [t.account_id, t])).values()],
    },
  }
}

export interface TargetProblem { account_id: number | null; message: string }

/**
 * Mọi lỗi chắc chắn sẽ xảy ra lúc đăng, theo TỪNG tài khoản — job tự động bỏ
 * riêng tài khoản hỏng và đăng phần còn lại; trang soạn bài thì chặn và báo lỗi đầu.
 * `account_id = null` = lỗi chung (tài khoản đã bị gỡ).
 */
export async function findTargetProblems(p: Pick<PostInput, 'brand_id' | 'content' | 'media_urls' | 'video_url' | 'link_url' | 'targets'>): Promise<TargetProblem[]> {
  if (p.targets.length === 0) return []
  const brand = await requireBrand(p.brand_id)
  // Chỉ nhận tài khoản của CHÍNH thương hiệu: bài Nocovy không được lọt lên Page của thương hiệu khác
  const { rows } = await pool.query<{ id: number; platform: SocialPlatform; name: string; is_active: boolean; access_token: string; meta: Record<string, any> }>(
    'SELECT id, platform, name, is_active, access_token, meta FROM social_accounts WHERE id = ANY($1::int[]) AND brand_id = $2',
    [p.targets.map((t) => t.account_id), p.brand_id],
  )
  const out: TargetProblem[] = []
  if (rows.length !== p.targets.length) out.push({ account_id: null, message: 'Có tài khoản đã bị gỡ hoặc không thuộc thương hiệu này — tải lại trang.' })
  for (const a of rows) {
    const caps = PLATFORM_CAPS[a.platform]
    const target = p.targets.find((t) => t.account_id === a.id)
    const caption = target?.caption?.trim() || p.content.trim()
    const problem = async (): Promise<string | null> => {
      if (!a.is_active) return `${a.name}: tài khoản đang tắt.`
      if (!caps.post) return `${caps.label} không hỗ trợ đăng bài.`
      // Tài khoản cá nhân bán tự động: người dùng sao chép chữ để đăng kèm ảnh/video có sẵn trên điện thoại ⇒ không chặn media
      if (!isManualAccount(a)) {
        const media = mediaProblem(a.platform, p.media_urls.length, Boolean(p.video_url))
        if (media) return `${a.name} (${caps.label}): ${media}.`
      }
      if (!caption && p.media_urls.length === 0) return `${a.name}: bài đang trống.`
      // Đo trên đúng chữ sẽ đăng — đã nối khuyến cáo (và link, với X: link nằm trong chữ)
      let finalText = withSocialDisclaimer(caption, brand)
      const link = target?.link_url || p.link_url
      if (a.platform === 'x' && link && !finalText.includes(link)) finalText = `${finalText}\n\n${link}`
      const len = captionLength(a.platform, finalText)
      if (len > caps.maxChars) {
        return `${a.name} (${caps.label}): ${len} ký tự${caps.weighted ? ' (tính kiểu X)' : ''} kể cả câu khuyến cáo, vượt giới hạn ${caps.maxChars}.`
      }
      return null
    }
    const message = await problem()
    if (message) out.push({ account_id: a.id, message })
  }
  return out
}

/** Lỗi đầu tiên (hoặc null) — cho trang soạn bài, nơi người đang ngồi sửa được ngay */
export async function validateTargets(p: Parameters<typeof findTargetProblems>[0]): Promise<string | null> {
  return (await findTargetProblems(p))[0]?.message ?? null
}

/**
 * Cột `social_post_targets.link_url` đến từ migration 048. Hỏi một lần rồi nhớ:
 * DB chưa apply 048 vẫn lưu được bài (chỉ mất link riêng từng tài khoản) thay vì
 * hỏng cả giao dịch lưu bài.
 */
let targetLinkColumn: boolean | null = null
export async function hasTargetLinkColumn(): Promise<boolean> {
  if (targetLinkColumn !== null) return targetLinkColumn
  const { rows } = await pool.query(
    `SELECT 1 FROM information_schema.columns WHERE table_name = 'social_post_targets' AND column_name = 'link_url'`,
  )
  targetLinkColumn = rows.length > 0
  return targetLinkColumn
}

export async function writeTargets(client: Queryable, postId: number, targets: TargetInput[]): Promise<void> {
  // Giữ nguyên dòng của đích ĐÃ ĐĂNG (có external_post_id) — xoá đi là mất dấu bài đã lên
  await client.query(
    `DELETE FROM social_post_targets WHERE post_id = $1 AND status <> 'published' AND NOT (account_id = ANY($2::int[]))`,
    [postId, targets.map((t) => t.account_id)],
  )
  if (targets.length === 0) return
  if (await hasTargetLinkColumn()) {
    await client.query(
      `INSERT INTO social_post_targets (post_id, account_id, caption, link_url)
       SELECT $1, a, NULLIF(c, ''), NULLIF(l, '') FROM UNNEST($2::int[], $3::text[], $4::text[]) AS x(a, c, l)
       ON CONFLICT (post_id, account_id) DO UPDATE SET caption = EXCLUDED.caption, link_url = EXCLUDED.link_url`,
      [postId, targets.map((t) => t.account_id), targets.map((t) => t.caption ?? ''), targets.map((t) => t.link_url ?? '')],
    )
    return
  }
  await client.query(
    `INSERT INTO social_post_targets (post_id, account_id, caption)
     SELECT $1, a, NULLIF(c, '') FROM UNNEST($2::int[], $3::text[]) AS x(a, c)
     ON CONFLICT (post_id, account_id) DO UPDATE SET caption = EXCLUDED.caption`,
    [postId, targets.map((t) => t.account_id), targets.map((t) => t.caption ?? '')],
  )
}

/** Lưu bài + các đích trong MỘT giao dịch. Không kiểm tra — gọi `findTargetProblems` trước. */
export async function createPost(p: PostInput, createdBy: number | null = null): Promise<number> {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const { rows: [row] } = await client.query<{ id: number }>(
      `INSERT INTO social_posts (brand_id, title, content, media_urls, video_url, link_url, status, scheduled_at, source_type, source_id, ai_generated, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
      [p.brand_id, p.title, p.content, p.media_urls, p.video_url, p.link_url, p.status, p.scheduled_at, p.source_type, p.source_id, p.ai_generated, createdBy],
    )
    await writeTargets(client, row.id, p.targets)
    await client.query('COMMIT')
    return row.id
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {})
    throw err
  } finally {
    client.release()
  }
}
