/**
 * Bảng `social_accounts` — các Page / tài khoản IG / OA / TikTok… đã kết nối,
 * mỗi tài khoản thuộc MỘT thương hiệu (`brand_id`).
 *
 * ⚠️ `access_token` / `refresh_token` KHÔNG BAO GIỜ đi ra API. Route dùng
 * `toPublicAccount()`; hàm nào cần token để gọi nền tảng thì đọc bằng
 * `getAccountWithToken()` và chỉ dùng trong tiến trình.
 *
 * Khác Nocovy: KHÔNG có chế độ đăng nhập nick cá nhân bằng user/pass/2FA/cookie/
 * proxy. Đó là lách hệ thống chống lạm dụng của Facebook (vi phạm điều khoản,
 * dẫn tới khoá nick). Tài khoản cá nhân / Group ở đây chỉ có chế độ "đăng tay
 * có hỗ trợ": hệ thống soạn sẵn, người đăng bấm Sao chép rồi dán link bài.
 */
import pool from '../db'
import { currentBrandId } from '../brandContext'
import type { SocialPlatform } from './config'

export interface SocialAccountRow {
  id:                 number
  brand_id:           number
  platform:           SocialPlatform
  external_id:        string
  name:               string
  username:           string | null
  avatar_url:         string | null
  access_token:       string
  refresh_token:      string | null
  token_expires_at:   string | null
  refresh_expires_at: string | null
  meta:               Record<string, any>
  is_active:          boolean
  webhook_ok:         boolean
  last_error:         string | null
  last_error_at:      string | null
  connected_by:       number | null
  created_at:         string
  updated_at:         string
}

export type PublicSocialAccount = Omit<SocialAccountRow, 'access_token' | 'refresh_token'> & {
  today_posts?:  number
  last_post_at?: string | null
}

/** Tài khoản đăng tay (không có token OAuth) */
export function isManualAccount(acc: Pick<SocialAccountRow, 'platform'> & { meta?: Record<string, any> | null; access_token?: string }): boolean {
  if (acc.platform === 'facebook_personal' || acc.meta?.manual === true) return true
  if (typeof acc.access_token === 'string' && !acc.access_token.trim()) return true
  return false
}

/** Tài khoản → đích cho AI soạn bài (`composeSocialPost`) */
export function toComposeTarget(
  a: Pick<SocialAccountRow, 'id' | 'platform' | 'name'> & { access_token?: string; meta?: Record<string, any> | null },
  link: string | null,
): { key: string; platform: SocialPlatform; name: string; link: string | null; isManual: boolean; persona: string | null } {
  return {
    key: `a${a.id}`,
    platform: a.platform,
    name: a.name,
    link,
    isManual: isManualAccount(a),
    persona: typeof a.meta?.persona === 'string' ? a.meta.persona : null,
  }
}

/** Link mặc định gắn cho tài khoản (`meta.default_link`) */
export function defaultLinkOf(a: { meta?: Record<string, any> | null }): string | null {
  return typeof a.meta?.default_link === 'string' && a.meta.default_link.trim() ? a.meta.default_link.trim() : null
}

export function toPublicAccount(row: SocialAccountRow, stats?: { today_posts: number; last_post_at: string | null }): PublicSocialAccount {
  const { access_token: _a, refresh_token: _r, ...rest } = row
  const manual = isManualAccount(row)
  return {
    ...rest,
    meta: { ...(row.meta ?? {}), ...(manual ? { manual: true } : {}) },
    ...(stats ? { today_posts: stats.today_posts, last_post_at: stats.last_post_at } : {}),
  }
}

