/**
 * YouTube — Google OAuth 2.0 + YouTube Data API v3.
 *
 * ⚠️ Những giới hạn của Google, không phải của hệ thống:
 *   · Dự án Google Cloud CHƯA qua kiểm duyệt (audit) "YouTube API Services" thì
 *     mọi video tải lên bằng API bị KHOÁ ở chế độ riêng tư, dù gửi `public`.
 *   · OAuth consent screen để ở trạng thái "Testing" thì refresh token CHẾT SAU
 *     7 NGÀY ⇒ phải chuyển sang "In production" (chưa cần Google xác minh vẫn
 *     dùng được cho chính chủ, chỉ hiện cảnh báo "app chưa xác minh" lúc cấp quyền).
 *   · Hạn mức mặc định 10.000 đơn vị/ngày; mỗi lần tải video tốn 1.600 ⇒ ~6 video/ngày.
 *     Đồng bộ bình luận tốn ~1 đơn vị/lượt gọi — cron 15 phút dùng ~1.000/ngày.
 *   · access_token sống 1 giờ ⇒ làm mới ngay trước khi gọi (`fresh()`); refresh
 *     token KHÔNG đổi sau mỗi lần làm mới (khác Zalo/X).
 *   · Không có webhook bình luận ⇒ cron kéo về mỗi 15 phút.
 */
import { socialFetch, socialFetchWithHeaders, errorText, SocialApiError } from './http'
import { getSocialConfig, oauthRedirectUri } from './config'
import {
  upsertAccount, noteAccountError, refreshOnce, tokenExpiring, type SocialAccountRow,
} from './accounts'
import { ingest } from './inbox'

const API = 'https://www.googleapis.com/youtube/v3'
const UPLOAD = 'https://www.googleapis.com/upload/youtube/v3/videos'
const TOKEN_URL = 'https://oauth2.googleapis.com/token'
/** upload: tải video · force-ssl: đọc kênh, đọc/trả lời/kiểm duyệt bình luận */
export const YOUTUBE_SCOPES = ['https://www.googleapis.com/auth/youtube.upload', 'https://www.googleapis.com/auth/youtube.force-ssl']

/** Video nặng hơn thế này thì bỏ — luồng tải đi thẳng từ URL nguồn sang Google, nhưng cả lượt đăng bị giữ suốt thời gian đó */
const MAX_VIDEO_BYTES = 2 * 1024 * 1024 * 1024
const UPLOAD_TIMEOUT_MS = 15 * 60 * 1000

export async function youtubeAuthUrl(state: string): Promise<string> {
  const cfg = await getSocialConfig()
  if (!cfg.YOUTUBE_CLIENT_ID || !cfg.YOUTUBE_CLIENT_SECRET) {
    throw new Error('Chưa nhập YOUTUBE_CLIENT_ID / YOUTUBE_CLIENT_SECRET ở "Cài đặt ứng dụng".')
  }
  const p = new URLSearchParams({
    client_id: cfg.YOUTUBE_CLIENT_ID,
    redirect_uri: oauthRedirectUri('youtube'),
    response_type: 'code',
    scope: YOUTUBE_SCOPES.join(' '),
    // offline + consent: Google CHỈ trả refresh_token ở lần cấp quyền có prompt=consent
    access_type: 'offline',
    prompt: 'consent select_account',
    include_granted_scopes: 'true',
    state,
  })
  return `https://accounts.google.com/o/oauth2/v2/auth?${p}`
}

interface GoogleToken { access_token: string; expires_in: number; refresh_token?: string }

export async function connectYoutubeFromCode(code: string, userId: number | null) {
  const cfg = await getSocialConfig()
  const tok = await socialFetch<GoogleToken>(TOKEN_URL, {
    method: 'POST',
    form: {
      code, client_id: cfg.YOUTUBE_CLIENT_ID, client_secret: cfg.YOUTUBE_CLIENT_SECRET,
      redirect_uri: oauthRedirectUri('youtube'), grant_type: 'authorization_code',
    },
  })
  const r = await socialFetch<{ items?: Array<{ id: string; snippet: any; contentDetails?: any }> }>(
    `${API}/channels?part=snippet,contentDetails&mine=true`,
    { headers: { Authorization: `Bearer ${tok.access_token}` } },
  )
  const items = r.items ?? []
  if (items.length === 0) {
    throw new Error('Tài khoản Google này chưa có kênh YouTube — tạo kênh trên youtube.com trước rồi kết nối lại.')
  }
  const warnings: string[] = []
  if (!tok.refresh_token) {
    warnings.push('Google không cấp refresh token — token sẽ hết hạn sau 1 giờ. Gỡ quyền của app tại myaccount.google.com/permissions rồi kết nối lại.')
  }
  for (const ch of items) {
    await upsertAccount({
      platform: 'youtube', external_id: ch.id,
      name: ch.snippet?.title || 'YouTube',
      username: ch.snippet?.customUrl ? String(ch.snippet.customUrl).replace(/^@/, '') : null,
      avatar_url: ch.snippet?.thumbnails?.default?.url ?? null,
      access_token: tok.access_token, refresh_token: tok.refresh_token ?? null,
      token_expires_at: new Date(Date.now() + tok.expires_in * 1000),
      meta: { uploads_playlist: ch.contentDetails?.relatedPlaylists?.uploads ?? null },
      connected_by: userId,
    })
  }
  return { saved: items.length, warnings }
}

