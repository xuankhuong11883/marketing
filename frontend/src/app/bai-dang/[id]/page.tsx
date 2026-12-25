'use client'

import Link from 'next/link'
import { useParams } from 'next/navigation'
import { useEffect, useState } from 'react'
import { Notice, PageTitle, useApp } from '@/components/Shell'
import PostEditor from '@/components/PostEditor'
import { api, errMsg } from '@/lib/api'

export default function EditPostPage() {
  const params = useParams<{ id: string }>()
  const id = Number(params.id)
  const { brands } = useApp()
  // Thương hiệu lấy theo BÀI, không theo bộ chọn ở thanh bên
  const [brandId, setBrandId] = useState<number | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    api<{ data: { brand_id: number } }>(`/admin/social/posts/${id}`)
      .then((r) => setBrandId(r.data.brand_id))
      .catch((e) => setError(errMsg(e)))
  }, [id])

  const brand = brands.find((b) => b.id === brandId)
  return (
    <div className="max-w-7xl">
      <PageTitle title={`Sửa bài${brand ? ` — ${brand.name}` : ''}`} actions={<>
        <Link href="/bai-dang" className="btn">← Tất cả bài đăng</Link>
        <Link href="/bai-dang/moi" className="btn">Soạn bài mới</Link>
      </>} />
      {error && <Notice kind="error">{error}</Notice>}
      {brandId && <PostEditor postId={id} brandId={brandId} />}
    </div>
  )
}
