/**
 * Bản chép của `backend/src/services/social/config.ts` (xWeightedLength,
 * firstCommentText) — sửa một bên thì sửa cả hai, nếu không bộ đếm ký tự trên
 * trang soạn bài nói "vừa" trong khi máy chủ từ chối.
 */
const X_LIGHT_RANGES: Array<[number, number]> = [[0, 4351], [8192, 8205], [8208, 8223], [8242, 8247]]

export function xWeightedLength(text: string): number {
  let total = 0
  const s = text.normalize('NFC').replace(/https?:\/\/\S+/gi, () => { total += 23; return '' })
  const seg = new Intl.Segmenter('vi', { granularity: 'grapheme' })
  for (const { segment: g } of seg.segment(s)) {
    if (/\p{Extended_Pictographic}/u.test(g)) { total += 2; continue }
    for (const ch of g) {
      const cp = ch.codePointAt(0) ?? 0
      total += X_LIGHT_RANGES.some(([a, b]) => cp >= a && cp <= b) ? 1 : 2
    }
  }
  return total
}

export function firstCommentText(link: string): string {
  return `👉 Link xem chi tiết & đặt mua mình để ở đây nhé:\n${link}`
}

export interface PlatformCaps {
  label: string
  maxChars: number
  weighted?: boolean
  media: 'optional' | 'image' | 'image_or_video' | 'video'
  linkPlacement: 'card' | 'caption' | 'first_comment' | 'none'
  manual?: boolean
  note: string
}

/** Chữ cuối cùng sẽ lên nền tảng — khuyến cáo, link (X nối vào chữ) — để đếm ký tự giống máy chủ */
export function finalText(caption: string, disclaimer: string | null, link: string | null, isX: boolean): string {
  let t = caption.trim()
  if (disclaimer && !t.includes(disclaimer)) t = `${t}\n\n⚠️ ${disclaimer}`
  if (isX && link && !t.includes(link)) t = `${t}\n\n${link}`
  return t
}

export function mediaProblem(caps: PlatformCaps, images: number, hasVideo: boolean): string | null {
  switch (caps.media) {
    case 'image':          return images > 0 ? null : 'bắt buộc có ảnh'
    case 'image_or_video': return images > 0 || hasVideo ? null : 'bắt buộc có ảnh hoặc video'
    case 'video':          return hasVideo ? null : 'bắt buộc có link video (.mp4)'
    default:               return null
  }
}

export const LINK_PLACEMENT_LABEL: Record<PlatformCaps['linkPlacement'], string> = {
  card: 'link hiện thành thẻ dưới bài',
  caption: 'link nối vào cuối bài',
  first_comment: 'link nằm ở bình luận đầu tiên',
  none: 'nền tảng này không gắn link được',
}
