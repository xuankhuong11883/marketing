/**
 * Threads — Threads API của Meta (graph.threads.net).
 *
 * ⚠️ Khác Facebook/Instagram ở mấy chỗ dễ nhầm:
 *   · App ID/secret là của USE CASE "Threads API" trong Meta App — KHÁC META_APP_ID.
 *   · Token dài hạn sống 60 ngày, KHÔNG có refresh token: làm mới bằng chính
 *     access token (`th_refresh_token`), chỉ được khi token đã ≥ 24 giờ tuổi và
 *     chưa hết hạn ⇒ cron làm mới khi còn dưới 10 ngày. Server tắt quá 60 ngày
 *     thì phải "Kết nối lại".
 *   · Đăng = tạo container rồi publish. Ảnh/video do Threads TỰ TẢI từ URL ⇒ cần
 *     `BACKEND_URL` công khai; bài chữ thuần thì đăng được cả từ máy dev.
 *   · Không có webhook trả lời ổn định cho app chưa duyệt ⇒ cron kéo về mỗi 15 phút.
 *   · Không có API tin nhắn.
 */
import crypto from 'crypto'
import { socialFetch, errorText } from './http'
import { getSocialConfig, oauthRedirectUri } from './config'
import {
  upsertAccount, noteAccountError, refreshOnce, tokenExpiring, type SocialAccountRow,
} from './accounts'
import { ingest } from './inbox'

const GRAPH = 'https://graph.threads.net'
const API = `${GRAPH}/v1.0`
export const THREADS_SCOPES = ['threads_basic', 'threads_content_publish', 'threads_manage_replies', 'threads_read_replies']
const DAY = 24 * 60 * 60 * 1000

export async function threadsAuthUrl(state: string): Promise<string> {
  const cfg = await getSocialConfig()
  if (!cfg.THREADS_APP_ID || !cfg.THREADS_APP_SECRET) {
    throw new Error('Chưa nhập THREADS_APP_ID / THREADS_APP_SECRET ở "Cài đặt ứng dụng".')
  }
  const p = new URLSearchParams({
    client_id: cfg.THREADS_APP_ID,
    redirect_uri: oauthRedirectUri('threads'),
    scope: THREADS_SCOPES.join(','),
    response_type: 'code',
    state,
  })
  return `https://threads.net/oauth/authorize?${p}`
}

export async function connectThreadsFromCode(code: string, userId: number | null) {
  const cfg = await getSocialConfig()
  const short = await socialFetch<{ access_token: string; user_id: string | number }>(`${GRAPH}/oauth/access_token`, {
    method: 'POST',
    form: {
      client_id: cfg.THREADS_APP_ID, client_secret: cfg.THREADS_APP_SECRET,
      grant_type: 'authorization_code', redirect_uri: oauthRedirectUri('threads'), code,
    },
  })
  // Token ngắn hạn sống 1 giờ — đổi ngay sang token 60 ngày
  const long = await socialFetch<{ access_token: string; expires_in: number }>(
    `${GRAPH}/access_token?${new URLSearchParams({ grant_type: 'th_exchange_token', client_secret: cfg.THREADS_APP_SECRET, access_token: short.access_token })}`,
  )
  const me = await socialFetch<{ id: string; username?: string; name?: string; threads_profile_picture_url?: string }>(
    `${API}/me?fields=id,username,name,threads_profile_picture_url&access_token=${encodeURIComponent(long.access_token)}`,
  )
  await upsertAccount({
    platform: 'threads', external_id: String(me.id || short.user_id),
    name: me.name || me.username || 'Threads', username: me.username ?? null,
    avatar_url: me.threads_profile_picture_url ?? null,
    access_token: long.access_token,
    token_expires_at: new Date(Date.now() + (long.expires_in || 60 * 86400) * 1000),
    connected_by: userId,
  })
  return { saved: 1, warnings: [] as string[] }
}

