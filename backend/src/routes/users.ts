/**
 * Quản lý tài khoản — chỉ role `admin` (mount ở index.ts sau requireAuth + requireRole('admin')).
 *
 * Chặn 3 thao tác tự-hại: tự đổi vai trò, tự khoá, tự xoá. Người gọi luôn là
 * admin đang hoạt động và luôn còn lại, nên không cần guard "admin cuối cùng".
 * Mật khẩu của chính mình đổi ở /cai-dat (đòi mật khẩu hiện tại), không ở đây.
 *
 * Khoá / xoá có hiệu lực ngay: middleware đọc lại DB ở mỗi request.
 */
import { Router } from 'express'
import pool from '../services/db'
import { hashPassword, type Role } from '../services/auth'
import type { AuthedRequest } from '../middleware/auth'
import { HttpError, idParam } from './util'

const router = Router()

const ROLES: Role[] = ['admin', 'editor', 'staff']
const USERNAME_RE = /^[a-zA-Z0-9._-]{3,60}$/
const COLUMNS = 'id, username, fullname, role, status, created_at, updated_at'

function cleanUsername(v: unknown): string {
  const s = String(v ?? '').trim()
  if (!USERNAME_RE.test(s)) throw new HttpError(400, 'Tên đăng nhập 3–60 ký tự, chỉ gồm chữ không dấu, số và . _ -')
  return s
}

function cleanPassword(v: unknown): string {
  const s = String(v ?? '')
  if (s.length < 8) throw new HttpError(400, 'Mật khẩu phải dài ít nhất 8 ký tự.')
  if (s.length > 200) throw new HttpError(400, 'Mật khẩu quá dài.')
  return s
}

function cleanRole(v: unknown): Role {
  const s = String(v ?? '') as Role
  if (!ROLES.includes(s)) throw new HttpError(400, 'Vai trò không hợp lệ.')
  return s
}

function cleanFullname(v: unknown): string {
  return String(v ?? '').trim().slice(0, 120)
}

/** Trùng tên đăng nhập (unique index lower(username)) ⇒ câu dễ hiểu thay vì "Lỗi hệ thống" */
function rethrowDuplicate(e: unknown): never {
  if ((e as { code?: string })?.code === '23505') throw new HttpError(400, 'Tên đăng nhập này đã có người dùng.')
  throw e
}

router.get('/', async (_req, res) => {
  const { rows } = await pool.query(`SELECT ${COLUMNS} FROM users ORDER BY id`)
  res.json({ success: true, data: rows })
})

router.post('/', async (req, res) => {
  const username = cleanUsername(req.body?.username)
  const password = cleanPassword(req.body?.password)
  const role = cleanRole(req.body?.role ?? 'staff')
  const fullname = cleanFullname(req.body?.fullname)
  try {
    const { rows: [u] } = await pool.query(
      `INSERT INTO users (username, fullname, password_hash, role) VALUES ($1, $2, $3, $4) RETURNING ${COLUMNS}`,
      [username, fullname, await hashPassword(password), role],
    )
    res.status(201).json({ success: true, data: u })
  } catch (e) {
    rethrowDuplicate(e)
  }
})

/** Sửa họ tên / tên đăng nhập / vai trò / trạng thái — chỉ field nào có trong body */
router.put('/:id', async (req: AuthedRequest, res) => {
  const id = idParam(req)
  const self = id === req.user!.id
  const sets: string[] = []
  const vals: unknown[] = [id]
  const add = (col: string, v: unknown) => { vals.push(v); sets.push(`${col} = $${vals.length}`) }

  if (req.body?.username !== undefined) add('username', cleanUsername(req.body.username))
  if (req.body?.fullname !== undefined) add('fullname', cleanFullname(req.body.fullname))
  if (req.body?.role !== undefined) {
    if (self) throw new HttpError(400, 'Không tự đổi vai trò của chính mình — nhờ một quản trị viên khác.')
    add('role', cleanRole(req.body.role))
  }
  if (req.body?.status !== undefined) {
    const status = String(req.body.status)
    if (status !== 'active' && status !== 'locked') throw new HttpError(400, 'Trạng thái không hợp lệ.')
    if (self && status === 'locked') throw new HttpError(400, 'Không tự khoá tài khoản của chính mình.')
    add('status', status)
  }
  if (!sets.length) throw new HttpError(400, 'Không có gì để lưu.')

  try {
    const { rows: [u] } = await pool.query(`UPDATE users SET ${sets.join(', ')} WHERE id = $1 RETURNING ${COLUMNS}`, vals)
    if (!u) throw new HttpError(404, 'Không tìm thấy tài khoản.')
    res.json({ success: true, data: u })
  } catch (e) {
    rethrowDuplicate(e)
  }
})

/** Đặt lại mật khẩu hộ — không đòi mật khẩu cũ (người kia đã quên) */
router.post('/:id/reset-password', async (req: AuthedRequest, res) => {
  const id = idParam(req)
  if (id === req.user!.id) throw new HttpError(400, 'Đổi mật khẩu của chính bạn ở trang Cài đặt (cần nhập mật khẩu hiện tại).')
  const password = cleanPassword(req.body?.password)
  const { rowCount } = await pool.query('UPDATE users SET password_hash = $2 WHERE id = $1', [id, await hashPassword(password)])
  if (!rowCount) throw new HttpError(404, 'Không tìm thấy tài khoản.')
  res.json({ success: true, message: 'Đã đặt lại mật khẩu.' })
})

/** Xoá: bài đăng / tin đã gửi của người đó giữ lại (khoá ngoại ON DELETE SET NULL) */
router.delete('/:id', async (req: AuthedRequest, res) => {
  const id = idParam(req)
  if (id === req.user!.id) throw new HttpError(400, 'Không tự xoá tài khoản của chính mình.')
  const { rowCount } = await pool.query('DELETE FROM users WHERE id = $1', [id])
  if (!rowCount) throw new HttpError(404, 'Không tìm thấy tài khoản.')
  res.json({ success: true })
})

export default router
