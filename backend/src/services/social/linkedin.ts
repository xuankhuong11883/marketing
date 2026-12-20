/**
 * LinkedIn — OAuth 2.0 + Posts API (REST, có phiên bản).
 *
 * ⚠️ Những giới hạn của LinkedIn:
 *   · Sản phẩm "Share on LinkedIn" (tự cấp) chỉ cho đăng lên TRANG CÁ NHÂN
 *     (`w_member_social`). Đăng lên Company Page cần sản phẩm "Community
 *     Management API" — phải nộp đơn và được LinkedIn duyệt; duyệt xong thì
 *     thêm scope vào `LINKEDIN_SCOPES` và kết nối lại, các Page bạn quản trị tự hiện.
 *   · Token sống 60 ngày. Refresh token CHỈ cấp cho app đối tác đã duyệt ⇒ phần
 *     lớn trường hợp hết 60 ngày là phải bấm "Kết nối lại" (CMS báo trước).
 *   · Header `LinkedIn-Version` bắt buộc và mỗi phiên bản chỉ sống ~1 năm. Khi
 *     LinkedIn trả `426 NONEXISTENT_VERSION` thì nâng `LINKEDIN_VERSION` bên dưới.
 *   · Không có API bình luận / tin nhắn cho app loại này.
 */
import { socialFetch, socialFetchWithHeaders } from './http'
import { getSocialConfig, oauthRedirectUri } from './config'
import { upsertAccount, refreshOnce, tokenExpiring, type SocialAccountRow } from './accounts'

const OAUTH = 'https://www.linkedin.com/oauth/v2'
const REST = 'https://api.linkedin.com/rest'
/** YYYYMM — chưa đo với app thật; LinkedIn báo 426 khi phiên bản đã hết hạn */
export const LINKEDIN_VERSION = '202509'
const DEFAULT_SCOPES = 'openid profile w_member_social'

const restHeaders = (token: string) => ({
  Authorization: `Bearer ${token}`,
  'LinkedIn-Version': LINKEDIN_VERSION,
  'X-Restli-Protocol-Version': '2.0.0',
})

export async function linkedinAuthUrl(state: string): Promise<string> {
  const cfg = await getSocialConfig()
  if (!cfg.LINKEDIN_CLIENT_ID || !cfg.LINKEDIN_CLIENT_SECRET) {
    throw new Error('Chưa nhập LINKEDIN_CLIENT_ID / LINKEDIN_CLIENT_SECRET ở "Cài đặt ứng dụng".')
  }
  const p = new URLSearchParams({
    response_type: 'code',
    client_id: cfg.LINKEDIN_CLIENT_ID,
    redirect_uri: oauthRedirectUri('linkedin'),
    state,
    scope: (cfg.LINKEDIN_SCOPES || DEFAULT_SCOPES).replace(/,/g, ' ').replace(/\s+/g, ' ').trim(),
  })
  return `${OAUTH}/authorization?${p}`
}

interface LinkedInToken {
  access_token:              string
  expires_in:                number
  refresh_token?:            string
  refresh_token_expires_in?: number
  scope?:                    string
}

const tokenDates = (t: LinkedInToken) => ({
  access_token: t.access_token,
  refresh_token: t.refresh_token ?? null,
  token_expires_at: new Date(Date.now() + t.expires_in * 1000),
  refresh_expires_at: t.refresh_token_expires_in ? new Date(Date.now() + t.refresh_token_expires_in * 1000) : null,
})

export async function connectLinkedinFromCode(code: string, userId: number | null) {
  const cfg = await getSocialConfig()
  const tok = await socialFetch<LinkedInToken>(`${OAUTH}/accessToken`, {
    method: 'POST',
    form: {
      grant_type: 'authorization_code', code,
      client_id: cfg.LINKEDIN_CLIENT_ID, client_secret: cfg.LINKEDIN_CLIENT_SECRET,
      redirect_uri: oauthRedirectUri('linkedin'),
    },
  })
  const me = await socialFetch<{ sub: string; name?: string; picture?: string }>(
    'https://api.linkedin.com/v2/userinfo', { headers: { Authorization: `Bearer ${tok.access_token}` } },
  )
  const dates = tokenDates(tok)
  await upsertAccount({
    platform: 'linkedin', external_id: `urn:li:person:${me.sub}`,
    name: me.name || 'LinkedIn', avatar_url: me.picture ?? null,
    ...dates, meta: { kind: 'person' }, connected_by: userId,
  })
  let saved = 1
  const warnings: string[] = []

  // Company Page — chỉ khi app đã được duyệt Community Management API
  if ((tok.scope ?? '').includes('rw_organization_admin') || (tok.scope ?? '').includes('w_organization_social')) {
    try {
      const acl = await socialFetch<{ elements?: Array<{ organization: string; state?: string }> }>(
        `${REST}/organizationAcls?q=roleAssignee&role=ADMINISTRATOR&state=APPROVED`,
        { headers: restHeaders(tok.access_token) },
      )
      for (const el of acl.elements ?? []) {
        const orgId = el.organization.split(':').pop()
        const org = await socialFetch<{ localizedName?: string; vanityName?: string }>(
          `${REST}/organizations/${orgId}`, { headers: restHeaders(tok.access_token) },
        ).catch(() => ({} as { localizedName?: string; vanityName?: string }))
        await upsertAccount({
          platform: 'linkedin', external_id: el.organization,
          name: org.localizedName || `Trang ${orgId}`, username: org.vanityName ?? null,
          ...dates, meta: { kind: 'organization' }, connected_by: userId,
        })
        saved++
      }
    } catch (err) {
      warnings.push(`Không đọc được Company Page: ${(err as Error).message}`)
    }
  }
  return { saved, warnings }
}

