-- Bài viết WEBSITE — tách hẳn khỏi bài đăng mạng xã hội (social_posts).
-- Soạn ở Marketing Hub (HTML từ trình soạn trực quan) rồi đẩy lên website của
-- thương hiệu qua API quản trị của chính website đó (Nocovy, Phật Thủ).

CREATE TABLE IF NOT EXISTS web_sites (
  id            SERIAL PRIMARY KEY,
  brand_id      INTEGER REFERENCES brands(id) ON DELETE SET NULL,
  name          VARCHAR(120) NOT NULL,
  kind          VARCHAR(20)  NOT NULL,              -- loại API: nocovy | phatthu
  api_url       VARCHAR(300) NOT NULL,              -- gốc API, vd. https://api.nocovy.com
  site_url      VARCHAR(300) NOT NULL,              -- gốc website công khai (dựng link bài)
  username      VARCHAR(120) NOT NULL,
  password      TEXT         NOT NULL,              -- không bao giờ trả ra API
  lang          VARCHAR(10)  NOT NULL DEFAULT 'vi', -- Phật Thủ song ngữ: bài đăng vào ngôn ngữ nào
  is_active     BOOLEAN      NOT NULL DEFAULT TRUE,
  last_ok_at    TIMESTAMPTZ,
  last_error    TEXT,
  created_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_web_sites_kind CHECK (kind IN ('nocovy', 'phatthu'))
);
CREATE TRIGGER web_sites_set_updated_at BEFORE UPDATE ON web_sites FOR EACH ROW EXECUTE FUNCTION trg_set_updated_at();

CREATE TABLE IF NOT EXISTS web_posts (
  id                SERIAL PRIMARY KEY,
  brand_id          INTEGER REFERENCES brands(id) ON DELETE SET NULL,
  site_id           INTEGER REFERENCES web_sites(id) ON DELETE SET NULL,
  title             VARCHAR(300) NOT NULL DEFAULT '',
  slug              VARCHAR(200) NOT NULL DEFAULT '',
  content           TEXT         NOT NULL DEFAULT '',       -- HTML
  excerpt           VARCHAR(400) NOT NULL DEFAULT '',
  meta_title        VARCHAR(200) NOT NULL DEFAULT '',
  meta_description  VARCHAR(320) NOT NULL DEFAULT '',
  focus_keyword     VARCHAR(120) NOT NULL DEFAULT '',
  cover_image       VARCHAR(500),
  category_ids      INTEGER[]    NOT NULL DEFAULT '{}',     -- id chuyên mục PHÍA WEBSITE
  tags              TEXT[]       NOT NULL DEFAULT '{}',
  -- draft: mới ở Hub · scheduled: Hub giữ lịch, tới giờ cron đẩy lên ·
  -- remote_draft: đã đẩy bản nháp lên site · published · failed (lần đẩy cuối lỗi)
  status            VARCHAR(20)  NOT NULL DEFAULT 'draft',
  scheduled_at      TIMESTAMPTZ,
  remote_id         INTEGER,
  remote_url        VARCHAR(500),
  remote_media      JSONB        NOT NULL DEFAULT '{}',     -- ảnh Hub → URL trên site, khỏi tải lại mỗi lần cập nhật
  published_at      TIMESTAMPTZ,
  pushed_at         TIMESTAMPTZ,
  last_error        TEXT,
  created_by        INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at        TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_web_posts_status CHECK (status IN ('draft', 'scheduled', 'publishing', 'remote_draft', 'published', 'failed')),
  CONSTRAINT chk_web_posts_scheduled CHECK (status <> 'scheduled' OR scheduled_at IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_web_posts_brand ON web_posts (brand_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_web_posts_due ON web_posts (scheduled_at) WHERE status = 'scheduled';
CREATE TRIGGER web_posts_set_updated_at BEFORE UPDATE ON web_posts FOR EACH ROW EXECUTE FUNCTION trg_set_updated_at();
