/**
 * TikTok — Login Kit (OAuth v2) + Content Posting API.
 *
 * ⚠️ Những giới hạn của TikTok, không phải của hệ thống:
 *   · App CHƯA qua audit của TikTok thì mọi bài đăng bị ép về chế độ riêng tư
 *     (`SELF_ONLY`) — đăng được nhưng chỉ chủ tài khoản thấy. `pickPrivacy()`
 *     tự chọn mức công khai nhất mà `creator_info` cho phép.
 *   · Ảnh/video đăng bằng `PULL_FROM_URL` — TikTok tự tải từ URL, và domain của
 *     URL đó PHẢI được xác minh trong app TikTok (URL properties). Tức là phải
 *     xác minh domain của `BACKEND_URL` (vd api.nocovy.com).
 *   · TikTok không mở API đọc bình luận / tin nhắn cho ứng dụng loại này.
 *   · access_token sống 24 giờ, refresh_token 365 ngày — cron làm mới.
 */
import { socialFetch, errorText } from './http'
import { getSocialConfig, oauthRedirectUri } from './config'
import { upsertAccount, updateTokens, noteAccountError, type SocialAccountRow } from './accounts'

const API = 'https://open.tiktokapis.com/v2'
export const TIKTOK_SCOPES = ['user.info.basic', 'video.publish', 'video.upload']

export async function tiktokAuthUrl(state: string): Promise<string> {
  const cfg = await getSocialConfig()
  if (!cfg.TIKTOK_CLIENT_KEY || !cfg.TIKTOK_CLIENT_SECRET) {
    throw new Error('Chưa nhập TIKTOK_CLIENT_KEY / TIKTOK_CLIENT_SECRET ở "Cài đặt ứng dụng".')
  }
  const p = new URLSearchParams({
    client_key: cfg.TIKTOK_CLIENT_KEY,
    scope: TIKTOK_SCOPES.join(','),
    response_type: 'code',
    redirect_uri: oauthRedirectUri('tiktok'),
    state,
  })
  return `https://www.tiktok.com/v2/auth/authorize/?${p}`
}

interface TikTokToken {
  access_token:       string
  refresh_token:      string
  expires_in:         number
  refresh_expires_in: number
  open_id:            string
}

export async function connectTikTokFromCode(code: string, userId: number | null) {
  const cfg = await getSocialConfig()
  const tok = await socialFetch<TikTokToken>(`${API}/oauth/token/`, {
    method: 'POST',
    form: {
      client_key: cfg.TIKTOK_CLIENT_KEY, client_secret: cfg.TIKTOK_CLIENT_SECRET,
      code, grant_type: 'authorization_code', redirect_uri: oauthRedirectUri('tiktok'),
    },
  })
  const info = await socialFetch<{ data: { user: { open_id: string; display_name?: string; avatar_url?: string; username?: string } } }>(
    `${API}/user/info/?fields=open_id,display_name,avatar_url`,
    { headers: { Authorization: `Bearer ${tok.access_token}` } },
  )
  const u = info.data.user
  await upsertAccount({
    platform: 'tiktok', external_id: u.open_id || tok.open_id,
    name: u.display_name || 'TikTok', username: u.username ?? null, avatar_url: u.avatar_url ?? null,
    access_token: tok.access_token, refresh_token: tok.refresh_token,
    token_expires_at: new Date(Date.now() + tok.expires_in * 1000),
    refresh_expires_at: new Date(Date.now() + tok.refresh_expires_in * 1000),
    connected_by: userId,
  })
  return { saved: 1, warnings: [] as string[] }
}

const refreshing = new Map<number, Promise<SocialAccountRow>>()

export function refreshTikTokToken(account: SocialAccountRow): Promise<SocialAccountRow> {
  const running = refreshing.get(account.id)
  if (running) return running
  const p = (async () => {
    if (!account.refresh_token) throw new Error('Thiếu refresh token — bấm "Kết nối lại" TikTok.')
    const cfg = await getSocialConfig()
    try {
      const tok = await socialFetch<TikTokToken>(`${API}/oauth/token/`, {
        method: 'POST',
        form: {
          client_key: cfg.TIKTOK_CLIENT_KEY, client_secret: cfg.TIKTOK_CLIENT_SECRET,
          grant_type: 'refresh_token', refresh_token: account.refresh_token,
        },
      })
      const next = {
        access_token: tok.access_token,
        refresh_token: tok.refresh_token,
        token_expires_at: new Date(Date.now() + tok.expires_in * 1000),
        refresh_expires_at: new Date(Date.now() + tok.refresh_expires_in * 1000),
      }
      await updateTokens(account.id, next)
      return {
        ...account, ...next,
        token_expires_at: next.token_expires_at.toISOString(),
        refresh_expires_at: next.refresh_expires_at.toISOString(),
      }
    } catch (err) {
      noteAccountError(account.id, `Làm mới token thất bại — bấm "Kết nối lại": ${errorText(err)}`)
      throw err
    }
  })().finally(() => refreshing.delete(account.id))
  refreshing.set(account.id, p)
  return p
}

