# CLAUDE.md

Marketing Hub: đăng bài đa nền tảng cho nhiều thương hiệu.

- Phần mạng xã hội chép từ module `/admin/mang-xa-hoi` của Nocovy (`d:\duan\nocovy\backend\src\services\social\`), rồi thêm chiều **thương hiệu**.
- Nocovy vẫn giữ module của nó. **Không sửa gì bên Nocovy** khi làm việc ở đây.
- Mục tiêu (chủ dự án chốt 2026-12-20): quản lý tập trung nhiều thương hiệu (Nocovy, Phát Thu…) rồi tự đăng lên mọi nền tảng; sản phẩm lấy từ **cả hai nguồn**: đồng bộ từ website và nhập tay.

## Chạy

- `xuankhuong` ở thư mục gốc. Cổng: Postgres **5435**, backend **5100**, frontend **3100**. Khác Nocovy (5432 / 5000 / 3000) để hai dự án chạy song song.
- Phiên bản (nâng 2026-12-20): **Node 26.15.1 LTS**, **Next 16.5.3 / React 19.3.1**, **PostgreSQL 19**.
  - Node 26 là bản zip cài song song ở `%LOCALAPPDATA%\Programs\node-v26.15.1-win-x64`; `xuankhuong.local.ps1` đặt nó lên đầu PATH cho lần chạy. Node mặc định của máy vẫn là 24 (Nocovy / Phát Thu dùng). Gõ `npx tsc` / `next build` tay thì phải đặt PATH như vậy trước.
  - Postgres 19 dùng volume `marketing_pg19data`. Volume `marketing_pgdata` cũ (dữ liệu Postgres 18) còn nguyên làm bản dự phòng, kèm bản dump ở `backups/` (không vào git). Lên bản major sau: dump → volume mới → restore, không trỏ image mới vào volume cũ (Postgres không đọc được thư mục dữ liệu của bản major khác).
  - `typescript` giữ 6.x như Nocovy: TS 7 (bản Go) làm hỏng `ts-node`.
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
- **Trình soạn bài (`components/PostEditor.tsx`, `/bai-dang`) theo bố cục WordPress**: tiêu đề lớn, ô soạn có thanh công cụ + thanh trạng thái (số từ, ký tự kể cả khuyến cáo), hộp "Đăng bài" / "Tài khoản đăng" / "AI soạn bài" ở cột phải (class `.wp-*` trong `globals.css`). Danh sách có dòng "Tất cả (n) | Nháp (n)…" nhờ `counts` + ô tìm `q` của `GET /api/admin/social/posts`.
  - **Mạng xã hội chỉ nhận chữ thuần** ⇒ đậm / nghiêng là ký tự Unicode toán học (`lib/textFormat.ts`), không phải HTML/Markdown. Đừng đổi ô soạn sang trình soạn HTML: chữ đăng đi sẽ mang thẻ.
  - Thanh công cụ thay chữ bằng `execCommand('insertText')` để Ctrl+Z còn hoàn tác; ghi thẳng state là mất lịch sử hoàn tác.
- `xWeightedLength` / `firstCommentText` có hai bản (`backend/src/services/social/config.ts` và `frontend/src/lib/social.ts`). Sửa thì sửa cả hai.

## Websites SEO — `/seo` (5 trụ: SEO · AEO · GEO · AIO · SXO)

Phần "nhìn thấy" (chỉ ĐỌC) của SEO Console: quét công khai theo sitemap, chấm từng trang, audit kỹ thuật cả site. Không cài gì lên website. Code ở `backend/src/services/seo/`, migration `003_seo.sql` + `004`.
- ⚠️ **Viết bằng Node/TypeScript, KHÔNG theo bộ công nghệ Python/FastAPI của tài liệu "Remak SEO Console v2.0"** — chủ dự án đã chốt 2026-12-21. Lý do: dùng chung đăng nhập, người dùng, thương hiệu, Cài đặt với Marketing Hub; một ngôn ngữ, một bộ migration. Đừng thêm service Python vào dự án này. Chỉ khi SEO Console tách thành sản phẩm riêng thì mới làm repo Python riêng, chép logic từ đây sang.
- **25 hạng mục (5 trụ × 5, đúng ảnh "cụm SEO hiện đại") khai MỘT chỗ ở `services/seo/categories.ts`**: `CATEGORIES`, `RULE_CATEGORY` (tiêu chí → hạng mục), `ISSUE_CATEGORY` (mã lỗi audit → hạng mục). Thêm tiêu chí / mã lỗi mới thì PHẢI gán hạng mục cùng trụ — `npm run test:seo` báo hỏng nếu thiếu. Hạng mục chưa đo được (Off-Page, AI Recommendations, AI Search Visibility, AI Search Analytics, Engagement) vẫn liệt kê với `unmeasured: true` + `note`, để màn hình nói rõ phần nào chưa đo. "AI Overview Optimization" của AEO cố ý để trống: đo ở AIO → "AI Overview", không chấm hai lần. Điểm hạng mục (`GET /sites/:id/categories`) tính bằng đúng công thức điểm trụ trên điểm trung bình từng tiêu chí qua các trang 200; tab "Theo hạng mục" ở `/seo/[id]`.
- **Mọi request ra ngoài của phần SEO đi qua `safeFetch()`** (chặn SSRF): kiểm IP trong `lookup` của socket (không kiểm trước rồi để thư viện tự phân giải lại), chỉ cổng 80/443, kiểm lại mỗi lần chuyển hướng. Sitemap và link trong trang là dữ liệu không tin được.
- **Bộ chấm (`scorer.ts`) là luật cố định, không gọi AI.** Mỗi tiêu chí 0/1/2 hoặc `null` (không áp dụng cho loại trang) và chỉ thuộc MỘT trụ. Tiêu chí chặn (noindex, nội dung chỉ có sau JS) đặt trần `BLOCK_CAP`. Đổi luật thì tăng `RULES_VERSION`. Chỉ trụ SEO là điều kiện cứng; bốn trụ còn lại là giả thuyết.
- Loại trang (`detectKind`): JSON-LD `CollectionPage` / `ItemList` là trang danh sách, không phải bài. Đo trên nocovy.com: thiếu luật này thì `/san-pham`, `/kien-thuc` bị chấm như bài viết.
- Tên thương hiệu viết IN HOA toàn bộ không tính là viết lệch (logo / nút), đo trên nocovy.com.
- Lượt quét chạy nền (route trả 202), mỗi site một lượt `running` (unique index một phần). Ghi trang và việc cần sửa theo lô bằng `jsonb_to_recordset`. Cron thứ Hai 03:10 quét lần lượt mọi site.
- "Việc cần sửa" (`audit.ts`): lỗi chặn mỗi trang một dòng; tiêu chí khác gom thành một dòng kèm tối đa 20 trang mẫu. "Trang mồ côi" chỉ báo khi lượt quét đã quét hết sitemap.
- `Google-Extended` / `Applebot-Extended` chỉ là token robots.txt, không có bot mang tên đó: chỉ kiểm trong robots.txt, không gọi thử bằng user-agent.
- Core Web Vitals cần `CRUX_API_KEY` (Cài đặt). Thiếu thì chỉ báo "chưa đo".
- Test: `cd backend; npm run test:seo` (thuần, không mạng / DB).
- **Chưa làm** (theo thiết kế "Remak SEO Console v2"): Search Console + GA4 (thứ hạng, chuyển đổi, tương tác), cụm chủ đề / trang trụ cột, ý định theo từ khoá thật, nhập file liên kết (off-page), đo hiện diện trên AI, so HTML thô với bản render (Playwright), snapshot nội dung, thông báo đẩy. (Soạn + đăng bài lên site: xem mục "Bài viết website".)

## Bài viết website — `/bai-viet` (tách riêng khỏi bài đăng mạng xã hội)

Soạn bài HTML (TipTap, `components/RichEditor.tsx`: tab Trực quan / Văn bản như WordPress Classic) rồi đẩy lên trang quản trị của **Nocovy** hoặc **Trà Phật Thủ** qua API của chính họ. Bảng `web_sites` + `web_posts` (migration `005`). Kết nối website ở `/bai-viet/website` (chỉ admin).
- ⚠️ **Không sửa code Nocovy / phatthu** — chỉ gọi API admin của họ (`services/web/connectors.ts`, một nhánh mỗi loại site). Nocovy: `/api/admin/auth/login` → cookie `nocovy_admin_token` gửi lại dạng `Bearer`, bài ở `/api/admin/knowledge`, ảnh `/api/admin/upload` (multipart). Phật Thủ: `/api/admin/login` → cookie `pt_admin`, mọi request ghi PHẢI có `X-Requested-With: phatthu-admin`, bài ở `/api/admin/articles`, ảnh `/api/admin/media` (body thô + `X-File-Name`).
- Dùng một tài khoản biên tập RIÊNG cho Hub trên mỗi site, **không bật 2FA** (Nocovy trả `twoFactorRequired` ⇒ Hub báo lỗi rõ). Mật khẩu không bao giờ trả ra API; sửa kết nối để trống mật khẩu = giữ nguyên. Phiên cache trong bộ nhớ 6 giờ, gặp 401 thì đăng nhập lại một lần.
- **Hub giữ lịch**, không dùng lịch của site: cron mỗi phút `runDueWebPosts`, bài kẹt `publishing` > 15 phút ⇒ `failed`. Nhận bài bằng UPDATE có điều kiện (chống đẩy trùng).
- Ảnh của Hub (`/uploads/…`) được tải lên site trước khi đẩy và URL được thay; ánh xạ lưu ở `web_posts.remote_media` nên cập nhật bài không tải lại ảnh. Ảnh ngoài giữ nguyên.
- Bài đã đăng thì không "đẩy nháp" (sẽ gỡ bài khỏi site). Xoá ở Hub KHÔNG xoá trên site. Bài đã có `remote_id` không đổi được website.
- Bài mạng xã hội vẫn là chữ thuần (Unicode in đậm) ở `/bai-dang` — đừng đưa TipTap sang đó.
- Test: `cd backend; npm run test:web` — máy chủ GIẢ cho cả hai site, ⚠️ CẦN `DATABASE_URL` (xoá mọi dòng tạo ra ở cuối).
- Chưa đo với tài khoản thật: mới kiểm đường đăng nhập của cả hai site trên máy dev bằng tài khoản không tồn tại (đều trả 401 đúng câu lỗi của site).

## Chưa làm

- Chưa port từ Nocovy: tự trả lời bình luận (`automation.ts`), link affiliate hằng ngày, lịch nội dung, đội agent viết bài.
- Quản lý người dùng: ĐÃ CÓ ở `/nguoi-dung` (`backend/src/routes/users.ts`, chỉ admin). Chưa có: quên mật khẩu qua email, 2FA, đăng xuất phiên cũ khi admin đặt lại mật khẩu (JWT 7 ngày vẫn sống; khoá tài khoản thì có hiệu lực ngay).
- Chốt đơn từ bình luận, Shopee / TikTok Shop, nối ERPNext.
