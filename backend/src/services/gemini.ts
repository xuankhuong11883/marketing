/**
 * Gọi Gemini — MỘT cửa duy nhất `generateContent()`, đi qua `withGeminiKey()`
 * để xoay vòng key (key hết hạn mức / key sai thì tự dùng key kế tiếp).
 *
 * Gọi thẳng REST, không dùng SDK `@google/generative-ai`: SDK 0.24.1 chưa biết
 * `thinkingConfig` và hard-code role 'function' mà model 3.5 đã bỏ (bài học của
 * Nocovy). Ở đây chỉ cần sinh văn bản nên REST gọn hơn.
 *
 * Bài học đo bằng key thật ở Nocovy (2026-08):
 *   · `*-flash-lite` TỪ CHỐI `thinkingConfig` (400) và vốn không thinking.
 *   · `gemini-3.5-flash` thinking bật mặc định, token suy nghĩ ăn chung
 *     `maxOutputTokens` ⇒ text rỗng — PHẢI gửi `thinkingBudget: 0`.
 *   · Timeout 45s: model thường trả ~1s nhưng có lúc 22–33s kèm 503.
 */
import { getActiveKeyEntries } from './aiKeys'
import { classifyAiFailure, restKey, restRemaining, noteKeyFailure, noteKeySuccess } from './aiKeyPool'

export const GEMINI_TIMEOUT_MS = 45_000
const ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/models'

/** Model viết bài, theo thứ tự thử — model sau dùng khi model trước hết hạn mức trên MỌI key */
export const GEMINI_CONTENT_MODELS = ['gemini-3.5-flash-lite', 'gemini-3.5-flash'] as const

const NO_KEY_MESSAGE = 'Chưa có API key Gemini nào đang bật. Thêm key ở trang Cài đặt → AI.'

interface KeyCandidate { id: number | string; key: string; label: string }

async function keyCandidates(): Promise<KeyCandidate[]> {
  const out: KeyCandidate[] = []
  const seen = new Set<string>()
  for (const e of await getActiveKeyEntries('gemini')) {
    if (!seen.has(e.key)) { seen.add(e.key); out.push(e) }
  }
  const env = process.env.GEMINI_API_KEY?.trim()
  if (env && !seen.has(env)) out.push({ id: 'env', key: env, label: 'GEMINI_API_KEY trong .env' })
  return out
}

export async function withGeminiKey<T>(model: string, run: (key: string) => Promise<T>): Promise<T> {
  const candidates = await keyCandidates()
  if (candidates.length === 0) throw new Error(NO_KEY_MESSAGE)
  // Key đang nghỉ xuống cuối chứ không bị loại: mọi key đều nghỉ thì vẫn còn một lần thử thật
  const order = [
    ...candidates.filter((c) => restRemaining('gemini', c.id, model) === 0),
    ...candidates.filter((c) => restRemaining('gemini', c.id, model) > 0),
  ]
  const problems: string[] = []
  for (let i = 0; i < order.length; i++) {
    const c = order[i]
    try {
      const out = await run(c.key)
      if (i > 0) console.warn(`[Gemini] Dùng "${c.label}" sau khi bỏ qua ${i} key (${model})`)
      noteKeySuccess(c.id)
      return out
    } catch (err) {
      const failure = classifyAiFailure(err)
      // 503 / timeout / sai model: đổi key cũng vậy — ném ngay, không đánh dấu oan cả pool
      if (failure.kind === 'transient' || failure.kind === 'other') throw err
      restKey('gemini', c.id, model, failure)
      const why = failure.kind === 'quota' ? (failure.daily ? 'hết hạn mức NGÀY' : 'hết hạn mức') : 'key sai / bị thu hồi'
      problems.push(`"${c.label}": ${why}`)
      noteKeyFailure(c.id, `${why} khi gọi ${model}. ${failure.raw}`)
      if (i + 1 >= order.length) {
        if (order.length === 1) throw err
        throw new Error(`Cả ${order.length} key Gemini đều không dùng được cho ${model} — ${problems.join('; ')}. ` +
          'Thêm key thuộc project Google KHÁC (cùng project dùng chung hạn mức), hoặc chờ hạn mức reset.')
      }
    }
  }
  throw new Error(NO_KEY_MESSAGE)
}

async function callModel(key: string, model: string, prompt: string): Promise<string> {
  const generationConfig: Record<string, unknown> = { temperature: 0.9, maxOutputTokens: 8192 }
  if (!model.includes('lite')) generationConfig.thinkingConfig = { thinkingBudget: 0 }
  const res = await fetch(`${ENDPOINT}/${model}:generateContent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: prompt }] }], generationConfig }),
    signal: AbortSignal.timeout(GEMINI_TIMEOUT_MS),
  })
  const text = await res.text()
  // Mọi lỗi mở đầu bằng [mã HTTP] — classifyAiFailure đọc mã từ đây
  if (!res.ok) throw new Error(`[${res.status}] ${text.slice(0, 600)}`)
  const data = JSON.parse(text)
  const out = (data?.candidates?.[0]?.content?.parts ?? []).map((p: { text?: string }) => p.text ?? '').join('')
  if (!out.trim()) throw new Error(`Gemini trả về rỗng (finishReason: ${data?.candidates?.[0]?.finishReason ?? 'không rõ'}).`)
  return out
}

export async function generateContent(prompt: string): Promise<string> {
  let lastErr: unknown = null
  for (let i = 0; i < GEMINI_CONTENT_MODELS.length; i++) {
    const model = GEMINI_CONTENT_MODELS[i]
    try {
      return await withGeminiKey(model, (key) => callModel(key, model, prompt))
    } catch (err) {
      lastErr = err
      const f = classifyAiFailure(err)
      if ((f.kind === 'quota' || f.status === 404) && i + 1 < GEMINI_CONTENT_MODELS.length) {
        console.warn(`[Gemini] "${model}" không dùng được trên mọi key — chuyển sang "${GEMINI_CONTENT_MODELS[i + 1]}"`)
        continue
      }
      throw err
    }
  }
  throw lastErr ?? new Error(NO_KEY_MESSAGE)
}

/** Kiểm một key cụ thể bằng một lượt gọi thật (tốn 1 request) — nút "Kiểm tra" */
export async function probeKey(key: string): Promise<{ ok: boolean; message: string; ms: number }> {
  const t = Date.now()
  try {
    await callModel(key, GEMINI_CONTENT_MODELS[0], 'Trả lời đúng một chữ: OK')
    return { ok: true, message: '', ms: Date.now() - t }
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message.slice(0, 500) : String(err), ms: Date.now() - t }
  }
}
