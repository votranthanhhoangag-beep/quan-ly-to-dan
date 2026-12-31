# Supabase authentication and audit setup

1. Create a Supabase project and configure the site URL and allowed redirect URLs.
2. Apply the SQL migrations in `supabase/migrations/` in filename order.
3. Configure `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` from `.env.example`. The anon key is intended for browser use; never put a `service_role` key in the frontend.
4. Create the first administrator through the Supabase Auth dashboard, then insert a matching `user_profiles` row using the SQL editor. Apply `202611060001_username_login_and_user_management.sql` before using username-based accounts created by the administrator screen.
5. Test each role with separate accounts. Missing profiles and unknown roles fail closed.

## Chuyển ghi âm thành văn bản

Thêm biến môi trường máy chủ `GEMINI_API_KEY` trong môi trường triển khai Vercel để bật nút **Tải ghi âm**. Không đặt khóa này trong biến `VITE_*` hoặc trong mã trình duyệt. API tại `api/transcribe-audio.ts` xác minh phiên Supabase và vai trò tài khoản trước khi tạo phiên tải lên Gemini; tệp tạm được yêu cầu xóa ngay sau khi bóc băng. Hỗ trợ `.m4a`, `.mp3`, `.wav`, `.ogg`, `.aac`, `.webm`, tối đa 100 MB. Khi chạy cục bộ, cần môi trường phục vụ Vercel Functions và cấu hình `GEMINI_API_KEY` cùng các biến Supabase tương ứng.

The client uses Supabase Auth for sign-in and reads each role from `user_profiles` using the authenticated `user_id`. Auth sessions remain in memory only, so users must sign in again after reloading the page. ERP data stores are queried directly from and upserted to `app_data_stores`, protected by row-level security, and kept in the application context while the app is open. The app refreshes those stores every five minutes while visible and when the browser tab becomes visible again. Data loading and saving require a connection to Supabase; requests use an 8-second timeout.