export function refreshLinkedinToken(account: SocialAccountRow): Promise<SocialAccountRow> {
  return refreshOnce(account, 'LinkedIn', async () => {
    if (!account.refresh_token) throw new Error('Token LinkedIn hết hạn (LinkedIn không cấp refresh token cho app này) — bấm "Kết nối lại".')
    const cfg = await getSocialConfig()
    const tok = await socialFetch<LinkedInToken>(`${OAUTH}/accessToken`, {
      method: 'POST',
      form: {
        grant_type: 'refresh_token', refresh_token: account.refresh_token,
        client_id: cfg.LINKEDIN_CLIENT_ID, client_secret: cfg.LINKEDIN_CLIENT_SECRET,
      },
    })
    return tokenDates(tok)
  })
}

async function fresh(account: SocialAccountRow): Promise<SocialAccountRow> {
  if (!tokenExpiring(account, 60 * 60 * 1000)) return account
  if (account.refresh_token) return refreshLinkedinToken(account)
  if (account.token_expires_at && new Date(account.token_expires_at).getTime() < Date.now()) {
    throw new Error('Token LinkedIn đã hết hạn (sống 60 ngày) — bấm "Kết nối lại" ở trang Kết nối.')
  }
  return account
}

// ── Đăng bài ─────────────────────────────────────────────────────────────────

/**
 * `commentary` dùng định dạng "little text": các ký tự | { } @ [ ] ( ) < > # \ * _ ~
 * phải thoát bằng `\`, nếu không LinkedIn cắt bài ngay tại ký tự đó (không báo lỗi).
 * Hashtag đổi sang khuôn {hashtag|\#|tên} để vẫn bấm được.
 */
export function toLittleText(text: string): string {
  const parts = text.split(/(#[\p{L}\p{N}_]+)/u)
  return parts.map((p) => {
    if (/^#[\p{L}\p{N}_]+$/u.test(p)) return `{hashtag|\\#|${p.slice(1)}}`
    return p.replace(/[\\|{}@[\]()<>#*_~]/g, (c) => `\\${c}`)
  }).join('')
}

async function uploadImage(acc: SocialAccountRow, buffer: Buffer): Promise<string> {
  const init = await socialFetch<{ value: { uploadUrl: string; image: string } }>(`${REST}/images?action=initializeUpload`, {
    method: 'POST', headers: restHeaders(acc.access_token),
    json: { initializeUploadRequest: { owner: acc.external_id } },
  })
  const up = await fetch(init.value.uploadUrl, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${acc.access_token}`, 'Content-Type': 'image/jpeg' },
    body: new Uint8Array(buffer),
  })
  if (!up.ok) throw new Error(`[${up.status}] LinkedIn không nhận ảnh: ${(await up.text()).slice(0, 200)}`)
  return init.value.image
}

export async function publishLinkedin(
  account: SocialAccountRow,
  input: { text: string; title: string; images: Buffer[]; link?: string | null },
): Promise<{ externalPostId: string; permalink: string | null }> {
  const acc = await fresh(account)
  let text = input.text
  let content: Record<string, unknown> | undefined
  if (input.images.length > 0) {
    const ids: string[] = []
    for (const b of input.images.slice(0, 20)) ids.push(await uploadImage(acc, b))
    content = ids.length === 1 ? { media: { id: ids[0] } } : { multiImage: { images: ids.map((id) => ({ id })) } }
    // Bài có ảnh thì không gắn được thẻ link ⇒ đưa link vào chữ
    if (input.link && !text.includes(input.link)) text = `${text}\n\n${input.link}`
  } else if (input.link) {
    content = { article: { source: input.link, title: (input.title || input.link).slice(0, 200) } }
  }

  const r = await socialFetchWithHeaders(`${REST}/posts`, {
    method: 'POST', headers: restHeaders(acc.access_token),
    json: {
      author: acc.external_id,
      commentary: toLittleText(text),
      visibility: 'PUBLIC',
      distribution: { feedDistribution: 'MAIN_FEED', targetEntities: [], thirdPartyDistributionChannels: [] },
      lifecycleState: 'PUBLISHED',
      isReshareDisabledByAuthor: false,
      ...(content ? { content } : {}),
    },
  })
  // 201 không có body — id bài nằm ở header
  const urn = r.headers.get('x-restli-id') || r.headers.get('x-linkedin-id') || ''
  return {
    externalPostId: urn || `linkedin:${Date.now()}`,
    permalink: urn ? `https://www.linkedin.com/feed/update/${urn}/` : null,
  }
}
