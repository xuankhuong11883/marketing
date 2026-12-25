/**
 * Test đăng BÀI VIẾT WEBSITE trên máy chủ GIẢ của Nocovy + Phật Thủ (không chạm
 * website thật). ⚠️ CẦN `DATABASE_URL`: chạy đúng luồng pushWebPost (nhận bài,
 * tải ảnh, ghi trạng thái) trên DB của Hub, mọi dòng tạo ra được xoá ở cuối.
 *   npm run test:web
 */
import 'dotenv/config'
import fs from 'fs'
import http from 'http'
import path from 'path'
import type { AddressInfo } from 'net'
import pool from '../src/services/db'
import { UPLOADS_DIR } from '../src/services/uploads'
import { forgetSession, testConnection } from '../src/services/web/connectors'
import { pushWebPost, slugify } from '../src/services/web/publish'

let failed = 0
let passed = 0
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) { passed++; return }
  failed++
  console.error(`✗ ${name}`, detail ?? '')
}

interface Seen { method: string; url: string; headers: http.IncomingHttpHeaders; body: Buffer }

/** Máy chủ giả: ghi lại mọi request, trả lời theo `handle`. */
async function mock(handle: (r: Seen, n: number) => { status?: number; json?: unknown; cookie?: string }) {
  const seen: Seen[] = []
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => {
      const s = { method: req.method!, url: req.url!, headers: req.headers, body: Buffer.concat(chunks) }
      seen.push(s)
      const out = handle(s, seen.length)
      if (out.cookie) res.setHeader('Set-Cookie', out.cookie)
      res.writeHead(out.status ?? 200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(out.json ?? {}))
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen, close: () => server.close() }
}

const json = (s: Seen) => JSON.parse(s.body.toString('utf8') || '{}')

