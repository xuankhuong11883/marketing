import type { NextConfig } from 'next'

/**
 * Trình duyệt chỉ nói chuyện với CỔNG CỦA FRONTEND: `/api` và `/uploads` được
 * chuyển tiếp sang backend. Cookie đăng nhập vì thế là cookie của chính trang
 * quản trị (cùng host), không phải cookie bên thứ ba — chạy được cả khi frontend
 * và backend ở hai tên miền khác nhau trên máy chủ thật.
 */
const BACKEND = (process.env.BACKEND_URL || 'http://localhost:5100').replace(/\/+$/, '')

const nextConfig: NextConfig = {
  async rewrites() {
    return [
      { source: '/api/:path*', destination: `${BACKEND}/api/:path*` },
      { source: '/uploads/:path*', destination: `${BACKEND}/uploads/:path*` },
    ]
  },
}

export default nextConfig