async function fresh(account: SocialAccountRow): Promise<SocialAccountRow> {
  const exp = account.token_expires_at ? new Date(account.token_expires_at).getTime() : 0
  return exp - Date.now() < 10 * 60 * 1000 ? refreshTikTokToken(account) : account
}

/** Mức công khai nhất TikTok cho phép tài khoản/app này */
function pickPrivacy(options: string[]): string {
  for (const p of ['PUBLIC_TO_EVERYONE', 'MUTUAL_FOLLOW_FRIENDS', 'FOLLOWER_OF_CREATOR', 'SELF_ONLY']) {
    if (options.includes(p)) return p
  }
  return options[0] ?? 'SELF_ONLY'
}

export async function publishTikTok(
  account: SocialAccountRow,
  input: { caption: string; title: string; imageUrls: string[]; videoUrl?: string | null },
): Promise<{ externalPostId: string; permalink: string | null; note?: string }> {
  const acc = await fresh(account)
  const auth = { Authorization: `Bearer ${acc.access_token}` }

  // Bắt buộc gọi trước khi đăng (yêu cầu của TikTok) — cũng là nơi biết được
  // các mức riêng tư được phép
  const creator = await socialFetch<{ data: { privacy_level_options?: string[] } }>(
    `${API}/post/publish/creator_info/query/`, { method: 'POST', headers: auth, json: {} },
  )
  const privacy = pickPrivacy(creator.data.privacy_level_options ?? [])

  let publishId: string
  if (input.videoUrl) {
    const r = await socialFetch<{ data: { publish_id: string } }>(`${API}/post/publish/video/init/`, {
      method: 'POST', headers: auth,
      json: {
        post_info: { title: input.caption.slice(0, 2200), privacy_level: privacy, disable_comment: false },
        source_info: { source: 'PULL_FROM_URL', video_url: input.videoUrl },
      },
    })
    publishId = r.data.publish_id
  } else {
    if (input.imageUrls.length === 0) throw new Error('TikTok cần ít nhất 1 ảnh hoặc 1 video.')
    const r = await socialFetch<{ data: { publish_id: string } }>(`${API}/post/publish/content/init/`, {
      method: 'POST', headers: auth,
      json: {
        post_info: {
          title: input.title.slice(0, 90),
          description: input.caption.slice(0, 4000),
          privacy_level: privacy,
          disable_comment: false,
          auto_add_music: true,
        },
        source_info: {
          source: 'PULL_FROM_URL',
          photo_cover_index: 0,
          photo_images: input.imageUrls.slice(0, 35),
        },
        post_mode: 'DIRECT_POST',
        media_type: 'PHOTO',
      },
    })
    publishId = r.data.publish_id
  }

  // TikTok xử lý bất đồng bộ — chờ tối đa 60 giây cho kết quả
  const deadline = Date.now() + 60_000
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 4_000))
    const s = await socialFetch<{ data: { status: string; fail_reason?: string; publicaly_available_post_id?: Array<string | number> } }>(
      `${API}/post/publish/status/fetch/`, { method: 'POST', headers: auth, json: { publish_id: publishId } },
    )
    if (s.data.status === 'PUBLISH_COMPLETE') {
      const postId = s.data.publicaly_available_post_id?.[0]
      return {
        externalPostId: String(postId ?? publishId),
        permalink: postId && acc.username ? `https://www.tiktok.com/@${acc.username}/video/${postId}` : null,
        note: privacy === 'SELF_ONLY' ? 'Đăng ở chế độ "Chỉ mình tôi" vì app TikTok chưa qua audit.' : undefined,
      }
    }
    if (s.data.status === 'FAILED') {
      throw new Error(`TikTok từ chối bài: ${s.data.fail_reason ?? 'không rõ lý do'}. Nếu là lỗi tải ảnh/video, kiểm tra domain của BACKEND_URL đã được xác minh trong app TikTok chưa.`)
    }
  }
  // Vẫn đang xử lý — bài nhiều khả năng sẽ lên, chỉ là chưa có id công khai
  return { externalPostId: publishId, permalink: null, note: 'TikTok vẫn đang xử lý bài — kiểm tra lại trong app TikTok sau ít phút.' }
}
