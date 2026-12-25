'use client'

import { NeedBrand, PageTitle, useApp } from '@/components/Shell'
import PostEditor from '@/components/PostEditor'

export default function NewPostPage() {
  return <NeedBrand><NewPost /></NeedBrand>
}

function NewPost() {
  const { brand } = useApp()
  return (
    <div className="max-w-7xl">
      <PageTitle title={`Soạn bài mới — ${brand!.name}`} />
      {/* key: đổi thương hiệu ở thanh bên là bắt đầu lại form, không giữ tài khoản của thương hiệu cũ */}
      <PostEditor key={brand!.id} postId={null} brandId={brand!.id} />
    </div>
  )
}
