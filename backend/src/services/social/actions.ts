/**
 * Thao tác trên hộp thư: trả lời, nhắn riêng, ẩn/xoá bình luận, đồng bộ.
 * Route gọi vào đây; mỗi hàm tự chọn API đúng nền tảng.
 */
import pool from '../db'
import { PLATFORM_CAPS } from './config'
import { getAccountWithToken, type SocialAccountRow } from './accounts'
import { getConversation, ingest, setMessageFlags } from './inbox'
import {
  sendMetaMessage, replyMetaComment, privateReplyMetaComment,
  hideMetaComment, deleteMetaComment, syncMetaAccount,
} from './meta'
import { sendZaloMessage, syncZaloAccount } from './zalo'
import { replyYoutubeComment, moderateYoutubeComment, syncYoutubeAccount } from './youtube'
import { replyThreadsComment, hideThreadsReply, syncThreadsAccount } from './threads'

async function loadContext(conversationId: number) {
  const conv = await getConversation(conversationId)
  if (!conv) throw new Error('Không tìm thấy hội thoại.')
  const account = await getAccountWithToken(conv.account_id)
  if (!account) throw new Error('Tài khoản của hội thoại này đã bị xoá.')
  if (!account.is_active) throw new Error('Tài khoản đang bị tắt trong CMS.')
  return { conv, account }
}

/**
 * Trả lời trong hội thoại:
 *   · kind='message' → gửi tin nhắn
 *   · kind='comment' + mode='public'  → trả lời dưới bình luận
 *   · kind='comment' + mode='private' → nhắn riêng cho người bình luận (FB/IG)
 */
export async function replyToConversation(
  conversationId: number,
  text: string,
  userId: number | null,
  mode: 'public' | 'private' = 'public',
) {
  const { conv, account } = await loadContext(conversationId)
  const body = text.trim()
  if (!body) throw new Error('Nội dung trả lời đang trống.')

  let externalId: string | null = null
  if (conv.kind === 'message') {
    externalId = await sendMessage(account, conv.external_id, body, conv.last_inbound_at ? new Date(conv.last_inbound_at) : null)
  } else if (mode === 'private') {
    if (account.platform !== 'facebook' && account.platform !== 'instagram') throw new Error('Nền tảng này không hỗ trợ nhắn riêng từ bình luận.')
    externalId = await privateReplyMetaComment(account, conv.external_id, body)
    // Tin nhắn riêng thuộc hộp thư tin nhắn, không phải luồng bình luận
    if (conv.participant_id) {
      await ingest({
        accountId: account.id, kind: 'message', conversationExternalId: conv.participant_id,
        participant: { id: conv.participant_id, name: conv.participant_name },
        message: { externalId, direction: 'out', senderName: account.name, text: body, sentBy: userId },
      })
    }
    await pool.query(`UPDATE social_conversations SET status = 'done', unread_count = 0 WHERE id = $1`, [conv.id])
    return { externalId }
  } else {
    if (!PLATFORM_CAPS[account.platform].comments) throw new Error('Nền tảng này không hỗ trợ bình luận qua API.')
    externalId = account.platform === 'youtube' ? await replyYoutubeComment(account, conv.external_id, body)
      : account.platform === 'threads' ? await replyThreadsComment(account, conv.external_id, body)
      : await replyMetaComment(account, conv.external_id, body)
  }

  await ingest({
    accountId: account.id, kind: conv.kind, conversationExternalId: conv.external_id,
    message: { externalId, direction: 'out', senderId: account.external_id, senderName: account.name, text: body, sentBy: userId },
  })
  await pool.query(`UPDATE social_conversations SET unread_count = 0 WHERE id = $1`, [conv.id])
  return { externalId }
}

async function sendMessage(account: SocialAccountRow, recipientId: string, text: string, lastInboundAt: Date | null) {
  switch (account.platform) {
    case 'facebook':
    case 'instagram': return sendMetaMessage(account, recipientId, text, lastInboundAt)
    case 'zalo':      return sendZaloMessage(account, recipientId, text)
    default:          throw new Error(`${PLATFORM_CAPS[account.platform].label} không hỗ trợ nhắn tin qua API.`)
  }
}

const MODERATABLE = new Set(['facebook', 'instagram', 'youtube', 'threads'])

async function loadComment(messageId: number) {
  const { rows: [m] } = await pool.query<{ id: number; external_id: string | null; conversation_id: number }>(
    'SELECT id, external_id, conversation_id FROM social_messages WHERE id = $1', [messageId],
  )
  if (!m?.external_id) throw new Error('Không tìm thấy bình luận.')
  const { conv, account } = await loadContext(m.conversation_id)
  if (conv.kind !== 'comment') throw new Error('Đây không phải bình luận.')
  if (!MODERATABLE.has(account.platform)) throw new Error('Nền tảng này không hỗ trợ.')
  return { m, account }
}

export async function hideComment(messageId: number, hidden: boolean) {
  const { m, account } = await loadComment(messageId)
  if (account.platform === 'youtube') await moderateYoutubeComment(account, m.external_id!, hidden ? 'heldForReview' : 'published')
  else if (account.platform === 'threads') await hideThreadsReply(account, m.external_id!, hidden)
  else await hideMetaComment(account, m.external_id!, hidden)
  await setMessageFlags(m.id, { is_hidden: hidden })
}

export async function deleteComment(messageId: number) {
  const { m, account } = await loadComment(messageId)
  if (account.platform === 'threads') throw new Error('Threads không cho xoá trả lời của người khác — dùng "Ẩn".')
  // YouTube: xoá bình luận của khách = kiểm duyệt "từ chối" (API delete chỉ áp cho bình luận của chính kênh)
  if (account.platform === 'youtube') await moderateYoutubeComment(account, m.external_id!, 'rejected')
  else await deleteMetaComment(account, m.external_id!)
  await setMessageFlags(m.id, { is_deleted: true })
}

/** @param live true khi cron kéo định kỳ (YouTube/Threads không có webhook) — xem `IngestInput.live` */
export async function syncAccount(accountId: number, live = false) {
  const account = await getAccountWithToken(accountId)
  if (!account) throw new Error('Không tìm thấy tài khoản.')
  if (!account.is_active) return { messages: 0, comments: 0 }
  if (!account.access_token?.trim()) return { messages: 0, comments: 0 }
  switch (account.platform) {
    case 'facebook':
    case 'instagram': return syncMetaAccount(account, live)
    case 'zalo':      return syncZaloAccount(account)
    case 'youtube':   return syncYoutubeAccount(account, live)
    case 'threads':   return syncThreadsAccount(account, live)
    default:          return { messages: 0, comments: 0 }
  }
}
