'use client'

import Link from 'next/link'
import { useParams } from 'next/navigation'
import { useEffect, useState } from 'react'
import { Notice, PageTitle, useApp } from '@/components/Shell'
import WebPostEditor from '@/components/WebPostEditor'
import { api, errMsg } from '@/lib/api'

export default function EditWebPostPage() {
  const id = Number(useParams<{ id: string }>().id)
  const { brands } = useApp()
  // Thương hiệu lấy theo BÀI, không theo bộ chọn ở thanh bên
  const [brandId, setBrandId] = useState<number | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    api<{ data: { brand_id: number } }>(`/admin/web/posts/${id}`).then((r) => setBrandId(r.data.brand_id)).catch((e) => setError(errMsg(e)))
  }, [id])

  const brand = brands.find((b) => b.id === brandId)
  return (
    <div className="max-w-7xl">
      <PageTitle title={`Sửa bài viết${brand ? ` — ${brand.name}` : ''}`} actions={<>
        <Link href="/bai-viet" className="btn">← Tất cả bài viết</Link>
        <Link href="/bai-viet/moi" className="btn">Viết bài mới</Link>
      </>} />
      {error && <Notice kind="error">{error}</Notice>}
      {brandId && <WebPostEditor postId={id} brandId={brandId} />}
    </div>
  )
}