/** Số bài hôm nay (giờ VN) + bài gần nhất của từng tài khoản — cảnh báo đăng dày trên CMS */
export async function getAccountActivityMap(): Promise<Map<number, { today_posts: number; last_post_at: string | null }>> {
  const map = new Map<number, { today_posts: number; last_post_at: string | null }>()
  const { rows } = await pool.query<{ account_id: number; today_posts: number; last_post_at: string | null }>(
    `SELECT account_id,
            COUNT(*) FILTER (
              WHERE (COALESCE(published_at, run_at, finished_at) AT TIME ZONE 'Asia/Ho_Chi_Minh')::date
                  = (NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date
            )::int AS today_posts,
            MAX(COALESCE(published_at, finished_at, run_at))::text AS last_post_at
       FROM social_post_targets
      WHERE status IN ('published', 'manual', 'publishing')
         OR (status = 'pending' AND run_at IS NOT NULL)
      GROUP BY account_id`,
  )
  for (const r of rows) map.set(r.account_id, { today_posts: r.today_posts, last_post_at: r.last_post_at })
  return map
}

export async function listAccounts(brandId?: number): Promise<SocialAccountRow[]> {
  const { rows } = brandId
    ? await pool.query<SocialAccountRow>('SELECT * FROM social_accounts WHERE brand_id = $1 ORDER BY platform, name, id', [brandId])
    : await pool.query<SocialAccountRow>('SELECT * FROM social_accounts ORDER BY brand_id, platform, name, id')
  return rows
}

export async function getAccountWithToken(id: number): Promise<SocialAccountRow | null> {
  const { rows } = await pool.query<SocialAccountRow>('SELECT * FROM social_accounts WHERE id = $1', [id])
  return rows[0] ?? null
}

export async function findAccount(platform: SocialPlatform, externalId: string): Promise<SocialAccountRow | null> {
  const { rows } = await pool.query<SocialAccountRow>(
    'SELECT * FROM social_accounts WHERE platform = $1 AND external_id = $2',
    [platform, externalId],
  )
  return rows[0] ?? null
}

export interface UpsertAccountInput {
  platform:            SocialPlatform
  external_id:         string
  name:                string
  username?:           string | null
  avatar_url?:         string | null
  access_token:        string
  refresh_token?:      string | null
  token_expires_at?:   Date | null
  refresh_expires_at?: Date | null
  meta?:               Record<string, any>
  connected_by?:       number | null
}

/**
 * Kết nối lại một tài khoản đã có thì GHI ĐÈ token + thông tin, giữ nguyên `id`
 * (bài đăng và hội thoại cũ trỏ vào id này), bật lại và xoá lỗi cũ.
 *
 * Thương hiệu lấy từ `withBrand()` của lượt OAuth. Kết nối lại một Page từ
 * thương hiệu KHÁC là chuyển Page sang thương hiệu đó — đúng ý người bấm.
 */
export async function upsertAccount(input: UpsertAccountInput): Promise<SocialAccountRow> {
  const brandId = currentBrandId()
  const { rows } = await pool.query<SocialAccountRow>(
    `INSERT INTO social_accounts
       (brand_id, platform, external_id, name, username, avatar_url, access_token, refresh_token,
        token_expires_at, refresh_expires_at, meta, connected_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12)
     ON CONFLICT (platform, external_id) DO UPDATE SET
       brand_id           = EXCLUDED.brand_id,
       name               = EXCLUDED.name,
       username           = EXCLUDED.username,
       avatar_url         = EXCLUDED.avatar_url,
       access_token       = EXCLUDED.access_token,
       refresh_token      = EXCLUDED.refresh_token,
       token_expires_at   = EXCLUDED.token_expires_at,
       refresh_expires_at = EXCLUDED.refresh_expires_at,
       meta               = social_accounts.meta || EXCLUDED.meta,
       connected_by       = EXCLUDED.connected_by,
       is_active          = TRUE,
       last_error         = NULL,
       last_error_at      = NULL
     RETURNING *`,
    [
      brandId, input.platform, input.external_id, input.name.slice(0, 255), input.username ?? null, input.avatar_url ?? null,
      input.access_token, input.refresh_token ?? null, input.token_expires_at ?? null, input.refresh_expires_at ?? null,
      JSON.stringify(input.meta ?? {}), input.connected_by ?? null,
    ],
  )
  return rows[0]
}

