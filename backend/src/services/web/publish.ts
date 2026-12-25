/**
 * Đẩy bài viết website từ Hub lên site.
 *
 * - **Ảnh**: bài soạn ở Hub trỏ ảnh về `/uploads/` của Hub — website không nên
 *   hiện ảnh từ một máy chủ nội bộ. Trước khi đẩy, mọi ảnh của Hub (trong thân
 *   bài + ảnh đại diện) được TẢI LÊN thư viện media của site rồi thay URL. Bản
 *   đồ ảnh lưu ở `web_posts.remote_media` để lần cập nhật sau không tải lại.
 * - **Chống đẩy trùng**: câu UPDATE nhận bài (`status → 'publishing'`) có điều
 *   kiện, hai lần bấm / cron + bấm cùng lúc thì chỉ một bên chạy. Lần đầu tạo
 *   bài trên site mà đẩy trùng là thành HAI bài trên website.
 * - **Lịch do Hub giữ** (không dùng 'scheduled' của site): tới giờ cron mới đẩy,
 *   nên sửa / huỷ lịch ở Hub luôn có tác dụng.
 */
import fs from 'fs'
import path from 'path'
import pool from '../db'
import { UPLOADS_DIR } from '../uploads'
import { publicApiBase } from '../social/config'
import { pushPost, uploadImage, WebSiteError, type SiteConn } from './connectors'

export function slugify(s: string): string {
  return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 120).replace(/-+$/, '')
}

export async function loadSite(id: number): Promise<SiteConn & { is_active: boolean; brand_id: number | null; name: string }> {
  const { rows: [s] } = await pool.query('SELECT * FROM web_sites WHERE id = $1', [id])
  if (!s) throw new WebSiteError('Không tìm thấy website.', 404)
  return s
}

/** Đường dẫn file của Hub nếu URL là ảnh tải lên Hub, ngược lại null. */
function hubFile(url: string): string | null {
  const m = url.match(/\/uploads\/([A-Za-z0-9._-]+)$/)
  if (!m) return null
  const own = url.startsWith('/uploads/') || url.startsWith(`${publicApiBase()}/uploads/`)
  return own ? path.join(UPLOADS_DIR, m[1]!) : null
}

