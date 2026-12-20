/**
 * Xoay vòng API key: key nào chết thì bỏ qua, dùng key tiếp theo.
 *
 * File này giữ hai thứ dùng chung cho mọi nhà cung cấp AI:
 *   1. `classifyAiFailure()` — lỗi này có nên đổi key hay không
 *   2. Sổ "key đang nghỉ" trong bộ nhớ — key vừa hết hạn mức thì đừng thử lại
 *      ngay ở mọi lượt gọi sau
 *
 * Lớp gọi thật (`withGeminiKey` trong `services/gemini.ts`) nằm cạnh nơi khai
 * tên model, không đặt ở đây — đặt ở đây thì file này phải import `gemini.ts`
 * trong khi `gemini.ts` đã import nó, tạo vòng lặp import.
 *
 * ── Hai luật đắt giá, đừng bỏ ────────────────────────────────────────────────
 *
 * ⚠️ **KHÔNG đổi key khi lỗi là 503 / timeout / mất mạng.** Google quá tải thì
 * key khác gặp y hệt — đổi chỉ làm cả 2-3 key cùng bị đánh dấu chết trong khi
 * chẳng key nào hỏng, rồi lượt viết bài kế tiếp không còn key nào để thử.
 *
 * ⚠️ **Đánh dấu hết hạn mức theo CẶP key × model, không theo key.** Hạn mức
 * free tier của Gemini tính riêng từng model (xem `GEMINI_MODELS`): key hết lượt
 * `gemini-3.5-flash-lite` vẫn nhúng embedding bình thường. Đánh dấu cả key là tự
 * tay bỏ đi một key còn dùng được.
 *
 * Key SAI hoặc bị thu hồi thì mới đánh dấu cho MỌI model (`ALL_MODELS`) — cái
 * chết đó không phụ thuộc model nào.
 */

import { recordTestResult, type AiProvider } from './aiKeys'

// ── Phân loại lỗi ────────────────────────────────────────────────────────────

export type AiFailureKind =
  /** Hết hạn mức (429) — đổi sang key khác thì có thể chạy được */
  | 'quota'
  /** Key sai / bị thu hồi / project chưa bật API (400, 401, 403) — đổi key */
  | 'invalid-key'
  /** Google quá tải, timeout, mất mạng (503, 504, abort) — KHÔNG đổi key */
  | 'transient'
  /** Sai tên model, prompt không hợp lệ… — đổi key cũng vậy, ném luôn */
  | 'other'

export interface AiFailure {
  kind:   AiFailureKind
  status: number | null
  /** Google gợi ý chờ bao lâu (`RetryInfo.retryDelay`) — có thì tôn trọng */
  retryAfterMs: number | null
  /** Hạn mức theo NGÀY (không phải theo phút) — nghỉ tới nửa đêm giờ Pacific */
  daily:  boolean
  /**
   * Tài khoản HẾT TIỀN (prepaid credit = 0), không phải hết hạn mức tạm thời.
   * Thêm 2026-09-11 — đo thật với 3 key OpenAI: `[429] You have no credits
   * remaining. Add credits to continue using the API at
   * platform.openai.com/settings/organization`. Khác hẳn `daily`: hạn mức NGÀY
   * tự về 0 lúc nửa đêm rồi dùng lại được, còn hết credit thì KHÔNG BAO GIỜ tự
   * hồi phục — phải có người vào nạp tiền. Nói "chờ hạn mức reset" cho ca này
   * là lừa admin ngồi chờ một việc sẽ không bao giờ tự xảy ra.
   */
  noCredits: boolean
  raw:    string
}

