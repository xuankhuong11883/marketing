/**
 * API quản trị mạng xã hội — /api/admin/social/*
 *
 * Mọi thứ đi theo THƯƠNG HIỆU: tài khoản, bài đăng, hộp thư lọc theo `brand_id`.
 * Quyền: kết nối/cài đặt/AI key = admin; bài đăng + AI soạn = admin/editor;
 * hộp thư + gợi ý trả lời = thêm staff.
 */
import { Router } from 'express'
import { rateLimit } from 'express-rate-limit'
import pool from '../services/db'
import { requireRole, type AuthedRequest } from '../middleware/auth'
import { HttpError, idParam, pageParams, toId } from './util'
import { effectiveDisclaimer, getBrand, listBrands } from '../services/brands'
import { getConfig, isKillSwitchOn, isMasked, maskValue, setConfig } from '../services/settings'
import {
  PLATFORM_CAPS, SOCIAL_CONFIG_KEYS, SOCIAL_SECRET_KEYS, SOCIAL_PLATFORMS,
  getSocialConfig, isSocialPlatform, oauthRedirectUri, webhookUrl, publicApiBase, isPublicBase,
} from '../services/social/config'
import {
  createManualAccount, defaultLinkOf, getAccountActivityMap, getAccountWithToken, listAccounts,
  toComposeTarget, toPublicAccount,
} from '../services/social/accounts'
import { isOAuthPlatform, startOAuth } from '../services/social/oauth'
import { createPost, findTargetProblems, isHttpUrl, parsePostInput, writeTargets } from '../services/social/posts'
import {
  cancelQueue, claimPostForPublishing, enqueuePost, finalizePost, manualKit, markManualPublished,
} from '../services/social/publisher'
import { composeSocialPost, rewriteSocialCaption, suggestReply } from '../services/social/writer'
import {
  getConversation, listConversations, listMessages, markRead, setConversationStatus,
  type ConversationKind,
} from '../services/social/inbox'
import { deleteComment, hideComment, replyToConversation, syncAccount } from '../services/social/actions'
import { errorText } from '../services/social/http'
import { getDisclosureConfig, saveDisclosureConfig } from '../services/social/disclosure'
import { addKey, deleteKey, getKeyRaw, listKeysPublic, recordTestResult, setKeyActive } from '../services/aiKeys'
import { probeKey } from '../services/gemini'
import { clearRest } from '../services/aiKeyPool'

const router = Router()
const admin = requireRole('admin')
const editor = requireRole('admin', 'editor')
const staff = requireRole('admin', 'editor', 'staff')

const aiLimiter = rateLimit({
  windowMs: 60 * 60_000, limit: 60, standardHeaders: true, legacyHeaders: false,
  message: { success: false, message: 'Đã dùng hết lượt AI trong giờ này — thử lại sau.' },
})

/** brand_id bắt buộc + phải tồn tại */
async function brandFrom(v: unknown) {
  const id = toId(v)
  if (!id) throw new HttpError(400, 'Chọn thương hiệu.')
  const b = await getBrand(id)
  if (!b) throw new HttpError(404, 'Không tìm thấy thương hiệu.')
  return b
}

const optBrandId = (v: unknown): number | undefined => toId(v) ?? undefined

// ── Tổng quan ────────────────────────────────────────────────────────────────

