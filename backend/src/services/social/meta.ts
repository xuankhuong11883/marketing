/**
 * Facebook Page + Instagram Business qua Meta Graph API.
 *
 * Một Meta App phục vụ cả hai. Kết nối = admin đăng nhập Facebook một lần, hệ
 * thống lấy MỌI Page họ quản lý (kèm tài khoản IG liên kết của từng Page) và
 * lưu Page access token. Page token lấy từ user token DÀI HẠN thì không hết hạn
 * (chỉ chết khi admin đổi mật khẩu / gỡ quyền app / rời vai trò Page).
 *
 * ⚠️ Quyền và App Review:
 *   · App ở chế độ Development: mọi thứ chạy được, NHƯNG chỉ với người có vai
 *     trò trong app (admin/developer/tester). Tin nhắn / bình luận của khách thật
 *     sẽ không về.
 *   · Muốn nhận tin của khách thật: xin Advanced Access cho `pages_messaging`,
 *     `pages_manage_engagement`, `pages_read_user_content`,
 *     `instagram_manage_messages`, `instagram_manage_comments` qua App Review +
 *     xác minh doanh nghiệp (Business Verification). Hướng dẫn từng bước nằm
 *     ngay trong CMS: /admin/mang-xa-hoi → "Hướng dẫn tạo ứng dụng".
 *
 * ⚠️ Luật 24 giờ (Messenger + Instagram): trả lời tự do chỉ trong 24h kể từ tin
 * CUỐI của khách. Từ 24h tới 7 ngày phải gắn tag `HUMAN_AGENT` (quyền riêng,
 * cũng phải xin qua App Review). Quá 7 ngày thì không nhắn được nữa — Meta trả
 * lỗi (#10) hoặc (#551).
 */
import crypto from 'crypto'
import { socialFetch, SocialApiError, errorText } from './http'
import { getSocialConfig, oauthRedirectUri, firstCommentText } from './config'
import {
  upsertAccount, findAccount, setWebhookOk, noteAccountError,
  type SocialAccountRow,
} from './accounts'
import { ingest } from './inbox'

export const GRAPH_VERSION = 'v23.0'
const GRAPH = `https://graph.facebook.com/${GRAPH_VERSION}`

export const META_SCOPES = [
  'pages_show_list',
  'pages_read_engagement',
  'pages_manage_posts',
  'pages_manage_metadata',     // đăng ký webhook cho Page
  'pages_messaging',
  'pages_read_user_content',   // đọc bình luận của người dùng
  'pages_manage_engagement',   // trả lời / ẩn / xoá bình luận
  'business_management',
  'instagram_basic',
  'instagram_content_publish',
  'instagram_manage_comments',
  'instagram_manage_messages',
]

const DAY = 24 * 60 * 60 * 1000

// ── OAuth ────────────────────────────────────────────────────────────────────

export async function metaAuthUrl(state: string): Promise<string> {
  const cfg = await getSocialConfig()
  if (!cfg.META_APP_ID || !cfg.META_APP_SECRET) {
    throw new Error('Chưa nhập META_APP_ID / META_APP_SECRET ở "Cài đặt ứng dụng".')
  }
  const p = new URLSearchParams({
    client_id:     cfg.META_APP_ID,
    redirect_uri:  oauthRedirectUri('facebook'),
    state,
    response_type: 'code',
    scope:         META_SCOPES.join(','),
  })
  return `https://www.facebook.com/${GRAPH_VERSION}/dialog/oauth?${p}`
}

interface MePage {
  id:           string
  name:         string
  access_token: string
  picture?:     { data?: { url?: string } }
  instagram_business_account?: { id: string; username?: string; name?: string; profile_picture_url?: string }
}

/**
 * Đổi `code` lấy token, rồi lưu mọi Page + IG liên kết. Trả số tài khoản đã lưu
 * và các cảnh báo (vd đăng ký webhook hỏng) để trang CMS hiện ra.
 */