const MIME: Record<string, string> = { '.webp': 'image/webp', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif' }

async function mapImages(site: SiteConn, html: string, cover: string | null, cache: Record<string, string>) {
  const urls = new Set<string>()
  for (const m of html.matchAll(/<img\b[^>]*\bsrc="([^"]+)"/gi)) urls.add(m[1]!)
  if (cover) urls.add(cover)
  for (const u of urls) {
    const file = hubFile(u)
    if (!file || cache[`${site.id}|${u}`]) continue
    const data = await fs.promises.readFile(file).catch(() => null)
    if (!data) throw new WebSiteError(`Ảnh ${path.basename(file)} không còn trên máy chủ Hub — bỏ ảnh đó khỏi bài rồi đăng lại.`, 400)
    cache[`${site.id}|${u}`] = await uploadImage(site, data, path.basename(file), MIME[path.extname(file).toLowerCase()] ?? 'image/webp')
  }
  const swap = (u: string) => cache[`${site.id}|${u}`] ?? u
  const content = html.replace(/(<img\b[^>]*\bsrc=")([^"]+)(")/gi, (_m, a: string, u: string, b: string) => a + swap(u) + b)
  return { content, cover: cover ? swap(cover) : null }
}

export function postProblems(p: { title: string; content: string; site_id: number | null }): string | null {
  if (!p.site_id) return 'Chọn website để đăng.'
  if (p.title.trim().length < 3) return 'Nhập tiêu đề (ít nhất 3 ký tự).'
  if (!p.content.replace(/<[^>]*>/g, '').trim() && !/<img\b/i.test(p.content)) return 'Bài chưa có nội dung.'
  return null
}

/**
 * Đẩy một bài lên site. `mode`: 'draft' = bản nháp trên site, 'publish' = đăng.
 * `from`: các trạng thái được phép nhận (cron chỉ nhận 'scheduled').
 */
export async function pushWebPost(postId: number, mode: 'draft' | 'publish', from: string[] = ['draft', 'scheduled', 'remote_draft', 'published', 'failed']) {
  const { rows: [p] } = await pool.query(
    `UPDATE web_posts w SET status = 'publishing', last_error = NULL
       FROM (SELECT id, status AS prev FROM web_posts WHERE id = $1 FOR UPDATE) o
      WHERE w.id = o.id AND o.prev = ANY($2::text[])
      RETURNING w.*, o.prev`,
    [postId, from],
  )
  if (!p) throw new WebSiteError('Bài đang được đẩy lên website hoặc không ở trạng thái đẩy được.', 409)

  const prev: string = p.prev
  try {
    const problem = postProblems(p)
    if (problem) throw new WebSiteError(problem, 400)
    const site = await loadSite(p.site_id)
    if (!site.is_active) throw new WebSiteError('Website này đang tắt kết nối.', 400)

    const cache: Record<string, string> = { ...(p.remote_media ?? {}) }
    const { content, cover } = await mapImages(site, p.content, p.cover_image, cache)
    const publish = mode === 'publish'
    // Bài đã đăng mà bấm "Đẩy bản nháp" thì site sẽ GỠ bài xuống — chặn, đó gần như luôn là bấm nhầm
    if (!publish && prev === 'published') throw new WebSiteError('Bài đã đăng trên website. Bấm "Cập nhật" để sửa bài đang đăng.', 400)
    const publishedAt = publish ? new Date(p.published_at ?? Date.now()).toISOString() : null
    // Đẩy bản nháp của bài đang hẹn giờ (để xem trước trên site) thì vẫn giữ lịch
    const nextStatus = publish ? 'published' : prev === 'scheduled' ? 'scheduled' : 'remote_draft'

    const r = await pushPost(site, p.remote_id, {
      title: p.title.trim(), slug: p.slug || slugify(p.title) || `bai-viet-${p.id}`, content,
      excerpt: p.excerpt, meta_title: p.meta_title, meta_description: p.meta_description, focus_keyword: p.focus_keyword,
      cover_image: cover, category_ids: p.category_ids ?? [], tags: p.tags ?? [], publish, published_at: publishedAt,
    })
    const { rows: [done] } = await pool.query(
      `UPDATE web_posts SET status = $2, remote_id = $3, remote_url = $4, remote_media = $5::jsonb, pushed_at = NOW(),
              published_at = CASE WHEN $6 THEN COALESCE(published_at, NOW()) ELSE published_at END,
              scheduled_at = CASE WHEN $6 THEN NULL ELSE scheduled_at END, last_error = NULL
        WHERE id = $1 RETURNING *`,
      [postId, nextStatus, r.remoteId, r.url, JSON.stringify(cache), publish],
    )
    await pool.query('UPDATE web_sites SET last_ok_at = NOW(), last_error = NULL WHERE id = $1', [site.id])
    return done
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    // Bài đang đăng mà lần CẬP NHẬT hỏng: vẫn đang đăng trên site, chỉ ghi lỗi.
    // Bài hẹn giờ hỏng: về 'failed' để không bị cron nhặt lại mỗi phút.
    await pool.query(`UPDATE web_posts SET status = $2, last_error = $3 WHERE id = $1`,
      [postId, prev === 'published' || prev === 'remote_draft' ? prev : 'failed', msg.slice(0, 1000)])
    if (p.site_id && !(e instanceof WebSiteError && e.status === 400)) {
      await pool.query('UPDATE web_sites SET last_error = $2 WHERE id = $1', [p.site_id, msg.slice(0, 500)]).catch(() => {})
    }
    throw e
  }
}

/** Cron mỗi phút: đẩy các bài hẹn giờ đã tới giờ, tuần tự. */
export async function runDueWebPosts(): Promise<void> {
  try {
    const { rows } = await pool.query<{ id: number }>(
      `SELECT id FROM web_posts WHERE status = 'scheduled' AND scheduled_at <= NOW() ORDER BY scheduled_at LIMIT 10`,
    )
    for (const r of rows) {
      try {
        await pushWebPost(r.id, 'publish', ['scheduled'])
        console.log(`[WEB] Đã đăng bài hẹn giờ #${r.id}`)
      } catch (e) {
        console.error(`[WEB] Bài hẹn giờ #${r.id} lỗi:`, (e as Error).message)
      }
    }
  } catch (e) {
    console.error('[WEB] runDueWebPosts:', (e as Error).message)
  }
}

/** Bài kẹt 'publishing' (máy chủ tắt giữa chừng) quá 15 phút ⇒ ghi lỗi để người dùng đẩy lại. */
export async function releaseStuckWebPosts(): Promise<void> {
  await pool.query(
    `UPDATE web_posts SET status = 'failed', last_error = 'Lần đẩy trước bị ngắt giữa chừng — kiểm tra trên website rồi đẩy lại.'
      WHERE status = 'publishing' AND updated_at < NOW() - INTERVAL '15 minutes'`,
  ).catch(() => {})
}
