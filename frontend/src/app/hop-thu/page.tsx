'use client'

import { useCallback, useEffect, useState } from 'react'
import { Notice, PageTitle, useApp } from '@/components/Shell'
import { api, errMsg, fmtTime, PLATFORM_COLOR, PLATFORM_LABEL } from '@/lib/api'

interface Conv {
  id: number; kind: 'message' | 'comment'; platform: string; account_name: string; brand_name: string; brand_color: string
  participant_name: string | null; last_message_preview: string | null; last_message_at: string; unread_count: number
  status: 'open' | 'done'; highlight: boolean; highlight_reason: string | null; category: string | null; post_excerpt: string | null; post_permalink: string | null
}
interface Msg { id: number; direction: 'in' | 'out'; text: string; sender_name: string | null; sent_by_name: string | null; sent_at: string; is_hidden: boolean; is_deleted: boolean }

const CATEGORY: Record<string, string> = {
  ask_price: 'Hỏi giá', order: 'Đặt hàng', ask_product: 'Hỏi sản phẩm', praise: 'Khen', complaint: 'Khiếu nại', spam: 'Spam', other: 'Khác',
}

export default function InboxPage() {
  const { brandId } = useApp()
  const [filter, setFilter] = useState<{ kind: string; status: string; highlight: boolean }>({ kind: '', status: 'open', highlight: false })
  const [list, setList] = useState<Conv[]>([])
  const [active, setActive] = useState<{ conv: Conv; messages: Msg[] } | null>(null)
  const [reply, setReply] = useState('')
  const [mode, setMode] = useState<'public' | 'private'>('public')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState<string | null>(null)

  const loadList = useCallback(async () => {
    const q = new URLSearchParams({ limit: '50' })
    if (brandId) q.set('brand_id', String(brandId))
    if (filter.kind) q.set('kind', filter.kind)
    if (filter.status) q.set('status', filter.status)
    if (filter.highlight) q.set('highlight', '1')
    const r = await api<{ data: Conv[] }>(`/admin/social/inbox?${q}`)
    setList(r.data)
  }, [brandId, filter])

  useEffect(() => { loadList().catch((e) => setError(errMsg(e))) }, [loadList])
  // Tin mới đến qua webhook: làm mới danh sách mỗi 30 giây
  useEffect(() => {
    const t = setInterval(() => { loadList().catch(() => {}) }, 30_000)
    return () => clearInterval(t)
  }, [loadList])

  async function open(id: number) {
    setError('')
    const r = await api<{ data: { conversation: Conv; messages: Msg[] } }>(`/admin/social/inbox/${id}`)
    setActive({ conv: r.data.conversation, messages: r.data.messages })
    setReply('')
    setMode('public')
    setList((l) => l.map((c) => (c.id === id ? { ...c, unread_count: 0 } : c)))
  }

  async function act(name: string, fn: () => Promise<void>) {
    setBusy(name)
    setError('')
    try { await fn() } catch (e) { setError(errMsg(e)) } finally { setBusy(null) }
  }

  const send = () => act('send', async () => {
    await api(`/admin/social/inbox/${active!.conv.id}/reply`, { body: { text: reply, mode } })
    await open(active!.conv.id)
    await loadList()
  })

  const suggest = () => act('suggest', async () => {
    const r = await api<{ data: { text: string } }>(`/admin/social/inbox/${active!.conv.id}/suggest`, { body: { hint: reply.trim() || undefined } })
    setReply(r.data.text)
  })

  const setStatus = (status: 'open' | 'done') => act('status', async () => {
    await api(`/admin/social/inbox/${active!.conv.id}/status`, { body: { status } })
    setActive((a) => a && { ...a, conv: { ...a.conv, status } })
    await loadList()
  })

  const hide = (m: Msg) => act(`hide${m.id}`, async () => {
    await api(`/admin/social/messages/${m.id}/hide`, { body: { hidden: !m.is_hidden } })
    await open(active!.conv.id)
  })

  const c = active?.conv
  return (
    <div className="max-w-7xl">
      <PageTitle title="Hộp thư" sub="Tin nhắn và bình luận từ mọi trang của mọi thương hiệu." />
      {error && <Notice kind="error">{error}</Notice>}
      <div className="flex gap-1.5 mb-3 flex-wrap">
        {[['', 'Tất cả'], ['message', 'Tin nhắn'], ['comment', 'Bình luận']].map(([v, l]) => (
          <button key={v} className={`btn btn-sm ${filter.kind === v ? 'btn-primary' : ''}`} onClick={() => setFilter({ ...filter, kind: v })}>{l}</button>
        ))}
        <span className="w-3" />
        {[['open', 'Chưa xong'], ['done', 'Đã xong'], ['', 'Mọi trạng thái']].map(([v, l]) => (
          <button key={v} className={`btn btn-sm ${filter.status === v ? 'btn-primary' : ''}`} onClick={() => setFilter({ ...filter, status: v })}>{l}</button>
        ))}
        <button className={`btn btn-sm ${filter.highlight ? 'btn-primary' : ''}`} onClick={() => setFilter({ ...filter, highlight: !filter.highlight })}>⚑ Cần chú ý</button>
      </div>

      <div className="grid grid-cols-[360px_1fr] gap-4 items-start">
        <div className="card overflow-hidden max-h-[75vh] overflow-y-auto">
          {list.length === 0 && <div className="p-4 text-sm text-gray-500">Không có hội thoại.</div>}
          {list.map((x) => (
            <button key={x.id} onClick={() => open(x.id).catch((e) => setError(errMsg(e)))}
              className={`w-full text-left px-3 py-2.5 border-b border-[var(--line)] hover:bg-gray-50 ${c?.id === x.id ? 'bg-blue-50' : ''} ${x.highlight && x.status === 'open' ? 'border-l-4 border-l-amber-500' : ''}`}>
              <div className="flex justify-between gap-2">
                <span className={`text-sm truncate ${x.unread_count ? 'font-bold' : 'font-medium'}`}>{x.participant_name || 'Khách'}</span>
                <span className="text-[11px] text-gray-500 shrink-0">{fmtTime(x.last_message_at)}</span>
              </div>
              <div className="text-xs text-gray-600 truncate">{x.kind === 'comment' ? '💬 ' : '✉ '}{x.last_message_preview}</div>
              <div className="flex gap-1.5 mt-1 items-center text-[11px]">
                <span style={{ color: PLATFORM_COLOR[x.platform] }}>{x.account_name}</span>
                {!brandId && <span style={{ color: x.brand_color }}>· {x.brand_name}</span>}
                {x.category && <span className="text-gray-500">· {CATEGORY[x.category] ?? x.category}</span>}
                {x.unread_count > 0 && <span className="ml-auto bg-blue-600 text-white rounded-full px-1.5">{x.unread_count}</span>}
              </div>
              {x.highlight && x.highlight_reason && <div className="text-[11px] text-amber-700 mt-0.5">⚑ {x.highlight_reason}</div>}
            </button>
          ))}
        </div>

        <div className="card min-h-[50vh]">
          {!c && <div className="p-6 text-sm text-gray-500">Chọn một hội thoại bên trái.</div>}
          {c && <>
            <div className="px-4 py-3 border-b border-[var(--line)] flex items-start gap-3">
              <div className="flex-1 min-w-0">
                <div className="font-semibold">{c.participant_name || 'Khách'}</div>
                <div className="text-xs text-gray-500">
                  {c.kind === 'comment' ? 'Bình luận' : 'Tin nhắn'} · {PLATFORM_LABEL[c.platform]} · {c.account_name}
                  {c.post_permalink && <> · <a className="underline" href={c.post_permalink} target="_blank" rel="noreferrer">xem bài</a></>}
                </div>
                {c.post_excerpt && <div className="text-xs text-gray-500 mt-1 line-clamp-2">Bài: {c.post_excerpt}</div>}
              </div>
              {c.status === 'open'
                ? <button className="btn btn-sm" disabled={busy !== null} onClick={() => setStatus('done')}>✓ Đã xong</button>
                : <button className="btn btn-sm" disabled={busy !== null} onClick={() => setStatus('open')}>Mở lại</button>}
            </div>
            <div className="p-4 space-y-2 max-h-[50vh] overflow-y-auto">
              {active!.messages.map((m) => (
                <div key={m.id} className={`flex ${m.direction === 'out' ? 'justify-end' : ''}`}>
                  <div className={`max-w-[75%] rounded-xl px-3 py-2 text-sm ${m.direction === 'out' ? 'bg-blue-600 text-white' : 'bg-gray-100'} ${m.is_hidden || m.is_deleted ? 'opacity-50' : ''}`}>
                    <div className="whitespace-pre-wrap">{m.is_deleted ? '(đã xoá)' : m.text || '[tệp đính kèm]'}</div>
                    <div className={`text-[10px] mt-1 ${m.direction === 'out' ? 'text-blue-100' : 'text-gray-500'}`}>
                      {m.direction === 'out' ? (m.sent_by_name ?? 'Trang') : (m.sender_name ?? 'Khách')} · {fmtTime(m.sent_at)}
                      {m.is_hidden && ' · đã ẩn'}
                      {c.kind === 'comment' && m.direction === 'in' && !m.is_deleted && (
                        <button className="underline ml-2" disabled={busy !== null} onClick={() => hide(m)}>{m.is_hidden ? 'Bỏ ẩn' : 'Ẩn'}</button>
                      )}
                    </div>
                  </div>
                </div>
              ))}
            </div>
            <div className="border-t border-[var(--line)] p-3">
              {c.kind === 'comment' && ['facebook', 'instagram'].includes(c.platform) && (
                <div className="flex gap-3 text-xs mb-2">
                  <label className="flex items-center gap-1"><input type="radio" checked={mode === 'public'} onChange={() => setMode('public')} /> Trả lời công khai</label>
                  <label className="flex items-center gap-1"><input type="radio" checked={mode === 'private'} onChange={() => setMode('private')} /> Nhắn riêng cho người bình luận</label>
                </div>
              )}
              <textarea className="input" rows={3} value={reply} onChange={(e) => setReply(e.target.value)} placeholder="Nhập câu trả lời… (hoặc gợi ý cho AI rồi bấm AI gợi ý)" />
              <div className="flex gap-2 mt-2">
                <button className="btn btn-primary" disabled={busy !== null || !reply.trim()} onClick={send}>{busy === 'send' ? 'Đang gửi…' : 'Gửi'}</button>
                <button className="btn" disabled={busy !== null} onClick={suggest}>{busy === 'suggest' ? 'AI đang viết…' : '✨ AI gợi ý'}</button>
              </div>
            </div>
          </>}
        </div>
      </div>
    </div>
  )
}
