/**
 * Vòng OAuth "Kết nối tài khoản" — dùng chung cho Facebook(+IG), Zalo, TikTok,
 * YouTube, Threads, LinkedIn, X. (Facebook cá nhân/Group không có OAuth — thêm tay.)
 *
 *   CMS gọi POST /api/admin/social/connect/:platform  → nhận URL cấp quyền
 *   Trình duyệt admin → trang cấp quyền của nền tảng → quay về
 *   GET /api/social/oauth/:platform/callback?code&state  → lưu token → chuyển về CMS
 *
 * `state` là chuỗi ngẫu nhiên tra trong bảng `social_oauth_states` (sống 15 phút,
 * dùng một lần): chặn CSRF (kẻ khác dụ admin bấm link gắn tài khoản của CHÚNG
 * vào CMS) và mang theo `code_verifier` PKCE mà không để lộ ra URL.
 */
import crypto from 'crypto'
import pool from '../db'
import { withBrand } from '../brandContext'
import { metaAuthUrl, connectMetaFromCode } from './meta'
import { zaloAuthUrl, connectZaloFromCode, pkcePair } from './zalo'
import { tiktokAuthUrl, connectTikTokFromCode } from './tiktok'
import { youtubeAuthUrl, connectYoutubeFromCode } from './youtube'
import { threadsAuthUrl, connectThreadsFromCode } from './threads'
import { linkedinAuthUrl, connectLinkedinFromCode } from './linkedin'
import { xAuthUrl, connectXFromCode } from './x'
import type { OAuthRedirectPlatform } from './config'

export type OAuthPlatform = OAuthRedirectPlatform

const OAUTH_PLATFORMS: readonly string[] = ['facebook', 'zalo', 'tiktok', 'youtube', 'threads', 'linkedin', 'x']

export function isOAuthPlatform(v: unknown): v is OAuthPlatform {
  return typeof v === 'string' && OAUTH_PLATFORMS.includes(v)
}

const STATE_TTL_MIN = 15

export async function startOAuth(platform: OAuthPlatform, brandId: number, userId: number | null): Promise<string> {
  const state = crypto.randomBytes(24).toString('hex')
  // PKCE: Zalo và X bắt buộc
  const pkce = platform === 'zalo' || platform === 'x' ? pkcePair() : null
  // Dọn vé cũ luôn ở đây — không cần cron riêng cho một bảng vài dòng
  await pool.query(`DELETE FROM social_oauth_states WHERE created_at < NOW() - INTERVAL '${STATE_TTL_MIN} minutes'`)
  // Thương hiệu đi theo vé (không theo URL): callback quay về là biết gắn tài khoản vào đâu
  await pool.query(
    'INSERT INTO social_oauth_states (state, platform, brand_id, user_id, code_verifier) VALUES ($1,$2,$3,$4,$5)',
    [state, platform, brandId, userId, pkce?.verifier ?? null],
  )
  switch (platform) {
    case 'facebook': return metaAuthUrl(state)
    case 'zalo':     return zaloAuthUrl(state, pkce!.challenge)
    case 'tiktok':   return tiktokAuthUrl(state)
    case 'youtube':  return youtubeAuthUrl(state)
    case 'threads':  return threadsAuthUrl(state)
    case 'linkedin': return linkedinAuthUrl(state)
    case 'x':        return xAuthUrl(state, pkce!.challenge)
  }
}

export async function finishOAuth(platform: OAuthPlatform, code: string, state: string) {
  // DELETE … RETURNING: vé chỉ dùng được một lần, kể cả khi callback bị gọi hai lần
  const { rows: [st] } = await pool.query<{ platform: string; brand_id: number; user_id: number | null; code_verifier: string | null }>(
    `DELETE FROM social_oauth_states
      WHERE state = $1 AND created_at > NOW() - INTERVAL '${STATE_TTL_MIN} minutes'
      RETURNING platform, brand_id, user_id, code_verifier`,
    [state],
  )
  if (!st || st.platform !== platform) {
    throw new Error('Phiên kết nối đã hết hạn hoặc không hợp lệ — bấm "Kết nối" lại.')
  }
  const r = await withBrand(st.brand_id, async () => {
    switch (platform) {
      case 'facebook': return connectMetaFromCode(code, st.user_id)
      case 'zalo':     return connectZaloFromCode(code, st.code_verifier ?? '', st.user_id)
      case 'tiktok':   return connectTikTokFromCode(code, st.user_id)
      case 'youtube':  return connectYoutubeFromCode(code, st.user_id)
      case 'threads':  return connectThreadsFromCode(code, st.user_id)
      case 'linkedin': return connectLinkedinFromCode(code, st.user_id)
      case 'x':        return connectXFromCode(code, st.code_verifier ?? '', st.user_id)
    }
  })
  return { ...r, brandId: st.brand_id }
}