async function main() {
  check('slugify tiếng Việt', slugify('Đông trùng hạ thảo: Cách dùng đúng!') === 'dong-trung-ha-thao-cach-dung-dung')

  // Ảnh "của Hub" để kiểm tra việc tải ảnh sang site
  await fs.promises.mkdir(UPLOADS_DIR, { recursive: true })
  const imgName = `test-web-${Date.now()}.webp`
  await fs.promises.writeFile(path.join(UPLOADS_DIR, imgName), Buffer.from('RIFF0000WEBPVP8 fake'))
  const hubImg = `/uploads/${imgName}`

  const siteIds: number[] = []
  const postIds: number[] = []
  try {
    // ── Nocovy giả ──
    let expireOnce = true
    const noc = await mock((r) => {
      if (r.url === '/api/admin/auth/login') return { json: { success: true }, cookie: 'nocovy_admin_token=TOK1; Path=/; HttpOnly' }
      if (r.headers.authorization !== 'Bearer TOK1') return { status: 401, json: { message: 'Chưa đăng nhập' } }
      if (r.url === '/api/admin/categories/blog') return { json: { success: true, flat: [{ id: 3, name: 'Kiến thức', parent_id: null }] } }
      if (r.url === '/api/admin/upload') return { status: 201, json: { success: true, data: { url: 'https://api.nocovy.test/uploads/abc.webp' } } }
      if (r.url === '/api/admin/knowledge' && r.method === 'POST') return { status: 201, json: { success: true, data: { id: 77, slug: json(r).slug } } }
      if (r.url === '/api/admin/knowledge/77' && r.method === 'PUT') {
        // Lần cập nhật đầu: giả phiên hết hạn ⇒ Hub phải đăng nhập lại rồi gửi lại
        if (expireOnce) { expireOnce = false; return { status: 401, json: { message: 'Phiên hết hạn' } } }
        return { json: { success: true, data: { id: 77, slug: json(r).slug } } }
      }
      return { status: 404, json: { message: 'không có' } }
    })
    const { rows: [ns] } = await pool.query(
      `INSERT INTO web_sites (name, kind, api_url, site_url, username, password) VALUES ('ZZ test nocovy', 'nocovy', $1, 'https://nocovy.test', 'hub', 'pw') RETURNING id`,
      [noc.url],
    )
    siteIds.push(ns.id)

    const t = await testConnection({ ...ns, id: ns.id, kind: 'nocovy', api_url: noc.url, site_url: 'https://nocovy.test', username: 'hub', password: 'pw', lang: 'vi' })
    check('nocovy: kiểm tra kết nối đếm chuyên mục', t.categories === 1, t)

    const longTitle = 'T'.repeat(90)
    const { rows: [np] } = await pool.query(
      `INSERT INTO web_posts (site_id, title, content, meta_title, cover_image, category_ids)
       VALUES ($1, 'Đông trùng hạ thảo dùng thế nào', $2, $3, $4, '{3}') RETURNING id`,
      [ns.id, `<p>Mở đầu</p><img src="${hubImg}" alt="ảnh"><p><img src="https://cdn.ngoai.test/x.jpg"></p>`, longTitle, hubImg],
    )
    postIds.push(np.id)

    noc.seen.length = 0
    const done = await pushWebPost(np.id, 'publish')
    const create = noc.seen.find((s) => s.url === '/api/admin/knowledge')!
    const body = create ? json(create) : {}
    check('nocovy: đăng ⇒ status published', done.status === 'published' && done.remote_id === 77, done)
    check('nocovy: link công khai = site/slug', done.remote_url === 'https://nocovy.test/dong-trung-ha-thao-dung-the-nao', done.remote_url)
    check('nocovy: gửi status published', body.status === 'published')
    check('nocovy: slug tự sinh từ tiêu đề', body.slug === 'dong-trung-ha-thao-dung-the-nao', body.slug)
    check('nocovy: meta_title cắt về 70', body.meta_title?.length === 70)
    check('nocovy: ảnh Hub đổi sang ảnh của site (thân bài)', body.content.includes('https://api.nocovy.test/uploads/abc.webp') && !body.content.includes(hubImg), body.content)
    check('nocovy: ảnh ngoài giữ nguyên', body.content.includes('https://cdn.ngoai.test/x.jpg'))
    check('nocovy: ảnh đại diện cũng đổi', body.cover_image_url === 'https://api.nocovy.test/uploads/abc.webp')
    check('nocovy: cùng một ảnh chỉ tải lên MỘT lần', noc.seen.filter((s) => s.url === '/api/admin/upload').length === 1)
    check('nocovy: tải ảnh dạng multipart', String(noc.seen.find((s) => s.url === '/api/admin/upload')?.headers['content-type']).startsWith('multipart/form-data'))

    noc.seen.length = 0
    await pool.query(`UPDATE web_posts SET title = 'Đông trùng hạ thảo dùng thế nào (cập nhật)' WHERE id = $1`, [np.id])
    const upd = await pushWebPost(np.id, 'publish')
    check('nocovy: cập nhật dùng PUT vào đúng bài', noc.seen.some((s) => s.method === 'PUT' && s.url === '/api/admin/knowledge/77') && upd.status === 'published')
    check('nocovy: cập nhật không tải lại ảnh', !noc.seen.some((s) => s.url === '/api/admin/upload'))
    check('nocovy: phiên hết hạn ⇒ đăng nhập lại 1 lần', noc.seen.filter((s) => s.url === '/api/admin/auth/login').length === 1)

    let draftErr = ''
    try { await pushWebPost(np.id, 'draft') } catch (e) { draftErr = (e as Error).message }
    check('nocovy: bài đã đăng thì không "đẩy nháp" (sẽ gỡ bài)', draftErr.includes('Cập nhật'), draftErr)
    const { rows: [after] } = await pool.query('SELECT status FROM web_posts WHERE id = $1', [np.id])
    check('nocovy: chặn đẩy nháp vẫn giữ trạng thái đã đăng', after.status === 'published', after.status)
    noc.close()

    // ── Nocovy bật 2FA ──
    const tfa = await mock(() => ({ json: { success: true, twoFactorRequired: true, challenge: 'x' } }))
    let tfaErr = ''
    try { await testConnection({ id: 999001, kind: 'nocovy', api_url: tfa.url, site_url: 'x', username: 'a', password: 'b', lang: 'vi' }) } catch (e) { tfaErr = (e as Error).message }
    check('nocovy: tài khoản bật 2FA ⇒ báo rõ', tfaErr.includes('xác thực 2 lớp'), tfaErr)
    tfa.close()

    // ── Phật Thủ giả ──
    const pt = await mock((r) => {
      if (r.method !== 'GET' && r.headers['x-requested-with'] !== 'phatthu-admin') return { status: 403, json: { error: 'Thiếu header bảo vệ CSRF' } }
      if (r.url === '/api/admin/login') return { json: { id: 1 }, cookie: 'pt_admin=PT1; Path=/; HttpOnly; SameSite=Lax' }
      if (!String(r.headers.cookie ?? '').includes('pt_admin=PT1')) return { status: 401, json: { error: 'Phiên đăng nhập đã hết hạn' } }
      if (r.url.startsWith('/api/admin/terms')) return { json: [{ id: 5, name: 'Trà', parentId: null }] }
      if (r.url === '/api/admin/media') return { status: 201, json: { id: 1, url: '/api/uploads/anh-1.webp' } }
      if (r.url === '/api/admin/articles' && r.method === 'POST') return { status: 201, json: { id: 12, slug: json(r).slug } }
      return { status: 404, json: { error: 'không có' } }
    })
    const { rows: [ps] } = await pool.query(
      `INSERT INTO web_sites (name, kind, api_url, site_url, username, password, lang) VALUES ('ZZ test phatthu', 'phatthu', $1, 'https://phatthu.test', 'hub', 'pw', 'en') RETURNING id`,
      [pt.url],
    )
    siteIds.push(ps.id)
    const { rows: [pp] } = await pool.query(
      `INSERT INTO web_posts (site_id, title, content, slug, tags, meta_description, cover_image)
       VALUES ($1, 'Buddha hand tea', $2, 'buddha-hand-tea', '{trà,quà tết}', 'Mô tả', $3) RETURNING id`,
      [ps.id, `<p>Hello</p><img src="${hubImg}">`, hubImg],
    )
    postIds.push(pp.id)
    const d2 = await pushWebPost(pp.id, 'draft')
    const art = pt.seen.find((s) => s.url === '/api/admin/articles')
    const ab = art ? json(art) : {}
    check('phatthu: đẩy nháp ⇒ remote_draft', d2.status === 'remote_draft' && d2.remote_id === 12, d2)
    check('phatthu: gửi status draft + lang en', ab.status === 'draft' && ab.lang === 'en')
    check('phatthu: link tiếng Anh /en/blog/', d2.remote_url === 'https://phatthu.test/en/blog/buddha-hand-tea', d2.remote_url)
    check('phatthu: seo + thẻ đúng dạng', ab.seo?.description === 'Mô tả' && Array.isArray(ab.tags) && ab.tags.length === 2)
    check('phatthu: ảnh đổi sang /api/uploads/ của site', ab.featuredImage === '/api/uploads/anh-1.webp' && ab.content.includes('/api/uploads/anh-1.webp'))
    const up = pt.seen.find((s) => s.url === '/api/admin/media')
    check('phatthu: tải ảnh thô kèm X-File-Name', !!up && up.headers['x-file-name'] === encodeURIComponent(imgName) && up.body.length > 0)
    check('phatthu: mọi request ghi có header chống CSRF', pt.seen.filter((s) => s.method !== 'GET').every((s) => s.headers['x-requested-with'] === 'phatthu-admin'))
    pt.close()

    // ── Bài chưa đủ điều kiện ──
    const { rows: [bad] } = await pool.query(`INSERT INTO web_posts (site_id, title, content) VALUES ($1, 'ab', '') RETURNING id`, [ps.id])
    postIds.push(bad.id)
    let badErr = ''
    try { await pushWebPost(bad.id, 'publish') } catch (e) { badErr = (e as Error).message }
    const { rows: [badRow] } = await pool.query('SELECT status, last_error FROM web_posts WHERE id = $1', [bad.id])
    check('chặn bài tiêu đề quá ngắn', badErr.includes('tiêu đề'), badErr)
    check('bài lỗi ⇒ status failed + ghi lỗi', badRow.status === 'failed' && !!badRow.last_error)

    // ── Chống đẩy trùng ──
    await pool.query(`UPDATE web_posts SET status = 'publishing' WHERE id = $1`, [bad.id])
    let busyErr = ''
    try { await pushWebPost(bad.id, 'publish') } catch (e) { busyErr = (e as Error).message }
    check('bài đang đẩy ⇒ lần bấm thứ hai bị từ chối', busyErr.includes('đang được đẩy'), busyErr)
  } finally {
    if (postIds.length) await pool.query('DELETE FROM web_posts WHERE id = ANY($1::int[])', [postIds])
    if (siteIds.length) await pool.query('DELETE FROM web_sites WHERE id = ANY($1::int[])', [siteIds])
    siteIds.forEach(forgetSession)
    await fs.promises.unlink(path.join(UPLOADS_DIR, imgName)).catch(() => {})
    await pool.end()
  }
  console.log(`${passed} ca đạt, ${failed} ca hỏng`)
  if (failed) process.exit(1)
}

main().catch((e) => { console.error(e); process.exit(1) })
