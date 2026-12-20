/**
 * Phân loại tin nhắn / bình luận bằng LUẬT TỪ KHOÁ — hàm thuần tuý, không gọi
 * model, không chạm DB (test: `npm run test:social-classify`).
 *
 * Vì sao không dùng AI: mỗi bình luận một lượt gọi là đốt quota free tier cho
 * việc mà luật làm đúng phần lớn ("giá bao nhiêu", "chốt 1 hộp"). Tự trả lời
 * chỉ được mở cho những loại mà luật nhận ra chắc chắn, nên độ tin cậy ở đây
 * phải có nghĩa thật — không phải con số model tự khai.
 *
 * Bắt cả tiếng Việt CÓ dấu lẫn KHÔNG dấu: phần lớn khách gõ "gia bao nhieu".
 * Nhưng "gia" không dấu cũng là "gia đình" — từ nào dễ nhầm thì chỉ khớp bản có
 * dấu hoặc khớp trong cụm đủ dài.
 *
 * ⚠️ Thứ tự ưu tiên: spam > khiếu nại > đặt hàng > hỏi giá > hỏi sản phẩm > khen.
 * Khiếu nại đứng trên mọi thứ (trừ spam) vì bỏ sót một khiếu nại tệ hơn nhiều so
 * với xếp nhầm một câu hỏi vào nhóm khiếu nại.
 */

export const COMMENT_CATEGORIES = ['ask_price', 'order', 'ask_product', 'praise', 'complaint', 'spam', 'other'] as const
export type CommentCategory = typeof COMMENT_CATEGORIES[number]

export const CATEGORY_LABEL: Record<CommentCategory, string> = {
  ask_price:   'Hỏi giá',
  order:       'Muốn đặt hàng',
  ask_product: 'Hỏi về sản phẩm',
  praise:      'Khen / cảm ơn',
  complaint:   'Khiếu nại / tiêu cực',
  spam:        'Spam / quảng cáo',
  other:       'Khác',
}

export interface Classification {
  category:   CommentCategory
  sentiment:  'positive' | 'neutral' | 'negative'
  confidence: number
  flags: {
    /** Có SĐT / email — dữ liệu cá nhân lộ công khai */
    pii:           boolean
    /** Khách kể phản ứng sau khi dùng (dị ứng, đau bụng…) — không phải câu hỏi */
    healthAdverse: boolean
    /** Tên đối thủ được nhắc tới (theo danh sách cấu hình) */
    competitor:    string | null
    isQuestion:    boolean
  }
  matched: string[]
}

/** Bỏ dấu + thường hoá + gom khoảng trắng */
export function unaccent(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D')
}

function normalize(s: string): { raw: string; flat: string } {
  const raw = s.toLowerCase().replace(/\s+/g, ' ').trim()
  return { raw, flat: unaccent(raw) }
}

interface Pattern { re: RegExp; on: 'raw' | 'flat'; weight: number; label: string }
const P = (re: RegExp, weight: number, label: string, on: 'raw' | 'flat' = 'flat'): Pattern => ({ re, on, weight, label })

