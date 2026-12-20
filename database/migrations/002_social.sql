-- ============================================================================
-- 002_social.sql — Tài khoản mạng xã hội, bài đăng, hàng đợi, hộp thư
--
-- Gộp từ các migration 045 + 046 + 048 của Nocovy, thêm `brand_id`:
--   · social_accounts.brand_id — tài khoản thuộc thương hiệu nào
--   · social_posts.brand_id    — bài của thương hiệu nào (chỉ được đăng lên
--                                tài khoản của chính thương hiệu đó)
--
-- Năng lực từng nền tảng (giới hạn API của CHÍNH HỌ) khai ở PLATFORM_CAPS
-- (backend/src/services/social/config.ts).
-- ============================================================================

CREATE TABLE IF NOT EXISTS social_accounts (
  id                 SERIAL       PRIMARY KEY,
  brand_id           INTEGER      NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  platform           VARCHAR(20)  NOT NULL,
  -- Page ID / IG user ID / OA ID / TikTok open_id …
  external_id        VARCHAR(100) NOT NULL,
  name               VARCHAR(255) NOT NULL DEFAULT '',
  username           VARCHAR(255),
  avatar_url         TEXT,
  -- ⚠️ Lưu THÔ (gửi nguyên văn mỗi lần gọi API), KHÔNG BAO GIỜ trả ra API.
  -- Rỗng = tài khoản ĐĂNG TAY (Facebook cá nhân / Group).
  access_token       TEXT         NOT NULL,
  refresh_token      TEXT,
  token_expires_at   TIMESTAMPTZ,
  refresh_expires_at TIMESTAMPTZ,
  meta               JSONB        NOT NULL DEFAULT '{}'::jsonb,
  is_active          BOOLEAN      NOT NULL DEFAULT TRUE,
  webhook_ok         BOOLEAN      NOT NULL DEFAULT FALSE,
  last_error         TEXT,
  last_error_at      TIMESTAMPTZ,
  connected_by       INTEGER      REFERENCES users(id) ON DELETE SET NULL,
  created_at         TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_social_accounts_platform
    CHECK (platform IN ('facebook', 'instagram', 'zalo', 'tiktok',
                        'youtube', 'threads', 'linkedin', 'x', 'facebook_personal')),
  -- Một Page chỉ thuộc MỘT thương hiệu: kết nối lại từ thương hiệu khác là chuyển sang
  CONSTRAINT uq_social_accounts UNIQUE (platform, external_id)
);
CREATE INDEX IF NOT EXISTS idx_social_accounts_brand ON social_accounts (brand_id, platform);
CREATE TRIGGER social_accounts_set_updated_at BEFORE UPDATE ON social_accounts FOR EACH ROW EXECUTE FUNCTION trg_set_updated_at();