export function refreshThreadsToken(account: SocialAccountRow): Promise<SocialAccountRow> {
  return refreshOnce(account, 'Threads', async () => {
    const r = await socialFetch<{ access_token: string; expires_in: number }>(
      `${GRAPH}/refresh_access_token?grant_type=th_refresh_token&access_token=${encodeURIComponent(account.access_token)}`,
    )
    return { access_token: r.access_token, token_expires_at: new Date(Date.now() + (r.expires_in || 60 * 86400) * 1000) }
  })
}

async function fresh(account: SocialAccountRow): Promise<SocialAccountRow> {
  // Chỉ làm mới khi gần hết hạn — token chưa đủ 24 giờ tuổi thì Threads từ chối làm mới
  return tokenExpiring(account, 2 * DAY) ? refreshThreadsToken(account) : account
}

// ── Đăng bài ─────────────────────────────────────────────────────────────────

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function createContainer(acc: SocialAccountRow, params: Record<string, string | boolean | undefined>): Promise<string> {
  const r = await socialFetch<{ id: string }>(`${API}/${acc.external_id}/threads`, {
    method: 'POST', form: { ...params, access_token: acc.access_token },
  })
  return r.id
}

/** Threads khuyên chờ container xử lý xong (ảnh vài giây, video có thể cả phút) */
async function waitContainer(acc: SocialAccountRow, id: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const s = await socialFetch<{ status?: string; error_message?: string }>(
      `${API}/${id}?fields=status,error_message&access_token=${encodeURIComponent(acc.access_token)}`,
    )
    if (s.status === 'FINISHED' || s.status === 'PUBLISHED') return
    if (s.status === 'ERROR' || s.status === 'EXPIRED') {
      throw new Error(`Threads không xử lý được ảnh/video: ${s.error_message ?? s.status}. Kiểm tra BACKEND_URL có truy cập được từ Internet không.`)
    }
    await sleep(3_000)
  }
  throw new Error('Threads xử lý ảnh/video quá lâu — thử đăng lại sau ít phút.')
}

async function publishContainer(acc: SocialAccountRow, creationId: string): Promise<string> {
  const r = await socialFetch<{ id: string }>(`${API}/${acc.external_id}/threads_publish`, {
    method: 'POST', form: { creation_id: creationId, access_token: acc.access_token },
  })
  return r.id
}

export async function publishThreads(
  account: SocialAccountRow,
  input: { text: string; imageUrls: string[]; videoUrl?: string | null; link?: string | null },
): Promise<{ externalPostId: string; permalink: string | null }> {
  const acc = await fresh(account)
  let creationId: string
  if (input.videoUrl) {
    creationId = await createContainer(acc, { media_type: 'VIDEO', video_url: input.videoUrl, text: input.text })
    await waitContainer(acc, creationId, 120_000)
  } else if (input.imageUrls.length === 1) {
    creationId = await createContainer(acc, { media_type: 'IMAGE', image_url: input.imageUrls[0], text: input.text })
    await waitContainer(acc, creationId, 60_000)
  } else if (input.imageUrls.length > 1) {
    const children: string[] = []
    for (const url of input.imageUrls.slice(0, 20)) {
      children.push(await createContainer(acc, { media_type: 'IMAGE', image_url: url, is_carousel_item: true }))
    }
    for (const c of children) await waitContainer(acc, c, 60_000)
    creationId = await createContainer(acc, { media_type: 'CAROUSEL', children: children.join(','), text: input.text })
    await waitContainer(acc, creationId, 60_000)
  } else {
    // Bài chữ: link đi kèm thành thẻ xem trước (link_attachment chỉ nhận ở bài TEXT)
    creationId = await createContainer(acc, {
      media_type: 'TEXT', text: input.text,
      link_attachment: input.link && !input.text.includes(input.link) ? input.link : undefined,
    })
  }
  const id = await publishContainer(acc, creationId)
  let permalink: string | null = null
  try {
    const p = await socialFetch<{ permalink?: string }>(`${API}/${id}?fields=permalink&access_token=${encodeURIComponent(acc.access_token)}`)
    permalink = p.permalink ?? null
  } catch { /* bài đã lên — thiếu link xem bài không phải lỗi */ }
  return { externalPostId: id, permalink }
}

