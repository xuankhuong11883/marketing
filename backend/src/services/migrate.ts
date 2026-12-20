/**
 * Tự áp migration lúc khởi động — mỗi file trong `database/migrations/` đúng
 * MỘT lần, theo thứ tự tên file, mỗi file trong một giao dịch riêng.
 *
 * Lý do có: Nocovy để migration "áp tay" và danh sách "Pending Manual Steps"
 * dài hơn hai chục dòng — production chạy code mới trên schema cũ là lỗi kiểu
 * "cột không tồn tại" đúng lúc không ai ngồi xem. Ở đây code và schema luôn đi
 * cùng nhau.
 *
 * ⚠️ Đã áp thì KHÔNG sửa file đó nữa — viết file mới. Runner chỉ nhìn tên file.
 */
import fs from 'fs'
import path from 'path'
import pool from './db'

const MIGRATIONS_DIR = path.resolve(__dirname, '../../../database/migrations')
/** Khoá advisory: hai tiến trình khởi động cùng lúc không áp chồng */
const LOCK_ID = 735_200_001

export async function runMigrations(): Promise<void> {
  const client = await pool.connect()
  try {
    await client.query('SELECT pg_advisory_lock($1)', [LOCK_ID])
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      filename   VARCHAR(200) PRIMARY KEY,
      applied_at TIMESTAMPTZ  NOT NULL DEFAULT NOW()
    )`)
    const { rows } = await client.query<{ filename: string }>('SELECT filename FROM schema_migrations')
    const done = new Set(rows.map((r) => r.filename))
    const files = fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort()
    for (const file of files) {
      if (done.has(file)) continue
      const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8')
      try {
        await client.query('BEGIN')
        await client.query(sql)
        await client.query('INSERT INTO schema_migrations (filename) VALUES ($1)', [file])
        await client.query('COMMIT')
        console.log(`[Migrate] Đã áp ${file}`)
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {})
        throw new Error(`Migration ${file} lỗi: ${err instanceof Error ? err.message : String(err)}`)
      }
    }
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [LOCK_ID]).catch(() => {})
    client.release()
  }
}
