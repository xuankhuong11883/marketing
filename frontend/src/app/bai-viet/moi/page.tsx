'use client'

import Link from 'next/link'
import { NeedBrand, PageTitle, useApp } from '@/components/Shell'
import WebPostEditor from '@/components/WebPostEditor'

export default function NewWebPostPage() {
  return <NeedBrand><NewWebPost /></NeedBrand>
}

function NewWebPost() {
  const { brand } = useApp()
  return (
    <div className="max-w-7xl">
      <PageTitle title={`Viết bài mới — ${brand!.name}`} actions={<Link href="/bai-viet" className="btn">← Tất cả bài viết</Link>} />
      {/* key: đổi thương hiệu ở thanh bên là bắt đầu lại form */}
      <WebPostEditor key={brand!.id} postId={null} brandId={brand!.id} />
    </div>
  )
}
