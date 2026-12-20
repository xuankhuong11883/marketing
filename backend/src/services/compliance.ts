/**
 * Tuân thủ quảng cáo — nối khuyến cáo và soi lời hứa bị cấm.
 *
 * Khuyến cáo nối bằng CODE lúc đăng, không nhờ AI chèn: model bỏ sót yêu cầu
 * trong prompt là chuyện thường, mà thiếu câu này với TPCN là vi phạm hành chính.
 */

function normalize(text: string): string {
  return text
    .replace(/<[^>]+>/g, ' ')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'd')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Bài đã có khuyến cáo chưa — so phần lõi (bỏ dấu, thường hoá) để nhận cả khi
 * người viết gõ tay hoa/thường khác. Luôn nhận cụm luật định "không phải là thuốc".
 */
export function hasDisclaimer(content: string, disclaimer?: string | null): boolean {
  if (!content) return false
  const body = normalize(content)
  if (body.includes('khong phai la thuoc')) return true
  const core = disclaimer ? normalize(disclaimer).slice(0, 48) : ''
  return core.length >= 12 && body.includes(core)
}

export function appendDisclaimer(text: string, disclaimer: string | null): string {
  if (!disclaimer || !text.trim() || hasDisclaimer(text, disclaimer)) return text
  return `${text.trimEnd()}\n\n⚠️ ${disclaimer}`
}

const BANNED_CLAIMS: Array<[RegExp, string]> = [
  [/chữa (khỏi|bệnh|trị|lành|dứt)|điều trị|đặc trị|trị (khỏi|dứt|bệnh)/i, 'hứa chữa / điều trị bệnh'],
  [/khỏi (hẳn|hoàn toàn|100)|dứt điểm|thần dược|thuốc tiên/i, 'hứa hẹn quá mức ("khỏi hẳn", "thần dược"…)'],
  [/thay (thế|cho) thuốc|tốt hơn thuốc|không cần (uống )?thuốc/i, 'so sánh / thay thế thuốc'],
  [/cam kết (hiệu quả|khỏi|kết quả)|hiệu quả 100|100 ?% (hiệu quả|khỏi|an toàn)/i, 'cam kết hiệu quả tuyệt đối'],
  [/(bác sĩ|dược sĩ|chuyên gia|bộ y tế)[^.\n]{0,25}(khuyên|khuyến (cáo|nghị) dùng|chứng nhận|xác nhận)/i, 'mượn danh bác sĩ / chuyên gia / cơ quan y tế'],
]

/**
 * Nhãn các lời hứa bị cấm có trong bài. So trên chữ CÓ dấu — bỏ dấu thì "chưa"
 * trùng "chữa" (bài học của Nocovy).
 */
export function findBannedClaims(text: string): string[] {
  return BANNED_CLAIMS.filter(([re]) => re.test(text)).map(([, label]) => label)
}
