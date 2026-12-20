/**
 * Hộp thư chung — ghi tin nhắn / bình luận từ mọi nền tảng vào
 * `social_conversations` + `social_messages`.
 *
 * Hai đường cùng đổ vào `ingest()`: webhook (thời gian thực) và nút "Đồng bộ"
 * (kéo về bằng API — dùng được cả khi máy dev không nhận được webhook). Hai
 * đường kéo trùng một tin là chuyện thường, nên chống trùng nằm ở DB
 * (unique index `(conversation_id, external_id)`), không ở code.
 */
import pool from '../db'

export type ConversationKind = 'message' | 'comment'

export interface IngestInput {
  accountId:              number
  kind:                   ConversationKind
  /** message: id người dùng phía nền tảng; comment: id bình luận GỐC */
  conversationExternalId: string
  externalPostId?:        string | null
  postPermalink?:         string | null
  postExcerpt?:           string | null
  participant?:           { id?: string | null; name?: string | null; avatar?: string | null }
  message: {
    externalId?:  string | null
    direction:    'in' | 'out'
    senderId?:    string | null
    senderName?:  string | null
    text:         string
    attachments?: Array<{ type: string; url?: string | null }>
    sentAt?:      Date
    sentBy?:      number | null
    isHidden?:    boolean
  }
  /**
   * Tin đến THỜI GIAN THỰC (webhook) — chỉ những tin này mới được tự trả lời /
   * tự ẩn / báo Telegram. Tin kéo về bằng "Đồng bộ" vẫn được phân loại nhưng
   * không kích hoạt gì: đồng bộ lần đầu kéo về cả trăm bình luận cũ, tự trả lời
   * hết chúng là trả lời khách từ nhiều tuần trước.
   */
  live?: boolean
}

export interface IngestResult {
  conversationId: number
  messageId:      number | null
  inserted:       boolean
}

/** Sự kiện "vừa lưu một tin ĐẾN mới" — automation.ts đăng ký xử lý */
export interface InboundEvent {
  conversationId: number
  messageId:      number
  accountId:      number
  kind:           ConversationKind
  text:           string
  live:           boolean
}

// Hook thay vì import trực tiếp: automation.ts dùng actions.ts, actions.ts dùng
// file này — import ngược lại là vòng lặp module.
let inboundHook: ((e: InboundEvent) => Promise<void>) | null = null
export function setInboundHook(fn: (e: InboundEvent) => Promise<void>): void {
  inboundHook = fn
}

