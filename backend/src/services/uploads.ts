/**
 * Ảnh tải lên — đổi sang WebP 85, tối đa 1920px, lưu `backend/uploads/`,
 * ghi bảng `media`. Khi đăng, `social/media.ts` đổi tiếp sang JPEG cho
 * Instagram (IG chỉ nhận JPEG).
 */
import fs from 'fs'
import path from 'path'
import crypto from 'crypto'
import sharp from 'sharp'
import pool from './db'
import { publicApiBase } from './social/config'

export const UPLOADS_DIR = path.resolve(__dirname, '../../uploads')

export async function saveUploadedImage(buffer: Buffer, originalName: string, brandId: number | null) {
  const img = sharp(buffer).rotate().resize(1920, 1920, { fit: 'inside', withoutEnlargement: true })
  const out = await img.webp({ quality: 85 }).toBuffer({ resolveWithObject: true })
  const filename = `${crypto.randomUUID()}.webp`
  await fs.promises.mkdir(UPLOADS_DIR, { recursive: true })
  await fs.promises.writeFile(path.join(UPLOADS_DIR, filename), out.data)
  const url = `${publicApiBase()}/uploads/${filename}`
  const { rows: [row] } = await pool.query(
    `INSERT INTO media (brand_id, filename, original_name, url, size_bytes, width, height)
     VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
    [brandId, filename, originalName.slice(0, 255), url, out.info.size, out.info.width, out.info.height],
  )
  return row
}

export async function deleteMedia(id: number): Promise<boolean> {
  const { rows: [m] } = await pool.query<{ filename: string }>('DELETE FROM media WHERE id = $1 RETURNING filename', [id])
  if (!m) return false
  // Dòng DB mất trước, file sau: file mất mà dòng còn là ảnh vỡ; ngược lại chỉ là rác
  await fs.promises.unlink(path.join(UPLOADS_DIR, path.basename(m.filename))).catch(() => {})
  return true
}
