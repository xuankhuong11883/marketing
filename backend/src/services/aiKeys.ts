/**
 * Kho API key AI (`ai_api_keys`). Key KHÔNG BAO GIỜ trả nguyên vẹn ra API —
 * vì vậy không có "Sửa key": ô sửa sẽ nhận lại chuỗi đã che rồi ghi đè key thật.
 * Đổi key = xoá rồi thêm lại.
 */
import pool from './db'
import { maskValue } from './settings'

export type AiProvider = 'gemini'

export interface AiKeyRow {
  id:         number
  provider:   AiProvider
  label:      string
  api_key:    string
  is_active:  boolean
  last_ok_at: string | null
  last_error: string | null
  created_at: string
}

const TTL_MS = 60_000
let cache: { at: number; rows: AiKeyRow[] } | null = null

export function invalidateAiKeysCache(): void {
  cache = null
}

export async function getActiveKeyEntries(provider: AiProvider): Promise<Array<{ id: number; key: string; label: string }>> {
  if (!cache || Date.now() - cache.at > TTL_MS) {
    const { rows } = await pool.query<AiKeyRow>('SELECT * FROM ai_api_keys WHERE is_active ORDER BY id')
    cache = { at: Date.now(), rows }
  }
  return cache.rows.filter((r) => r.provider === provider).map((r) => ({ id: r.id, key: r.api_key, label: r.label || `Key #${r.id}` }))
}

export async function listKeysPublic() {
  const { rows } = await pool.query<AiKeyRow>('SELECT * FROM ai_api_keys ORDER BY provider, id')
  return rows.map(({ api_key, ...r }) => ({ ...r, key_masked: maskValue(api_key) }))
}

export async function addKey(provider: AiProvider, label: string, apiKey: string): Promise<number> {
  const { rows: [r] } = await pool.query<{ id: number }>(
    'INSERT INTO ai_api_keys (provider, label, api_key) VALUES ($1, $2, $3) RETURNING id',
    [provider, label.slice(0, 120), apiKey.trim()],
  )
  invalidateAiKeysCache()
  return r.id
}

export async function setKeyActive(id: number, active: boolean): Promise<void> {
  await pool.query('UPDATE ai_api_keys SET is_active = $2 WHERE id = $1', [id, active])
  invalidateAiKeysCache()
}

export async function deleteKey(id: number): Promise<void> {
  await pool.query('DELETE FROM ai_api_keys WHERE id = $1', [id])
  invalidateAiKeysCache()
}

export async function getKeyRaw(id: number): Promise<AiKeyRow | null> {
  const { rows } = await pool.query<AiKeyRow>('SELECT * FROM ai_api_keys WHERE id = $1', [id])
  return rows[0] ?? null
}

export async function recordTestResult(id: number, r: { ok: boolean; message: string }): Promise<void> {
  await pool.query(
    r.ok
      ? 'UPDATE ai_api_keys SET last_ok_at = NOW(), last_error = NULL WHERE id = $1'
      : 'UPDATE ai_api_keys SET last_error = $2 WHERE id = $1',
    r.ok ? [id] : [id, r.message.slice(0, 1000)],
  )
}