/** Tài khoản đăng tay (Facebook cá nhân / Group) — thêm bằng form, không có token */
export async function createManualAccount(
  brandId: number,
  input: { name: string; profile_url: string | null; default_link: string | null; persona: string | null },
  userId: number | null,
): Promise<SocialAccountRow> {
  const externalId = `manual-${brandId}-${Date.now()}`
  const meta = { manual: true, profile_url: input.profile_url, default_link: input.default_link, persona: input.persona }
  const { rows } = await pool.query<SocialAccountRow>(
    `INSERT INTO social_accounts (brand_id, platform, external_id, name, access_token, meta, connected_by)
     VALUES ($1, 'facebook_personal', $2, $3, '', $4::jsonb, $5) RETURNING *`,
    [brandId, externalId, input.name.slice(0, 255), JSON.stringify(meta), userId],
  )
  return rows[0]
}

export async function updateTokens(
  id: number,
  t: { access_token: string; refresh_token?: string | null; token_expires_at?: Date | null; refresh_expires_at?: Date | null },
): Promise<void> {
  await pool.query(
    `UPDATE social_accounts
        SET access_token = $2,
            refresh_token = COALESCE($3, refresh_token),
            token_expires_at = $4,
            refresh_expires_at = COALESCE($5, refresh_expires_at),
            last_error = NULL, last_error_at = NULL
      WHERE id = $1`,
    [id, t.access_token, t.refresh_token ?? null, t.token_expires_at ?? null, t.refresh_expires_at ?? null],
  )
}

/** Ghi lỗi gần nhất — fire-and-forget, không bao giờ ném */
export function noteAccountError(id: number, message: string | null): void {
  pool.query(
    message
      ? 'UPDATE social_accounts SET last_error = $2, last_error_at = NOW() WHERE id = $1'
      : 'UPDATE social_accounts SET last_error = NULL, last_error_at = NULL WHERE id = $1',
    message ? [id, message.slice(0, 1000)] : [id],
  ).catch((err) => console.error('[Social] Không ghi được lỗi tài khoản:', err.message))
}

export async function setWebhookOk(id: number, ok: boolean): Promise<void> {
  await pool.query('UPDATE social_accounts SET webhook_ok = $2 WHERE id = $1', [id, ok])
}

// ── Làm mới token: mỗi tài khoản chỉ MỘT lượt chạy cùng lúc ─────────────────

export interface TokenUpdate {
  access_token:        string
  refresh_token?:      string | null
  token_expires_at?:   Date | null
  refresh_expires_at?: Date | null
}

const refreshing = new Map<number, Promise<SocialAccountRow>>()

/**
 * Gom mọi lời gọi làm mới đồng thời của cùng một tài khoản về một lượt. Bắt buộc
 * với X/Zalo: refresh token dùng MỘT lần, cron và request đăng bài cùng làm mới là
 * lượt sau hỏng và tài khoản phải kết nối lại.
 */
export function refreshOnce(
  account: SocialAccountRow,
  label: string,
  fn: () => Promise<TokenUpdate>,
): Promise<SocialAccountRow> {
  const running = refreshing.get(account.id)
  if (running) return running
  const p = (async () => {
    try {
      const next = await fn()
      await updateTokens(account.id, next)
      return {
        ...account,
        access_token: next.access_token,
        refresh_token: next.refresh_token ?? account.refresh_token,
        token_expires_at: next.token_expires_at?.toISOString() ?? null,
        refresh_expires_at: next.refresh_expires_at?.toISOString() ?? account.refresh_expires_at,
      }
    } catch (err) {
      noteAccountError(account.id, `Làm mới token ${label} thất bại — bấm "Kết nối lại": ${err instanceof Error ? err.message : String(err)}`)
      throw err
    }
  })().finally(() => refreshing.delete(account.id))
  refreshing.set(account.id, p)
  return p
}

export function tokenExpiring(account: SocialAccountRow, marginMs = 10 * 60 * 1000): boolean {
  if (!account.token_expires_at) return false
  return new Date(account.token_expires_at).getTime() - Date.now() < marginMs
}
