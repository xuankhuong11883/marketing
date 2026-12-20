/**
 * Bảng làm mới token theo nền tảng — dùng chung cho cron làm mới định kỳ
 * (`jobs/socialPublisher.ts`) và lúc đăng bài gặp lỗi token (`publisher.ts`).
 *
 * Tách file riêng (không để trong `accounts.ts`) vì các file nền tảng
 * (`zalo.ts`, `x.ts`…) đều import `accounts.ts` — đặt bảng ở đó là vòng import.
 * Service cũng không được import file job: nạp file job là cron tự đăng ký.
 *
 * Nền tảng không có trong bảng (Facebook/Instagram: page token không hết hạn)
 * thì không có gì để làm mới.
 */
import type { SocialAccountRow } from './accounts'
import { refreshZaloToken } from './zalo'
import { refreshTikTokToken } from './tiktok'
import { refreshXToken } from './x'
import { refreshThreadsToken } from './threads'
import { refreshLinkedinToken } from './linkedin'
import { refreshYoutubeToken } from './youtube'

export const TOKEN_REFRESHERS: Partial<Record<string, (a: SocialAccountRow) => Promise<SocialAccountRow>>> = {
  zalo: refreshZaloToken,
  tiktok: refreshTikTokToken,
  x: refreshXToken,
  threads: refreshThreadsToken,
  linkedin: refreshLinkedinToken,
  youtube: refreshYoutubeToken,
}