export async function connectMetaFromCode(code: string, userId: number | null) {
  const cfg = await getSocialConfig()
  const short = await socialFetch<{ access_token: string }>(
    `${GRAPH}/oauth/access_token?${new URLSearchParams({
      client_id: cfg.META_APP_ID, client_secret: cfg.META_APP_SECRET,
      redirect_uri: oauthRedirectUri('facebook'), code,
    })}`,
  )
  // Đổi sang user token dài hạn — Page token lấy từ token NGẮN hạn cũng chết sau ~1 giờ
  const long = await socialFetch<{ access_token: string }>(
    `${GRAPH}/oauth/access_token?${new URLSearchParams({
      grant_type: 'fb_exchange_token', client_id: cfg.META_APP_ID,
      client_secret: cfg.META_APP_SECRET, fb_exchange_token: short.access_token,
    })}`,
  )

  const pages: MePage[] = []
  let next: string | null = `${GRAPH}/me/accounts?${new URLSearchParams({
    fields: 'id,name,access_token,picture{url},instagram_business_account{id,username,name,profile_picture_url}',
    limit: '100',
    access_token: long.access_token,
  })}`
  while (next && pages.length < 500) {
    const page: { data: MePage[]; paging?: { next?: string } } = await socialFetch(next)
    pages.push(...(page.data ?? []))
    next = page.paging?.next ?? null
  }

  if (pages.length === 0) {
    throw new Error('Tài khoản Facebook này không quản lý Page nào, hoặc bạn đã bỏ chọn hết Page trong hộp thoại cấp quyền.')
  }

  const warnings: string[] = []
  let saved = 0
  for (const pg of pages) {
    const fb = await upsertAccount({
      platform: 'facebook', external_id: pg.id, name: pg.name,
      avatar_url: pg.picture?.data?.url ?? null, access_token: pg.access_token,
      token_expires_at: null, connected_by: userId,
    })
    saved++
    try {
      await subscribePageWebhooks(fb)
    } catch (err) {
      warnings.push(`${pg.name}: chưa đăng ký được webhook — ${errorText(err)}`)
    }

    const ig = pg.instagram_business_account
    if (ig?.id) {
      await upsertAccount({
        platform: 'instagram', external_id: ig.id,
        name: ig.name || ig.username || pg.name, username: ig.username ?? null,
        avatar_url: ig.profile_picture_url ?? null,
        // IG dùng chính Page token; nhắn tin IG cũng gọi qua id của Page
        access_token: pg.access_token, token_expires_at: null,
        meta: { page_id: pg.id, page_name: pg.name }, connected_by: userId,
      })
      saved++
    }
  }
  return { saved, warnings }
}

/** Đăng ký Page nhận webhook của app. Thiếu bước này thì cấu hình webhook ở App Dashboard cũng không có sự kiện nào về. */
export async function subscribePageWebhooks(account: SocialAccountRow): Promise<void> {
  try {
    await socialFetch(`${GRAPH}/${account.external_id}/subscribed_apps`, {
      method: 'POST',
      form: {
        subscribed_fields: 'messages,message_echoes,messaging_postbacks,feed',
        access_token: account.access_token,
      },
    })
    await setWebhookOk(account.id, true)
  } catch (err) {
    await setWebhookOk(account.id, false)
    throw err
  }
}

// ── Đăng bài ─────────────────────────────────────────────────────────────────

export interface PublishResult {
  externalPostId: string
  permalink:      string | null
}

/**
 * Thả link vào bình luận đầu tiên của bài (Page hoặc IG — cùng endpoint Graph).
 * Không bao giờ ném lỗi: bài chính đã lên, thiếu quyền bình luận chỉ làm mất link.
 */
async function postLinkComment(objectId: string, token: string, link: string): Promise<void> {
  try {
    await socialFetch(`${GRAPH}/${objectId}/comments?access_token=${encodeURIComponent(token)}`, {
      method: 'POST',
      json: { message: firstCommentText(link) },
    })
  } catch (err) {
    console.warn(`[Social] Không thả được link vào bình luận đầu tiên của ${objectId}:`, errorText(err))
  }
}

