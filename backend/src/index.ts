import 'dotenv/config'
import express, { type NextFunction, type Request, type Response } from 'express'
import cors from 'cors'
import helmet from 'helmet'
import cookieParser from 'cookie-parser'
import { rateLimit } from 'express-rate-limit'
import pool from './services/db'
import { runMigrations } from './services/migrate'
import { ensureFirstAdmin } from './services/auth'
import { UPLOADS_DIR } from './services/uploads'
import { requireAuth, requireRole } from './middleware/auth'
import { HttpError } from './routes/util'
import authRoutes from './routes/auth'
import catalogRoutes from './routes/catalog'
import socialRoutes from './routes/social'
import socialPublicRoutes from './routes/socialPublic'
import userRoutes from './routes/users'
import seoRoutes from './routes/seo'
import webRoutes from './routes/web'
import { startScheduler } from './jobs/scheduler'

const PORT = Number(process.env.PORT) || 5100
const FRONTEND_URL = (process.env.FRONTEND_URL || 'http://localhost:3100').replace(/\/+$/, '')

if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
  console.error('❌ JWT_SECRET trống hoặc ngắn hơn 32 ký tự — sửa backend/.env rồi chạy lại.')
  process.exit(1)
}

const app = express()
app.set('trust proxy', 1)
// Ảnh /uploads được nền tảng mạng xã hội + frontend (khác cổng) tải về
app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }))
app.use(cors({ origin: FRONTEND_URL, credentials: true }))
app.use(cookieParser())
// Giữ nguyên byte của body: chữ ký webhook Meta/Zalo tính trên đó, JSON.stringify lại sẽ lệch
app.use(express.json({
  limit: '2mb',
  verify: (req, _res, buf) => { (req as Request & { rawBody?: string }).rawBody = buf.toString('utf8') },
}))

// Webhook được miễn: Meta bị 429 liên tục là tự tắt webhook của app
app.use('/api', rateLimit({
  windowMs: 60_000, limit: 300, standardHeaders: true, legacyHeaders: false,
  skip: (req) => req.path.startsWith('/social/webhook/'),
}))

app.use('/uploads', express.static(UPLOADS_DIR, { maxAge: '30d', immutable: true }))

app.get('/api/health', async (_req, res) => {
  try {
    await pool.query('SELECT 1')
    res.json({ ok: true })
  } catch {
    res.status(503).json({ ok: false })
  }
})

app.use('/api/auth', authRoutes)
app.use('/api/social', socialPublicRoutes)
app.use('/api/admin/users', requireAuth, requireRole('admin'), userRoutes)
app.use('/api/admin/seo', requireAuth, seoRoutes)
app.use('/api/admin/web', requireAuth, webRoutes)
app.use('/api/admin', requireAuth, catalogRoutes)
app.use('/api/admin/social', requireAuth, socialRoutes)

app.use('/api', (_req, res) => {
  res.status(404).json({ success: false, message: 'Không có đường dẫn API này.' })
})

// Express 5 tự chuyển lỗi của handler async vào đây
app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof HttpError) {
    res.status(err.status).json({ success: false, message: err.message })
    return
  }
  const e = err as { type?: string; status?: number; message?: string }
  if (e?.type === 'entity.parse.failed') {
    res.status(400).json({ success: false, message: 'Dữ liệu gửi lên không phải JSON hợp lệ.' })
    return
  }
  console.error('[API] Lỗi hệ thống:', err)
  res.status(500).json({ success: false, message: 'Lỗi hệ thống — xem log máy chủ.' })
})

async function main() {
  await runMigrations()
  await ensureFirstAdmin()
  app.listen(PORT, () => {
    console.log(`✅ Marketing API chạy ở http://localhost:${PORT}`)
    startScheduler()
  })
}

main().catch((err) => {
  console.error('❌ Không khởi động được:', err?.message ?? err)
  process.exit(1)
})
