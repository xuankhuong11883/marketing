'use client'

import { useCallback, useEffect, useState } from 'react'
import { Notice, PageTitle, useApp } from '@/components/Shell'
import { api, errMsg, fmtTime } from '@/lib/api'

interface Settings {
  values: Record<string, string>
  secrets: string[]
  redirect_uris: Record<string, string>
  webhooks: { meta: string; zalo: string }
  threads_callbacks: { deauthorize: string; delete: string }
}

const GROUPS: Array<{ title: string; help: string; keys: Array<[string, string]>; redirect?: string }> = [
  { title: 'Meta (Facebook Page + Instagram)', help: 'developers.facebook.com → tạo app loại Business → thêm Facebook Login for Business. Một app dùng chung cho mọi thương hiệu.', redirect: 'facebook',
    keys: [['META_APP_ID', 'App ID'], ['META_APP_SECRET', 'App Secret'], ['META_WEBHOOK_VERIFY_TOKEN', 'Webhook verify token (tự đặt)']] },
  { title: 'Zalo OA', help: 'developers.zalo.me → tạo ứng dụng → liên kết OA.', redirect: 'zalo',
    keys: [['ZALO_APP_ID', 'App ID'], ['ZALO_APP_SECRET', 'Secret key'], ['ZALO_OA_SECRET_KEY', 'OA Secret Key (webhook)']] },
  { title: 'TikTok', help: 'developers.tiktok.com → Content Posting API.', redirect: 'tiktok',
    keys: [['TIKTOK_CLIENT_KEY', 'Client key'], ['TIKTOK_CLIENT_SECRET', 'Client secret']] },
  { title: 'YouTube', help: 'console.cloud.google.com → YouTube Data API v3 → OAuth client (Web). Consent screen phải "In production".', redirect: 'youtube',
    keys: [['YOUTUBE_CLIENT_ID', 'Client ID'], ['YOUTUBE_CLIENT_SECRET', 'Client secret'], ['YOUTUBE_PRIVACY_STATUS', 'Chế độ video (public / unlisted / private)']] },
  { title: 'Threads', help: 'Trong app Meta, thêm use case "Access the Threads API".', redirect: 'threads',
    keys: [['THREADS_APP_ID', 'Threads App ID'], ['THREADS_APP_SECRET', 'Threads App Secret']] },
  { title: 'LinkedIn', help: 'linkedin.com/developers → Share on LinkedIn + Sign In with OpenID Connect.', redirect: 'linkedin',
    keys: [['LINKEDIN_CLIENT_ID', 'Client ID'], ['LINKEDIN_CLIENT_SECRET', 'Client secret'], ['LINKEDIN_SCOPES', 'Scopes (để trống = mặc định)']] },
  { title: 'X (Twitter)', help: 'developer.x.com → app → OAuth 2.0 (Web App). API X tính phí theo gói.', redirect: 'x',
    keys: [['X_CLIENT_ID', 'Client ID'], ['X_CLIENT_SECRET', 'Client secret']] },
  { title: 'Hàng đợi đăng bài', help: 'Mỗi lần đăng cách nhau ngẫu nhiên trong khoảng MIN–MAX phút, áp cho toàn hệ thống. Đăng dày là đường ngắn nhất tới checkpoint.',
    keys: [['SOCIAL_POST_GAP_MIN', 'Khoảng cách tối thiểu (phút)'], ['SOCIAL_POST_GAP_MAX', 'Khoảng cách tối đa (phút)'],
      ['SOCIAL_MAX_POSTS_PER_ACCOUNT_DAY', 'Tối đa bài / tài khoản / ngày'], ['SOCIAL_ACCOUNT_MIN_GAP_MINS', 'Cách nhau tối thiểu trên cùng tài khoản (phút)'],
      ['SOCIAL_ACTIVE_HOURS_START', 'Chỉ đăng từ (HH:MM)'], ['SOCIAL_ACTIVE_HOURS_END', 'Đến (HH:MM)']] },
  { title: 'Báo Telegram', help: 'Báo khi có bài cần đăng tay, bình luận cần chú ý. Tạo bot qua @BotFather.',
    keys: [['TELEGRAM_BOT_TOKEN', 'Bot token'], ['TELEGRAM_CHAT_ID', 'Chat ID']] },
  { title: 'Websites SEO — Core Web Vitals', help: 'Khoá Chrome UX Report API (miễn phí): console.cloud.google.com → bật "Chrome UX Report API" → Credentials → API key. Có khoá thì mỗi lượt quét đo thêm tốc độ thật của người dùng (LCP, INP, CLS).',
    keys: [['CRUX_API_KEY', 'CrUX API key']] },
]

