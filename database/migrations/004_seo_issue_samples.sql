-- 004 — Một "việc cần sửa" gom nhiều trang ("23 trang thiếu mô tả"): số trang
-- bị ảnh hưởng + tối đa 20 trang mẫu, thay vì 23 dòng lặp cùng một câu.
ALTER TABLE seo_issues ADD COLUMN IF NOT EXISTS affected INTEGER NOT NULL DEFAULT 1;
ALTER TABLE seo_issues ADD COLUMN IF NOT EXISTS samples  JSONB   NOT NULL DEFAULT '[]';  -- [{ "id": 12, "url": "…" }]
