/**
 * X (Twitter) — OAuth 2.0 PKCE + API v2.
 *
 * ⚠️ Những giới hạn của X:
 *   · API TÍNH PHÍ theo gói của chủ app (developer.x.com). Gói Free chỉ có vài
 *     trăm lượt đăng/tháng và bị giới hạn tần suất rất chặt — lỗi 429/403 ở đây
 *     thường là hết hạn mức gói, không phải lỗi hệ thống.
 *   · access_token sống 2 giờ; refresh_token (cần scope `offline.access`) CHỈ
 *     DÙNG MỘT LẦN — mỗi lần làm mới X trả refresh token mới ⇒ đi qua `refreshOnce`.
 *   · 280 ký tự tính trọng số (xem `xWeightedLength` ở config.ts): chữ có dấu
 *     tiếng Việt và emoji tính 2, link tính 23 — tính CẢ câu khuyến cáo.
 *   · Tối đa 4 ảnh. Chưa hỗ trợ video (X bắt tải video theo nhiều mảnh).
 *   · Upload ảnh dùng endpoint v2 `POST /2/media/upload` (scope `media.write`) —
 *     CHƯA đo bằng key thật; lỗi của X được hiện nguyên văn.
 */
import { socialFetch } from './http'
import { getSocialConfig, oauthRedirectUri } from './config'
import { upsertAccount, refreshOnce, tokenExpiring, type SocialAccountRow } from './accounts'

const API = 'https://api.x.com/2'
export const X_SCOPES = ['tweet.read', 'tweet.write', 'users.read', 'media.write', 'offline.access']

async function basicAuth(): Promise<string> {
  const cfg = await getSocialConfig()
  return `Basic ${Buffer.from(`${cfg.X_CLIENT_ID}:${cfg.X_CLIENT_SECRET}`).toString('base64')}`
}

export async function xAuthUrl(state: string, codeChallenge: string): Promise<string> {
  const cfg = await getSocialConfig()
  if (!cfg.X_CLIENT_ID || !cfg.X_CLIENT_SECRET) {
    throw new Error('Chưa nhập X_CLIENT_ID / X_CLIENT_SECRET ở "Cài đặt ứng dụng".')
  }
  const p = new URLSearchParams({
    response_type: 'code',
    client_id: cfg.X_CLIENT_ID,
    redirect_uri: oauthRedirectUri('x'),
    scope: X_SCOPES.join(' '),
    state,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
  })
  return `https://x.com/i/oauth2/authorize?${p}`
}

interface XToken { access_token: string; refresh_token?: string; expires_in: number }

export async function connectXFromCode(code: string, verifier: string, userId: number | null) {
  const cfg = await getSocialConfig()
  const tok = await socialFetch<XToken>(`${API}/oauth2/token`, {
    method: 'POST',
    headers: { Authorization: await basicAuth() },
    form: { code, grant_type: 'authorization_code', redirect_uri: oauthRedirectUri('x'), code_verifier: verifier, client_id: cfg.X_CLIENT_ID },
  })
  const me = await socialFetch<{ data: { id: string; name: string; username: string; profile_image_url?: string } }>(
    `${API}/users/me?user.fields=profile_image_url`, { headers: { Authorization: `Bearer ${tok.access_token}` } },
  )
  await upsertAccount({
    platform: 'x', external_id: me.data.id, name: me.data.name, username: me.data.username,
    avatar_url: me.data.profile_image_url ?? null,
    access_token: tok.access_token, refresh_token: tok.refresh_token ?? null,
    token_expires_at: new Date(Date.now() + tok.expires_in * 1000),
    connected_by: userId,
  })
  return {
    saved: 1,
    warnings: tok.refresh_token ? [] : ['X không cấp refresh token (thiếu scope offline.access) — token hết hạn sau 2 giờ.'],
  }
}

export function refreshXToken(account: SocialAccountRow): Promise<SocialAccountRow> {
  return refreshOnce(account, 'X', async () => {
    if (!account.refresh_token) throw new Error('Thiếu refresh token — bấm "Kết nối lại" X.')
    const cfg = await getSocialConfig()
    const tok = await socialFetch<XToken>(`${API}/oauth2/token`, {
      method: 'POST',
      headers: { Authorization: await basicAuth() },
      form: { refresh_token: account.refresh_token, grant_type: 'refresh_token', client_id: cfg.X_CLIENT_ID },
    })
    return {
      access_token: tok.access_token,
      refresh_token: tok.refresh_token ?? null,
      token_expires_at: new Date(Date.now() + tok.expires_in * 1000),
    }
  })
}

async function fresh(account: SocialAccountRow): Promise<SocialAccountRow> {
  return tokenExpiring(account) ? refreshXToken(account) : account
}

async function uploadImage(acc: SocialAccountRow, buffer: Buffer): Promise<string> {
  const fd = new FormData()
  fd.append('media', new Blob([new Uint8Array(buffer)], { type: 'image/jpeg' }), 'image.jpg')
  fd.append('media_category', 'tweet_image')
  const r = await socialFetch<{ data?: { id?: string; media_key?: string }; id?: string; media_id_string?: string }>(`${API}/media/upload`, {
    method: 'POST', headers: { Authorization: `Bearer ${acc.access_token}` }, body: fd,
  })
  const id = r.data?.id ?? r.id ?? r.media_id_string
  if (!id) throw new Error('X không trả về mã ảnh sau khi tải lên.')
  return String(id)
}

export async function publishX(
  account: SocialAccountRow,
  input: { text: string; images: Buffer[] },
): Promise<{ externalPostId: string; permalink: string | null }> {
  const acc = await fresh(account)
  const mediaIds: string[] = []
  for (const b of input.images.slice(0, 4)) mediaIds.push(await uploadImage(acc, b))
  const r = await socialFetch<{ data: { id: string } }>(`${API}/tweets`, {
    method: 'POST', headers: { Authorization: `Bearer ${acc.access_token}` },
    json: { text: input.text, ...(mediaIds.length ? { media: { media_ids: mediaIds } } : {}) },
  })
  return {
    externalPostId: r.data.id,
    permalink: acc.username ? `https://x.com/${acc.username}/status/${r.data.id}` : null,
  }
}
