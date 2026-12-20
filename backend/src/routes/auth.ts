import { Router } from 'express'
import { rateLimit } from 'express-rate-limit'
import bcrypt from 'bcryptjs'
import pool from '../services/db'
import { AUTH_COOKIE, hashPassword, login, signToken } from '../services/auth'
import { requireAuth, type AuthedRequest } from '../middleware/auth'
import { HttpError } from './util'

const router = Router()
const IS_PROD = process.env.NODE_ENV === 'production'

// Instance RIÊNG cho từng nhóm (bài học Nocovy): chung kho đếm thì gõ sai mật khẩu vài lần là hết lượt đổi mật khẩu
const loginLimiter = rateLimit({ windowMs: 15 * 60_000, limit: 10, standardHeaders: true, legacyHeaders: false,
  message: { success: false, message: 'Đăng nhập sai quá nhiều lần — thử lại sau 15 phút.' } })
const passwordLimiter = rateLimit({ windowMs: 15 * 60_000, limit: 10, standardHeaders: true, legacyHeaders: false,
  message: { success: false, message: 'Thử quá nhiều lần — thử lại sau 15 phút.' } })

router.post('/login', loginLimiter, async (req, res) => {
  const username = String(req.body?.username ?? '')
  const password = String(req.body?.password ?? '')
  if (!username || !password) throw new HttpError(400, 'Nhập tên đăng nhập và mật khẩu.')
  const user = await login(username, password)
  if (!user) throw new HttpError(401, 'Sai tên đăng nhập hoặc mật khẩu.')
  res.cookie(AUTH_COOKIE, signToken(user), {
    httpOnly: true, sameSite: 'lax', secure: IS_PROD, maxAge: 7 * 24 * 3600_000, path: '/',
  })
  res.json({ success: true, data: user })
})

router.post('/logout', (_req, res) => {
  res.clearCookie(AUTH_COOKIE, { path: '/' })
  res.json({ success: true })
})

router.get('/me', requireAuth, (req: AuthedRequest, res) => {
  res.json({ success: true, data: req.user })
})

router.post('/change-password', requireAuth, passwordLimiter, async (req: AuthedRequest, res) => {
  const current = String(req.body?.current_password ?? '')
  const next = String(req.body?.new_password ?? '')
  if (next.length < 8) throw new HttpError(400, 'Mật khẩu mới phải dài ít nhất 8 ký tự.')
  const { rows: [u] } = await pool.query<{ password_hash: string }>('SELECT password_hash FROM users WHERE id = $1', [req.user!.id])
  if (!u || !(await bcrypt.compare(current, u.password_hash))) throw new HttpError(400, 'Mật khẩu hiện tại không đúng.')
  await pool.query('UPDATE users SET password_hash = $2 WHERE id = $1', [req.user!.id, await hashPassword(next)])
  res.json({ success: true, message: 'Đã đổi mật khẩu.' })
})

export default router