export async function publishFacebook(
  account: SocialAccountRow,
  input: { message: string; link?: string | null; images: Buffer[]; videoUrl?: string | null },
): Promise<PublishResult> {
  const token = account.access_token
  const pageId = account.external_id
  let postId: string

  // Tối ưu thuật toán Facebook: Đăng bài chính KHÔNG nhồi link vào caption (giữ 100% reach tự nhiên),
  // sau đó tự động thả Link tiếp thị liên kết vào Bình luận đầu tiên (First Comment) ngay dưới bài đăng!
  if (input.videoUrl) {
    const r = await socialFetch<{ id: string }>(`${GRAPH}/${pageId}/videos?access_token=${encodeURIComponent(token)}`, {
      method: 'POST',
      json: { file_url: input.videoUrl, description: input.message },
      timeoutMs: 120_000,
    })
    postId = r.id
  } else if (input.images.length === 0) {
    const r = await socialFetch<{ id: string }>(`${GRAPH}/${pageId}/feed?access_token=${encodeURIComponent(token)}`, {
      method: 'POST',
      json: { message: input.message },
    })
    postId = r.id
  } else {
    if (input.images.length === 1) {
      const r = await uploadFacebookPhoto(pageId, token, input.images[0], { caption: input.message, published: true })
      postId = r.post_id ?? r.id
    } else {
      // Nhiều ảnh: tải từng ảnh lên ở trạng thái chưa đăng rồi gắn vào một bài feed
      const ids: string[] = []
      for (const img of input.images.slice(0, 30)) {
        const r = await uploadFacebookPhoto(pageId, token, img, { published: false })
        ids.push(r.id)
      }
      const r = await socialFetch<{ id: string }>(`${GRAPH}/${pageId}/feed?access_token=${encodeURIComponent(token)}`, {
        method: 'POST',
        json: { message: input.message, attached_media: ids.map((id) => ({ media_fbid: id })) },
      })
      postId = r.id
    }
  }

  if (input.link && postId) await postLinkComment(postId, token, input.link)


  let permalink: string | null = null
  try {
    const r = await socialFetch<{ permalink_url?: string }>(
      `${GRAPH}/${postId}?fields=permalink_url&access_token=${encodeURIComponent(token)}`,
    )
    permalink = r.permalink_url ?? null
  } catch { /* bài đã lên — thiếu link chỉ là bất tiện */ }
  return { externalPostId: postId, permalink: permalink ?? `https://www.facebook.com/${postId}` }
}

async function uploadFacebookPhoto(
  pageId: string, token: string, image: Buffer,
  opts: { caption?: string; published: boolean },
): Promise<{ id: string; post_id?: string }> {
  const form = new FormData()
  form.set('source', new Blob([new Uint8Array(image)], { type: 'image/jpeg' }), 'photo.jpg')
  form.set('published', String(opts.published))
  if (opts.caption) form.set('caption', opts.caption)
  form.set('access_token', token)
  return socialFetch(`${GRAPH}/${pageId}/photos`, { method: 'POST', body: form, timeoutMs: 90_000 })
}

/**
 * Instagram: tạo "container" từ URL ảnh/video công khai → chờ xử lý → publish.
 * Hỗ trợ:
 *   - Video (`videoUrl`) → đăng dưới dạng Instagram Reels (`media_type: 'REELS'`)
 *   - 1 ảnh → bài ảnh đơn
 *   - 2–10 ảnh → Carousel trượt ngang
 */