export async function ingest(input: IngestInput): Promise<IngestResult> {
  const sentAt = input.message.sentAt ?? new Date()
  const p = input.participant ?? {}
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const { rows: [conv] } = await client.query<{ id: number }>(
      `INSERT INTO social_conversations
         (account_id, kind, external_id, external_post_id, post_permalink, post_excerpt,
          participant_id, participant_name, participant_avatar, last_message_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       ON CONFLICT (account_id, kind, external_id) DO UPDATE SET
         external_post_id   = COALESCE(EXCLUDED.external_post_id, social_conversations.external_post_id),
         post_permalink     = COALESCE(EXCLUDED.post_permalink, social_conversations.post_permalink),
         post_excerpt       = COALESCE(EXCLUDED.post_excerpt, social_conversations.post_excerpt),
         participant_id     = COALESCE(social_conversations.participant_id, EXCLUDED.participant_id),
         participant_name   = COALESCE(EXCLUDED.participant_name, social_conversations.participant_name),
         participant_avatar = COALESCE(EXCLUDED.participant_avatar, social_conversations.participant_avatar)
       RETURNING id`,
      [
        input.accountId, input.kind, input.conversationExternalId,
        input.externalPostId ?? null, input.postPermalink ?? null, input.postExcerpt?.slice(0, 500) ?? null,
        p.id ?? null, p.name?.slice(0, 255) ?? null, p.avatar ?? null, sentAt,
      ],
    )

    const m = input.message
    const { rows: inserted } = await client.query<{ id: number }>(
      `INSERT INTO social_messages
         (conversation_id, external_id, direction, sender_id, sender_name, text, attachments, sent_by, sent_at, is_hidden)
       VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10)
       ON CONFLICT (conversation_id, external_id) WHERE external_id IS NOT NULL DO NOTHING
       RETURNING id`,
      [
        conv.id, m.externalId ?? null, m.direction, m.senderId ?? null, m.senderName?.slice(0, 255) ?? null,
        m.text ?? '', JSON.stringify(m.attachments ?? []), m.sentBy ?? null, sentAt, m.isHidden ?? false,
      ],
    )

    if (inserted.length > 0) {
      const preview = (m.text || (m.attachments?.length ? '[Tệp đính kèm]' : '')).slice(0, 200)
      // GREATEST: đồng bộ kéo tin CŨ về sau tin mới thì không được kéo lùi mốc
      await client.query(
        `UPDATE social_conversations SET
           last_message_preview = CASE WHEN $2 >= last_message_at THEN $3 ELSE last_message_preview END,
           last_message_at      = GREATEST(last_message_at, $2),
           last_inbound_at      = CASE WHEN $4 THEN GREATEST(COALESCE(last_inbound_at, $2), $2) ELSE last_inbound_at END,
           last_outbound_at     = CASE WHEN $4 THEN last_outbound_at ELSE GREATEST(COALESCE(last_outbound_at, $2), $2) END,
           unread_count         = unread_count + CASE WHEN $4 THEN 1 ELSE 0 END,
           status               = CASE WHEN $4 THEN 'open' ELSE status END,
           -- Shop đã trả lời thì cờ "chưa trả lời sau N giờ" hết lý do tồn tại
           highlight            = CASE WHEN NOT $4 AND highlight_reason LIKE 'Chưa trả lời%' THEN FALSE ELSE highlight END,
           highlight_reason     = CASE WHEN NOT $4 AND highlight_reason LIKE 'Chưa trả lời%' THEN NULL ELSE highlight_reason END
         WHERE id = $1`,
        [conv.id, sentAt, preview, m.direction === 'in'],
      )
    }
    await client.query('COMMIT')
    const messageId = inserted[0]?.id ?? null
    if (messageId && m.direction === 'in' && inboundHook) {
      // Sau COMMIT và không chờ: phân loại/tự động hoá hỏng không được làm mất tin vừa lưu
      inboundHook({
        conversationId: conv.id, messageId, accountId: input.accountId, kind: input.kind,
        text: m.text ?? '', live: Boolean(input.live) && Date.now() - sentAt.getTime() < 30 * 60_000,
      }).catch((err) => console.error('[Social] Xử lý tin đến lỗi:', err?.message ?? err))
    }
    return { conversationId: conv.id, messageId, inserted: inserted.length > 0 }
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {})
    throw err
  } finally {
    client.release()
  }
}

// ── Đọc cho CMS ──────────────────────────────────────────────────────────────

export interface ConversationListFilter {
  /** Thương hiệu — undefined = mọi thương hiệu (hộp thư gộp) */
  brandId?:   number
  platform?:  string
  kind?:      ConversationKind
  status?:    'open' | 'done'
  accountId?: number
  unread?:    boolean
  highlight?: boolean
  category?:  string
  assignedTo?: number
  search?:    string
  page:       number
  limit:      number
}

