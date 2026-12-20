-- ============================================================================
-- 001_core.sql — Lõi của trung tâm marketing
--
-- Một trung tâm quản lý NHIỀU thương hiệu (Nocovy, Phát Thu, …). Mỗi thương
-- hiệu có bộ tài khoản mạng xã hội, sản phẩm, bài viết và câu khuyến cáo riêng.
-- Cấu hình ỨNG DỤNG (Meta App ID, Zalo App ID…) thì dùng chung: một Meta App
-- quản lý được Page của mọi thương hiệu.
--
-- Migration được backend tự áp lúc khởi động (src/services/migrate.ts), theo
-- thứ tự tên file, mỗi file đúng một lần (bảng schema_migrations).
-- ============================================================================

CREATE OR REPLACE FUNCTION trg_set_updated_at() RETURNS trigger AS $$
BEGIN
  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- ── Người dùng ───────────────────────────────────────────────────────────────
-- Tài khoản quản trị đầu tiên tạo từ ADMIN_USERNAME / ADMIN_PASSWORD trong
-- backend/.env khi bảng còn trống (src/services/auth.ts → ensureFirstAdmin).
CREATE TABLE IF NOT EXISTS users (
  id            SERIAL       PRIMARY KEY,
  username      VARCHAR(60)  NOT NULL,
  fullname      VARCHAR(120) NOT NULL DEFAULT '',
  password_hash TEXT         NOT NULL,
  role          VARCHAR(20)  NOT NULL DEFAULT 'admin',
  status        VARCHAR(20)  NOT NULL DEFAULT 'active',
  created_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_users_role   CHECK (role IN ('admin', 'editor', 'staff')),
  CONSTRAINT chk_users_status CHECK (status IN ('active', 'locked'))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_users_username ON users (lower(username));
CREATE TRIGGER users_set_updated_at BEFORE UPDATE ON users FOR EACH ROW EXECUTE FUNCTION trg_set_updated_at();

-- ── Thương hiệu ──────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS brands (
  id                 SERIAL       PRIMARY KEY,
  name               VARCHAR(120) NOT NULL,
  slug               VARCHAR(80)  NOT NULL UNIQUE,
  -- Trang web công khai — link sản phẩm dựng từ đây, và link về chính trang này
  -- KHÔNG bị gắn nhãn "tiếp thị liên kết"
  website_url        TEXT,
  -- Kiểu nguồn đồng bộ sản phẩm/bài viết:
  --   none   — chỉ nhập tay
  --   nocovy — API kiểu Nocovy (GET {api_url}/api/products, /api/knowledge)
  sync_type          VARCHAR(20)  NOT NULL DEFAULT 'none',
  api_url            TEXT,
  last_synced_at     TIMESTAMPTZ,
  last_sync_error    TEXT,
  -- Câu khuyến cáo tự nối vào cuối MỌI bài đăng của thương hiệu.
  -- Thương hiệu bán thực phẩm bảo vệ sức khoẻ BẮT BUỘC bật (NĐ 15/2018).
  disclaimer_enabled BOOLEAN      NOT NULL DEFAULT FALSE,
  disclaimer_text    TEXT,
  -- Ngành hàng có luật quảng cáo riêng — quyết định bộ luật AI phải theo
  --   general | supplement (TPCN) | cosmetic | food
  industry           VARCHAR(20)  NOT NULL DEFAULT 'general',
  -- Mô tả thương hiệu + giọng văn cho AI viết bài
  voice_notes        TEXT,
  hotline            VARCHAR(30),
  color              VARCHAR(9)   NOT NULL DEFAULT '#2563eb',
  is_active          BOOLEAN      NOT NULL DEFAULT TRUE,
  created_at         TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_brands_sync     CHECK (sync_type IN ('none', 'nocovy')),
  CONSTRAINT chk_brands_industry CHECK (industry IN ('general', 'supplement', 'cosmetic', 'food'))
);
CREATE TRIGGER brands_set_updated_at BEFORE UPDATE ON brands FOR EACH ROW EXECUTE FUNCTION trg_set_updated_at();

-- ── Cấu hình hệ thống (key–value) ───────────────────────────────────────────
CREATE TABLE IF NOT EXISTS system_configs (
  key         VARCHAR(80)  PRIMARY KEY,
  value       TEXT,
  description TEXT,
  updated_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

-- ── Kho API key AI (nhiều key, xoay vòng khi một key hết hạn mức) ────────────
CREATE TABLE IF NOT EXISTS ai_api_keys (
  id          SERIAL       PRIMARY KEY,
  provider    VARCHAR(20)  NOT NULL DEFAULT 'gemini',
  label       VARCHAR(120) NOT NULL DEFAULT '',
  -- Lưu thô, KHÔNG BAO GIỜ trả nguyên vẹn ra API (che bằng maskKey)
  api_key     TEXT         NOT NULL,
  is_active   BOOLEAN      NOT NULL DEFAULT TRUE,
  last_ok_at  TIMESTAMPTZ,
  last_error  TEXT,
  created_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_ai_keys_provider CHECK (provider IN ('gemini'))
);

-- ── Ảnh tải lên ──────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS media (
  id            SERIAL       PRIMARY KEY,
  brand_id      INTEGER      REFERENCES brands(id) ON DELETE SET NULL,
  filename      VARCHAR(120) NOT NULL,
  original_name VARCHAR(255),
  url           TEXT         NOT NULL,
  size_bytes    INTEGER,
  width         INTEGER,
  height        INTEGER,
  uploaded_at   TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_media_brand ON media (brand_id, uploaded_at DESC);

-- ── Sản phẩm ─────────────────────────────────────────────────────────────────
-- Hai nguồn trong CÙNG bảng:
--   source='website' — đồng bộ từ website của thương hiệu (ghi đè mỗi lần đồng bộ)
--   source='manual'  — nhập tay trong trung tâm (cho shop không có website)
CREATE TABLE IF NOT EXISTS products (
  id                SERIAL        PRIMARY KEY,
  brand_id          INTEGER       NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  source            VARCHAR(10)   NOT NULL DEFAULT 'manual',
  -- id phía website; NULL với sản phẩm nhập tay
  external_id       VARCHAR(100),
  name              VARCHAR(255)  NOT NULL,
  slug              VARCHAR(255),
  -- Link trang sản phẩm công khai — làm link mặc định khi đăng bài
  url               TEXT,
  short_description TEXT,
  description       TEXT,
  images            TEXT[]        NOT NULL DEFAULT '{}',
  base_price        NUMERIC(14,2),
  discount_price    NUMERIC(14,2),
  -- [{ "label": "Hộp 60 viên", "price": 650000, "discount_price": null }]
  variants          JSONB         NOT NULL DEFAULT '[]'::jsonb,
  active            BOOLEAN       NOT NULL DEFAULT TRUE,
  synced_at         TIMESTAMPTZ,
  created_at        TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_products_source CHECK (source IN ('manual', 'website')),
  -- Giá KM ≤ 0 là "không giảm" — bài học của Nocovy (migration 047): lưu 0
  -- rồi viết `discount_price ?? price` là khách bị báo giá 0đ
  CONSTRAINT chk_products_discount CHECK (discount_price IS NULL OR discount_price > 0)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_products_external ON products (brand_id, external_id) WHERE external_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_products_brand ON products (brand_id, active, name);
CREATE TRIGGER products_set_updated_at BEFORE UPDATE ON products FOR EACH ROW EXECUTE FUNCTION trg_set_updated_at();

-- ── Bài viết (nguồn cho AI viết bài mạng xã hội) ─────────────────────────────
CREATE TABLE IF NOT EXISTS articles (
  id              SERIAL       PRIMARY KEY,
  brand_id        INTEGER      NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  source          VARCHAR(10)  NOT NULL DEFAULT 'manual',
  external_id     VARCHAR(100),
  title           VARCHAR(500) NOT NULL,
  slug            VARCHAR(255),
  url             TEXT,
  summary         TEXT,
  content         TEXT,
  cover_image_url TEXT,
  published_at    TIMESTAMPTZ,
  synced_at       TIMESTAMPTZ,
  created_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_articles_source CHECK (source IN ('manual', 'website'))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_articles_external ON articles (brand_id, external_id) WHERE external_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_articles_brand ON articles (brand_id, published_at DESC NULLS LAST);
CREATE TRIGGER articles_set_updated_at BEFORE UPDATE ON articles FOR EACH ROW EXECUTE FUNCTION trg_set_updated_at();