export default function SettingsPage() {
  const { user } = useApp()
  if (user.role !== 'admin') {
    return <div className="max-w-3xl"><PageTitle title="Cài đặt" /><PasswordCard /><KillSwitchCard /></div>
  }
  return <AdminSettings />
}

function AdminSettings() {
  const [s, setS] = useState<Settings | null>(null)
  const [draft, setDraft] = useState<Record<string, string>>({})
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)
  const [saving, setSaving] = useState<string | null>(null)

  const load = useCallback(async () => {
    const r = await api<{ data: Settings }>('/admin/social/settings')
    setS(r.data)
    setDraft(r.data.values)
  }, [])
  useEffect(() => { load().catch((e) => setMsg({ kind: 'error', text: errMsg(e) })) }, [load])

  async function saveGroup(title: string, keys: string[]) {
    setSaving(title)
    setMsg(null)
    try {
      const body = Object.fromEntries(keys.filter((k) => draft[k] !== s!.values[k]).map((k) => [k, draft[k] ?? '']))
      await api('/admin/social/settings', { method: 'PUT', body })
      await load()
      setMsg({ kind: 'ok', text: `Đã lưu: ${title}.` })
    } catch (e) {
      setMsg({ kind: 'error', text: errMsg(e) })
    } finally {
      setSaving(null)
    }
  }

  return (
    <div className="max-w-4xl">
      <PageTitle title="Cài đặt" sub="App ID / secret dùng chung cho mọi thương hiệu — mỗi thương hiệu kết nối Page của riêng mình qua cùng app." />
      {msg && <Notice kind={msg.kind}>{msg.text}</Notice>}
      <KillSwitchCard />
      <AiKeysCard />
      <DisclosureCard />
      {s && (
        <div className="card p-4 mb-4 text-sm">
          <div className="font-semibold mb-2">Webhook (dán vào app của nền tảng)</div>
          <CopyRow label="Meta webhook" value={s.webhooks.meta} />
          <CopyRow label="Zalo webhook" value={s.webhooks.zalo} />
          <CopyRow label="Threads gỡ quyền" value={s.threads_callbacks.deauthorize} />
          <CopyRow label="Threads xoá dữ liệu" value={s.threads_callbacks.delete} />
          {s.webhooks.meta.includes('localhost') && <div className="text-xs text-amber-700 mt-2">Đang là localhost: nền tảng không gọi webhook về máy dev được — dùng nút "Đồng bộ hộp thư". Đặt BACKEND_URL là tên miền công khai khi lên máy chủ.</div>}
        </div>
      )}
      {s && GROUPS.map((g) => (
        <div key={g.title} className="card p-4 mb-4">
          <div className="font-semibold">{g.title}</div>
          <p className="text-xs text-gray-500 mb-3">{g.help}</p>
          {g.redirect && <CopyRow label="Redirect URI" value={s.redirect_uris[g.redirect]} />}
          <div className="grid grid-cols-2 gap-3 mt-2">
            {g.keys.map(([k, label]) => (
              <div key={k}>
                <label className="label">{label} <span className="font-mono font-normal text-[10px] text-gray-400">{k}</span></label>
                <input className="input font-mono text-xs" value={draft[k] ?? ''} onChange={(e) => setDraft({ ...draft, [k]: e.target.value })}
                  placeholder={s.secrets.includes(k) ? 'Dán để thay — đang ẩn giá trị cũ' : ''} />
              </div>
            ))}
          </div>
          <button className="btn btn-primary btn-sm mt-3" disabled={saving !== null} onClick={() => saveGroup(g.title, g.keys.map(([k]) => k))}>
            {saving === g.title ? 'Đang lưu…' : 'Lưu'}
          </button>
        </div>
      ))}
      <PasswordCard />
    </div>
  )
}