/** Mã HTTP nằm trong `err.status` (SDK) hoặc trong câu lỗi dạng `[429 Too Many Requests]` */
function statusOf(err: any, raw: string): number | null {
  const direct = Number(err?.status ?? err?.statusCode ?? err?.response?.status)
  if (Number.isInteger(direct) && direct >= 100) return direct
  const m = raw.match(/\[\s*(\d{3})\b/) ?? raw.match(/\bHTTP\s+(\d{3})\b/)
  return m ? Number(m[1]) : null
}

/**
 * Lỗi vừa nhận có nên chuyển sang key khác không.
 *
 * Đọc theo CẢ mã HTTP lẫn chữ trong câu lỗi: SDK `@google/generative-ai` 0.24.1
 * nhồi nguyên body JSON của Google vào `message` (`[429 Too Many Requests] {…}`)
 * nên nhiều khi chỉ có chữ mới phân biệt được "hết hạn mức" với "key sai".
 */
export function classifyAiFailure(err: unknown): AiFailure {
  const raw = err instanceof Error ? `${err.message}` : String(err)
  const status = statusOf(err, raw)

  // Chờ bao lâu: Google trả `"retryDelay": "44s"` trong RetryInfo
  const delay = raw.match(/"?retryDelay"?\s*:\s*"?(\d+(?:\.\d+)?)s/i)
  const retryAfterMs = delay ? Math.round(Number(delay[1]) * 1000) : null

  // Tên metric có "PerDay" nghĩa là hạn mức NGÀY — nghỉ vài phút rồi thử lại là vô nghĩa
  const daily = /PerDay|per day|daily limit/i.test(raw)

  // Câu chữ ĐÚNG nguyên văn OpenAI trả khi tài khoản hết prepaid credit — không
  // dùng "insufficient_quota" (tên `code`/`type` trong JSON) vì SDK/REST khác
  // nhau đưa field đó vào `message` khác nhau; câu người-đọc-được thì ổn định hơn.
  const noCredits = /no credits remaining|insufficient_quota/i.test(raw)

  const base = { status, retryAfterMs, daily, noCredits, raw: raw.slice(0, 300) }

  // Thứ tự kiểm quan trọng: 'transient' phải chặn trước mọi thứ khác, vì một câu
  // lỗi 503 của Google cũng chứa chữ "quota" trong phần hướng dẫn.
  //
  // ⚠️ Bất kỳ mã 5xx nào (không chỉ 503/504) — thêm 2026-09-11 khi nối OpenAI
  // vào lớp xoay vòng này: OpenAI trả bare 500 "The server had an error while
  // processing your request" cho lỗi tạm thời phía họ, không phải 503 như
  // Google hay dùng. 5xx luôn là lỗi phía SERVER theo quy ước HTTP nói chung —
  // không nhà cung cấp nào dùng nó để báo "key sai" hay "hết hạn mức".
  if (
    (status !== null && status >= 500) ||
    /UNAVAILABLE|overloaded|high demand|timeout|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|ECONNRESET|ECONNREFUSED|fetch failed|abort/i.test(raw)
  ) {
    return { ...base, kind: 'transient' }
  }

  if (status === 429 || /RESOURCE_EXHAUSTED|quota|rate limit/i.test(raw)) {
    return { ...base, kind: 'quota' }
  }

  if (
    status === 401 || status === 403 ||
    /API[_ ]?key not valid|API_KEY_INVALID|PERMISSION_DENIED|SERVICE_DISABLED|has not been used|expired|suspended|unauthorized|invalid[_ ]api[_ ]key/i.test(raw)
  ) {
    return { ...base, kind: 'invalid-key' }
  }

  // 400 trơ trọi thường là prompt/schema sai — đổi key không cứu được. Chỉ coi là
  // key sai khi câu lỗi nói vậy (đã bắt ở nhánh trên).
  return { ...base, kind: 'other' }
}

// ── Sổ "key đang nghỉ" ───────────────────────────────────────────────────────
//
// Trong BỘ NHỚ, không ghi DB: đây là trạng thái tạm của một tiến trình, hết hạn
// mức là chuyện của vài giờ. Ghi DB thì phải có cron dọn, và hai tiến trình
// (API + cron cùng process hiện nay, mai có thể tách) sẽ tranh nhau một dòng.
// Restart server là quên sạch — đúng ý muốn: sau restart cứ thử lại từ key đầu.

/** Đánh dấu cho MỌI model — chỉ dùng cho key sai/bị thu hồi */
export const ALL_MODELS = '*'

/** Hết hạn mức mà Google không nói chờ bao lâu: nghỉ 10 phút rồi thử lại */
const DEFAULT_QUOTA_COOLDOWN_MS = 10 * 60_000
/** Trần cho `retryDelay` Google gửi — tránh một con số vô lý làm key nghỉ cả ngày */
const MAX_RETRY_AFTER_MS = 30 * 60_000
/** Key sai/bị thu hồi: nghỉ 1 giờ. Không tắt hẳn key vì 403 đôi lúc là sự cố phía Google */
const INVALID_KEY_COOLDOWN_MS = 60 * 60_000

interface Rest {
  until: number
  note:  string
}

const resting = new Map<string, Rest>()

function slotKey(provider: AiProvider, keyId: number | string, model: string): string {
  return `${provider}:${keyId}:${model}`
}

/**
 * Hạn mức NGÀY của Gemini free tier reset lúc nửa đêm **giờ Pacific**, không
 * phải nửa đêm giờ Việt Nam. Nghỉ tới đúng mốc đó, cộng 1 phút cho lệch đồng hồ.
 */
export function nextPacificMidnight(now = new Date()): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles',
    hour: 'numeric', minute: 'numeric', second: 'numeric', hour12: false,
  }).formatToParts(now)
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0)
  // 24:00:00 được formatToParts trả về là hour 24 ở một số phiên bản ICU
  const hour = get('hour') % 24
  const msIntoDay = ((hour * 60 + get('minute')) * 60 + get('second')) * 1000
  return now.getTime() + (24 * 3_600_000 - msIntoDay) + 60_000
}