export async function publishInstagram(
  account: SocialAccountRow,
  input: { caption: string; imageUrls: string[]; videoUrl?: string | null; link?: string | null },
): Promise<PublishResult> {
  if (!input.videoUrl && input.imageUrls.length === 0) {
    throw new Error('Instagram bắt buộc có ít nhất 1 ảnh hoặc 1 video.')
  }
  const token = encodeURIComponent(account.access_token)
  const igId = account.external_id
  const urls = input.imageUrls.slice(0, 10)

  let creationId: string
  if (input.videoUrl) {
    const r = await socialFetch<{ id: string }>(`${GRAPH}/${igId}/media?access_token=${token}`, {
      method: 'POST',
      json: { media_type: 'REELS', video_url: input.videoUrl, caption: input.caption },
    })
    creationId = r.id
  } else if (urls.length === 1) {
    const r = await socialFetch<{ id: string }>(`${GRAPH}/${igId}/media?access_token=${token}`, {
      method: 'POST', json: { image_url: urls[0], caption: input.caption },
    })
    creationId = r.id
  } else {
    const children: string[] = []
    for (const url of urls) {
      const r = await socialFetch<{ id: string }>(`${GRAPH}/${igId}/media?access_token=${token}`, {
        method: 'POST', json: { image_url: url, is_carousel_item: true },
      })
      children.push(r.id)
    }
    for (const c of children) await waitInstagramContainer(c, token)
    const r = await socialFetch<{ id: string }>(`${GRAPH}/${igId}/media?access_token=${token}`, {
      method: 'POST', json: { media_type: 'CAROUSEL', children: children.join(','), caption: input.caption },
    })
    creationId = r.id
  }

  await waitInstagramContainer(creationId, token)
  const pub = await socialFetch<{ id: string }>(`${GRAPH}/${igId}/media_publish?access_token=${token}`, {
    method: 'POST', json: { creation_id: creationId },
  })

  if (input.link && pub.id) await postLinkComment(pub.id, account.access_token, input.link)


  let permalink: string | null = null
  try {
    const r = await socialFetch<{ permalink?: string }>(`${GRAPH}/${pub.id}?fields=permalink&access_token=${token}`)
    permalink = r.permalink ?? null
  } catch { /* như trên */ }
  return { externalPostId: pub.id, permalink }
}

/** Container IG xử lý bất đồng bộ — publish khi chưa FINISHED là lỗi (#9007) */
async function waitInstagramContainer(id: string, token: string): Promise<void> {
  const deadline = Date.now() + 60_000
  while (Date.now() < deadline) {
    const r = await socialFetch<{ status_code?: string; status?: string }>(
      `${GRAPH}/${id}?fields=status_code,status&access_token=${token}`,
    )
    if (r.status_code === 'FINISHED' || r.status_code === 'PUBLISHED') return
    if (r.status_code === 'ERROR' || r.status_code === 'EXPIRED') {
      throw new Error(`Instagram không xử lý được ảnh (${r.status || r.status_code}). Thường do Meta không tải được ảnh từ URL công khai, hoặc ảnh sai định dạng.`)
    }
    await new Promise((r2) => setTimeout(r2, 2_000))
  }
  throw new Error('Instagram xử lý ảnh quá 60 giây — thử đăng lại sau.')
}

// ── Tin nhắn & bình luận ─────────────────────────────────────────────────────

/** Id Page dùng để gọi API nhắn tin — IG nhắn qua chính Page liên kết */
function messagingPageId(account: SocialAccountRow): string {
  return account.platform === 'instagram' ? String(account.meta?.page_id ?? '') : account.external_id
}

export async function sendMetaMessage(
  account: SocialAccountRow,
  recipientId: string,
  text: string,
  lastInboundAt: Date | null,
): Promise<string | null> {
  const pageId = messagingPageId(account)
  if (!pageId) throw new Error('Tài khoản Instagram này thiếu Page liên kết — kết nối lại Facebook.')
  const age = lastInboundAt ? Date.now() - lastInboundAt.getTime() : 0
  if (lastInboundAt && age > 7 * DAY) {
    throw new Error('Khách nhắn lần cuối đã quá 7 ngày — Meta không cho Page nhắn tiếp. Chờ khách nhắn lại, hoặc liên hệ qua kênh khác.')
  }
  const body: Record<string, unknown> = {
    recipient: { id: recipientId },
    message:   { text },
    messaging_type: 'RESPONSE',
  }
  if (lastInboundAt && age > DAY) {
    body.messaging_type = 'MESSAGE_TAG'
    body.tag = 'HUMAN_AGENT'
  }
  const r = await socialFetch<{ message_id?: string }>(
    `${GRAPH}/${pageId}/messages?access_token=${encodeURIComponent(account.access_token)}`,
    { method: 'POST', json: body },
  )
  return r.message_id ?? null
}

