/**
 * Định dạng chữ cho bài mạng xã hội. Facebook / Instagram / X / LinkedIn / TikTok
 * chỉ nhận CHỮ THUẦN (không HTML, không Markdown), nên "đậm" và "nghiêng" ở đây
 * là ký tự Unicode toán học (𝗕𝗼𝗹𝗱, 𝘐𝘵𝘢𝘭𝘪𝘤) — cách duy nhất để chữ hiện đậm
 * trên các nền tảng đó.
 *
 * Đánh đổi cần biết (hiện trong tooltip nút): trình đọc màn hình đọc sai các ký tự
 * này, nền tảng không tìm kiếm được chúng, và X đếm mỗi ký tự là 2. Chỉ nên dùng
 * cho vài chữ cần nhấn, không cho cả đoạn.
 *
 * Tiếng Việt: chữ có dấu được tách thành chữ gốc + dấu (NFD) rồi mới đổi chữ gốc,
 * dấu giữ nguyên dạng kết hợp. "đ/Đ" không có bản toán học nên để nguyên.
 */

export type TextStyle = 'bold' | 'italic'

// Mathematical Sans-Serif Bold / Italic
const BASE: Record<TextStyle, { upper: number; lower: number; digit: number | null }> = {
  bold: { upper: 0x1d5d4, lower: 0x1d5ee, digit: 0x1d7ec },
  italic: { upper: 0x1d608, lower: 0x1d622, digit: null },
}

function styleChar(ch: string, style: TextStyle): string {
  const c = ch.codePointAt(0)!
  const b = BASE[style]
  if (c >= 65 && c <= 90) return String.fromCodePoint(b.upper + c - 65)
  if (c >= 97 && c <= 122) return String.fromCodePoint(b.lower + c - 97)
  if (c >= 48 && c <= 57 && b.digit) return String.fromCodePoint(b.digit + c - 48)
  return ch
}

/** Ký tự toán học → chữ thường + kiểu của nó (null nếu không phải ký tự đã định dạng). */
function plainChar(ch: string): { ch: string; style: TextStyle } | null {
  const c = ch.codePointAt(0)!
  for (const style of ['bold', 'italic'] as TextStyle[]) {
    const b = BASE[style]
    if (c >= b.upper && c < b.upper + 26) return { ch: String.fromCharCode(65 + c - b.upper), style }
    if (c >= b.lower && c < b.lower + 26) return { ch: String.fromCharCode(97 + c - b.lower), style }
    if (b.digit && c >= b.digit && c < b.digit + 10) return { ch: String.fromCharCode(48 + c - b.digit), style }
  }
  return null
}

/** Đã có ký tự nào mang kiểu này chưa — để nút bấm lần hai thì bỏ định dạng. */
export function hasStyle(text: string, style: TextStyle): boolean {
  for (const ch of text) if (plainChar(ch)?.style === style) return true
  return false
}

/** Bỏ mọi định dạng Unicode, trả chữ thường (dựng lại dấu tiếng Việt bằng NFC). */
export function toPlain(text: string): string {
  let out = ''
  for (const ch of text) out += plainChar(ch)?.ch ?? ch
  return out.normalize('NFC')
}

export function applyStyle(text: string, style: TextStyle): string {
  let out = ''
  for (const ch of toPlain(text).normalize('NFD')) out += styleChar(ch, style)
  return out
}

/** Bật/tắt kiểu: đoạn đã mang kiểu đó thì bỏ, chưa thì thêm. */
export function toggleStyle(text: string, style: TextStyle): string {
  return hasStyle(text, style) ? toPlain(text) : applyStyle(text, style)
}

/** Gắn tiền tố danh sách cho từng dòng; bấm lại trên các dòng đã có tiền tố thì gỡ. */
export function toggleList(text: string, kind: 'bullet' | 'number'): string {
  const lines = text.split('\n')
  const re = kind === 'bullet' ? /^• / : /^\d+\. /
  const nonEmpty = lines.filter((l) => l.trim())
  if (nonEmpty.length && nonEmpty.every((l) => re.test(l))) return lines.map((l) => l.replace(re, '')).join('\n')
  let n = 0
  return lines.map((l) => (l.trim() ? (kind === 'bullet' ? `• ${l}` : `${++n}. ${l}`) : l)).join('\n')
}

export function countWords(text: string): number {
  return text.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length
}