/** Còn bao nhiêu ms nữa key này mới được dùng lại cho model này (0 = dùng được ngay) */
export function restRemaining(provider: AiProvider, keyId: number | string, model: string): number {
  const now = Date.now()
  let remaining = 0
  for (const m of [model, ALL_MODELS]) {
    const rest = resting.get(slotKey(provider, keyId, m))
    if (!rest) continue
    if (rest.until <= now) { resting.delete(slotKey(provider, keyId, m)); continue }
    remaining = Math.max(remaining, rest.until - now)
  }
  return remaining
}

export function noteWhy(provider: AiProvider, keyId: number | string, model: string): string {
  for (const m of [model, ALL_MODELS]) {
    const rest = resting.get(slotKey(provider, keyId, m))
    if (rest && rest.until > Date.now()) return rest.note
  }
  return ''
}

/**
 * Cho key nghỉ sau một lần thất bại. Trả về số ms nghỉ (0 = không đánh dấu).
 *
 * `keyId` là số khi key đến từ bảng `ai_api_keys`; chuỗi (`'env'` / `'config'`)
 * khi key đến từ `.env` hoặc ô key cũ trong `system_configs` — hai nguồn đó chỉ
 * có một key nên đánh dấu chỉ để log cho đúng, không có gì để xoay sang.
 */
export function restKey(
  provider: AiProvider,
  keyId: number | string,
  model: string,
  failure: AiFailure,
): number {
  if (failure.kind === 'quota') {
    const ms = failure.daily
      ? nextPacificMidnight() - Date.now()
      : Math.min(failure.retryAfterMs ?? DEFAULT_QUOTA_COOLDOWN_MS, MAX_RETRY_AFTER_MS)
    resting.set(slotKey(provider, keyId, model), {
      until: Date.now() + ms,
      note:  failure.daily ? 'hết hạn mức NGÀY' : 'hết hạn mức tạm thời',
    })
    return ms
  }

  if (failure.kind === 'invalid-key') {
    resting.set(slotKey(provider, keyId, ALL_MODELS), {
      until: Date.now() + INVALID_KEY_COOLDOWN_MS,
      note:  'key sai hoặc bị thu hồi',
    })
    return INVALID_KEY_COOLDOWN_MS
  }

  return 0
}

/** Admin sửa/bật lại key thì xoá dấu nghỉ — khỏi phải chờ hết giờ mới thử lại */
export function clearRest(provider?: AiProvider): void {
  if (!provider) { resting.clear(); return }
  for (const k of [...resting.keys()]) {
    if (k.startsWith(`${provider}:`)) resting.delete(k)
  }
}

/** Ảnh chụp sổ nghỉ — cho log và cho endpoint trạng thái, không dùng để quyết định */
export function listResting(): Array<{ slot: string; seconds: number; note: string }> {
  const now = Date.now()
  return [...resting.entries()]
    .filter(([, r]) => r.until > now)
    .map(([slot, r]) => ({ slot, seconds: Math.round((r.until - now) / 1000), note: r.note }))
}

/**
 * Ghi lý do chết vào `ai_api_keys.last_error` để `/admin/ai-keys` hiện được —
 * nếu không, key chết chỉ lộ ra trong log máy chủ.
 *
 * KHÔNG await ở đường gọi AI (fire-and-forget): một lần ghi nhật ký hỏng không
 * được phép làm hỏng lượt viết bài đang chạy.
 */
export function noteKeyFailure(keyId: number | string, message: string): void {
  if (typeof keyId !== 'number') return
  void recordTestResult(keyId, { ok: false, message }).catch(() => {})
}

/**
 * Ghi nhận key vừa chạy được. Có ngưỡng 5 phút/key: một bài SEO là hàng chục
 * lượt gọi, ghi mỗi lượt là hàng chục UPDATE cho một cột chỉ để xem cho biết.
 */
const okNotedAt = new Map<number, number>()
const OK_NOTE_THROTTLE_MS = 5 * 60_000

export function noteKeySuccess(keyId: number | string): void {
  if (typeof keyId !== 'number') return
  const last = okNotedAt.get(keyId) ?? 0
  if (Date.now() - last < OK_NOTE_THROTTLE_MS) return
  okNotedAt.set(keyId, Date.now())
  void recordTestResult(keyId, { ok: true, message: '' }).catch(() => {})
}
