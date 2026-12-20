/**
 * Đăng nhập quản trị — JWT trong cookie httpOnly `mkt_token`.
 */
import bcrypt from 'bcryptjs'
import jwt from 'jsonwebtoken'
import pool from './db'

export type Role = 'admin' | 'editor' | 'staff'

export interface AuthUser {
  id:       number
  username: string
  fullname: string
  role:     Role
}

export const AUTH_COOKIE = 'mkt_token'
const TOKEN_TTL = '7d'

function secret(): string {
  const s = process.env.JWT_SECRET
  if (!s || s.length < 16) throw new Error('JWT_SECRET trong backend/.env phải dài ít nhất 16 ký tự.')
  return s
}

export function signToken(u: AuthUser): string {
  return jwt.sign({ sub: u.id, role: u.role }, secret(), { expiresIn: TOKEN_TTL, algorithm: 'HS256' })
}

/** Trả id người dùng nếu token hợp lệ; trạng thái/vai trò đọc lại từ DB ở middleware */
export function verifyToken(token: string): number | null {
  try {
    const p = jwt.verify(token, secret(), { algorithms: ['HS256'] }) as { sub?: number }
    return typeof p.sub === 'number' ? p.sub : null
  } catch {
    return null
  }
}

export async function findActiveUser(id: number): Promise<AuthUser | null> {
  const { rows } = await pool.query<AuthUser>(
    `SELECT id, username, fullname, role FROM users WHERE id = $1 AND status = 'active'`, [id],
  )
  return rows[0] ?? null
}

let dummyHash: string | null = null

export async function login(username: string, password: string): Promise<AuthUser | null> {
  const { rows: [u] } = await pool.query<AuthUser & { password_hash: string; status: string }>(
    'SELECT id, username, fullname, role, status, password_hash FROM users WHERE lower(username) = lower($1)', [username.trim()],
  )
  // So bcrypt cả khi không có tài khoản — thời gian trả lời không lộ tên đăng nhập có tồn tại hay không
  dummyHash ??= await bcrypt.hash('khong-co-tai-khoan', 12)
  const ok = await bcrypt.compare(password, u?.password_hash ?? dummyHash)
  if (!u || !ok || u.status !== 'active') return null
  return { id: u.id, username: u.username, fullname: u.fullname, role: u.role }
}

export async function hashPassword(pw: string): Promise<string> {
  return bcrypt.hash(pw, 12)
}

/** Bảng users trống ⇒ tạo admin đầu tiên từ ADMIN_USERNAME / ADMIN_PASSWORD */
export async function ensureFirstAdmin(): Promise<void> {
  const { rows: [{ n }] } = await pool.query<{ n: number }>('SELECT COUNT(*)::int AS n FROM users')
  if (n > 0) return
  const username = process.env.ADMIN_USERNAME?.trim()
  const password = process.env.ADMIN_PASSWORD ?? ''
  if (!username || password.length < 8) {
    console.warn('[Auth] Chưa có tài khoản nào. Đặt ADMIN_USERNAME và ADMIN_PASSWORD (≥ 8 ký tự) trong backend/.env rồi khởi động lại.')
    return
  }
  await pool.query(
    `INSERT INTO users (username, fullname, password_hash, role) VALUES ($1, $2, $3, 'admin')`,
    [username, 'Quản trị viên', await hashPassword(password)],
  )
  console.log(`[Auth] Đã tạo tài khoản quản trị đầu tiên "${username}". Đổi mật khẩu sau khi đăng nhập.`)
}
