/**
 * Chuẩn bị ảnh để đăng lên mạng xã hội.
 *
 * Thư viện Media lưu WebP, mà:
 *   · Instagram Content Publishing CHỈ nhận JPEG, và chỉ nhận tỷ lệ 4:5 → 1.91:1
 *     (ngoài dải là lỗi "aspect ratio not supported", bài không lên).
 *   · Instagram / TikTok / Zalo chỉ nhận URL — chính họ tải ảnh về, nên URL phải
 *     công khai (xem `publicApiBase()`).
 * Vì vậy mỗi ảnh được đổi sang JPEG (độn nền trắng nếu lệch tỷ lệ), lưu vào
 * `uploads/social/<hash>.jpg` — tên theo hash nội dung nên đăng lại không sinh
 * file mới. Facebook thì nhận thẳng bytes (multipart) nên không phụ thuộc URL.
 */
import sharp from 'sharp'
import path from 'path'
import fs from 'fs'
import crypto from 'crypto'
import { UPLOADS_DIR } from '../uploads'
import { publicApiBase } from './config'

const SOCIAL_DIR = path.join(UPLOADS_DIR, 'social')
const MAX_SIDE = 1440
/** Ảnh tải từ URL ngoài: trần 15MB để một URL lạ không làm đầy RAM */
const MAX_REMOTE_BYTES = 15 * 1024 * 1024

export interface PreparedImage {
  buffer:    Buffer
  publicUrl: string
  width:     number
  height:    number
}

/** Ảnh nằm trong uploads/ của chính server thì đọc từ đĩa, không gọi HTTP vòng */
function localPath(url: string): string | null {
  try {
    const pathname = url.startsWith('/') ? url : new URL(url).pathname
    if (!pathname.startsWith('/uploads/')) return null
    const name = path.basename(pathname.split('?')[0])
    if (!name || name.startsWith('.')) return null
    const p = path.join(UPLOADS_DIR, name)
    return fs.existsSync(p) ? p : null
  } catch {
    return null
  }
}

async function readSource(url: string): Promise<Buffer> {
  const local = localPath(url)
  if (local) return fs.promises.readFile(local)
  if (!/^https?:\/\//i.test(url)) throw new Error(`Ảnh không hợp lệ: ${url}`)
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 20_000)
  try {
    const res = await fetch(url, { signal: ctrl.signal })
    if (!res.ok) throw new Error(`Không tải được ảnh (${res.status}): ${url}`)
    const type = res.headers.get('content-type') ?? ''
    if (!type.startsWith('image/')) throw new Error(`URL không trả về ảnh (${type || 'không rõ'}): ${url}`)
    const buf = Buffer.from(await res.arrayBuffer())
    if (buf.length > MAX_REMOTE_BYTES) throw new Error(`Ảnh quá nặng: ${url}`)
    return buf
  } finally {
    clearTimeout(timer)
  }
}

/**
 * @param fitInstagram độn nền trắng để tỷ lệ nằm trong 4:5 → 1.91:1
 */
export async function prepareImage(url: string, fitInstagram = false): Promise<PreparedImage> {
  const source = await readSource(url)
  let img = sharp(source).rotate().resize(MAX_SIDE, MAX_SIDE, { fit: 'inside', withoutEnlargement: true })
  const resized = await img.toBuffer({ resolveWithObject: true })
  let { width, height } = resized.info
  img = sharp(resized.data)

  if (fitInstagram && width && height) {
    const ratio = width / height
    if (ratio < 0.8) {
      // Ảnh quá dọc → độn hai bên
      const target = Math.ceil(height * 0.8)
      const pad = Math.ceil((target - width) / 2)
      img = img.extend({ left: pad, right: pad, background: '#ffffff' })
      width += pad * 2
    } else if (ratio > 1.91) {
      const target = Math.ceil(width / 1.91)
      const pad = Math.ceil((target - height) / 2)
      img = img.extend({ top: pad, bottom: pad, background: '#ffffff' })
      height += pad * 2
    }
  }

  const buffer = await img.flatten({ background: '#ffffff' }).jpeg({ quality: 90, mozjpeg: true }).toBuffer()
  const hash = crypto.createHash('sha1').update(buffer).digest('hex').slice(0, 24)
  const filename = `${hash}.jpg`
  await fs.promises.mkdir(SOCIAL_DIR, { recursive: true })
  const filepath = path.join(SOCIAL_DIR, filename)
  if (!fs.existsSync(filepath)) await fs.promises.writeFile(filepath, buffer)

  return { buffer, publicUrl: `${publicApiBase()}/uploads/social/${filename}`, width, height }
}

export async function prepareImages(urls: string[], fitInstagram = false): Promise<PreparedImage[]> {
  const out: PreparedImage[] = []
  // Tuần tự: sharp đã đa luồng bên trong, chạy song song 10 ảnh 1440px chỉ tăng RAM
  for (const u of urls) out.push(await prepareImage(u, fitInstagram))
  return out
}