/** Trả lời công khai dưới bình luận */
export async function replyMetaComment(account: SocialAccountRow, commentId: string, text: string): Promise<string | null> {
  const edge = account.platform === 'instagram' ? 'replies' : 'comments'
  const r = await socialFetch<{ id?: string }>(
    `${GRAPH}/${commentId}/${edge}?access_token=${encodeURIComponent(account.access_token)}`,
    { method: 'POST', json: { message: text } },
  )
  return r.id ?? null
}

/**
 * "Nhắn riêng" cho người bình luận (private reply) — dùng để gửi giá / tư vấn
 * mà không bàn công khai dưới bài. Meta chỉ cho MỘT lần mỗi bình luận, trong 7 ngày.
 */
export async function privateReplyMetaComment(account: SocialAccountRow, commentId: string, text: string): Promise<string | null> {
  const pageId = messagingPageId(account)
  const r = await socialFetch<{ message_id?: string }>(
    `${GRAPH}/${pageId}/messages?access_token=${encodeURIComponent(account.access_token)}`,
    { method: 'POST', json: { recipient: { comment_id: commentId }, message: { text } } },
  )
  return r.message_id ?? null
}

export async function hideMetaComment(account: SocialAccountRow, commentId: string, hidden: boolean): Promise<void> {
  const field = account.platform === 'instagram' ? { hide: hidden } : { is_hidden: hidden }
  await socialFetch(`${GRAPH}/${commentId}?access_token=${encodeURIComponent(account.access_token)}`, {
    method: 'POST', json: field,
  })
}

export async function deleteMetaComment(account: SocialAccountRow, commentId: string): Promise<void> {
  await socialFetch(`${GRAPH}/${commentId}?access_token=${encodeURIComponent(account.access_token)}`, { method: 'DELETE' })
}

// ── Hồ sơ người nhắn ─────────────────────────────────────────────────────────
// Webhook Messenger chỉ có PSID, không có tên. Cache trong bộ nhớ để một khách
// nhắn 20 tin không phải gọi Graph 20 lần.

const profileCache = new Map<string, { at: number; name: string | null; avatar: string | null }>()
const PROFILE_TTL_MS = 6 * 60 * 60 * 1000

async function fetchProfile(account: SocialAccountRow, userId: string): Promise<{ name: string | null; avatar: string | null }> {
  const key = `${account.id}:${userId}`
  const hit = profileCache.get(key)
  if (hit && Date.now() - hit.at < PROFILE_TTL_MS) return hit
  let out = { name: null as string | null, avatar: null as string | null }
  try {
    const fields = account.platform === 'instagram' ? 'name,username,profile_pic' : 'name,first_name,last_name,profile_pic'
    const r = await socialFetch<any>(`${GRAPH}/${userId}?fields=${fields}&access_token=${encodeURIComponent(account.access_token)}`)
    out = {
      name: r.name || r.username || [r.last_name, r.first_name].filter(Boolean).join(' ') || null,
      avatar: r.profile_pic ?? null,
    }
  } catch {
    // Không có quyền đọc hồ sơ (thường gặp khi app chưa được duyệt) — hiện "Khách" là đủ
  }
  if (profileCache.size > 5_000) profileCache.clear()
  profileCache.set(key, { at: Date.now(), ...out })
  return out
}

// ── Webhook ──────────────────────────────────────────────────────────────────

