'use client'

import { useState } from 'react'
import { api, errMsg } from '@/lib/api'

export default function LoginPage() {
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      await api('/auth/login', { body: { username, password } })
      // Tải lại toàn trang: Shell đọc lại phiên + danh sách thương hiệu
      window.location.href = '/'
    } catch (err) {
      setError(errMsg(err))
      setBusy(false)
    }
  }

  return (
    <div className="min-h-screen grid place-items-center p-4">
      <form onSubmit={submit} className="card p-6 w-full max-w-sm">
        <h1 className="text-xl font-bold mb-1">Marketing Hub</h1>
        <p className="text-sm text-gray-500 mb-5">Đăng nhập để quản lý bài đăng</p>
        {error && <div className="border border-red-200 bg-red-50 text-red-800 text-sm rounded-lg px-3 py-2 mb-3">{error}</div>}
        <label className="label">Tên đăng nhập</label>
        <input className="input mb-3" autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} autoFocus />
        <label className="label">Mật khẩu</label>
        <input className="input mb-5" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
        <button className="btn btn-primary w-full" disabled={busy || !username || !password}>
          {busy ? 'Đang đăng nhập…' : 'Đăng nhập'}
        </button>
      </form>
    </div>
  )
}
