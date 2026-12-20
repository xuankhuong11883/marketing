/**
 * Đọc/ghi `system_configs`. Cấu hình mạng xã hội có cache riêng
 * (`getSocialConfig`), nên mọi đường ghi phải đi qua `setConfig()` — nó xoá
 * cả cache đó.
 */
import pool from './db'
import { invalidateSocialConfigCache } from './social/config'

export async function getConfig(key: string): Promise<string> {
  const { rows } = await pool.query<{ value: string | null }>('SELECT value FROM system_configs WHERE key = $1', [key])
  return (rows[0]?.value ?? '').trim()
}

export async function setConfig(key: string, value: string): Promise<void> {
  await pool.query(
    `INSERT INTO system_configs (key, value) VALUES ($1, $2)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [key, value],
  )
  invalidateSocialConfigCache()
}

/** Kill Switch đọc thẳng DB ở mỗi lượt, không cache — bật là có hiệu lực ngay */
export async function isKillSwitchOn(): Promise<boolean> {
  try {
    return ['1', 'true', 'on'].includes((await getConfig('SOCIAL_KILL_SWITCH')).toLowerCase())
  } catch {
    return false
  }
}

/** Che bí mật: giữ 4 đầu + 4 cuối */
export function maskValue(v: string): string {
  if (!v) return ''
  if (v.length <= 10) return '••••••'
  return `${v.slice(0, 4)}${'•'.repeat(8)}${v.slice(-4)}`
}

export function isMasked(v: string): boolean {
  return v.includes('••••')
}