/** Header `X-Hub-Signature-256: sha256=<hex>` = HMAC-SHA256(app secret, raw body) */
export function verifyMetaSignature(rawBody: string, header: string | undefined, appSecret: string): boolean {
  if (!header || !appSecret) return false
  const expected = 'sha256=' + crypto.createHmac('sha256', appSecret).update(rawBody, 'utf8').digest('hex')
  const a = Buffer.from(header)
  const b = Buffer.from(expected)
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

/**
 * Xử lý một payload webhook của Meta. Không ném — webhook phải trả 200 nhanh,
 * Meta gửi lại nhiều lần rồi TẮT webhook của app nếu bị lỗi liên tục.
 */
export async function handleMetaWebhook(body: any): Promise<void> {
  const object = body?.object
  if (object !== 'page' && object !== 'instagram') return
  const platform = object === 'page' ? 'facebook' : 'instagram'

  for (const entry of body.entry ?? []) {
    try {
      const account = await findAccount(platform, String(entry.id))
      if (!account || !account.is_active) continue

      for (const ev of entry.messaging ?? []) await ingestMessagingEvent(account, ev)
      for (const ch of entry.changes ?? []) await ingestChange(account, ch)
    } catch (err) {
      console.error('[Social] Lỗi xử lý webhook Meta:', errorText(err))
    }
  }
}

async function ingestMessagingEvent(account: SocialAccountRow, ev: any): Promise<void> {
  const msg = ev?.message
  if (!msg || msg.is_deleted) return // delivery/read/reaction — không phải tin nhắn
  const isEcho = Boolean(msg.is_echo)
  const customerId = String(isEcho ? ev.recipient?.id : ev.sender?.id)
  if (!customerId || customerId === 'undefined') return

  const profile = isEcho ? { name: null, avatar: null } : await fetchProfile(account, customerId)
  await ingest({
    accountId: account.id,
    live: true,
    kind: 'message',
    conversationExternalId: customerId,
    participant: { id: customerId, name: profile.name, avatar: profile.avatar },
    message: {
      externalId: msg.mid ?? null,
      direction: isEcho ? 'out' : 'in',
      senderId: String(ev.sender?.id ?? ''),
      senderName: isEcho ? account.name : profile.name,
      text: msg.text ?? '',
      attachments: (msg.attachments ?? []).map((a: any) => ({ type: String(a.type ?? 'file'), url: a.payload?.url ?? null })),
      sentAt: ev.timestamp ? new Date(Number(ev.timestamp)) : new Date(),
    },
  })
}

async function ingestChange(account: SocialAccountRow, ch: any): Promise<void> {
  const v = ch?.value ?? {}

  // Facebook: field 'feed', item 'comment'
  if (account.platform === 'facebook' && ch.field === 'feed' && v.item === 'comment') {
    if (v.verb === 'remove') return
    const postId = String(v.post_id ?? '')
    const parentId = v.parent_id && v.parent_id !== postId ? String(v.parent_id) : null
    const fromId = String(v.from?.id ?? '')
    const isPage = fromId === account.external_id
    await ingest({
      accountId: account.id,
      live: true,
      kind: 'comment',
      conversationExternalId: parentId ?? String(v.comment_id),
      externalPostId: postId || null,
      postPermalink: v.post?.permalink_url ?? null,
      participant: isPage || parentId ? undefined : { id: fromId, name: v.from?.name ?? null },
      message: {
        externalId: String(v.comment_id),
        direction: isPage ? 'out' : 'in',
        senderId: fromId,
        senderName: v.from?.name ?? null,
        text: v.message ?? '',
        attachments: v.photo ? [{ type: 'image', url: v.photo }] : [],
        sentAt: v.created_time ? new Date(Number(v.created_time) * 1000) : new Date(),
      },
    })
    return
  }

  // Instagram: field 'comments'
  if (account.platform === 'instagram' && ch.field === 'comments') {
    const fromId = String(v.from?.id ?? '')
    const isOwn = fromId === account.external_id
    const parentId = v.parent_id ? String(v.parent_id) : null
    await ingest({
      accountId: account.id,
      live: true,
      kind: 'comment',
      conversationExternalId: parentId ?? String(v.id),
      externalPostId: v.media?.id ? String(v.media.id) : null,
      participant: isOwn || parentId ? undefined : { id: fromId, name: v.from?.username ?? null },
      message: {
        externalId: String(v.id),
        direction: isOwn ? 'out' : 'in',
        senderId: fromId,
        senderName: v.from?.username ?? null,
        text: v.text ?? '',
        sentAt: new Date(),
      },
    })
  }
}

// ── Đồng bộ thủ công ─────────────────────────────────────────────────────────
// Kéo hội thoại + bình luận gần đây bằng API. Dùng khi webhook chưa chạy (máy
// dev, app chưa cấu hình webhook) hoặc để lấp tin bị lỡ lúc server tắt.

export interface SyncResult { messages: number; comments: number }

export async function syncMetaAccount(account: SocialAccountRow, live = false): Promise<SyncResult> {
  const result: SyncResult = { messages: 0, comments: 0 }
  try {
    result.messages = await syncConversations(account, live)
  } catch (err) {
    noteAccountError(account.id, `Đồng bộ tin nhắn: ${errorText(err)}`)
    throw err
  }
  try {
    result.comments = account.platform === 'instagram'
      ? await syncInstagramComments(account, live)
      : await syncFacebookComments(account, live)
  } catch (err) {
    noteAccountError(account.id, `Đồng bộ bình luận: ${errorText(err)}`)
    throw err
  }
  noteAccountError(account.id, null)
  return result
}

async function syncConversations(account: SocialAccountRow, live = false): Promise<number> {
  const pageId = messagingPageId(account)
  const isIg = account.platform === 'instagram'
  const ownId = account.external_id
  const params = new URLSearchParams({
    fields: 'participants,updated_time,messages.limit(25){id,message,from,to,created_time,attachments}',
    limit: '25',
    access_token: account.access_token,
  })
  if (isIg) params.set('platform', 'instagram')
  const r = await socialFetch<{ data: any[] }>(`${GRAPH}/${pageId}/conversations?${params}`)
  let count = 0
  for (const conv of r.data ?? []) {
    const parts: any[] = conv.participants?.data ?? []
    const customer = parts.find((p) => String(p.id) !== ownId && String(p.id) !== pageId)
    if (!customer?.id) continue
    const name = customer.name || customer.username || null
    for (const m of [...(conv.messages?.data ?? [])].reverse()) {
      const fromId = String(m.from?.id ?? '')
      const out = fromId === ownId || fromId === pageId
      const sentAt = m.created_time ? new Date(m.created_time) : new Date()
      const isRecent = live && Date.now() - sentAt.getTime() < 60 * 60_000
      const res = await ingest({
        accountId: account.id, live: isRecent, kind: 'message', conversationExternalId: String(customer.id),
        participant: { id: String(customer.id), name },
        message: {
          externalId: String(m.id), direction: out ? 'out' : 'in',
          senderId: fromId, senderName: m.from?.name || m.from?.username || null,
          text: m.message ?? '',
          attachments: (m.attachments?.data ?? []).map((a: any) => ({
            type: a.mime_type?.startsWith('image/') ? 'image' : 'file',
            url: a.image_data?.url ?? a.file_url ?? null,
          })),
          sentAt,
        },
      })
      if (res.inserted) count++
    }
  }
  return count
}

async function syncFacebookComments(account: SocialAccountRow, live = false): Promise<number> {
  const params = new URLSearchParams({
    fields: 'id,message,permalink_url,comments.limit(50).order(reverse_chronological){id,from,message,created_time,is_hidden,comments.limit(25){id,from,message,created_time,is_hidden}}',
    limit: '10',
    access_token: account.access_token,
  })
  const r = await socialFetch<{ data: any[] }>(`${GRAPH}/${account.external_id}/published_posts?${params}`)
  let count = 0
  for (const post of r.data ?? []) {
    for (const c of post.comments?.data ?? []) {
      const all = [c, ...(c.comments?.data ?? [])]
      for (const item of all) {
        const fromId = String(item.from?.id ?? '')
        const isPage = fromId === account.external_id
        const sentAt = item.created_time ? new Date(item.created_time) : new Date()
        const isRecent = live && Date.now() - sentAt.getTime() < 60 * 60_000
        const res = await ingest({
          accountId: account.id, live: isRecent, kind: 'comment', conversationExternalId: String(c.id),
          externalPostId: String(post.id), postPermalink: post.permalink_url ?? null,
          postExcerpt: post.message ?? null,
          participant: item === c && !isPage ? { id: fromId || null, name: item.from?.name ?? null } : undefined,
          message: {
            externalId: String(item.id), direction: isPage ? 'out' : 'in',
            senderId: fromId || null, senderName: item.from?.name ?? null,
            text: item.message ?? '', isHidden: Boolean(item.is_hidden),
            sentAt,
          },
        })
        if (res.inserted) count++
      }
    }
  }
  return count
}

async function syncInstagramComments(account: SocialAccountRow, live = false): Promise<number> {
  const params = new URLSearchParams({
    fields: 'id,caption,permalink,comments.limit(50){id,text,username,from,timestamp,hidden,replies{id,text,username,from,timestamp,hidden}}',
    limit: '10',
    access_token: account.access_token,
  })
  const r = await socialFetch<{ data: any[] }>(`${GRAPH}/${account.external_id}/media?${params}`)
  let count = 0
  for (const media of r.data ?? []) {
    for (const c of media.comments?.data ?? []) {
      for (const item of [c, ...(c.replies?.data ?? [])]) {
        const fromId = String(item.from?.id ?? '')
        const isOwn = fromId === account.external_id || item.username === account.username
        const sentAt = item.timestamp ? new Date(item.timestamp) : new Date()
        const isRecent = live && Date.now() - sentAt.getTime() < 60 * 60_000
        const res = await ingest({
          accountId: account.id, live: isRecent, kind: 'comment', conversationExternalId: String(c.id),
          externalPostId: String(media.id), postPermalink: media.permalink ?? null,
          postExcerpt: media.caption ?? null,
          participant: item === c && !isOwn ? { id: fromId || null, name: item.username ?? null } : undefined,
          message: {
            externalId: String(item.id), direction: isOwn ? 'out' : 'in',
            senderId: fromId || null, senderName: item.username ?? null,
            text: item.text ?? '', isHidden: Boolean(item.hidden),
            sentAt,
          },
        })
        if (res.inserted) count++
      }
    }
  }
  return count
}

export { SocialApiError }

// ── Số liệu tương tác của bài đã đăng ────────────────────────────────────────
// Chỉ dùng các trường lâu đời, ổn định của Graph API (tổng cảm xúc / bình luận /
// chia sẻ, lượt thích IG). Các chỉ số "insights" (reach, impressions…) bị Meta
// đổi tên và khai tử liên tục, cần thêm quyền read_insights — chưa đáng đánh đổi.

export interface PostMetrics { reactions: number; comments: number; shares: number }

export async function fetchMetaPostMetrics(account: SocialAccountRow, externalPostId: string): Promise<PostMetrics> {
  const token = encodeURIComponent(account.access_token)
  if (account.platform === 'instagram') {
    const r = await socialFetch<{ like_count?: number; comments_count?: number }>(
      `${GRAPH}/${externalPostId}?fields=like_count,comments_count&access_token=${token}`,
    )
    return { reactions: r.like_count ?? 0, comments: r.comments_count ?? 0, shares: 0 }
  }
  const r = await socialFetch<{ shares?: { count?: number }; reactions?: { summary?: { total_count?: number } }; comments?: { summary?: { total_count?: number } } }>(
    `${GRAPH}/${externalPostId}?fields=shares,reactions.summary(total_count).limit(0),comments.summary(total_count).limit(0)&access_token=${token}`,
  )
  return {
    reactions: r.reactions?.summary?.total_count ?? 0,
    comments: r.comments?.summary?.total_count ?? 0,
    shares: r.shares?.count ?? 0,
  }
}