function CopyRow({ label, value }: { label: string; value: string }) {
  const [ok, setOk] = useState(false)
  return (
    <div className="flex items-center gap-2 text-xs py-0.5">
      <span className="w-36 text-gray-500 shrink-0">{label}</span>
      <code className="bg-gray-50 border border-[var(--line)] rounded px-2 py-1 truncate flex-1">{value}</code>
      <button className="btn btn-sm" onClick={async () => { await navigator.clipboard.writeText(value); setOk(true); setTimeout(() => setOk(false), 1500) }}>{ok ? '✓' : 'Chép'}</button>
    </div>
  )
}

function KillSwitchCard() {
  const { user } = useApp()
  const [on, setOn] = useState<boolean | null>(null)
  const [err, setErr] = useState('')
  useEffect(() => {
    api<{ data: { kill_switch: boolean } }>('/admin/social/overview').then((r) => setOn(r.data.kill_switch)).catch((e) => setErr(errMsg(e)))
  }, [])
  async function flip() {
    try {
      const r = await api<{ data: { kill_switch: boolean } }>('/admin/social/kill-switch', { body: { on: !on } })
      setOn(r.data.kill_switch)
    } catch (e) { setErr(errMsg(e)) }
  }
  return (
    <div className={`card p-4 mb-4 ${on ? 'border-red-300 bg-red-50' : ''}`}>
      <div className="flex items-center gap-3">
        <div className="flex-1">
          <div className="font-semibold">Kill Switch {on ? '— ĐANG BẬT' : ''}</div>
          <p className="text-xs text-gray-600">Dừng ngay mọi việc đăng bài tự động (hàng đợi đứng im, bài hẹn giờ giữ nguyên). Dùng khi thấy tài khoản bị cảnh báo / đăng nhầm.</p>
          {err && <div className="text-xs text-red-700">{err}</div>}
        </div>
        {on !== null && (on
          ? <button className="btn" disabled={user.role !== 'admin'} onClick={flip} title={user.role !== 'admin' ? 'Chỉ quản trị viên tắt được' : ''}>Tắt Kill Switch</button>
          : <button className="btn btn-danger" onClick={flip}>⛔ Bật Kill Switch</button>)}
      </div>
    </div>
  )
}

function AiKeysCard() {
  const [keys, setKeys] = useState<any[]>([])
  const [newKey, setNewKey] = useState({ label: '', api_key: '' })
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState<number | 'add' | null>(null)
  const load = useCallback(async () => setKeys((await api<{ data: any[] }>('/admin/social/ai-keys')).data), [])
  useEffect(() => { load().catch((e) => setMsg(errMsg(e))) }, [load])

  async function run(id: number | 'add', fn: () => Promise<void>) {
    setBusy(id); setMsg('')
    try { await fn(); await load() } catch (e) { setMsg(errMsg(e)) } finally { setBusy(null) }
  }

  return (
    <div className="card p-4 mb-4">
      <div className="font-semibold">AI — key Gemini</div>
      <p className="text-xs text-gray-500 mb-3">
        Lấy ở aistudio.google.com → Get API key. Nhiều key thì key hết hạn mức tự được bỏ qua. Hai key cùng một project Google dùng chung hạn mức.
      </p>
      {msg && <div className="text-sm text-red-700 mb-2">{msg}</div>}
      {keys.map((k) => (
        <div key={k.id} className="flex items-center gap-2 text-sm py-1.5 border-b border-[var(--line)]">
          <code className="text-xs">{k.key_masked}</code>
          <span className="text-gray-600">{k.label}</span>
          <span className="text-xs flex-1 truncate">
            {k.last_error ? <span className="text-red-700">{k.last_error}</span> : k.last_ok_at ? <span className="text-green-700">OK {fmtTime(k.last_ok_at)}</span> : null}
          </span>
          <button className="btn btn-sm" disabled={busy !== null} onClick={() => run(k.id, async () => {
            const r = await api<{ data: { ok: boolean; message: string } }>(`/admin/social/ai-keys/${k.id}/test`, { body: {} })
            if (!r.data.ok) setMsg(r.data.message)
          })}>{busy === k.id ? '…' : 'Kiểm tra'}</button>
          <button className="btn btn-sm" disabled={busy !== null} onClick={() => run(k.id, () => api(`/admin/social/ai-keys/${k.id}`, { method: 'PATCH', body: { is_active: !k.is_active } }))}>{k.is_active ? 'Tắt' : 'Bật'}</button>
          <button className="btn btn-sm btn-danger" disabled={busy !== null} onClick={() => confirm('Xoá key này?') && run(k.id, () => api(`/admin/social/ai-keys/${k.id}`, { method: 'DELETE' }))}>Xoá</button>
        </div>
      ))}
      <div className="flex gap-2 mt-3">
        <input className="input w-40" placeholder="Nhãn" value={newKey.label} onChange={(e) => setNewKey({ ...newKey, label: e.target.value })} />
        <input className="input font-mono text-xs" placeholder="AIza…" value={newKey.api_key} onChange={(e) => setNewKey({ ...newKey, api_key: e.target.value })} />
        <button className="btn btn-primary shrink-0" disabled={busy !== null || newKey.api_key.trim().length < 20}
          onClick={() => run('add', async () => { await api('/admin/social/ai-keys', { body: newKey }); setNewKey({ label: '', api_key: '' }) })}>+ Thêm</button>
      </div>
    </div>
  )
}