export function refreshYoutubeToken(account: SocialAccountRow): Promise<SocialAccountRow> {
  return refreshOnce(account, 'YouTube', async () => {
    if (!account.refresh_token) throw new Error('Thiếu refresh token — bấm "Kết nối lại" YouTube.')
    const cfg = await getSocialConfig()
    const tok = await socialFetch<GoogleToken>(TOKEN_URL, {
      method: 'POST',
      form: {
        client_id: cfg.YOUTUBE_CLIENT_ID, client_secret: cfg.YOUTUBE_CLIENT_SECRET,
        refresh_token: account.refresh_token, grant_type: 'refresh_token',
      },
    })
    return { access_token: tok.access_token, token_expires_at: new Date(Date.now() + tok.expires_in * 1000) }
  })
}

async function fresh(account: SocialAccountRow): Promise<SocialAccountRow> {
  return tokenExpiring(account) ? refreshYoutubeToken(account) : account
}

const auth = (a: SocialAccountRow) => ({ Authorization: `Bearer ${a.access_token}` })

// ── Đăng video ───────────────────────────────────────────────────────────────

/** YouTube từ chối dấu < > trong tiêu đề/mô tả ("invalidTitle"/"invalidDescription") */
const clean = (s: string) => s.replace(/[<>]/g, '')

export async function publishYoutube(
  account: SocialAccountRow,
  input: { title: string; description: string; videoUrl: string | null },
): Promise<{ externalPostId: string; permalink: string; note?: string }> {
  if (!input.videoUrl) throw new Error('YouTube bắt buộc có link video (.mp4).')
  const acc = await fresh(account)
  const cfg = await getSocialConfig()
  const privacy = ['public', 'unlisted', 'private'].includes(cfg.YOUTUBE_PRIVACY_STATUS) ? cfg.YOUTUBE_PRIVACY_STATUS : 'public'

  // Đọc video nguồn trước: cần Content-Length để mở phiên tải lên
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), UPLOAD_TIMEOUT_MS)
  try {
    const src = await fetch(input.videoUrl, { signal: ctrl.signal })
    if (!src.ok || !src.body) throw new Error(`Không tải được video nguồn (${src.status}): ${input.videoUrl}`)
    const type = src.headers.get('content-type') || 'video/mp4'
    if (!type.startsWith('video/') && type !== 'application/octet-stream') {
      throw new Error(`Link video không trả về video (${type}). Dùng link tải trực tiếp tệp .mp4, không phải trang xem video.`)
    }
    const length = Number(src.headers.get('content-length') || 0)
    // Phiên tải lên một-lượt của Google cần biết trước kích thước
    if (!length) throw new Error('Máy chủ chứa video không báo kích thước tệp — dùng link tải trực tiếp tệp .mp4.')
    if (length > MAX_VIDEO_BYTES) throw new Error('Video quá 2GB.')

    const title = clean(input.title).trim().slice(0, 100) || 'Video Nocovy'
    const init = await socialFetchWithHeaders(`${UPLOAD}?uploadType=resumable&part=snippet,status`, {
      method: 'POST',
      headers: {
        ...auth(acc),
        'X-Upload-Content-Type': type.startsWith('video/') ? type : 'video/mp4',
        ...(length ? { 'X-Upload-Content-Length': String(length) } : {}),
      },
      json: {
        // categoryId 26 = "Howto & Style" — gần nhất với nội dung sức khoẻ/hướng dẫn dùng
        snippet: { title, description: clean(input.description).slice(0, 5000), categoryId: '26' },
        status: { privacyStatus: privacy, selfDeclaredMadeForKids: false },
      },
    })
    const location = init.headers.get('location')
    if (!location) throw new Error('YouTube không trả về địa chỉ tải lên.')

    // Truyền thẳng luồng từ nguồn sang Google — không giữ cả video trong RAM
    const up = await fetch(location, {
      method: 'PUT',
      headers: { ...auth(acc), 'Content-Type': type, ...(length ? { 'Content-Length': String(length) } : {}) },
      body: src.body,
      signal: ctrl.signal,
      // Node bắt buộc khai `duplex` khi body là stream
      duplex: 'half',
    } as RequestInit)
    const text = await up.text()
    let body: any = null
    try { body = JSON.parse(text) } catch { /* không phải JSON */ }
    if (!up.ok || !body?.id) {
      throw new SocialApiError(`[${up.status}] ${body?.error?.message ?? text.slice(0, 300) ?? 'Tải video lên YouTube thất bại'}`, up.status)
    }
    return {
      externalPostId: String(body.id),
      permalink: `https://www.youtube.com/watch?v=${body.id}`,
      note: privacy !== 'public'
        ? `Video đăng ở chế độ ${privacy === 'unlisted' ? '"Không công khai"' : '"Riêng tư"'} theo cài đặt YOUTUBE_PRIVACY_STATUS.`
        : 'Nếu dự án Google Cloud chưa qua kiểm duyệt API, YouTube sẽ tự khoá video ở chế độ riêng tư — kiểm tra trong YouTube Studio.',
    }
  } catch (err: any) {
    if (err?.name === 'AbortError') throw new Error(`Tải video quá ${UPLOAD_TIMEOUT_MS / 60_000} phút — dùng video nhẹ hơn.`)
    throw err
  } finally {
    clearTimeout(timer)
  }
}