The single GitHub Actions keep-alive workflow in `.github/workflows/keep-supabase-alive.yml` runs every two days at 01:00 UTC and can also be started manually. Apply `supabase/migrations/20261205044321_keepalive_healthcheck.sql` in migration order before relying on the workflow. In GitHub, open **Settings -> Secrets and variables -> Actions** and add repository secrets named `SUPABASE_URL` (the project URL) and `SUPABASE_ANON_KEY` (the project's anon/publishable key). The workflow makes a minimal GET for the fixed, non-sensitive row in `keepalive_healthcheck`; RLS is enabled and `anon` has SELECT permission on this table only. The ERP `app_data_stores` table remains unavailable to `anon`, and the workflow does not use a `service_role` key. This scheduled request runs outside the app and does not add requests to user sessions. Supabase may still pause Free projects with low activity, so this workflow is an activity signal, not an availability guarantee.

The user-management view reads `user_profiles`. Apply `202611020002_user_management_profiles.sql` to sync email, Auth account creation time, and confirmation/ban status from `auth.users`. The administrator screen creates Supabase Auth users with a generated `<username>@erp.local` address; users sign in with their username and password. The username migration auto-confirms only these internal addresses and forces public sign-ups to the lowest-privilege role; selected roles are assigned only by an authenticated administrator.

For a fresh project, apply migrations in filename order. On a project with the existing auth/profile and daily-log migrations, apply `202611030002_user_scoped_app_data.sql` to finish with per-user isolation; it works whether or not the intermediate `202611030001_tenant_aware_app_data.sql` schema was applied. The migration removes `user_profiles.organization_id`, changes data-store access to `(user_id, key)`, and enforces per-user RLS. It copies each existing organization data-store snapshot to the profiles that belonged to that organization, so each existing account starts with a copy and later changes are isolated. Existing daily logs are assigned by matching their email to a profile; unmatched legacy rows remain inaccessible to ordinary accounts. UI permission checks are not a security boundary.

If audit writes report an error for `write_audit_log` or a missing `audit_logs` column, apply `202611030003_fix_audit_log_rpc_ambiguity.sql` and then `202611030006_reconcile_audit_logs_schema.sql` in the Supabase SQL Editor. The latter ensures all columns used by the RPC exist, backfills legacy rows, creates required indexes, and requests a PostgREST schema-cache reload. After it succeeds, reload the app. Migrations `202611030004_add_audit_event_id.sql` and `202611030005_add_audit_actor_user_id.sql` were incremental fixes and are no longer needed if `202611030006_reconcile_audit_logs_schema.sql` has been run.

The current form data model stores each dataset as a JSON array in `app_data_stores`; it does not use separate relational header/detail tables for expenses or inventory slips. For example, expense headers use the `ExpenseItem` properties (`date`, `amount`, `supplierName`, `supplierTaxCode`, `supplierZalo`, `vatRatePercent`, `vatAmount`, `paymentMethod`, `paidAmount`, and related fields), while `items` contains `name`, `quantity`, `unit`, `unitPrice`, and `amount`. Data stores, daily logs, and audit events are scoped to the authenticated user ID.

Ảnh chứng từ trong các luồng hiện có vẫn dùng dịch vụ Google Drive riêng, không dùng cho đọc/ghi kho dữ liệu ERP. Ảnh hàng hóa trong tab Quản Lý Danh Mục dùng Supabase Storage như hướng dẫn bên dưới.

### Ảnh hàng hóa trong Quản Lý Danh Mục

Ảnh hàng hóa được nén ở trình duyệt thành thumbnail tối đa 600 px/100 KB và bản xem HD tối đa 1600 px/2 MB, định dạng JPEG/WebP, rồi tải lên bucket Supabase Storage `catalog-images`. Tạo bucket công khai này trong Supabase Dashboard (Storage → New bucket), đặt giới hạn mỗi file là 2 MB và chỉ cho phép `image/jpeg`, `image/webp`. Bucket công khai cho phép trình duyệt hiển thị URL ảnh đã lưu; chỉ người dùng đã đăng nhập mới được thao tác tệp trong thư mục mang ID tài khoản của họ. Không tải lên ảnh/chứng từ cần giữ bí mật.

Ảnh đính kèm HĐ CTY dùng cùng bucket, giới hạn và policy; ảnh lưu trong thư mục `<user-id>/contracts/` với thumbnail và bản HD riêng. URL cùng đường dẫn Storage được lưu trong bản ghi HĐ CTY ở `app_data_stores`, nên thay đổi được đồng bộ qua subscription Realtime hiện có.

Trong SQL Editor, áp dụng các policy sau (có thể chạy lại an toàn; cần INSERT + SELECT + UPDATE cho thao tác upsert khi lưu góc xoay):

```sql
drop policy if exists "Authenticated users upload catalog images" on storage.objects;
drop policy if exists "Authenticated users read catalog images" on storage.objects;
drop policy if exists "Authenticated users update catalog images" on storage.objects;

create policy "Authenticated users upload catalog images"
on storage.objects
for insert
to authenticated
with check (
  bucket_id = 'catalog-images'
  and (storage.foldername(name))[1] = (select auth.uid()::text)
);

create policy "Authenticated users read catalog images"
on storage.objects
for select
to authenticated
using (
  bucket_id = 'catalog-images'
  and (storage.foldername(name))[1] = (select auth.uid()::text)
);

create policy "Authenticated users update catalog images"
on storage.objects
for update
to authenticated
using (
  bucket_id = 'catalog-images'
  and (storage.foldername(name))[1] = (select auth.uid()::text)
)
with check (
  bucket_id = 'catalog-images'
  and (storage.foldername(name))[1] = (select auth.uid()::text)
);
```

Danh mục hiện được lưu thành JSON trong item `products` của `app_data_stores`, không có bảng danh mục riêng để thêm cột SQL. URL thumbnail, bản HD và đường dẫn object được lưu trong khóa `image_url`, `image_hd_url`, `image_path`, `image_hd_path` (đọc tương thích khóa `imageUrl` cũ). Thay đổi được phân phối bởi subscription Realtime hiện có. Bucket công khai phục vụ URL ảnh; policy `SELECT` giới hạn thao tác Storage đã xác thực vào thư mục của chính người dùng. Xóa ảnh khỏi danh mục chỉ gỡ URL; tệp Storage cũ được giữ lại.

### Tệp thanh lý HĐ CTY

Ảnh và PDF thanh lý HĐ CTY dùng bucket riêng tư `contract-settlements`, không dùng bucket công khai `catalog-images` vì chứng từ hợp đồng có thể chứa thông tin nội bộ. Ảnh được nén ở client thành thumbnail tối đa 600 px/100 KB và bản HD tối đa 1600 px/2 MB; PDF giữ nguyên vector, tối đa 20 MB. Bản ghi HĐ CTY chỉ lưu metadata và đường dẫn Storage trong `settlementAttachments`; URL ký để xem được tạo khi cần và hết hạn sau một giờ. Danh sách metadata được đồng bộ bằng Supabase Realtime hiện có.

Chạy SQL sau trong Supabase SQL Editor để tạo/cập nhật bucket riêng tư và policy chỉ cho phép người dùng đã đăng nhập thao tác trong thư mục ID tài khoản của mình:

```sql
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'contract-settlements',
  'contract-settlements',
  false,
  20971520,
  array['image/jpeg', 'image/webp', 'application/pdf']::text[]
)
on conflict (id) do update
set name = excluded.name,
    public = false,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "Authenticated users upload contract settlement files" on storage.objects;
drop policy if exists "Authenticated users read contract settlement files" on storage.objects;
drop policy if exists "Authenticated users delete contract settlement files" on storage.objects;

create policy "Authenticated users upload contract settlement files"
on storage.objects
for insert
to authenticated
with check (
  bucket_id = 'contract-settlements'
  and (storage.foldername(name))[1] = (select auth.uid()::text)
);

create policy "Authenticated users read contract settlement files"
on storage.objects
for select
to authenticated
using (
  bucket_id = 'contract-settlements'
  and (storage.foldername(name))[1] = (select auth.uid()::text)
);

create policy "Authenticated users delete contract settlement files"
on storage.objects
for delete
to authenticated
using (
  bucket_id = 'contract-settlements'
  and (storage.foldername(name))[1] = (select auth.uid()::text)
);
```

Storage cần được cấu hình bucket và policy này trước khi tải/xem/xóa tệp thanh lý. Không cấp quyền `UPDATE` vì ứng dụng tạo đường dẫn duy nhất cho mỗi tệp; khi xóa, ứng dụng gỡ metadata khỏi HĐ CTY rồi xóa object khỏi Storage.

### Chứng từ phiếu kho

Ảnh/PDF đính kèm phiếu kho được lưu trong bucket riêng tư `inventory-attachments`. Ảnh được nén thành thumbnail và bản HD; PDF giữ nguyên nội dung, tối đa 20 MB. Bản ghi phiếu kho chỉ lưu tên tệp, MIME type và đường dẫn Storage; xem tệp bằng URL ký tạm thời. Chạy SQL sau trong Supabase SQL Editor trước khi dùng chức năng đính kèm:

```sql
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'inventory-attachments',
  'inventory-attachments',
  false,
  20971520,
  array['image/jpeg', 'image/webp', 'application/pdf']::text[]
)
on conflict (id) do update
set name = excluded.name,
    public = false,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "Authenticated users upload inventory attachments" on storage.objects;
drop policy if exists "Authenticated users read inventory attachments" on storage.objects;
drop policy if exists "Authenticated users delete inventory attachments" on storage.objects;

create policy "Authenticated users upload inventory attachments"
on storage.objects
for insert
to authenticated
with check (
  bucket_id = 'inventory-attachments'
  and (storage.foldername(name))[1] = (select auth.uid()::text)
);

create policy "Authenticated users read inventory attachments"
on storage.objects
for select
to authenticated
using (
  bucket_id = 'inventory-attachments'
  and (storage.foldername(name))[1] = (select auth.uid()::text)
);

create policy "Authenticated users delete inventory attachments"
on storage.objects
for delete
to authenticated
using (
  bucket_id = 'inventory-attachments'
  and (storage.foldername(name))[1] = (select auth.uid()::text)
);
```

Tệp được lưu dưới thư mục `<user-id>/inventory-slips/`; policy chỉ cho phép người dùng đã đăng nhập tải/xem/xóa tệp trong thư mục của chính họ. Ảnh được nén tối đa 2 MB mỗi biến thể; không cấp quyền `UPDATE` vì mỗi lần tải dùng đường dẫn duy nhất.

Audit events are written directly through the `write_audit_log` RPC and read from `audit_logs` in Supabase. The RPC derives the actor and role from the authenticated Supabase user/profile. Admins can read their server-side audit events; events are append-only for application clients.