export async function listConversations(f: ConversationListFilter) {
  const where: string[] = ['a.is_active = TRUE']
  const params: unknown[] = []
  const add = (sql: string, v: unknown) => { params.push(v); where.push(sql.replace('?', `$${params.length}`)) }
  if (f.brandId)   add('a.brand_id = ?', f.brandId)
  if (f.platform)  add('a.platform = ?', f.platform)
  if (f.kind)      add('c.kind = ?', f.kind)
  if (f.status)    add('c.status = ?', f.status)
  if (f.accountId) add('c.account_id = ?', f.accountId)
  if (f.unread)    where.push('c.unread_count > 0')
  if (f.highlight) where.push('c.highlight')
  if (f.category)  add('c.category = ?', f.category)
  if (f.assignedTo) add('c.assigned_to = ?', f.assignedTo)
  if (f.search) {
    params.push(`%${f.search}%`)
    where.push(`(c.participant_name ILIKE $${params.length} OR c.last_message_preview ILIKE $${params.length})`)
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : ''

  params.push(f.limit, (f.page - 1) * f.limit)
  const [{ rows }, { rows: [{ total }] }, { rows: [{ unread, highlighted }] }] = await Promise.all([
    pool.query(
      `SELECT c.*, a.platform, a.brand_id, a.name AS account_name, a.avatar_url AS account_avatar, u.fullname AS assigned_name,
              b.name AS brand_name, b.color AS brand_color
         FROM social_conversations c JOIN social_accounts a ON a.id = c.account_id
         JOIN brands b ON b.id = a.brand_id
         LEFT JOIN users u ON u.id = c.assigned_to
         ${whereSql}
        -- Nổi bật luôn lên đầu (mục 25.6 của đặc tả): đó là thứ không được để lỡ
        ORDER BY (c.highlight AND c.status = 'open') DESC, c.last_message_at DESC
        LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params,
    ),
    pool.query<{ total: number }>(
      `SELECT COUNT(*)::int AS total FROM social_conversations c JOIN social_accounts a ON a.id = c.account_id ${whereSql}`,
      params.slice(0, -2),
    ),
    pool.query<{ unread: number; highlighted: number }>(
      `SELECT COUNT(*) FILTER (WHERE c.unread_count > 0)::int AS unread,
              COUNT(*) FILTER (WHERE c.highlight)::int AS highlighted
         FROM social_conversations c JOIN social_accounts a ON a.id = c.account_id
        WHERE a.is_active = TRUE AND c.status = 'open' AND ($1::int IS NULL OR a.brand_id = $1)`,
      [f.brandId ?? null],
    ),
  ])
  return { data: rows, total, unread, highlighted, page: f.page, limit: f.limit }
}

export async function getConversation(id: number) {
  const { rows } = await pool.query(
    `SELECT c.*, a.platform, a.brand_id, a.name AS account_name, a.avatar_url AS account_avatar, a.external_id AS account_external_id,
            u.fullname AS assigned_name
       FROM social_conversations c JOIN social_accounts a ON a.id = c.account_id
       LEFT JOIN users u ON u.id = c.assigned_to
      WHERE c.id = $1`,
    [id],
  )
  return rows[0] ?? null
}

/** 200 tin gần nhất, xếp cũ → mới để hiển thị như khung chat */
export async function listMessages(conversationId: number) {
  const { rows } = await pool.query(
    `SELECT * FROM (
       SELECT m.*, u.fullname AS sent_by_name
         FROM social_messages m LEFT JOIN users u ON u.id = m.sent_by
        WHERE m.conversation_id = $1
        ORDER BY m.sent_at DESC, m.id DESC
        LIMIT 200
     ) t ORDER BY sent_at ASC, id ASC`,
    [conversationId],
  )
  return rows
}

export async function markRead(conversationId: number): Promise<void> {
  await pool.query('UPDATE social_conversations SET unread_count = 0 WHERE id = $1', [conversationId])
}

export async function setConversationStatus(conversationId: number, status: 'open' | 'done'): Promise<void> {
  await pool.query(
    // $2 dùng ở hai ngữ cảnh — phải ép kiểu, nếu không Postgres báo "inconsistent types deduced"
    // Đánh dấu xong = đã xử lý ⇒ gỡ luôn cờ nổi bật
    `UPDATE social_conversations SET status = $2::varchar,
            unread_count = CASE WHEN $2::varchar = 'done' THEN 0 ELSE unread_count END,
            highlight = CASE WHEN $2::varchar = 'done' THEN FALSE ELSE highlight END
      WHERE id = $1`,
    [conversationId, status],
  )
}

export async function setMessageFlags(messageId: number, flags: { is_hidden?: boolean; is_deleted?: boolean }): Promise<void> {
  await pool.query(
    `UPDATE social_messages SET
       is_hidden  = COALESCE($2, is_hidden),
       is_deleted = COALESCE($3, is_deleted)
     WHERE id = $1`,
    [messageId, flags.is_hidden ?? null, flags.is_deleted ?? null],
  )
}
