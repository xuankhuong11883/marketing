/**
 * Nhãn minh bạch "link tiếp thị liên kết" — tự gắn vào cuối bài có link affiliate.
 *
 * Tách module riêng (không nằm trong contentCalendar.ts) vì `publisher.ts` cần
 * đọc nó, còn contentCalendar.ts lại import `publisher.ts` ⇒ tránh vòng import.
 * Lưu ở `system_configs.SOCIAL_AFFILIATE_DISCLOSURE` — không cần migration.
 */
import pool from '../db'

export interface DisclosureConfig {
  enabled: boolean
  text:    string
}

const KEY = 'SOCIAL_AFFILIATE_DISCLOSURE'
export const DEFAULT_DISCLOSURE: DisclosureConfig = {
  enabled: true,
  text: '📌 Bài viết có chứa link tiếp thị liên kết — mình nhận một khoản hoa hồng nhỏ nếu bạn mua qua link, giá của bạn không đổi.',
}

let cache: { at: number; value: DisclosureConfig } | null = null

export async function getDisclosureConfig(): Promise<DisclosureConfig> {
  if (cache && Date.now() - cache.at < 60_000) return cache.value
  let value = DEFAULT_DISCLOSURE
  try {
    const { rows } = await pool.query<{ value: string | null }>('SELECT value FROM system_configs WHERE key = $1', [KEY])
    const raw = rows[0]?.value?.trim()
    if (raw) {
      const p = JSON.parse(raw)
      value = {
        enabled: typeof p.enabled === 'boolean' ? p.enabled : DEFAULT_DISCLOSURE.enabled,
        text: typeof p.text === 'string' && p.text.trim() ? p.text.trim().slice(0, 300) : DEFAULT_DISCLOSURE.text,
      }
    }
  } catch { /* dùng mặc định — nghiêng về phía minh bạch */ }
  cache = { at: Date.now(), value }
  return value
}

export async function saveDisclosureConfig(raw: Partial<DisclosureConfig>): Promise<DisclosureConfig> {
  const cur = await getDisclosureConfig()
  const value: DisclosureConfig = {
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : cur.enabled,
    text: typeof raw.text === 'string' && raw.text.trim() ? raw.text.trim().slice(0, 300) : cur.text,
  }
  await pool.query(
    `INSERT INTO system_configs (key, value) VALUES ($1, $2)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [KEY, JSON.stringify(value)],
  )
  cache = null
  return value
}

/**
 * Gắn nhãn vào cuối bài nếu bài có link affiliate và bài chưa tự ghi nhãn.
 * Link về CHÍNH website của thương hiệu (`ownHost`) không phải tiếp thị liên kết
 * — gắn nhãn "mình nhận hoa hồng" lên bài bán hàng của chính shop là nói sai.
 */
export async function withAffiliateDisclosure(text: string, link: string | null, ownHost: string | null = null): Promise<string> {
  if (!link || !text.trim()) return text
  if (ownHost) {
    try {
      const host = new URL(link).host.replace(/^www\./, '')
      if (host === ownHost || host.endsWith(`.${ownHost}`)) return text
    } catch { /* link lạ — coi như link ngoài */ }
  }
  const cfg = await getDisclosureConfig()
  if (!cfg.enabled) return text
  if (/tiếp thị liên kết|affiliate|hoa hồng/i.test(text)) return text
  return `${text.trimEnd()}\n\n${cfg.text}`
}