/** Nền tảng nào đã nhập đủ App ID + secret — chưa có thì nút "Kết nối" vô nghĩa */
function configuredPlatforms(cfg: Record<string, string>): Record<string, boolean> {
  return {
    facebook:  Boolean(cfg.META_APP_ID && cfg.META_APP_SECRET),
    instagram: Boolean(cfg.META_APP_ID && cfg.META_APP_SECRET),
    zalo:      Boolean(cfg.ZALO_APP_ID && cfg.ZALO_APP_SECRET),
    tiktok:    Boolean(cfg.TIKTOK_CLIENT_KEY && cfg.TIKTOK_CLIENT_SECRET),
    youtube:   Boolean(cfg.YOUTUBE_CLIENT_ID && cfg.YOUTUBE_CLIENT_SECRET),
    threads:   Boolean(cfg.THREADS_APP_ID && cfg.THREADS_APP_SECRET),
    linkedin:  Boolean(cfg.LINKEDIN_CLIENT_ID && cfg.LINKEDIN_CLIENT_SECRET),
    x:         Boolean(cfg.X_CLIENT_ID && cfg.X_CLIENT_SECRET),
    facebook_personal: true,
  }
}

router.get('/overview', staff, async (req, res) => {
  const brandId = optBrandId(req.query.brand_id)
  const [accounts, activity, cfg, killSwitch, brands] = await Promise.all([
    listAccounts(brandId), getAccountActivityMap(), getSocialConfig(), isKillSwitchOn(), listBrands(),
  ])
  res.json({
    success: true,
    data: {
      accounts: accounts.map((a) => toPublicAccount(a, activity.get(a.id) ?? { today_posts: 0, last_post_at: null })),
      platforms: SOCIAL_PLATFORMS,
      caps: PLATFORM_CAPS,
      configured: configuredPlatforms(cfg),
      kill_switch: killSwitch,
      public_base: publicApiBase(),
      public_base_ok: isPublicBase(),
      // Câu khuyến cáo từng thương hiệu — frontend đếm ký tự X giống hệt máy chủ
      disclaimers: Object.fromEntries(brands.map((b) => [b.id, effectiveDisclaimer(b)])),
    },
  })
})

// ── Tài khoản ────────────────────────────────────────────────────────────────

router.post('/accounts/connect/:platform', admin, async (req: AuthedRequest, res) => {
  const platform = String(req.params.platform)
  if (!isOAuthPlatform(platform)) throw new HttpError(400, 'Nền tảng này không kết nối bằng OAuth.')
  const brand = await brandFrom(req.body?.brand_id)
  const cfg = await getSocialConfig()
  if (!configuredPlatforms(cfg)[platform]) {
    throw new HttpError(400, `Chưa nhập App ID / secret của ${PLATFORM_CAPS[platform].label} ở trang Cài đặt.`)
  }
  const url = await startOAuth(platform, brand.id, req.user!.id)
  res.json({ success: true, data: { url } })
})

router.post('/accounts/manual', admin, async (req: AuthedRequest, res) => {
  const brand = await brandFrom(req.body?.brand_id)
  const name = String(req.body?.name ?? '').trim()
  if (!name) throw new HttpError(400, 'Nhập tên tài khoản / nhóm.')
  const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null)
  const profileUrl = str(req.body?.profile_url)
  const link = str(req.body?.default_link)
  if (profileUrl && !isHttpUrl(profileUrl)) throw new HttpError(400, 'Link trang cá nhân / nhóm phải là http(s)://')
  if (link && !isHttpUrl(link)) throw new HttpError(400, 'Link mặc định phải là http(s)://')
  const acc = await createManualAccount(brand.id, { name, profile_url: profileUrl, default_link: link, persona: str(req.body?.persona) }, req.user!.id)
  res.json({ success: true, data: toPublicAccount(acc) })
})

router.patch('/accounts/:id', admin, async (req, res) => {
  const id = idParam(req)
  const acc = await getAccountWithToken(id)
  if (!acc) throw new HttpError(404, 'Không tìm thấy tài khoản.')
  const body = req.body ?? {}
  const meta = { ...(acc.meta ?? {}) } as Record<string, unknown>
  for (const k of ['default_link', 'persona', 'profile_url'] as const) {
    if (k in body) {
      const v = typeof body[k] === 'string' && body[k].trim() ? body[k].trim() : null
      if (v && k !== 'persona' && !isHttpUrl(v)) throw new HttpError(400, 'Link phải là http(s)://')
      meta[k] = v
    }
  }
  const isActive = typeof body.is_active === 'boolean' ? body.is_active : acc.is_active
  const name = typeof body.name === 'string' && body.name.trim() ? body.name.trim().slice(0, 255) : acc.name
  const { rows: [row] } = await pool.query(
    'UPDATE social_accounts SET is_active = $2, name = $3, meta = $4::jsonb WHERE id = $1 RETURNING *',
    [id, isActive, name, JSON.stringify(meta)],
  )
  res.json({ success: true, data: toPublicAccount(row) })
})