// ── Trả lời (bình luận) ──────────────────────────────────────────────────────

export async function replyThreadsComment(account: SocialAccountRow, replyToId: string, text: string): Promise<string | null> {
  const acc = await fresh(account)
  const creationId = await createContainer(acc, { media_type: 'TEXT', text, reply_to_id: replyToId })
  return publishContainer(acc, creationId)
}

export async function hideThreadsReply(account: SocialAccountRow, replyId: string, hidden: boolean): Promise<void> {
  const acc = await fresh(account)
  await socialFetch(`${API}/${replyId}/manage_reply`, {
    method: 'POST', form: { hide: hidden, access_token: acc.access_token },
  })
}

/**
 * Trả lời dưới 10 bài mới nhất. `/conversation` trả mọi tầng trả lời trải phẳng;
 * mỗi trả lời được quy về trả lời TẦNG MỘT của nó (= một hội thoại), giống cách
 * Facebook gom bình luận con vào bình luận gốc.
 */
export async function syncThreadsAccount(account: SocialAccountRow, live = false): Promise<{ messages: number; comments: number }> {
  try {
    const acc = await fresh(account)
    const tk = encodeURIComponent(acc.access_token)
    const posts = await socialFetch<{ data?: Array<{ id: string; text?: string; permalink?: string }> }>(
      `${API}/${acc.external_id}/threads?fields=id,text,permalink&limit=10&access_token=${tk}`,
    )
    let count = 0
    for (const post of posts.data ?? []) {
      const conv = await socialFetch<{ data?: any[] }>(
        `${API}/${post.id}/conversation?fields=id,text,username,timestamp,hide_status,replied_to,is_reply_owned_by_me&reverse=false&access_token=${tk}`,
      )
      const items = conv.data ?? []
      const parentOf = new Map(items.map((r) => [String(r.id), String(r.replied_to?.id ?? post.id)]))
      const rootOf = (id: string): string => {
        let cur = id
        for (let i = 0; i < 20; i++) {
          const parent = parentOf.get(cur)
          if (!parent || parent === post.id || !parentOf.has(parent)) return cur
          cur = parent
        }
        return cur
      }
      for (const r of items) {
        const root = rootOf(String(r.id))
        const own = Boolean(r.is_reply_owned_by_me) || r.username === acc.username
        const res = await ingest({
          accountId: acc.id, kind: 'comment', conversationExternalId: root,
          externalPostId: post.id, postPermalink: post.permalink ?? null, postExcerpt: post.text ?? null,
          participant: String(r.id) === root && !own ? { id: r.username ?? null, name: r.username ?? null } : undefined,
          message: {
            externalId: String(r.id), direction: own ? 'out' : 'in',
            senderId: r.username ?? null, senderName: r.username ?? null,
            text: r.text ?? '',
            isHidden: r.hide_status === 'HIDDEN',
            sentAt: r.timestamp ? new Date(r.timestamp) : new Date(),
          },
          live,
        })
        if (res.inserted) count++
      }
    }
    noteAccountError(acc.id, null)
    return { messages: 0, comments: count }
  } catch (err) {
    noteAccountError(account.id, `Đồng bộ trả lời: ${errorText(err)}`)
    throw err
  }
}

// ── Callback gỡ quyền / xoá dữ liệu (bắt buộc khai khi tạo app Threads) ──────

/** `signed_request` của Meta: base64url(chữ ký).base64url(JSON), ký HMAC-SHA256 bằng app secret */
export function parseSignedRequest(signed: string, secret: string): { user_id?: string } | null {
  const [sig, payload] = String(signed || '').split('.')
  if (!sig || !payload || !secret) return null
  const expected = crypto.createHmac('sha256', secret).update(payload).digest()
  const given = Buffer.from(sig, 'base64url')
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null
  try { return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) } catch { return null }
}
