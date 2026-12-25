# Marketing Hub

Quản lý tập trung và tự đăng bài lên mọi nền tảng cho **nhiều thương hiệu**:

- Facebook Page, Instagram, Zalo OA, TikTok, YouTube, Threads, LinkedIn, X;
- Facebook cá nhân / Nhóm đăng tay, có nhắc giờ và nội dung soạn sẵn để sao chép.

## Chạy trên máy (Windows)

Mở terminal ở thư mục này và gõ **`xuankhuong`**. Lệnh tự làm các việc sau:

- dùng **Node 26** (ghim ở `.nvmrc`; `xuankhuong.local.ps1` tự tải bản zip về `%LOCALAPPDATA%\Programs` nếu thiếu, và chỉ dự án này dùng nó, Node mặc định của máy giữ nguyên);
- dựng **PostgreSQL 19** (Docker, cổng 5435);
- chép `.env.example` → `.env`;
- cài gói;
- chạy backend (http://localhost:5100) và frontend (http://localhost:3100).

Lần đầu:

1. Sửa `backend/.env`: đặt `JWT_SECRET` (≥ 32 ký tự ngẫu nhiên) và `ADMIN_PASSWORD` (≥ 8 ký tự).
2. Chạy `xuankhuong`, rồi đăng nhập bằng `ADMIN_USERNAME` / `ADMIN_PASSWORD`. Tài khoản này chỉ được tạo khi bảng `users` còn trống.

Migration trong `database/migrations/` **tự áp lúc backend khởi động**. Không cần chạy `psql` tay.

## Cách dùng

1. **Thương hiệu**: tạo thương hiệu.
   - Chọn ngành hàng. Ngành hàng quyết định luật quảng cáo mà AI phải theo, và TPCN thì tự nối câu khuyến cáo luật định.
   - Muốn kéo sản phẩm từ website thì bật "Đồng bộ từ website" và nhập địa chỉ API. Website phải có API giống Nocovy: `GET /api/products`, `GET /api/knowledge`.
2. **Cài đặt**:
   - nhập App ID / secret của từng nền tảng (dùng chung cho mọi thương hiệu);
   - nhập key Gemini cho AI.
3. **Kết nối tài khoản**: chọn thương hiệu ở thanh bên, rồi bấm Kết nối. Tài khoản kết nối ở đây chỉ đăng bài của thương hiệu đó.
4. **Soạn bài**:
   - chọn tài khoản, chọn sản phẩm làm nguồn, rồi bấm "Viết N bản riêng". AI viết mỗi tài khoản một bản khác nhau.
   - "Đăng ngay" không đăng dồn một lượt: các tài khoản lên lần lượt, cách nhau vài phút, xen kẽ nền tảng.
5. **Hộp thư**: tin nhắn và bình luận của mọi trang dồn về một chỗ, có nút "AI gợi ý" câu trả lời.

## Giới hạn cần biết

- Trên máy dev (`BACKEND_URL=http://localhost:5100`):
  - Instagram / Zalo / TikTok / Threads **không đăng được**, vì nền tảng phải tự tải ảnh từ URL công khai;
  - webhook cũng không về tới máy dev, nên dùng nút "Đồng bộ hộp thư" thay thế.
- **Facebook cá nhân và Nhóm không có API.** Hệ thống chỉ chuẩn bị nội dung, người đăng tay. Dự án cố ý không tự động hoá đăng nhập nick cá nhân: việc đó vi phạm điều khoản Meta và là đường ngắn nhất tới checkpoint.
- Muốn nhận tin và bình luận của khách thật trên Facebook / Instagram, Meta App phải qua App Review + Business Verification.

## Cấu trúc

```
backend/    Express 5 + TypeScript 6 — API, hàng đợi đăng bài (node-cron), tích hợp từng nền tảng
frontend/   Next.js 16 — giao diện quản trị; /api và /uploads chuyển tiếp sang backend
database/   migrations/*.sql — áp tự động, theo dõi ở bảng schema_migrations
```