// \b không hiểu chữ có dấu nên các mẫu chạy trên bản KHÔNG dấu dùng \b; mẫu trên
// bản có dấu tự lo ranh giới bằng (^|\s).
const SPAM: Pattern[] = [
  P(/https?:\/\/|www\.|bit\.ly|tinyurl|t\.me\//, 0.6, 'link'),
  P(/\b(kiem tien|viec lam them|thu nhap \d|lam online|cong viec tai nha)\b/, 0.9, 'kiếm tiền'),
  P(/\b(vay tien|vay von|lai suat thap|giai ngan|ho tro vay)\b/, 0.9, 'cho vay'),
  P(/\b(casino|ca cuoc|nha cai|lo de|tai xiu|ban ca doi thuong)\b/, 0.95, 'cờ bạc'),
  P(/\b(trung thuong|nhan qua mien phi|qua tang mien phi|click vao link)\b/, 0.85, 'lừa trúng thưởng'),
  P(/\b(follow cheo|ket ban voi minh|theo doi trang minh|ghe trang minh|sub cheo)\b/, 0.85, 'câu follow'),
  P(/\b(sex|18\+|clip nong|hang nong)\b/, 0.95, 'nội dung xấu'),
]

/** Khách kể phản ứng cơ thể — với TPCN đây là việc người phải xử lý ngay */
const ADVERSE: Pattern[] = [
  P(/\b(di ung|noi man|man ngua|noi me day|ngua khap)\b/, 0.95, 'dị ứng'),
  P(/\b(dau bung|tieu chay|buon non|non oi|oi mua|chong mat|nhuc dau|mat ngu|tim dap nhanh)\b/, 0.9, 'triệu chứng'),
  P(/\b(phan ung phu|bi phan ung|tac dung phu|nhap vien|cap cuu)\b/, 0.9, 'phản ứng'),
]

const COMPLAINT: Pattern[] = [
  P(/\b(lua dao|lua dao|bi lua|lua khach|hang gia|hang nhai|hang dom)\b/, 0.95, 'lừa / hàng giả'),
  P(/\b(that vong|qua te|te qua|do te|kem chat luong|chat luong kem|khong ra gi|vo dung)\b/, 0.9, 'chê chất lượng'),
  P(/\b(hoan tien|tra lai tien|doi tra|tra hang|boi thuong)\b/, 0.85, 'đòi hoàn tiền'),
  P(/\b(giao cham|cham qua|chua nhan duoc|khong nhan duoc|mat hang|thieu hang|giao sai|hop mop|bi vo)\b/, 0.85, 'lỗi giao hàng'),
  P(/\b(khong hieu qua|khong co tac dung|chang tac dung|chang thay gi|khong thay gi|uong mai khong)\b/, 0.85, 'không hiệu quả'),
  P(/\b(boc phot|phan nan|buc minh|buc xuc|thai do|lam an kieu|coi chung|canh bao moi nguoi)\b/, 0.9, 'bức xúc'),
]

const ORDER: Pattern[] = [
  P(/\b(dat hang|dat mua|len don|chot don|chot \d|chot 1|order)\b/, 0.9, 'đặt hàng'),
  P(/\b(lay (1|2|3|4|5|mot|hai|ba) (hop|lo|hu|goi|combo|cai|set)|cho (minh|em|chi|anh|toi) (1|2|3|mot|hai) (hop|lo|hu|goi|combo|set))\b/, 0.9, 'lấy số lượng'),
  P(/\b(ship (cho|ve|toi)|gui hang ve|muon mua|can mua|mua (1|2|3|mot|hai) hop)\b/, 0.8, 'muốn mua'),
]

const PRICE: Pattern[] = [
  P(/(^|\s)giá(\s|$|\?|,|\.)/, 0.9, 'giá', 'raw'),
  P(/\b(bao nhieu tien|bao nhieu 1|bao nhieu mot|nhieu tien|may tien|bao tien|bn tien|bnhieu|bao gia|xin gia|gia sao|gia ca|gia the nao|gia bao nhieu)\b/, 0.9, 'bao nhiêu tiền'),
  P(/\bgia\s*(\?|$)/, 0.8, 'gia?'),
  P(/\b(ib|inbox|check ib|check inbox|rep ib|ib em|ib minh|ib gia|inbox gia)\b/, 0.75, 'xin inbox'),
  P(/^\s*(bn|bao nhieu)\s*\??\s*$/, 0.85, 'bn?'),
  // "bn vậy?", "bao nhiêu z shop" — nhưng "bao nhiêu tuổi / viên / ngày" là hỏi cách dùng
  P(/\b(bn|bnh)\b/, 0.85, 'bn'),
  P(/\bbao nhieu\b(?!\s*(tuoi|ngay|lan|vien|gam|g\b|ml|thang|nam|kg|lieu|calo|hop thi|lau))/, 0.85, 'bao nhiêu'),
]

const PRODUCT: Pattern[] = [
  P(/\b(cach dung|dung the nao|dung sao|uong the nao|uong sao|lieu dung|ngay uong|uong may)\b/, 0.85, 'cách dùng'),
  P(/\b(ba bau|mang thai|cho con bu|tre em|tre nho|nguoi gia|tieu duong|huyet ap|dang uong thuoc)\b/, 0.85, 'đối tượng dùng'),
  P(/\b(tac dung gi|co tot khong|co hieu qua khong|cong dung|thanh phan|nguon goc|chinh hang khong|xuat xu)\b/, 0.8, 'công dụng / nguồn gốc'),
  P(/\b(bao quan|han su dung|hsd|con hang khong|con hang ko|het hang|ship (bao lau|may ngay)|giao hang (bao lau|may ngay)|o dau ban|dia chi|cua hang o)\b/, 0.8, 'bảo quản / giao hàng'),
]

const PRAISE: Pattern[] = [
  P(/\b(tot qua|tuyet voi|tuyet|hai long|rat thich|qua thich|uy tin|dang tien|xuat sac|chat luong tot|10 diem|recommend|5 sao)\b/, 0.9, 'khen'),
  P(/\b(cam on|cam on shop|thanks|thank you|tks|ung ho|chuc shop)\b/, 0.85, 'cảm ơn'),
  P(/(❤️|❤|😍|🥰|👍|💯|👏|😘)/u, 0.75, 'emoji', 'raw'),
]

const PHONE_RE = /(?:^|\D)(?:0|\+?84)(?:3|5|7|8|9)\d(?:[\s.-]?\d){7}(?!\d)/
const EMAIL_RE = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i

function score(text: { raw: string; flat: string }, patterns: Pattern[]): { w: number; labels: string[] } {
  let w = 0
  const labels: string[] = []
  for (const p of patterns) {
    if (p.re.test(p.on === 'raw' ? text.raw : text.flat)) {
      w = Math.max(w, p.weight)
      labels.push(p.label)
    }
  }
  // Nhiều tín hiệu cùng loại thì chắc hơn, nhưng không vượt 0,98
  if (labels.length > 1) w = Math.min(0.98, w + 0.04 * (labels.length - 1))
  return { w, labels }
}

/** Câu hỏi: có "?" hoặc kết thúc bằng tiểu từ hỏi */
function looksLikeQuestion(flat: string): boolean {
  // Không tính "ạ"/"a" ("ok shop ạ") hay "sao" đứng một mình ("5 sao") — quá nhiều câu khẳng định kết thúc như vậy
  return /\?/.test(flat) || /\b(khong|ko|hong|hok|chua|the nao|lam sao|nhi)\s*[.!]*\s*$/.test(flat) || /\bco\b.*\b(khong|ko|hong|hok)\b/.test(flat)
}

export function classifyComment(text: string, opts: { competitors?: string[] } = {}): Classification {
  const t = normalize(text ?? '')
  const isQuestion = looksLikeQuestion(t.flat)
  const pii = PHONE_RE.test(t.raw) || EMAIL_RE.test(t.raw)
  const competitor = (opts.competitors ?? [])
    .map((c) => c.trim()).filter(Boolean)
    .find((c) => t.flat.includes(unaccent(c.toLowerCase()))) ?? null

  const spam = score(t, SPAM)
  const adverse = score(t, ADVERSE)
  const complaint = score(t, COMPLAINT)
  const order = score(t, ORDER)
  const price = score(t, PRICE)
  const product = score(t, PRODUCT)
  const praise = score(t, PRAISE)

  // "Uống có tác dụng phụ không?" là CÂU HỎI về sản phẩm, không phải khách kể bị phản ứng
  const healthAdverse = adverse.w > 0 && !isQuestion

  const flags = { pii, healthAdverse, competitor, isQuestion }
  const out = (category: CommentCategory, confidence: number, matched: string[], sentiment: Classification['sentiment'] = 'neutral'): Classification =>
    ({ category, sentiment, confidence: Math.round(confidence * 100) / 100, flags, matched })

  if (!t.flat) return out('other', 0.5, [])
  // Link đơn lẻ chưa đủ là spam (khách hay dán link sản phẩm hỏi) — cần thêm tín hiệu khác
  if (spam.w >= 0.75 || (spam.labels.includes('link') && spam.labels.length > 1)) return out('spam', spam.w, spam.labels, 'negative')
  if (healthAdverse) return out('complaint', Math.max(adverse.w, complaint.w), [...adverse.labels, ...complaint.labels], 'negative')
  if (complaint.w > 0) return out('complaint', complaint.w, complaint.labels, 'negative')
  if (order.w > 0) return out('order', order.w, order.labels, 'positive')
  if (price.w > 0) return out('ask_price', price.w, price.labels)
  if (product.w > 0 || adverse.w > 0) return out('ask_product', Math.max(product.w, adverse.w * 0.9), [...product.labels, ...adverse.labels])
  if (praise.w > 0 && !isQuestion) return out('praise', praise.w, praise.labels, 'positive')
  if (isQuestion) return out('ask_product', 0.6, ['câu hỏi'])
  return out('other', 0.5, [])
}

/**
 * Câu trả lời tự động công khai KHÔNG BAO GIỜ được ghi số tiền — giá đổi theo
 * khuyến mãi, mẫu cũ ghi giá sai là cam kết sai công khai dưới bài.
 */
export function containsPrice(text: string): boolean {
  return /\d[\d.,\s]*(k|đ|d|vnd|vnđ|nghìn|ngàn|ngan|nghin|triệu|trieu|tr)\b/i.test(text) || /\d{1,3}([.,]\d{3})+/.test(text)
}

/**
 * Che SĐT / email trước khi gửi văn bản của khách sang AI bên ngoài
 * (tinh thần `sanitize_outbound()` trong đặc tả — một chỗ duy nhất làm việc này).
 */
export function redactPii(text: string): string {
  return (text ?? '')
    .replace(new RegExp(EMAIL_RE.source, 'gi'), '[EMAIL]')
    .replace(/(?:0|\+?84)(?:3|5|7|8|9)\d(?:[\s.-]?\d){7}(?!\d)/g, '[SĐT]')
}
