-- ============================================================================
-- 003_seo.sql — Giám sát + chấm điểm website theo 5 trụ: SEO · AEO · GEO · AIO · SXO
--
-- Đây là phần "nhìn thấy" (chỉ ĐỌC) của SEO Console: quét công khai theo
-- sitemap, chấm từng trang bằng luật cố định, audit kỹ thuật cả site. Không ghi
-- gì lên website — không cần cài plugin, nên theo dõi được cả site nhỏ.
-- Code: backend/src/services/seo/.
-- ============================================================================

CREATE TABLE IF NOT EXISTS seo_sites (
  id               SERIAL       PRIMARY KEY,
  brand_id         INTEGER      REFERENCES brands(id) ON DELETE SET NULL,
  name             VARCHAR(120) NOT NULL,
  base_url         TEXT         NOT NULL,             -- origin: https://nocovy.com
  -- main = site chính (sau này soạn + đăng bài); monitor = chỉ giám sát
  tier             VARCHAR(10)  NOT NULL DEFAULT 'monitor',
  sitemap_url      TEXT,                              -- trống = tự tìm qua robots.txt / /sitemap.xml
  max_pages        INTEGER      NOT NULL DEFAULT 200,
  -- Tên thương hiệu / sản phẩm viết ĐÚNG (bảng thực thể). Trang viết lệch hoa-thường / dấu cách bị nhắc.
  brand_terms      TEXT[]       NOT NULL DEFAULT '{}',
  -- Bot AI site CỐ Ý chặn — audit không báo lỗi cho các bot này
  ai_bots_blocked_ok TEXT[]     NOT NULL DEFAULT '{}',
  is_active        BOOLEAN      NOT NULL DEFAULT TRUE,
  vitals           JSONB,                             -- Core Web Vitals (CrUX) lần đo gần nhất
  last_scan_at     TIMESTAMPTZ,
  created_at       TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_seo_sites_tier CHECK (tier IN ('main', 'monitor')),
  CONSTRAINT chk_seo_sites_pages CHECK (max_pages BETWEEN 1 AND 2000)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_seo_sites_base ON seo_sites (lower(base_url));
CREATE TRIGGER seo_sites_set_updated_at BEFORE UPDATE ON seo_sites FOR EACH ROW EXECUTE FUNCTION trg_set_updated_at();

-- Một lượt quét. Chỉ MỘT lượt 'running' mỗi site (unique index một phần) —
-- bấm "Quét ngay" hai lần hay cron trùng lúc bấm tay không chạy chồng.
CREATE TABLE IF NOT EXISTS seo_scan_runs (
  id             SERIAL       PRIMARY KEY,
  site_id        INTEGER      NOT NULL REFERENCES seo_sites(id) ON DELETE CASCADE,
  status         VARCHAR(10)  NOT NULL DEFAULT 'running',
  triggered_by   INTEGER      REFERENCES users(id) ON DELETE SET NULL,   -- NULL = cron
  pages_found    INTEGER      NOT NULL DEFAULT 0,
  pages_fetched  INTEGER      NOT NULL DEFAULT 0,
  pages_changed  INTEGER      NOT NULL DEFAULT 0,
  pages_skipped  INTEGER      NOT NULL DEFAULT 0,   -- robots.txt cấm / vượt max_pages
  error          TEXT,
  started_at     TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  finished_at    TIMESTAMPTZ,
  CONSTRAINT chk_seo_runs_status CHECK (status IN ('running', 'done', 'failed'))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_seo_runs_one_running ON seo_scan_runs (site_id) WHERE status = 'running';
CREATE INDEX IF NOT EXISTS idx_seo_runs_site ON seo_scan_runs (site_id, started_at DESC);

CREATE TABLE IF NOT EXISTS seo_pages (
  id               SERIAL       PRIMARY KEY,
  site_id          INTEGER      NOT NULL REFERENCES seo_sites(id) ON DELETE CASCADE,
  url              TEXT         NOT NULL,
  status_code      INTEGER,
  final_url        TEXT,                              -- khác url = bị chuyển hướng
  kind             VARCHAR(10),                       -- article | product | home | other
  title            TEXT,
  meta_description TEXT,
  word_count       INTEGER,
  content_hash     CHAR(64),                          -- sha256 văn bản chuẩn hoá
  content_changed_at TIMESTAMPTZ,
  internal_links   TEXT[]       NOT NULL DEFAULT '{}', -- link nội bộ (đã chuẩn hoá) — tìm trang mồ côi
  noindex          BOOLEAN      NOT NULL DEFAULT FALSE,
  canonical        TEXT,
  score_seo        SMALLINT,
  score_aeo        SMALLINT,
  score_geo        SMALLINT,
  score_aio        SMALLINT,
  score_sxo        SMALLINT,
  blocked          BOOLEAN      NOT NULL DEFAULT FALSE, -- dính tiêu chí chặn
  findings         JSONB        NOT NULL DEFAULT '[]',  -- kết quả từng tiêu chí
  rules_version    VARCHAR(20),
  sitemap_lastmod  TIMESTAMPTZ,
  fetch_error      TEXT,
  last_seen_run    INTEGER,                           -- trang không còn trong sitemap ⇒ lượt quét sau xoá
  fetched_at       TIMESTAMPTZ,
  created_at       TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_seo_pages_url ON seo_pages (site_id, url);
CREATE INDEX IF NOT EXISTS idx_seo_pages_score ON seo_pages (site_id, score_seo);
CREATE TRIGGER seo_pages_set_updated_at BEFORE UPDATE ON seo_pages FOR EACH ROW EXECUTE FUNCTION trg_set_updated_at();

-- "Việc cần sửa" của lượt quét GẦN NHẤT (mỗi lượt quét xong thì thay cả bộ của site)
CREATE TABLE IF NOT EXISTS seo_issues (
  id          SERIAL       PRIMARY KEY,
  site_id     INTEGER      NOT NULL REFERENCES seo_sites(id) ON DELETE CASCADE,
  run_id      INTEGER      REFERENCES seo_scan_runs(id) ON DELETE SET NULL,
  page_id     INTEGER      REFERENCES seo_pages(id) ON DELETE CASCADE,
  code        VARCHAR(60)  NOT NULL,
  severity    VARCHAR(10)  NOT NULL,
  pillar      VARCHAR(4)   NOT NULL,
  message     TEXT         NOT NULL,
  hint        TEXT,
  url         TEXT,
  created_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_seo_issue_sev CHECK (severity IN ('critical', 'warning', 'info')),
  CONSTRAINT chk_seo_issue_pillar CHECK (pillar IN ('seo', 'aeo', 'geo', 'aio', 'sxo'))
);
CREATE INDEX IF NOT EXISTS idx_seo_issues_site ON seo_issues (site_id, severity);
