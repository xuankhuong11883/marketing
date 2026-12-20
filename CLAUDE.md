# CLAUDE.md

Marketing Hub: đăng bài đa nền tảng cho nhiều thương hiệu.

- Phần mạng xã hội chép từ module `/admin/mang-xa-hoi` của Nocovy (`d:\duan\nocovy\backend\src\services\social\`), rồi thêm chiều **thương hiệu**.
- Nocovy vẫn giữ module của nó. **Không sửa gì bên Nocovy** khi làm việc ở đây.
- Mục tiêu (chủ dự án chốt 2026-12-20): quản lý tập trung nhiều thương hiệu (Nocovy, Phát Thu…) rồi tự đăng lên mọi nền tảng; sản phẩm lấy từ **cả hai nguồn**: đồng bộ từ website và nhập tay.

## Chạy

- `xuankhuong` ở thư mục gốc. Cổng: Postgres **5435**, backend **5100**, frontend **3100**. Khác Nocovy (5432 / 5000 / 3000) để hai dự án chạy song song.
- Kiểm kiểu: `cd backend; npx tsc --noEmit` và `cd frontend; npx tsc --noEmit`.
- Build frontend: `cd frontend; npx next build`.
- Chưa có test runner.
- Dừng tiến trình node theo **PID / tác vụ đã khởi động**, KHÔNG lọc theo mẫu `ts-node src/index.ts`: mẫu đó trùng cả backend Nocovy đang chạy song song.

## Quy ước

- **Migration tự áp lúc khởi động** (`services/migrate.ts`):
  - theo dõi ở `schema_migrations`, khoá advisory, mỗi file một giao dịch;
  - file đã áp thì **không sửa nữa**, đổi schema thì thêm file mới `00N_*.sql`.
- **Thương hiệu**:
  - `brand_id` nằm trên `social_accounts`, `social_posts`, `social_oauth_states`, `products`, `articles`, `media`;
  - App ID / secret của nền tảng là **toàn cục** (`system_configs`): một Meta App phục vụ mọi thương hiệu.
- **Gắn thương hiệu cho tài khoản**:
  - các file nền tảng chép từ Nocovy gọi `upsertAccount()` mà không mang `brandId`;
  - thương hiệu đi qua `AsyncLocalStorage` (`services/brandContext.ts` → `withBrand()` trong `finishOAuth`);
  - gọi `upsertAccount` ngoài `withBrand` sẽ ném lỗi, cố ý như vậy.
- **Bài đăng chỉ được nhắm tới tài khoản CÙNG thương hiệu** (`findTargetProblems` lọc `brand_id`). Bài của thương hiệu A không được lọt lên Page của B.
- **Khuyến cáo theo thương hiệu** (`effectiveDisclaimer`):
  - TPCN bật mà để trống thì dùng câu luật định;
  - ngành hàng (`industry`) chọn bộ luật quảng cáo cho AI (`adRulesFor` trong `writer.ts`).
- **Nhãn tiếp thị liên kết** (`disclosure.ts`, JSON trong `SOCIAL_AFFILIATE_DISCLOSURE`): không gắn khi link trỏ về website của chính thương hiệu.
- **Sản phẩm**:
  - nguồn `website` do `catalogSync.ts` ghi đè mỗi 6 giờ, nên route chỉ cho bật/tắt;
  - nguồn `manual` sửa tự do;
  - giá luôn qua `effectivePrice()`, không viết `discount_price ?? price`.
- **Không port `credentials.ts` của Nocovy** (đăng nhập nick FB cá nhân bằng mật khẩu / cookie / proxy / giả user-agent để né checkpoint): đó là né phát hiện và vi phạm điều khoản Meta. Facebook cá nhân / Nhóm = đăng tay.
- **Frontend**:
  - mọi trang là client component;
  - trình duyệt gọi `/api/*` của chính frontend, `next.config.ts` chuyển tiếp sang backend, nên cookie `mkt_token` là cookie cùng host;
  - đừng gọi thẳng `http://localhost:5100` từ trình duyệt.
- **Next 16**: `middleware.ts` đổi tên thành `proxy.ts`; app này không dùng, vì Shell tự kiểm phiên qua `/api/auth/me`. Đọc `frontend/node_modules/next/dist/docs/` trước khi dùng API Next mới.
- `xWeightedLength` / `firstCommentText` có hai bản (`backend/src/services/social/config.ts` và `frontend/src/lib/social.ts`). Sửa thì sửa cả hai.

## Chưa làm

- Chưa port từ Nocovy: tự trả lời bình luận (`automation.ts`), link affiliate hằng ngày, lịch nội dung, đội agent viết bài.
- Quản lý người dùng trong giao diện: hiện chỉ có admin đầu tiên tạo từ `.env` và đổi mật khẩu.
- Chốt đơn từ bình luận, Shopee / TikTok Shop, nối ERPNext.
