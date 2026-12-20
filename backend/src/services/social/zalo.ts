/**
 * Zalo Official Account — OAuth v4 (PKCE), Open API v2/v3.
 *
 * Khác hẳn `services/zalo.ts` (gửi ZNS bằng token nhập tay ở /admin/config):
 * file này kết nối OA qua OAuth và TỰ làm mới token.
 *
 * ⚠️ Token Zalo:
 *   · access_token sống 25 giờ ⇒ cron `jobs/socialPublisher.ts` làm mới mỗi giờ
 *     cho token sắp hết hạn.
 *   · refresh_token sống 3 tháng và CHỈ DÙNG ĐƯỢC MỘT LẦN — mỗi lần làm mới,
 *     Zalo trả refresh_token MỚI, phải lưu lại ngay. Làm mới hai lần song song
 *     bằng cùng refresh_token là lần sau hỏng và OA phải kết nối lại.
 *   · Không ai đăng nhập lại trong 3 tháng mà cron cũng không chạy (server tắt
 *     lâu) thì refresh_token chết ⇒ admin bấm "Kết nối lại".
 *
 * Zalo KHÔNG có API bình luận. Tin nhắn "tư vấn" chỉ gửi được trong khung thời
 * gian Zalo cho phép sau tương tác cuối của người dùng — quá khung thì API trả
 * lỗi, câu lỗi đó được hiện nguyên văn cho admin.
 */
import crypto from 'crypto'
import { socialFetch, errorText } from './http'
import { getSocialConfig, oauthRedirectUri } from './config'
import {
  upsertAccount, findAccount, updateTokens, noteAccountError,
  type SocialAccountRow,
} from './accounts'
import { ingest } from './inbox'

const OAUTH = 'https://oauth.zaloapp.com/v4/oa'
const API = 'https://openapi.zalo.me'

// ── OAuth ────────────────────────────────────────────────────────────────────

export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = crypto.randomBytes(32).toString('base64url')
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url')
  return { verifier, challenge }
}

export async function zaloAuthUrl(state: string, codeChallenge: string): Promise<string> {
  const cfg = await getSocialConfig()
  if (!cfg.ZALO_APP_ID || !cfg.ZALO_APP_SECRET) {
    throw new Error('Chưa nhập ZALO_APP_ID / ZALO_APP_SECRET ở "Cài đặt ứng dụng".')
  }
  const p = new URLSearchParams({
    app_id: cfg.ZALO_APP_ID,
    redirect_uri: oauthRedirectUri('zalo'),
    code_challenge: codeChallenge,
    state,
  })
  return `${OAUTH}/permission?${p}`
}

interface ZaloTokenResponse {
  access_token:  string
  refresh_token: string
  expires_in:    string | number
}

function expiresAt(expiresIn: string | number): Date {
  const sec = Number(expiresIn) || 90_000
  return new Date(Date.now() + sec * 1000)
}

const REFRESH_LIFETIME_MS = 90 * 24 * 60 * 60 * 1000

export async function connectZaloFromCode(code: string, verifier: string, userId: number | null) {
  const cfg = await getSocialConfig()
  const tok = await socialFetch<ZaloTokenResponse>(`${OAUTH}/access_token`, {
    method: 'POST',
    headers: { secret_key: cfg.ZALO_APP_SECRET },
    form: { code, app_id: cfg.ZALO_APP_ID, grant_type: 'authorization_code', code_verifier: verifier },
  })
  const info = await socialFetch<{ data: { oa_id: string; name: string; avatar?: string } }>(`${API}/v2.0/oa/getoa`, {
    headers: { access_token: tok.access_token },
  })
  await upsertAccount({
    platform: 'zalo', external_id: String(info.data.oa_id), name: info.data.name,
    avatar_url: info.data.avatar ?? null,
    access_token: tok.access_token, refresh_token: tok.refresh_token,
    token_expires_at: expiresAt(tok.expires_in),
    refresh_expires_at: new Date(Date.now() + REFRESH_LIFETIME_MS),
    connected_by: userId,
  })
  return { saved: 1, warnings: [] as string[] }
}

/**
 * Làm mới token. Khoá theo id trong tiến trình để cron và một request đăng bài
 * không cùng lúc đốt chung một refresh_token dùng-một-lần.
 */
const refreshing = new Map<number, Promise<SocialAccountRow>>()

