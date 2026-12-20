import { Pool } from 'pg'

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: 20,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 5_000,
  statement_timeout: 30_000,
  application_name: 'marketing-backend',
})

pool.on('error', (err) => {
  console.error('[DB Pool] Lỗi ở kết nối rảnh:', err.message)
})

export default pool
