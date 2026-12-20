import type { Request } from 'express'

export const toId = (v: unknown): number | null => {
  const n = Number.parseInt(String(v), 10)
  return Number.isFinite(n) && n > 0 ? n : null
}

/** Lỗi nghiệp vụ — error handler trả đúng mã + câu này cho người dùng */
export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message)
  }
}

export function idParam(req: Request, name = 'id'): number {
  const id = toId(req.params[name])
  if (!id) throw new HttpError(400, 'Mã không hợp lệ.')
  return id
}

export function pageParams(req: Request, maxLimit = 100): { page: number; limit: number; offset: number } {
  const page = Math.max(1, toId(req.query.page) ?? 1)
  const limit = Math.min(maxLimit, Math.max(1, toId(req.query.limit) ?? 20))
  return { page, limit, offset: (page - 1) * limit }
}
