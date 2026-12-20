/**
 * Route CÔNG KHAI — nơi Meta / Zalo / TikTok / YouTube / Threads / LinkedIn / X gọi về.
 *
 *   GET  /api/social/oauth/:platform/callback   ← trình duyệt quay về sau khi cấp quyền
 *   GET  /api/social/webhook/meta               ← Meta xác minh webhook (hub.challenge)
 *   POST /api/social/webhook/meta               ← tin nhắn / bình luận Facebook + Instagram
 *   POST /api/social/webhook/zalo               ← tin nhắn Zalo OA
 *   POST /api/social/threads/deauthorize|delete ← Threads báo gỡ app / xin xoá dữ liệu
 *
 * Một app Meta/Zalo… dùng chung cho MỌI thương hiệu — webhook tự biết tin thuộc trang nào
 * (external_id của Page), trang đó thuộc thương hiệu nào.
 *
 * ⚠️ Webhook ghi thẳng vào hộp thư ⇒ BẮT BUỘC xác thực chữ ký trên `req.rawBody`
 * (thiếu secret: chặn ở production, chỉ cảnh báo ở dev). Trả 200 TRƯỚC rồi mới xử lý —
 * Meta bị chậm/lỗi lặp lại là tự TẮT webhook của app.
 */
import express, { Router, Request, Response } from 'express'
import pool from '../services/db'
import { adminBaseUrl } from '../services/telegram'
import { getSocialConfig } from '../services/social/config'
import { isOAuthPlatform, finishOAuth } from '../services/social/oauth'
import { verifyMetaSignature, handleMetaWebhook } from '../services/social/meta'
import { verifyZaloSignature, handleZaloWebhook } from '../services/social/zalo'
import { errorText } from '../services/social/http'
import { parseSignedRequest } from '../services/social/threads'

const router = Router()
const IS_PROD = process.env.NODE_ENV === 'production'

type RawReq = Request & { rawBody?: string }

router.get('/oauth/:platform/callback', async (req: Request, res: Response) => {
  const platform = String(req.params.platform)
  const back = (params: Record<string, string>) =>
    res.redirect(`${adminBaseUrl()}/ket-noi?${new URLSearchParams(params)}`)

  if (!isOAuthPlatform(platform)) return back({ error: 'Nền tảng không hợp lệ.' })

  const code = String(req.query.code ?? '')
  const state = String(req.query.state ?? '')
  const denied = req.query.error || req.query.error_reason
  if (denied || !code) {
    return back({ error: `Chưa kết nối: ${String(req.query.error_description || req.query.error_reason || req.query.error || 'bạn đã huỷ cấp quyền')}` })
  }

  try {
    const r = await finishOAuth(platform, code, state)
    back({
      connected: platform, saved: String(r.saved), brand: String(r.brandId),
      ...(r.warnings.length ? { warn: r.warnings.join(' | ').slice(0, 1500) } : {}),
    })
  } catch (err) {
    console.error(`[Social] Kết nối ${platform} thất bại:`, errorText(err))
    back({ error: `Kết nối ${platform} thất bại: ${errorText(err).slice(0, 500)}` })
  }
})

router.get('/webhook/meta', async (req: Request, res: Response) => {
  const cfg = await getSocialConfig()
  const mode = req.query['hub.mode']
  const token = String(req.query['hub.verify_token'] ?? '')
  if (mode === 'subscribe' && cfg.META_WEBHOOK_VERIFY_TOKEN && token === cfg.META_WEBHOOK_VERIFY_TOKEN) {
    res.type('text/plain').send(String(req.query['hub.challenge'] ?? ''))
    return
  }
  res.sendStatus(403)
})

router.post('/webhook/meta', async (req: RawReq, res: Response) => {
  const cfg = await getSocialConfig()
  if (!cfg.META_APP_SECRET) {
    if (IS_PROD) { res.sendStatus(403); return }
    console.warn('[Social] META_APP_SECRET trống — bỏ qua kiểm chữ ký webhook (chỉ ở dev).')
  } else if (!verifyMetaSignature(req.rawBody ?? '', req.get('x-hub-signature-256'), cfg.META_APP_SECRET)) {
    console.warn('[Social] Webhook Meta sai chữ ký — bỏ qua.')
    res.sendStatus(403)
    return
  }
  res.sendStatus(200)
  handleMetaWebhook(req.body).catch((err) => console.error('[Social] Webhook Meta lỗi:', errorText(err)))
})

router.post('/webhook/zalo', async (req: RawReq, res: Response) => {
  const cfg = await getSocialConfig()
  if (!cfg.ZALO_OA_SECRET_KEY) {
    if (IS_PROD) { res.sendStatus(403); return }
    console.warn('[Social] ZALO_OA_SECRET_KEY trống — bỏ qua kiểm chữ ký webhook (chỉ ở dev).')
  } else {
    const ok = verifyZaloSignature(
      req.rawBody ?? '', req.get('x-zevent-signature'),
      String(req.body?.app_id ?? cfg.ZALO_APP_ID), String(req.body?.timestamp ?? ''), cfg.ZALO_OA_SECRET_KEY,
    )
    if (!ok) {
      console.warn('[Social] Webhook Zalo sai chữ ký — bỏ qua.')
      res.sendStatus(403)
      return
    }
  }
  res.sendStatus(200)
  handleZaloWebhook(req.body).catch((err) => console.error('[Social] Webhook Zalo lỗi:', errorText(err)))
})

// Meta gửi signed_request dạng form — index.ts chỉ có parser JSON
const formBody = express.urlencoded({ extended: false, limit: '16kb' })

async function threadsDeauth(req: Request): Promise<string | null> {
  const cfg = await getSocialConfig()
  const payload = parseSignedRequest(String(req.body?.signed_request ?? ''), cfg.THREADS_APP_SECRET)
  if (!payload?.user_id) return null
  const userId = String(payload.user_id)
  await pool.query(
    `UPDATE social_accounts SET is_active = FALSE, last_error = 'Người dùng đã gỡ quyền ứng dụng trên Threads — bấm "Kết nối lại".', last_error_at = NOW()
      WHERE platform = 'threads' AND external_id = $1`,
    [userId],
  )
  return userId
}

router.post('/threads/deauthorize', formBody, async (req: Request, res: Response) => {
  try { await threadsDeauth(req) } catch (err) { console.error('[Social] Threads deauthorize lỗi:', errorText(err)) }
  res.sendStatus(200)
})

router.post('/threads/delete', formBody, async (req: Request, res: Response) => {
  try {
    const userId = await threadsDeauth(req)
    if (!userId) { res.sendStatus(400); return }
    await pool.query(`DELETE FROM social_accounts WHERE platform = 'threads' AND external_id = $1`, [userId])
    res.json({ url: `${adminBaseUrl()}/ket-noi`, confirmation_code: `threads-${userId}-${Date.now()}` })
  } catch (err) {
    console.error('[Social] Threads delete lỗi:', errorText(err))
    res.sendStatus(500)
  }
})

export default router
