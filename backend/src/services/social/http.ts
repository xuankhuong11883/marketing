/**
 * Gọi HTTP tới API mạng xã hội — một chỗ lo timeout + đọc lỗi.
 *
 * ⚠️ Mọi lỗi ném ra mở đầu bằng `[<mã HTTP>]` (cùng quy ước với các lỗi REST
 * của Gemini) và kèm NGUYÊN câu lỗi của nền tảng: "Invalid OAuth access token",
 * "(#200) Requires pages_messaging permission"… là thứ admin cần đọc để biết phải
 * làm gì — gói lại thành "Đăng bài thất bại" là mất hết manh mối.
 */

export const SOCIAL_TIMEOUT_MS = 30_000

export class SocialApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public code?: number | string,
    public body?: unknown,
  ) {
    super(message)
    this.name = 'SocialApiError'
  }
}

/** Rút câu lỗi từ body của Meta / Zalo / TikTok (mỗi bên một khuôn) */
function extractError(body: any): { message: string; code?: number | string } | null {
  if (!body || typeof body !== 'object') return null
  // Meta: { error: { message, code, error_subcode } }
  if (body.error && typeof body.error === 'object' && body.error.message) {
    return { message: String(body.error.message), code: body.error.code }
  }
  // TikTok: { error: { code: 'ok' | '...', message } }
  if (body.error && typeof body.error === 'object' && body.error.code && body.error.code !== 'ok') {
    return { message: String(body.error.message || body.error.code), code: body.error.code }
  }
  // Zalo: { error: <số khác 0>, message }
  if (typeof body.error === 'number' && body.error !== 0) {
    return { message: String(body.message || `Zalo error ${body.error}`), code: body.error }
  }
  // OAuth của Zalo/TikTok/Google/LinkedIn/X: { error: 'invalid_grant', error_description }
  if (typeof body.error === 'string' && body.error) {
    return { message: String(body.error_description || body.error), code: body.error }
  }
  // LinkedIn REST: { status: 403, serviceErrorCode, code: 'ACCESS_DENIED', message }
  if (typeof body.status === 'number' && body.status >= 400 && typeof body.message === 'string') {
    return { message: body.message, code: body.code ?? body.serviceErrorCode }
  }
  // X v2: { title, detail, type, status } hoặc { errors: [{ message }] } (không kèm `data`)
  if (!body.data && typeof body.detail === 'string' && body.title) {
    return { message: `${body.title}: ${body.detail}`, code: body.status }
  }
  if (!body.data && Array.isArray(body.errors) && body.errors[0]?.message) {
    return { message: body.errors.map((e: any) => e.message).join(' · '), code: body.errors[0].code }
  }
  return null
}

export interface SocialFetchOptions extends Omit<RequestInit, 'body'> {
  body?:      BodyInit | null
  /** Gửi JSON — tự đặt Content-Type */
  json?:      unknown
  /** Gửi application/x-www-form-urlencoded */
  form?:      Record<string, string | number | boolean | undefined | null>
  timeoutMs?: number
}

export async function socialFetch<T = any>(url: string, opts: SocialFetchOptions = {}): Promise<T> {
  return (await socialFetchWithHeaders<T>(url, opts)).data
}

/** Như `socialFetch` nhưng trả cả header — LinkedIn trả id bài trong `x-restli-id`, YouTube trả URL tải lên trong `location` */
export async function socialFetchWithHeaders<T = any>(url: string, opts: SocialFetchOptions = {}): Promise<{ data: T; headers: Headers; status: number }> {
  const { json, form, timeoutMs = SOCIAL_TIMEOUT_MS, headers, ...rest } = opts
  const h = new Headers(headers)
  let body = rest.body
  if (json !== undefined) {
    h.set('Content-Type', 'application/json; charset=UTF-8')
    body = JSON.stringify(json)
  } else if (form) {
    h.set('Content-Type', 'application/x-www-form-urlencoded')
    const p = new URLSearchParams()
    for (const [k, v] of Object.entries(form)) if (v !== undefined && v !== null) p.set(k, String(v))
    body = p.toString()
  }

  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  let res: Response
  try {
    res = await fetch(url, { ...rest, headers: h, body, signal: ctrl.signal })
  } catch (err: any) {
    const reason = err?.name === 'AbortError' ? `quá ${Math.round(timeoutMs / 1000)} giây không phản hồi` : (err?.message ?? String(err))
    throw new SocialApiError(`[0] Không gọi được ${new URL(url).host}: ${reason}`, 0)
  } finally {
    clearTimeout(timer)
  }

  const text = await res.text()
  let parsed: any = null
  try { parsed = text ? JSON.parse(text) : null } catch { /* không phải JSON */ }

  const apiErr = extractError(parsed)
  // Zalo/GHTK-style: lỗi nghiệp vụ đi kèm HTTP 200 — phải soi body chứ không chỉ mã HTTP
  if (!res.ok || apiErr) {
    const message = apiErr?.message ?? (text.slice(0, 300) || res.statusText)
    throw new SocialApiError(`[${res.status}] ${message}`, res.status, apiErr?.code, parsed)
  }
  if (parsed === null && text) {
    throw new SocialApiError(`[${res.status}] Phản hồi không phải JSON: ${text.slice(0, 200)}`, res.status)
  }
  return { data: parsed as T, headers: res.headers, status: res.status }
}

/** Mã lỗi "token chết / hết hạn" của từng nền tảng (so sau khi `String().toLowerCase()`) */
const TOKEN_ERROR_CODES = new Set([
  '190',                                    // Meta: OAuthException — token hết hạn / bị thu hồi
  '-124', '-216',                           // Zalo: access token hết hạn / không hợp lệ
  'invalid_grant', 'invalid_token',         // OAuth chuẩn (Google, X, LinkedIn, Zalo/TikTok khi đổi token)
  'access_token_invalid', 'access_token_expired', // TikTok
  'unauthorized',
])

/**
 * Lỗi do token hết hạn / bị thu hồi ⇒ đáng làm mới token rồi thử lại.
 *
 * Đọc MÃ LỖI đã tách sẵn trong `SocialApiError`, không dò chữ "token" trong câu
 * lỗi: gần như mọi câu lỗi của Meta/TikTok đều chứa "access_token", dò chữ là
 * lỗi nào cũng kích hoạt làm mới — với X/Zalo refresh token chỉ dùng MỘT lần,
 * làm mới thừa là đốt token vô ích. Lỗi thường (`Error`, vd phiên Facebook cá
 * nhân) thì chỉ nhận câu nói rõ "hết hạn" / "expired".
 */
export function isTokenExpiredError(err: unknown): boolean {
  if (err instanceof SocialApiError) {
    return err.status === 401 || TOKEN_ERROR_CODES.has(String(err.code ?? '').toLowerCase())
  }
  return /hết hạn|expired|session.*invalid/i.test(errorText(err))
}

/** Câu lỗi ngắn gọn để lưu vào `last_error` / `error` */
export function errorText(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err)
  return msg.slice(0, 1000)
}
