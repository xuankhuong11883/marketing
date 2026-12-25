/**
 * Cron của trung tâm:
 *   · mỗi phút   — bài hẹn giờ tới giờ ⇒ xếp hàng; gỡ đích kẹt ở `publishing`
 *   · 30 giây    — hàng đợi: đăng MỘT đích mỗi lượt, cách nhau 2–5 phút, xen kẽ nền tảng
 *   · mỗi giờ    — làm mới token Zalo / TikTok / X / Threads / LinkedIn
 *   · 15 phút    — kéo bình luận YouTube / Threads (không có webhook); FB/IG/Zalo làm lưới an toàn
 *   · 6 giờ      — đồng bộ sản phẩm + bài viết từ website các thương hiệu
 *   · mỗi phút   — đẩy bài viết website hẹn giờ (services/web/publish.ts)
 *   · thứ Hai    — quét + chấm 5 trụ SEO mọi website (services/seo/scan.ts)
 *
 * Mọi lượt đều chạy chung cho MỌI thương hiệu: khoảng cách giữa hai lần đăng là
 * của toàn hệ thống (hai thương hiệu bấm đăng cùng lúc vẫn lên cách nhau).
 */
import cron from 'node-cron'
import pool from '../services/db'
import { claimDuePosts, enqueuePost, runQueueStep, releaseStuckPosts } from '../services/social/publisher'
import { TOKEN_REFRESHERS } from '../services/social/tokenRefresh'
import { syncAccount } from '../services/social/actions'
import type { SocialAccountRow } from '../services/social/accounts'
import { errorText } from '../services/social/http'
import { isKillSwitchOn } from '../services/settings'
import { syncAllBrands } from '../services/catalogSync'
import { markInterruptedScans, scanAllSites } from '../services/seo/scan'
import { releaseStuckWebPosts, runDueWebPosts } from '../services/web/publish'

let dueRunning = false
export async function runDuePosts(): Promise<void> {
  if (dueRunning) return
  dueRunning = true
  try {
    await releaseStuckPosts()
    // Kill Switch: bài hẹn giờ GIỮ NGUYÊN 'scheduled' — tắt switch là chúng tự đăng tiếp
    if (await isKillSwitchOn()) return
    for (const id of await claimDuePosts()) {
      try {
        const r = await enqueuePost(id)
        console.log(`[Social] Bài #${id} hẹn giờ: xếp ${r.queued} tài khoản, dự kiến xong ${r.finishAt ?? '—'}`)
      } catch (err) {
        console.error(`[Social] Bài #${id} lỗi xếp hàng:`, errorText(err))
        await pool.query(`UPDATE social_posts SET status = 'failed' WHERE id = $1 AND status = 'publishing'`, [id]).catch(() => {})
      }
    }
  } catch (err) {
    console.error('[Social] Cron bài hẹn giờ lỗi:', errorText(err))
  } finally {
    dueRunning = false
  }
}

let queueRunning = false
export async function runPublishQueue(): Promise<void> {
  if (queueRunning) return // một đích đang đăng (YouTube có thể mất vài phút)
  queueRunning = true
  try {
    if (await isKillSwitchOn()) return
    await runQueueStep()
  } catch (err) {
    console.error('[Social] Hàng đợi đăng bài lỗi:', errorText(err))
  } finally {
    queueRunning = false
  }
}

export async function refreshSocialTokens(): Promise<void> {
  try {
    const { rows } = await pool.query<SocialAccountRow>(
      `SELECT * FROM social_accounts
        WHERE is_active AND (
          (platform IN ('zalo', 'tiktok', 'x') AND refresh_token IS NOT NULL
             AND (token_expires_at IS NULL OR token_expires_at < NOW() + INTERVAL '3 hours'))
          OR (platform = 'threads' AND token_expires_at BETWEEN NOW() AND NOW() + INTERVAL '10 days')
          OR (platform = 'linkedin' AND refresh_token IS NOT NULL AND token_expires_at < NOW() + INTERVAL '7 days')
        )`,
    )
    for (const acc of rows) {
      try {
        await TOKEN_REFRESHERS[acc.platform]!(acc)
        console.log(`[Social] Đã làm mới token ${acc.platform} "${acc.name}"`)
      } catch (err) {
        console.error(`[Social] Không làm mới được token ${acc.platform} "${acc.name}":`, errorText(err))
      }
    }
  } catch (err) {
    console.error('[Social] Cron làm mới token lỗi:', errorText(err))
  }
}

let polling = false
export async function pollComments(): Promise<void> {
  if (polling) return
  polling = true
  try {
    // FB/IG/Zalo đã có webhook thì chỉ kéo mỗi giờ một lần (Meta ở chế độ Development không gửi webhook cho khách thật)
    const { rows } = await pool.query<{ id: number; name: string; platform: string }>(
      `SELECT id, name, platform FROM social_accounts
        WHERE is_active AND access_token <> '' AND (
          platform IN ('youtube', 'threads')
          OR (platform IN ('facebook', 'instagram', 'zalo')
              AND (NOT webhook_ok OR EXTRACT(MINUTE FROM NOW() AT TIME ZONE 'UTC') < 15))
        )`,
    )
    for (const a of rows) {
      try {
        await syncAccount(a.id, true)
      } catch (err) {
        console.error(`[Social] Kéo bình luận ${a.platform} "${a.name}" lỗi:`, errorText(err))
      }
    }
  } catch (err) {
    console.error('[Social] Cron kéo bình luận lỗi:', errorText(err))
  } finally {
    polling = false
  }
}

/**
 * ⚠️ node-cron 4.x BỎ QUA hẳn một lượt nếu bộ hẹn giờ kích hoạt trễ (đo ở Nocovy:
 * mọi lượt trễ 3–6 giây ⇒ không lượt nào chạy). Nới ngưỡng: trễ vài giây thì chạy.
 */
const CRON_OPTS = { missedExecutionTolerance: 30_000 }

export function startScheduler(): void {
  cron.schedule('* * * * *', () => { void runDuePosts() }, CRON_OPTS)
  // Trường giây ở đầu: khoảng cách 2–5 phút không bị làm tròn lên cả phút
  cron.schedule('*/30 * * * * *', () => { void runPublishQueue() }, CRON_OPTS)
  cron.schedule('17 * * * *', () => { void refreshSocialTokens() }, CRON_OPTS)
  cron.schedule('*/15 * * * *', () => { void pollComments() }, CRON_OPTS)
  cron.schedule('5 */6 * * *', () => { void syncAllBrands() }, { ...CRON_OPTS, timezone: 'Asia/Ho_Chi_Minh' })
  // Bài viết website hẹn giờ: Hub giữ lịch, tới giờ mới đẩy lên site (services/web/publish.ts)
  cron.schedule('* * * * *', () => { void runDueWebPosts() }, CRON_OPTS)
  cron.schedule('*/10 * * * *', () => { void releaseStuckWebPosts() }, CRON_OPTS)
  // Thứ Hai 03:10 — quét + chấm lại mọi website (chỉ đọc, lần lượt từng site)
  cron.schedule('10 3 * * 1', () => { void scanAllSites() }, { ...CRON_OPTS, timezone: 'Asia/Ho_Chi_Minh' })
  void markInterruptedScans()
  console.log('[Cron] Hàng đợi đăng bài (30 giây), bài hẹn giờ mạng xã hội + website (mỗi phút), làm mới token (mỗi giờ), kéo bình luận (15 phút), đồng bộ sản phẩm (6 giờ), quét website SEO (thứ Hai 03:10).')
}