export function refreshZaloToken(account: SocialAccountRow): Promise<SocialAccountRow> {
  const running = refreshing.get(account.id)
  if (running) return running
  const p = (async () => {
    if (!account.refresh_token) throw new Error('Thiếu refresh token — bấm "Kết nối lại" Zalo OA.')
    const cfg = await getSocialConfig()
    try {
      const tok = await socialFetch<ZaloTokenResponse>(`${OAUTH}/access_token`, {
        method: 'POST',
        headers: { secret_key: cfg.ZALO_APP_SECRET },
        form: { refresh_token: account.refresh_token, app_id: cfg.ZALO_APP_ID, grant_type: 'refresh_token' },
      })
      const next = {
        access_token: tok.access_token,
        refresh_token: tok.refresh_token,
        token_expires_at: expiresAt(tok.expires_in),
        refresh_expires_at: new Date(Date.now() + REFRESH_LIFETIME_MS),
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

/** Token còn dưới 10 phút thì làm mới trước khi gọi */
async function fresh(account: SocialAccountRow): Promise<SocialAccountRow> {
  const exp = account.token_expires_at ? new Date(account.token_expires_at).getTime() : 0
  return exp - Date.now() < 10 * 60 * 1000 ? refreshZaloToken(account) : account
}

// ── Tin nhắn ─────────────────────────────────────────────────────────────────

export async function sendZaloMessage(account: SocialAccountRow, userId: string, text: string): Promise<string | null> {
  const acc = await fresh(account)
  const r = await socialFetch<{ data?: { message_id?: string } }>(`${API}/v3.0/oa/message/cs`, {
    method: 'POST',
    headers: { access_token: acc.access_token },
    json: { recipient: { user_id: userId }, message: { text } },
  })
  return r.data?.message_id ?? null
}

const profileCache = new Map<string, { at: number; name: string | null; avatar: string | null }>()

async function fetchZaloUser(account: SocialAccountRow, userId: string) {
  const key = `${account.id}:${userId}`
  const hit = profileCache.get(key)
  if (hit && Date.now() - hit.at < 6 * 60 * 60 * 1000) return hit
  let out = { name: null as string | null, avatar: null as string | null }
  try {
    const acc = await fresh(account)
    const r = await socialFetch<{ data?: { display_name?: string; avatar?: string } }>(
      `${API}/v3.0/oa/user/detail?data=${encodeURIComponent(JSON.stringify({ user_id: userId }))}`,
      { headers: { access_token: acc.access_token } },
    )
    out = { name: r.data?.display_name ?? null, avatar: r.data?.avatar ?? null }
  } catch { /* người dùng chưa quan tâm OA thì có thể không đọc được hồ sơ */ }
  if (profileCache.size > 5_000) profileCache.clear()
  profileCache.set(key, { at: Date.now(), ...out })
  return out
}

// ── Bài viết OA ──────────────────────────────────────────────────────────────

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** Văn bản thuần → HTML đoạn văn cho thân bài viết Zalo */
function textToHtml(text: string): string {
  return text
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `<p>${escapeHtml(p).replace(/\n/g, '<br>')}</p>`)
    .join('')
}

/**
 * Đăng "Bài viết" lên trang OA. Bắt buộc có ảnh bìa (ảnh đầu tiên) và tiêu đề.
 * Dòng đầu của nội dung làm tiêu đề nếu bài không có tiêu đề riêng.
 */
export async function publishZaloArticle(
  account: SocialAccountRow,
  input: { title: string; content: string; imageUrls: string[]; link?: string | null },
): Promise<{ externalPostId: string; permalink: string | null }> {
  if (input.imageUrls.length === 0) throw new Error('Bài viết Zalo OA bắt buộc có ảnh bìa.')
  const acc = await fresh(account)
  const lines = input.content.trim().split('\n')
  const title = (input.title.trim() || lines[0] || 'Bài viết').slice(0, 150)
  const description = input.content.replace(/\s+/g, ' ').trim().slice(0, 300)

  const body: Array<Record<string, unknown>> = [{ type: 'text', content: textToHtml(input.content) }]
  for (const url of input.imageUrls.slice(1, 10)) body.push({ type: 'image', url })
  if (input.link) body.push({ type: 'text', content: `<p><a href="${escapeHtml(input.link)}">${escapeHtml(input.link)}</a></p>` })

  const created = await socialFetch<{ data: { token: string } }>(`${API}/v2.0/article/create`, {
    method: 'POST',
    headers: { access_token: acc.access_token },
    json: {
      type: 'normal', title, author: account.name.slice(0, 50), description,
      cover: { cover_type: 'photo', photo_url: input.imageUrls[0], status: 'show' },
      body, status: 'show', comment: 'show',
    },
  })

  // Zalo xử lý bất đồng bộ: `create` trả token, `verify` trả id khi xử lý xong
  const deadline = Date.now() + 45_000
  let lastErr: unknown = null
  while (Date.now() < deadline) {
    try {
      const v = await socialFetch<{ data?: { id?: string } }>(`${API}/v2.0/article/verify`, {
        method: 'POST',
        headers: { access_token: acc.access_token },
        json: { token: created.data.token },
      })
      if (v.data?.id) return { externalPostId: String(v.data.id), permalink: null }
    } catch (err) {
      lastErr = err
    }
    await new Promise((r) => setTimeout(r, 3_000))
  }
  // Bài đã được Zalo nhận; chỉ là chưa xác nhận xong trong 45 giây
  console.warn('[Social] Zalo chưa xác nhận bài viết:', lastErr ? errorText(lastErr) : 'hết thời gian chờ')
  return { externalPostId: `token:${created.data.token}`, permalink: null }
}

// ── Webhook ──────────────────────────────────────────────────────────────────

/**
 * Header `X-ZEvent-Signature: mac=<hex>` với
 * mac = sha256(appId + rawBody + timestamp + OA secret key).
 */
export function verifyZaloSignature(rawBody: string, header: string | undefined, appId: string, timestamp: string, oaSecret: string): boolean {
  if (!header || !oaSecret) return false
  const got = header.replace(/^mac=/, '').trim()
  const expected = crypto.createHash('sha256').update(appId + rawBody + timestamp + oaSecret).digest('hex')
  const a = Buffer.from(got)
  const b = Buffer.from(expected)
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

export async function handleZaloWebhook(body: any): Promise<void> {
  const ev = String(body?.event_name ?? '')
  const fromUser = ev.startsWith('user_send_')
  const fromOa = ev.startsWith('oa_send_')
  if (!fromUser && !fromOa) return // follow, user_seen_message, …

  const oaId = String(fromUser ? body.recipient?.id : body.sender?.id)
  const userId = String(fromUser ? body.sender?.id : body.recipient?.id)
  const account = await findAccount('zalo', oaId)
  if (!account || !account.is_active || !userId) return

  const msg = body.message ?? {}
  const profile = fromUser ? await fetchZaloUser(account, userId) : { name: null, avatar: null }
  await ingest({
    accountId: account.id, kind: 'message', conversationExternalId: userId, live: true,
    participant: { id: userId, name: profile.name, avatar: profile.avatar },
    message: {
      externalId: msg.msg_id ? String(msg.msg_id) : null,
      direction: fromUser ? 'in' : 'out',
      senderId: String(body.sender?.id ?? ''),
      senderName: fromUser ? profile.name : account.name,
      text: msg.text ?? (ev === 'user_send_sticker' ? '[Sticker]' : ''),
      attachments: (msg.attachments ?? []).map((a: any) => ({ type: String(a.type ?? 'file'), url: a.payload?.url ?? a.payload?.thumbnail ?? null })),
      sentAt: body.timestamp ? new Date(Number(body.timestamp)) : new Date(),
    },
  })
}

// ── Đồng bộ thủ công ─────────────────────────────────────────────────────────

export async function syncZaloAccount(account: SocialAccountRow): Promise<{ messages: number; comments: number }> {
  const acc = await fresh(account)
  const headers = { access_token: acc.access_token }
  const recent = await socialFetch<{ data?: any[] }>(
    `${API}/v2.0/oa/listrecentchat?data=${encodeURIComponent(JSON.stringify({ offset: 0, count: 10 }))}`,
    { headers },
  )
  const users = new Map<string, { name: string | null; avatar: string | null }>()
  for (const m of recent.data ?? []) {
    const fromOa = String(m.from_id) === acc.external_id
    const uid = String(fromOa ? m.to_id : m.from_id)
    if (!users.has(uid)) {
      users.set(uid, {
        name: (fromOa ? m.to_display_name : m.from_display_name) ?? null,
        avatar: (fromOa ? m.to_avatar : m.from_avatar) ?? null,
      })
    }
  }

  let count = 0
  for (const [uid, who] of users) {
    const conv = await socialFetch<{ data?: any[] }>(
      `${API}/v2.0/oa/conversation?data=${encodeURIComponent(JSON.stringify({ user_id: uid, offset: 0, count: 10 }))}`,
      { headers },
    )
    for (const m of [...(conv.data ?? [])].reverse()) {
      const fromOa = String(m.from_id) === acc.external_id
      const res = await ingest({
        accountId: acc.id, kind: 'message', conversationExternalId: uid,
        participant: { id: uid, name: who.name, avatar: who.avatar },
        message: {
          externalId: m.message_id ? String(m.message_id) : null,
          direction: fromOa ? 'out' : 'in',
          senderId: String(m.from_id ?? ''),
          senderName: fromOa ? acc.name : who.name,
          text: typeof m.message === 'string' ? m.message : '',
          attachments: m.url ? [{ type: String(m.type ?? 'file'), url: m.url }] : [],
          sentAt: m.time ? new Date(Number(m.time)) : new Date(),
        },
      })
      if (res.inserted) count++
    }
  }
  noteAccountError(acc.id, null)
  return { messages: count, comments: 0 }
}