router.delete('/accounts/:id', admin, async (req, res) => {
  const id = idParam(req)
  const { rows: [busy] } = await pool.query(
    `SELECT 1 FROM social_post_targets WHERE account_id = $1 AND (status = 'publishing' OR (status = 'pending' AND run_at IS NOT NULL)) LIMIT 1`,
    [id],
  )
  if (busy) throw new HttpError(409, 'Tài khoản đang có bài trong hàng đợi — dừng bài đó trước, hoặc tắt tài khoản thay vì xoá.')
  await pool.query('DELETE FROM social_accounts WHERE id = $1', [id])
  res.json({ success: true })
})

router.post('/accounts/:id/sync', staff, async (req, res) => {
  const r = await syncAccount(idParam(req))
  res.json({ success: true, data: r })
})

// ── Bài đăng ─────────────────────────────────────────────────────────────────

router.get('/posts', editor, async (req, res) => {
  const { page, limit, offset } = pageParams(req)
  const where: string[] = []
  const params: unknown[] = []
  const brandId = optBrandId(req.query.brand_id)
  if (brandId) { params.push(brandId); where.push(`p.brand_id = $${params.length}`) }
  const q = String(req.query.q ?? '').trim().slice(0, 100)
  if (q) {
    params.push(`%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`)
    where.push(`(p.title ILIKE $${params.length} OR p.content ILIKE $${params.length})`)
  }
  // Số bài theo trạng thái (dòng "Tất cả (n) | Nháp (n) | …" kiểu WordPress): lọc theo
  // thương hiệu + từ khoá nhưng KHÔNG theo trạng thái đang chọn.
  const countWhere = where.length ? `WHERE ${where.join(' AND ')}` : ''
  const countParams = [...params]
  const status = String(req.query.status ?? '')
  if (['draft', 'scheduled', 'publishing', 'published', 'partial', 'failed'].includes(status)) {
    params.push(status); where.push(`p.status = $${params.length}`)
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : ''
  const [{ rows }, { rows: [{ total }] }] = await Promise.all([
    pool.query(
      `SELECT p.id, p.brand_id, b.name AS brand_name, b.color AS brand_color, p.title, LEFT(p.content, 200) AS excerpt,
              p.media_urls, p.status, p.scheduled_at, p.published_at, p.created_at, p.updated_at,
              COALESCE(json_agg(json_build_object('platform', a.platform, 'name', a.name, 'status', t.status, 'run_at', t.run_at)
                ORDER BY t.id) FILTER (WHERE t.id IS NOT NULL), '[]') AS targets
         FROM social_posts p
         JOIN brands b ON b.id = p.brand_id
         LEFT JOIN social_post_targets t ON t.post_id = p.id
         LEFT JOIN social_accounts a ON a.id = t.account_id
         ${whereSql}
        GROUP BY p.id, b.name, b.color
        ORDER BY COALESCE(p.scheduled_at, p.created_at) DESC
        LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset],
    ),
    pool.query<{ total: number }>(`SELECT COUNT(*)::int AS total FROM social_posts p ${whereSql}`, params),
  ])
  const { rows: countRows } = await pool.query<{ status: string; n: number }>(
    `SELECT p.status, COUNT(*)::int AS n FROM social_posts p ${countWhere} GROUP BY 1`, countParams,
  )
  const counts = Object.fromEntries(countRows.map((r) => [r.status, r.n]))
  res.json({ success: true, data: rows, total, page, limit, counts })
})

async function loadPost(id: number) {
  const { rows: [post] } = await pool.query('SELECT * FROM social_posts WHERE id = $1', [id])
  if (!post) throw new HttpError(404, 'Không tìm thấy bài.')
  const { rows: targets } = await pool.query(
    `SELECT t.*, a.platform, a.name AS account_name, a.avatar_url AS account_avatar, a.meta AS account_meta
       FROM social_post_targets t JOIN social_accounts a ON a.id = t.account_id
      WHERE t.post_id = $1 ORDER BY t.id`,
    [id],
  )
  return { ...post, targets }
}

router.get('/posts/:id', editor, async (req, res) => {
  res.json({ success: true, data: await loadPost(idParam(req)) })
})

router.post('/posts', editor, async (req: AuthedRequest, res) => {
  const brand = await brandFrom(req.body?.brand_id)
  const parsed = parsePostInput(req.body, brand.id)
  if (!parsed.ok) throw new HttpError(400, parsed.message)
  const problem = (await findTargetProblems(parsed.data))[0]
  if (problem) throw new HttpError(400, problem.message)
  const id = await createPost(parsed.data, req.user!.id)
  res.json({ success: true, data: await loadPost(id) })
})

const EDITABLE = ['draft', 'scheduled', 'failed', 'partial']

router.put('/posts/:id', editor, async (req, res) => {
  const id = idParam(req)
  const { rows: [cur] } = await pool.query<{ brand_id: number; status: string }>('SELECT brand_id, status FROM social_posts WHERE id = $1', [id])
  if (!cur) throw new HttpError(404, 'Không tìm thấy bài.')
  if (!EDITABLE.includes(cur.status)) throw new HttpError(409, 'Bài đang đăng hoặc đã đăng xong — không sửa được.')
  // Thương hiệu của bài không đổi được: tài khoản đích đã chọn theo thương hiệu cũ
  const parsed = parsePostInput(req.body, cur.brand_id)
  if (!parsed.ok) throw new HttpError(400, parsed.message)
  const problem = (await findTargetProblems(parsed.data))[0]
  if (problem) throw new HttpError(400, problem.message)
  const p = parsed.data
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    // Bài partial/failed giữ nguyên trạng thái (đăng lại chỉ chạy các đích chưa lên)
    await client.query(
      `UPDATE social_posts SET title = $2, content = $3, media_urls = $4, video_url = $5, link_url = $6,
              status = CASE WHEN status IN ('partial', 'failed') THEN status ELSE $7 END,
              scheduled_at = $8, source_type = $9, source_id = $10, ai_generated = $11
        WHERE id = $1`,
      [id, p.title, p.content, p.media_urls, p.video_url, p.link_url, p.status, p.scheduled_at, p.source_type, p.source_id, p.ai_generated],
    )
    await writeTargets(client, id, p.targets)
    await client.query('COMMIT')
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {})
    throw err
  } finally {
    client.release()
  }
  res.json({ success: true, data: await loadPost(id) })
})

router.delete('/posts/:id', editor, async (req, res) => {
  const id = idParam(req)
  const { rowCount } = await pool.query(
    `DELETE FROM social_posts p WHERE id = $1 AND status <> 'publishing'
        AND NOT EXISTS (SELECT 1 FROM social_post_targets t WHERE t.post_id = p.id AND t.status = 'publishing')`,
    [id],
  )
  if (!rowCount) throw new HttpError(409, 'Bài đang đăng — bấm "Dừng phần chưa đăng" trước.')
  res.json({ success: true })
})

/** Đăng ngay = XẾP HÀNG (mỗi tài khoản cách nhau vài phút, xen kẽ nền tảng) */
router.post('/posts/:id/publish', editor, async (req, res) => {
  const id = idParam(req)
  const { rows: [post] } = await pool.query('SELECT * FROM social_posts WHERE id = $1', [id])
  if (!post) throw new HttpError(404, 'Không tìm thấy bài.')
  if (await isKillSwitchOn()) throw new HttpError(409, 'Kill Switch đang bật — tắt ở trang Cài đặt rồi đăng.')
  const { rows: targets } = await pool.query(
    `SELECT account_id, caption, link_url FROM social_post_targets WHERE post_id = $1 AND status IN ('pending', 'failed')`,
    [id],
  )
  if (!targets.length) throw new HttpError(400, 'Không còn tài khoản nào cần đăng.')
  const problem = (await findTargetProblems({ ...post, brand_id: post.brand_id, targets }))[0]
  if (problem) throw new HttpError(400, problem.message)
  if (!(await claimPostForPublishing(id))) throw new HttpError(409, 'Bài đang được đăng.')
  try {
    const r = await enqueuePost(id)
    res.status(202).json({ success: true, data: r })
  } catch (err) {
    await finalizePost(id).catch(() => {})
    throw err
  }
})

router.post('/posts/:id/cancel', editor, async (req, res) => {
  const n = await cancelQueue(idParam(req))
  res.json({ success: true, data: { cancelled: n } })
})

router.get('/posts/:id/targets/:tid/manual-kit', editor, async (req, res) => {
  const kit = await manualKit(idParam(req), idParam(req, 'tid'))
  if (!kit) throw new HttpError(404, 'Không tìm thấy.')
  res.json({ success: true, data: kit })
})

router.post('/posts/:id/targets/:tid/manual-done', editor, async (req, res) => {
  const link = typeof req.body?.permalink === 'string' && req.body.permalink.trim() ? req.body.permalink.trim() : null
  if (link && !isHttpUrl(link)) throw new HttpError(400, 'Link bài phải là http(s)://')
  const ok = await markManualPublished(idParam(req), idParam(req, 'tid'), link)
  if (!ok) throw new HttpError(409, 'Đích này không ở trạng thái chờ đăng tay.')
  res.json({ success: true })
})

// ── AI soạn bài ──────────────────────────────────────────────────────────────

router.post('/ai/compose', editor, aiLimiter, async (req, res) => {
  const brand = await brandFrom(req.body?.brand_id)
  const ids: number[] = Array.isArray(req.body?.account_ids) ? req.body.account_ids.map(toId).filter(Boolean) : []
  const { rows: accs } = ids.length
    ? await pool.query('SELECT * FROM social_accounts WHERE id = ANY($1::int[]) AND brand_id = $2', [ids, brand.id])
    : { rows: [] as any[] }
  const linkUrl = typeof req.body?.link_url === 'string' && req.body.link_url.trim() ? req.body.link_url.trim() : null
  const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null)
  const sourceType = req.body?.source_type === 'product' || req.body?.source_type === 'article' ? req.body.source_type : null
  try {
    const r = await composeSocialPost({
      brandId: brand.id,
      targets: accs.map((a) => toComposeTarget(a, defaultLinkOf(a) ?? linkUrl)),
      brief: String(req.body?.brief ?? ''),
      baseContent: str(req.body?.base_content),
      sourceType,
      sourceId: sourceType ? toId(req.body?.source_id) : null,
      linkUrl,
      tone: str(req.body?.tone),
      goal: ['sell', 'educate', 'engage', 'announce'].includes(req.body?.goal) ? req.body.goal : null,
      postStyle: str(req.body?.post_style),
      customPrompt: str(req.body?.custom_prompt),
    })
    res.json({ success: true, data: r })
  } catch (err) {
    throw new HttpError(502, errorText(err))
  }
})

router.post('/ai/rewrite', editor, aiLimiter, async (req, res) => {
  const platform = String(req.body?.platform ?? 'facebook')
  if (!isSocialPlatform(platform)) throw new HttpError(400, 'Nền tảng không hợp lệ.')
  try {
    const text = await rewriteSocialCaption({ text: String(req.body?.text ?? ''), platform, instruction: String(req.body?.instruction ?? '') })
    res.json({ success: true, data: { text } })
  } catch (err) {
    throw new HttpError(502, errorText(err))
  }
})

// ── Hộp thư ──────────────────────────────────────────────────────────────────

router.get('/inbox', staff, async (req, res) => {
  const { page, limit } = pageParams(req, 50)
  const q = req.query
  const kind = q.kind === 'message' || q.kind === 'comment' ? (q.kind as ConversationKind) : undefined
  const r = await listConversations({
    brandId: optBrandId(q.brand_id),
    platform: typeof q.platform === 'string' && isSocialPlatform(q.platform) ? q.platform : undefined,
    kind,
    status: q.status === 'open' || q.status === 'done' ? q.status : undefined,
    accountId: toId(q.account_id) ?? undefined,
    unread: q.unread === '1',
    highlight: q.highlight === '1',
    category: typeof q.category === 'string' && q.category ? q.category : undefined,
    search: typeof q.search === 'string' && q.search.trim() ? q.search.trim().slice(0, 100) : undefined,
    page, limit,
  })
  res.json({ success: true, ...r })
})

router.get('/inbox/:id', staff, async (req, res) => {
  const id = idParam(req)
  const conv = await getConversation(id)
  if (!conv) throw new HttpError(404, 'Không tìm thấy hội thoại.')
  const messages = await listMessages(id)
  await markRead(id)
  res.json({ success: true, data: { conversation: { ...conv, unread_count: 0 }, messages } })
})

router.post('/inbox/:id/reply', staff, async (req: AuthedRequest, res) => {
  const mode = req.body?.mode === 'private' ? 'private' : 'public'
  try {
    const r = await replyToConversation(idParam(req), String(req.body?.text ?? ''), req.user!.id, mode)
    res.json({ success: true, data: r })
  } catch (err) {
    throw new HttpError(400, errorText(err))
  }
})

router.post('/inbox/:id/status', staff, async (req, res) => {
  const status = req.body?.status === 'done' ? 'done' : 'open'
  await setConversationStatus(idParam(req), status)
  res.json({ success: true })
})

router.post('/inbox/:id/suggest', staff, aiLimiter, async (req, res) => {
  try {
    const text = await suggestReply(idParam(req), typeof req.body?.hint === 'string' ? req.body.hint : undefined)
    res.json({ success: true, data: { text } })
  } catch (err) {
    throw new HttpError(502, errorText(err))
  }
})

router.post('/messages/:id/hide', staff, async (req, res) => {
  try {
    await hideComment(idParam(req), req.body?.hidden !== false)
  } catch (err) { throw new HttpError(400, errorText(err)) }
  res.json({ success: true })
})

router.post('/messages/:id/delete', staff, async (req, res) => {
  try {
    await deleteComment(idParam(req))
  } catch (err) { throw new HttpError(400, errorText(err)) }
  res.json({ success: true })
})

// ── Cài đặt (App ID / secret, hàng đợi, Telegram, Kill Switch) ──────────────

// SOCIAL_AFFILIATE_DISCLOSURE là JSON — sửa qua /disclosure, không qua ô nhập thô
const EXTRA_KEYS = ['SOCIAL_KILL_SWITCH', 'TELEGRAM_BOT_TOKEN', 'TELEGRAM_CHAT_ID', 'CRUX_API_KEY'] as const
const EXTRA_SECRETS = new Set(['TELEGRAM_BOT_TOKEN', 'CRUX_API_KEY'])
const ALL_KEYS: string[] = [...SOCIAL_CONFIG_KEYS, ...EXTRA_KEYS]
const isSecret = (k: string) => SOCIAL_SECRET_KEYS.has(k) || EXTRA_SECRETS.has(k)

router.get('/settings', admin, async (_req, res) => {
  const values: Record<string, string> = {}
  for (const k of ALL_KEYS) {
    const v = await getConfig(k)
    values[k] = isSecret(k) ? maskValue(v) : v
  }
  const redirect: Record<string, string> = {}
  for (const p of ['facebook', 'zalo', 'tiktok', 'youtube', 'threads', 'linkedin', 'x'] as const) redirect[p] = oauthRedirectUri(p)
  res.json({
    success: true,
    data: {
      values,
      secrets: ALL_KEYS.filter(isSecret),
      redirect_uris: redirect,
      webhooks: { meta: webhookUrl('meta'), zalo: webhookUrl('zalo') },
      threads_callbacks: {
        deauthorize: `${publicApiBase()}/api/social/threads/deauthorize`,
        delete: `${publicApiBase()}/api/social/threads/delete`,
      },
    },
  })
})

router.put('/settings', admin, async (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>
  const changed: string[] = []
  for (const [k, raw] of Object.entries(body)) {
    if (!ALL_KEYS.includes(k)) continue
    const v = String(raw ?? '').trim()
    // Gửi lại chuỗi đã che = giữ nguyên giá trị thật
    if (isSecret(k) && isMasked(v)) continue
    await setConfig(k, v)
    changed.push(k)
  }
  res.json({ success: true, data: { changed } })
})

router.get('/disclosure', admin, async (_req, res) => {
  res.json({ success: true, data: await getDisclosureConfig() })
})

router.put('/disclosure', admin, async (req, res) => {
  res.json({ success: true, data: await saveDisclosureConfig({ enabled: req.body?.enabled, text: req.body?.text }) })
})

// Kill Switch: ai có quyền hộp thư cũng BẬT được (thấy sự cố là dừng ngay), chỉ admin TẮT
router.post('/kill-switch', staff, async (req: AuthedRequest, res) => {
  const on = req.body?.on !== false
  if (!on && req.user!.role !== 'admin') throw new HttpError(403, 'Chỉ quản trị viên tắt được Kill Switch.')
  await setConfig('SOCIAL_KILL_SWITCH', on ? '1' : '0')
  res.json({ success: true, data: { kill_switch: on } })
})

// ── Kho API key Gemini ───────────────────────────────────────────────────────

router.get('/ai-keys', admin, async (_req, res) => {
  res.json({ success: true, data: await listKeysPublic() })
})

router.post('/ai-keys', admin, async (req, res) => {
  const key = String(req.body?.api_key ?? '').trim()
  if (key.length < 20) throw new HttpError(400, 'Key không hợp lệ.')
  const id = await addKey('gemini', String(req.body?.label ?? ''), key)
  clearRest('gemini')
  res.json({ success: true, data: { id } })
})

router.patch('/ai-keys/:id', admin, async (req, res) => {
  await setKeyActive(idParam(req), req.body?.is_active !== false)
  clearRest('gemini')
  res.json({ success: true })
})

router.delete('/ai-keys/:id', admin, async (req, res) => {
  await deleteKey(idParam(req))
  clearRest('gemini')
  res.json({ success: true })
})

router.post('/ai-keys/:id/test', admin, async (req, res) => {
  const id = idParam(req)
  const row = await getKeyRaw(id)
  if (!row) throw new HttpError(404, 'Không tìm thấy key.')
  const r = await probeKey(row.api_key)
  await recordTestResult(id, r)
  if (r.ok) clearRest('gemini')
  res.json({ success: true, data: r })
})

// Dùng để danh sách chọn thương hiệu không cần thêm route
router.get('/brands', staff, async (_req, res) => {
  res.json({ success: true, data: (await listBrands()).map((b) => ({ id: b.id, name: b.name, color: b.color, is_active: b.is_active })) })
})

export default router
