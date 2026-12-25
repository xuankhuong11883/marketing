'use client'

/** Mảnh giao diện kiểu WordPress dùng chung cho trình soạn bài mạng xã hội và bài viết website. */
import { useState } from 'react'

/** Hộp kiểu WordPress: tiêu đề bấm để thu gọn / mở. */
export function WpBox({ title, children, footer, defaultOpen = true }: { title: string; children: React.ReactNode; footer?: React.ReactNode; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen)
  return (
    <div className="wp-box">
      <button className="wp-box-h" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span>{title}</span><span className="text-gray-500 text-xs">{open ? '▲' : '▼'}</span>
      </button>
      {open && <div className="wp-box-b">{children}</div>}
      {open && footer && <div className="wp-box-f">{footer}</div>}
    </div>
  )
}