/** Nhãn "có link tiếp thị liên kết" — bắt buộc minh bạch khi nhận hoa hồng. Link về website của chính thương hiệu không bị gắn. */
function DisclosureCard() {
  const [d, setD] = useState<{ enabled: boolean; text: string } | null>(null)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  useEffect(() => { api<{ data: { enabled: boolean; text: string } }>('/admin/social/disclosure').then((r) => setD(r.data)).catch((e) => setMsg({ ok: false, text: errMsg(e) })) }, [])
  async function save() {
    try {
      const r = await api<{ data: { enabled: boolean; text: string } }>('/admin/social/disclosure', { method: 'PUT', body: d })
      setD(r.data)
      setMsg({ ok: true, text: 'Đã lưu.' })
    } catch (e) { setMsg({ ok: false, text: errMsg(e) }) }
  }
  if (!d) return null
  return (
    <div className="card p-4 mb-4">
      <div className="font-semibold">Nhãn tiếp thị liên kết</div>
      <p className="text-xs text-gray-500 mb-3">Tự nối vào cuối bài có link ra NGOÀI website của thương hiệu (Shopee, TikTok Shop…). Khuyến cáo sản phẩm (TPCN…) sửa theo từng thương hiệu ở trang Thương hiệu.</p>
      {msg && <div className={`text-sm mb-2 ${msg.ok ? 'text-green-700' : 'text-red-700'}`}>{msg.text}</div>}
      <label className="flex items-center gap-2 text-sm mb-2"><input type="checkbox" checked={d.enabled} onChange={(e) => setD({ ...d, enabled: e.target.checked })} /> Bật</label>
      <textarea className="input" rows={2} value={d.text} onChange={(e) => setD({ ...d, text: e.target.value })} />
      <button className="btn btn-primary btn-sm mt-2" onClick={save}>Lưu</button>
    </div>
  )
}

function PasswordCard() {
  const [f, setF] = useState({ current_password: '', new_password: '' })
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  async function save() {
    try {
      await api('/auth/change-password', { body: f })
      setF({ current_password: '', new_password: '' })
      setMsg({ ok: true, text: 'Đã đổi mật khẩu.' })
    } catch (e) { setMsg({ ok: false, text: errMsg(e) }) }
  }
  return (
    <div className="card p-4 mb-4">
      <div className="font-semibold mb-3">Đổi mật khẩu</div>
      {msg && <div className={`text-sm mb-2 ${msg.ok ? 'text-green-700' : 'text-red-700'}`}>{msg.text}</div>}
      <div className="flex gap-2">
        <input className="input" type="password" autoComplete="current-password" placeholder="Mật khẩu hiện tại" value={f.current_password} onChange={(e) => setF({ ...f, current_password: e.target.value })} />
        <input className="input" type="password" autoComplete="new-password" placeholder="Mật khẩu mới (≥ 8 ký tự)" value={f.new_password} onChange={(e) => setF({ ...f, new_password: e.target.value })} />
        <button className="btn btn-primary shrink-0" disabled={!f.current_password || f.new_password.length < 8} onClick={save}>Đổi</button>
      </div>
    </div>
  )
}