// ── Bình luận ────────────────────────────────────────────────────────────────

export async function replyYoutubeComment(account: SocialAccountRow, parentId: string, text: string): Promise<string | null> {
  const acc = await fresh(account)
  const r = await socialFetch<{ id?: string }>(`${API}/comments?part=snippet`, {
    method: 'POST', headers: auth(acc),
    json: { snippet: { parentId, textOriginal: text } },
  })
  return r.id ?? null
}

/**
 * Ẩn = "giữ lại để xem xét" (heldForReview), xoá = "từ chối" (rejected).
 * API `comments.delete` chỉ xoá được bình luận CỦA CHÍNH KÊNH — bình luận của
 * khách phải đi đường kiểm duyệt.
 */
export async function moderateYoutubeComment(account: SocialAccountRow, commentId: string, status: 'heldForReview' | 'published' | 'rejected'): Promise<void> {
  const acc = await fresh(account)
  await socialFetch(`${API}/comments/setModerationStatus?id=${encodeURIComponent(commentId)}&moderationStatus=${status}`, {
    method: 'POST', headers: auth(acc),
  })
}

/** Bình luận dưới 10 video mới nhất của kênh */
export async function syncYoutubeAccount(account: SocialAccountRow, live = false): Promise<{ messages: number; comments: number }> {
  try {
    const acc = await fresh(account)
    const h = { headers: auth(acc) }
    let playlist = (acc.meta?.uploads_playlist as string | undefined) ?? null
    if (!playlist) {
      const ch = await socialFetch<{ items?: any[] }>(`${API}/channels?part=contentDetails&id=${acc.external_id}`, h)
      playlist = ch.items?.[0]?.contentDetails?.relatedPlaylists?.uploads ?? null
    }
    if (!playlist) return { messages: 0, comments: 0 }

    const pl = await socialFetch<{ items?: any[] }>(`${API}/playlistItems?part=snippet&maxResults=10&playlistId=${playlist}`, h)
    let count = 0
    for (const it of pl.items ?? []) {
      const videoId = it.snippet?.resourceId?.videoId
      if (!videoId) continue
      let threads: { items?: any[] }
      try {
        threads = await socialFetch(`${API}/commentThreads?part=snippet,replies&maxResults=50&order=time&videoId=${videoId}`, h)
      } catch (err) {
        // Video tắt bình luận ⇒ 403 commentsDisabled: bỏ qua video đó, không hỏng cả lượt
        if (err instanceof SocialApiError && err.status === 403) continue
        throw err
      }
      for (const th of threads.items ?? []) {
        const top = th.snippet?.topLevelComment
        if (!top?.id) continue
        for (const c of [top, ...(th.replies?.comments ?? [])]) {
          const s = c.snippet ?? {}
          const authorId = s.authorChannelId?.value ?? null
          const own = authorId === acc.external_id
          const res = await ingest({
            accountId: acc.id, kind: 'comment', conversationExternalId: String(top.id),
            externalPostId: videoId, postPermalink: `https://www.youtube.com/watch?v=${videoId}`,
            postExcerpt: it.snippet?.title ?? null,
            participant: c === top && !own ? { id: authorId, name: s.authorDisplayName ?? null, avatar: s.authorProfileImageUrl ?? null } : undefined,
            message: {
              externalId: String(c.id), direction: own ? 'out' : 'in',
              senderId: authorId, senderName: s.authorDisplayName ?? null,
              text: s.textOriginal ?? s.textDisplay ?? '',
              sentAt: s.publishedAt ? new Date(s.publishedAt) : new Date(),
            },
            live,
          })
          if (res.inserted) count++
        }
      }
    }
    noteAccountError(acc.id, null)
    return { messages: 0, comments: count }
  } catch (err) {
    noteAccountError(account.id, `Đồng bộ bình luận: ${errorText(err)}`)
    throw err
  }
}
