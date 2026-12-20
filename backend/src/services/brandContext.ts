/**
 * Thương hiệu của lượt kết nối OAuth đang chạy.
 *
 * Các file nền tảng (`meta.ts`, `zalo.ts`, …) chép nguyên từ Nocovy — nơi không
 * có khái niệm thương hiệu — và gọi `upsertAccount()` sâu bên trong. Thay vì
 * luồn `brandId` qua 7 file và vài chục hàm, `finishOAuth()` chạy cả lượt kết
 * nối trong `withBrand(brandId, …)` và `upsertAccount()` đọc lại ở đây.
 *
 * Không có ngữ cảnh mà vẫn gọi `upsertAccount()` là lỗi lập trình ⇒ ném lỗi,
 * KHÔNG rơi về thương hiệu mặc định (gắn nhầm Page sang thương hiệu khác là
 * đăng bài của Nocovy lên Page của Phát Thu).
 */
import { AsyncLocalStorage } from 'async_hooks'

const store = new AsyncLocalStorage<{ brandId: number }>()

export function withBrand<T>(brandId: number, fn: () => Promise<T>): Promise<T> {
  return store.run({ brandId }, fn)
}

export function currentBrandId(): number {
  const ctx = store.getStore()
  if (!ctx) throw new Error('Thiếu thương hiệu khi lưu tài khoản mạng xã hội (gọi ngoài withBrand).')
  return ctx.brandId
}
