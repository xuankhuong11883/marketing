/**
 * Giá bán thật — MỘT chỗ quyết định. Đừng viết `discount_price ?? price`:
 * giá KM lưu 0 thì `0 ?? price` = 0 ⇒ AI báo khách giá 0đ (bài học Nocovy 047).
 */

export function effectivePrice(price: unknown, discount: unknown): number {
  const base = Number(price) || 0
  const d = Number(discount) || 0
  return d > 0 && (base === 0 || d < base) ? d : base
}

/** Giá KM từ form: trống / 0 ⇒ null; ≥ giá gốc ⇒ lỗi tiếng Việt */
export function normalizeDiscount(price: unknown, discount: unknown): { value: number | null; error?: string } {
  const d = Number(discount)
  if (discount === null || discount === undefined || discount === '' || !Number.isFinite(d) || d <= 0) return { value: null }
  const base = Number(price) || 0
  if (base > 0 && d >= base) {
    return { value: null, error: `Giá khuyến mãi (${d.toLocaleString('vi-VN')}đ) phải thấp hơn giá bán (${base.toLocaleString('vi-VN')}đ).` }
  }
  return { value: Math.round(d) }
}

export interface Variant { label: string; price: number; discount_price: number | null }

export const fmtVnd = (n: number) => `${Math.round(n).toLocaleString('vi-VN')}đ`
