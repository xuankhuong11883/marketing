/**
 * Báo Telegram — đến giờ đăng tay, bài đăng lỗi. Không bao giờ ném lỗi: một tin
 * báo hỏng không được làm hỏng việc đăng bài.
 */
import { getConfig } from './settings'

export function escapeTelegramHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

export async function sendTelegramHtml(html: string, label: string): Promise<{ ok: boolean; error?: string }> {
  try {
    const [token, chatId] = await Promise.all([getConfig('TELEGRAM_BOT_TOKEN'), getConfig('TELEGRAM_CHAT_ID')])
    if (!token || !chatId) {
      console.log(`[Telegram] Chưa cấu hình — bỏ qua tin "${label}".`)
      return { ok: false, error: 'Chưa cấu hình Telegram' }
    }
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text: html, parse_mode: 'HTML', disable_web_page_preview: true }),
      signal: AbortSignal.timeout(10_000),
    })
    if (!res.ok) {
      const error = `[${res.status}] ${(await res.text()).slice(0, 200)}`
      console.error(`[Telegram] Gửi "${label}" lỗi: ${error}`)
      return { ok: false, error }
    }
    return { ok: true }
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err)
    console.error(`[Telegram] Gửi "${label}" lỗi: ${error}`)
    return { ok: false, error }
  }
}

export function adminBaseUrl(): string {
  return (process.env.FRONTEND_URL || 'http://localhost:3100').replace(/\/$/, '')
}