-- Vé OAuth: lưu DB (nhiều tiến trình), mang theo thương hiệu đang kết nối
CREATE TABLE IF NOT EXISTS social_oauth_states (
  state         VARCHAR(64)  PRIMARY KEY,
  platform      VARCHAR(20)  NOT NULL,
  brand_id      INTEGER      NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  user_id       INTEGER      REFERENCES users(id) ON DELETE CASCADE,
  code_verifier VARCHAR(128),
  created_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

-- ── Bài đăng ─────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS social_posts (
  id            SERIAL       PRIMARY KEY,
  brand_id      INTEGER      NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  title         VARCHAR(255) NOT NULL DEFAULT '',
  content       TEXT         NOT NULL DEFAULT '',
  media_urls    TEXT[]       NOT NULL DEFAULT '{}',
  video_url     TEXT,
  link_url      TEXT,
  status        VARCHAR(20)  NOT NULL DEFAULT 'draft',
  scheduled_at  TIMESTAMPTZ,
  published_at  TIMESTAMPTZ,
  -- Nguồn AI dùng để soạn: products.id / articles.id của trung tâm
  source_type   VARCHAR(20),
  source_id     INTEGER,
  ai_generated  BOOLEAN      NOT NULL DEFAULT FALSE,
  created_by    INTEGER      REFERENCES users(id) ON DELETE SET NULL,
  created_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_social_posts_status
    CHECK (status IN ('draft', 'scheduled', 'publishing', 'published', 'partial', 'failed')),
  CONSTRAINT chk_social_posts_scheduled
    CHECK (status <> 'scheduled' OR scheduled_at IS NOT NULL),
  CONSTRAINT chk_social_posts_source
    CHECK (source_type IS NULL OR source_type IN ('product', 'article'))
);
CREATE INDEX IF NOT EXISTS idx_social_posts_due ON social_posts (scheduled_at) WHERE status = 'scheduled';
CREATE INDEX IF NOT EXISTS idx_social_posts_brand ON social_posts (brand_id, created_at DESC);
CREATE TRIGGER social_posts_set_updated_at BEFORE UPDATE ON social_posts FOR EACH ROW EXECUTE FUNCTION trg_set_updated_at();

-- Một bài × một tài khoản: thành/bại riêng từng nơi
CREATE TABLE IF NOT EXISTS social_post_targets (
  id                 SERIAL       PRIMARY KEY,
  post_id            INTEGER      NOT NULL REFERENCES social_posts(id) ON DELETE CASCADE,
  account_id         INTEGER      NOT NULL REFERENCES social_accounts(id) ON DELETE CASCADE,
  caption            TEXT,
  -- Link riêng của tài khoản (tiếp thị liên kết). NULL = dùng social_posts.link_url
  link_url           TEXT,
  status             VARCHAR(20)  NOT NULL DEFAULT 'pending',
  external_post_id   VARCHAR(255),
  permalink          TEXT,
  error              TEXT,
  attempts           INTEGER      NOT NULL DEFAULT 0,
  published_at       TIMESTAMPTZ,
  -- Hàng đợi: giờ dự kiến đăng (NULL = không trong hàng đợi), lúc bắt đầu, lúc xong
  run_at             TIMESTAMPTZ,
  attempted_at       TIMESTAMPTZ,
  finished_at        TIMESTAMPTZ,
  metrics            JSONB,
  metrics_updated_at TIMESTAMPTZ,
  CONSTRAINT chk_social_post_targets_status
    CHECK (status IN ('pending', 'publishing', 'published', 'failed', 'manual')),
  CONSTRAINT uq_social_post_targets UNIQUE (post_id, account_id)
);
CREATE INDEX IF NOT EXISTS idx_social_post_targets_post ON social_post_targets (post_id);
CREATE INDEX IF NOT EXISTS idx_social_post_targets_queue
  ON social_post_targets (run_at) WHERE status = 'pending' AND run_at IS NOT NULL;

-- ── Hộp thư chung ────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS social_conversations (
  id                   SERIAL       PRIMARY KEY,
  account_id           INTEGER      NOT NULL REFERENCES social_accounts(id) ON DELETE CASCADE,
  kind                 VARCHAR(10)  NOT NULL,
  external_id          VARCHAR(255) NOT NULL,
  external_post_id     VARCHAR(255),
  post_permalink       TEXT,
  post_excerpt         TEXT,
  participant_id       VARCHAR(255),
  participant_name     VARCHAR(255),
  participant_avatar   TEXT,
  last_message_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  -- Tin gần nhất của KHÁCH — luật 24h của Messenger/IG tính từ đây
  last_inbound_at      TIMESTAMPTZ,
  last_outbound_at     TIMESTAMPTZ,
  last_message_preview TEXT,
  unread_count         INTEGER      NOT NULL DEFAULT 0,
  status               VARCHAR(10)  NOT NULL DEFAULT 'open',
  category             VARCHAR(20),
  highlight            BOOLEAN      NOT NULL DEFAULT FALSE,
  highlight_reason     TEXT,
  assigned_to          INTEGER      REFERENCES users(id) ON DELETE SET NULL,
  created_at           TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at           TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_social_conv_kind   CHECK (kind IN ('message', 'comment')),
  CONSTRAINT chk_social_conv_status CHECK (status IN ('open', 'done')),
  CONSTRAINT uq_social_conversations UNIQUE (account_id, kind, external_id)
);
CREATE INDEX IF NOT EXISTS idx_social_conv_inbox ON social_conversations (status, last_message_at DESC);
CREATE TRIGGER social_conversations_set_updated_at BEFORE UPDATE ON social_conversations FOR EACH ROW EXECUTE FUNCTION trg_set_updated_at();

CREATE TABLE IF NOT EXISTS social_messages (
  id              SERIAL       PRIMARY KEY,
  conversation_id INTEGER      NOT NULL REFERENCES social_conversations(id) ON DELETE CASCADE,
  external_id     VARCHAR(255),
  direction       VARCHAR(3)   NOT NULL,
  sender_id       VARCHAR(255),
  sender_name     VARCHAR(255),
  text            TEXT         NOT NULL DEFAULT '',
  attachments     JSONB        NOT NULL DEFAULT '[]'::jsonb,
  is_hidden       BOOLEAN      NOT NULL DEFAULT FALSE,
  is_deleted      BOOLEAN      NOT NULL DEFAULT FALSE,
  category        VARCHAR(20),
  sent_by         INTEGER      REFERENCES users(id) ON DELETE SET NULL,
  sent_at         TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  created_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_social_msg_direction CHECK (direction IN ('in', 'out'))
);
-- Chống ghi trùng: webhook gửi lại + nút "Đồng bộ" cùng kéo một tin về
CREATE UNIQUE INDEX IF NOT EXISTS idx_social_messages_external
  ON social_messages (conversation_id, external_id) WHERE external_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_social_messages_conv ON social_messages (conversation_id, sent_at);

-- ── Cấu hình ứng dụng (dùng chung mọi thương hiệu) ───────────────────────────
INSERT INTO system_configs (key, value, description) VALUES
  ('META_APP_ID',               '', 'Meta App ID (developers.facebook.com) — Facebook Page + Instagram'),
  ('META_APP_SECRET',           '', 'Meta App Secret (bí mật)'),
  ('META_WEBHOOK_VERIFY_TOKEN', '', 'Chuỗi tự đặt, dán y hệt vào ô "Verify token" khi cấu hình Webhook trên Meta'),
  ('ZALO_APP_ID',               '', 'App ID trên developers.zalo.me (app đã liên kết OA)'),
  ('ZALO_APP_SECRET',           '', 'Khoá bí mật của app Zalo (bí mật)'),
  ('ZALO_OA_SECRET_KEY',        '', '"OA Secret Key" ở mục Webhook của app Zalo (bí mật)'),
  ('TIKTOK_CLIENT_KEY',         '', 'Client key của app TikTok (developers.tiktok.com)'),
  ('TIKTOK_CLIENT_SECRET',      '', 'Client secret của app TikTok (bí mật)'),
  ('YOUTUBE_CLIENT_ID',         '', 'OAuth Client ID (Google Cloud Console, loại Web application)'),
  ('YOUTUBE_CLIENT_SECRET',     '', 'OAuth Client secret YouTube (bí mật)'),
  ('YOUTUBE_PRIVACY_STATUS',    'public', 'Chế độ video đăng lên YouTube: public / unlisted / private'),
  ('THREADS_APP_ID',            '', 'Threads App ID (Meta App → Use case Threads API, KHÁC Meta App ID)'),
  ('THREADS_APP_SECRET',        '', 'Threads App Secret (bí mật)'),
  ('LINKEDIN_CLIENT_ID',        '', 'Client ID app LinkedIn'),
  ('LINKEDIN_CLIENT_SECRET',    '', 'Client secret app LinkedIn (bí mật)'),
  ('LINKEDIN_SCOPES',           '', 'Scope OAuth LinkedIn, trống = "openid profile w_member_social"'),
  ('X_CLIENT_ID',               '', 'OAuth 2.0 Client ID app X (developer.x.com)'),
  ('X_CLIENT_SECRET',           '', 'OAuth 2.0 Client secret app X (bí mật)'),
  ('SOCIAL_POST_GAP_MIN',       '2', 'Khoảng cách TỐI THIỂU (phút) giữa hai lần đăng bất kỳ, toàn hệ thống'),
  ('SOCIAL_POST_GAP_MAX',       '5', 'Khoảng cách TỐI ĐA (phút)'),
  ('SOCIAL_MAX_POSTS_PER_ACCOUNT_DAY', '3', 'Số bài tối đa mỗi ngày trên 1 tài khoản; vượt thì dời sang hôm sau'),
  ('SOCIAL_ACCOUNT_MIN_GAP_MINS', '180', 'Khoảng nghỉ tối thiểu (phút) giữa 2 bài của CÙNG 1 tài khoản'),
  ('SOCIAL_ACTIVE_HOURS_START', '07:00', 'Giờ bắt đầu khung đăng bài tự động (HH:MM, giờ VN)'),
  ('SOCIAL_ACTIVE_HOURS_END',   '22:30', 'Giờ kết thúc khung đăng bài tự động (HH:MM, giờ VN)'),
  ('SOCIAL_KILL_SWITCH',        '0', '1 = DỪNG mọi việc đăng tự động (bài hẹn giờ giữ nguyên chỗ, tắt là chạy tiếp)'),
  ('SOCIAL_AFFILIATE_DISCLOSURE', '', 'Nhãn minh bạch cho bài có link tiếp thị liên kết (JSON {enabled,text})'),
  ('TELEGRAM_BOT_TOKEN',        '', 'Token bot Telegram nhận thông báo (đến giờ đăng tay, đăng lỗi)'),
  ('TELEGRAM_CHAT_ID',          '', 'Chat ID nhận thông báo Telegram')
ON CONFLICT (key) DO NOTHING;
