import type { Request, Response, NextFunction } from 'express'
import { AUTH_COOKIE, findActiveUser, verifyToken, type AuthUser, type Role } from '../services/auth'

export type AuthedRequest = Request & { user?: AuthUser }

export async function requireAuth(req: AuthedRequest, res: Response, next: NextFunction): Promise<void> {
  const token = req.cookies?.[AUTH_COOKIE]
  const id = token ? verifyToken(token) : null
  // Đọc lại DB mỗi request: khoá tài khoản là có hiệu lực ngay, không chờ token hết hạn
  const user = id ? await findActiveUser(id).catch(() => null) : null
  if (!user) {
    res.status(401).json({ success: false, message: 'Phiên đăng nhập đã hết — đăng nhập lại.' })
    return
  }
  req.user = user
  next()
}

export function requireRole(...roles: Role[]) {
  return (req: AuthedRequest, res: Response, next: NextFunction): void => {
    if (!req.user || !roles.includes(req.user.role)) {
      res.status(403).json({ success: false, message: 'Tài khoản của bạn không có quyền làm việc này.' })
      return
    }
    next()
  }
}
