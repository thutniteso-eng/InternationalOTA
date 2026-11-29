# TASK-R-1 Report — Platform Settings & Encrypted Provider Secrets

## 1. Phạm vi triển khai (`D-020`, `D-024`, `TASK-R-1`)

- **Database & Forward Migrations (insert-only, least-privilege):**
  - Tạo schema `settings` (`packages/db/src/schema/settings.ts`, export từ `packages/db/src/schema/index.ts`) với hai bảng append-only:
    - `settings.company_profile_versions` (`version`, `legal_name`, `business_license`, `address`, `phone`, `email`, `website`, `is_placeholder`, `updated_by_actor_id`, `created_at`).
    - `settings.payment_provider_versions` (`provider`, `version`, `enabled`, `display_name`, `config_json`, `secret_ciphertext`, `secret_key_id`, `secret_last4`, `updated_by_actor_id`, `created_at`).
  - Migration [`0023_lucky_vampiro.sql`](../packages/db/migrations/0023_lucky_vampiro.sql) tạo schema, bảng và constraints; [`0024_settings_immutability_and_seed.sql`](../packages/db/migrations/0024_settings_immutability_and_seed.sql) cài trigger `settings.trg_fn_append_only()` chặn `UPDATE`, `DELETE`, `TRUNCATE` trên cả hai bảng và seed phiên bản `v1`:
    - Company profile `v1`: `Công ty TNHH Du lịch Đảo Ngọc (Demo)`, `is_placeholder = true`.
    - Payment providers `v1`: `mock` (`enabled = true`) và `vnpay` (`enabled = false`, `config_json = {}`).
  - Least-privilege (`packages/db/src/roles.ts`): role `ota_app` chỉ có `SELECT, INSERT` trên `settings.company_profile_versions` và `settings.payment_provider_versions` (cùng `USAGE` trên schema/sequences và `EXECUTE` trên functions).

- **Mã hóa AES-256-GCM & Key Rotation (`node:crypto`, không thêm dependency):**
  - Không thay đổi `pnpm-lock.yaml`; toàn bộ mã hóa triển khai bằng `node:crypto` trong [`settings-crypto.ts`](../apps/api/src/modules/settings/settings-crypto.ts).
  - Format ciphertext nhị phân: `[IV 12 bytes | AuthTag 16 bytes | Ciphertext]`, với `SETTINGS_IV_BYTES = 12` random mới cho từng lần gọi `encryptSecretAes256Gcm` và AAD gắn tên `provider` nhằm chống đánh tráo ciphertext giữa các provider.
  - Key ring đọc từ `SETTINGS_ENCRYPTION_KEYS` (`{ "<keyId>": "<base64-32B>" }`) + `SETTINGS_ACTIVE_KEY_ID`. Khi `APP_ENV=production`, hệ thống fail fast lúc boot nếu thiếu/sai khóa hoặc độ dài khác 32 byte.
  - CLI xoay khóa `pnpm settings:rotate-key` ([`settings-rotate-key.ts`](../apps/api/src/scripts/settings-rotate-key.ts)) gọi `SettingsService.rotateEncryptionKeys`: tạo phiên bản mới giải mã bằng khóa cũ (`secret_key_id`), mã hóa lại bằng `SETTINGS_ACTIVE_KEY_ID`, giữ nguyên `secret_last4` và ghi audit `settings_key_rotate`.
  - Redaction (`apps/api/src/common/observability/logger.ts`): bổ sung `hashsecret`, `vnp_hashsecret`, `secretciphertext`, `secretvalue`, `plaintextsecret`, `encryptionkey`, `settings_encryption_keys` vào `SENSITIVE_KEYS`.

- **Module `settings`, Admin API, Public API & Fail-Closed Audit:**
  - `AdminAuditAction` (`packages/shared/src/index.ts`) thêm `company_profile_update`, `payment_provider_update`, `settings_key_rotate`.
  - [`settings-admin.controller.ts`](../apps/api/src/modules/settings/settings-admin.controller.ts):
    - `GET /admin/settings/company` (`operator`, `admin`): trả phiên bản hiện tại, danh sách lịch sử các phiên bản kèm diff từng trường (`changes`) và `updatedBy`.
    - `PUT /admin/settings/company` (`admin` only, `@Idempotent()`): gắn advisory lock theo tài nguyên, kiểm tra payload JSON object, chỉ tạo `v(n+1)` khi có thay đổi (nếu không đổi trả bản hiện tại), ép `isPlaceholder = false`, ghi `ADMIN_AUDIT_PORT` (`action: 'company_profile_update'`) — fail-closed `503` + rollback TX nếu thiếu `ADMIN_AUDIT_PORT`.
    - `GET /admin/settings/providers` và `GET /admin/settings/providers/:provider` (`operator`, `admin`): luôn mask secret dạng `•••• <last4>` (`hasSecret: true/false`), không bao giờ trả plaintext hay ciphertext; trả kèm lịch sử phiên bản.
    - `PUT /admin/settings/providers/:provider` (`admin` only, `@Idempotent()`): chặn bật `mock` khi `APP_ENV=production`, chặn trường secret (`secret`, `hashSecret`, `vnp_HashSecret`, …) lọt vào `configJson`, cho phép giữ secret cũ khi không gửi `secretValue` hoặc mã hóa secret mới bằng AES-256-GCM + cập nhật `secret_last4`, ghi `ADMIN_AUDIT_PORT` (`action: 'payment_provider_update'`).
  - [`settings-public.controller.ts`](../apps/api/src/modules/settings/settings-public.controller.ts):
    - `GET /public/company`: chỉ trả thông tin pháp nhân công khai (`legalName`, `businessLicense`, `address`, `phone`, `email`, `website`, `isPlaceholder`).
    - `GET /public/payment-providers`: danh sách provider đang `enabled = true` (`provider`, `displayName`, `configVersion`, `publicConfig` không chứa secret).

- **Tích hợp `payments` & `notifications`:**
  - Đăng ký `VnpayStubPaymentProvider` ([`vnpay-stub.provider.ts`](../apps/api/src/modules/payments/vnpay-stub.provider.ts)) trong `PaymentsModule`: `initiatePayment` / `refund` ném `503 Service Unavailable` với error code `not_configured` (stub chưa cấu hình gateway live).
  - [`payments.service.ts`](../apps/api/src/modules/payments/payments.service.ts): `initiateCheckout` kiểm tra provider được chọn đang `enabled = true` qua `SettingsService.getEnabledPaymentProviders()`, và lưu `providerConfigSnapshot` có `configVersion` đóng băng theo phiên bản tại thời điểm checkout (`L319`, `L359`) để truy vết và hoàn tiền đúng phiên bản về sau.
  - [`notifications.module.ts`](../apps/api/src/modules/notifications/notifications.module.ts) & [`email-renderer.service.ts`](../apps/api/src/modules/notifications/email-renderer.service.ts): chèn footer thông tin công ty (`{legalName} — {address} · {phone} · {email}`) lấy từ `SettingsService.getPublicCompanyProfile()` vào toàn bộ email đặt chỗ & xác thực.

- **Giao diện Web (Storefront + Admin Web, không dùng `window.alert`/`confirm`):**
  - Storefront footer ([`CompanyFooter.tsx`](../apps/web/src/components/CompanyFooter.tsx), [`layout.tsx`](../apps/web/src/app/[locale]/layout.tsx)): hiển thị footer thông tin pháp nhân trên mọi trang kèm badge `Demo` khi `isPlaceholder === true`; trang checkout (`BookingDetailClient.tsx`) tải `GET /public/payment-providers` để cho chọn provider đang bật.
  - Admin Web (gắn tab `Company profile` & `Payment providers` trong [`AdminShell.tsx`](../apps/web/src/components/admin/AdminShell.tsx)):
    - `/[locale]/admin/settings/company` ([`AdminCompanyClient.tsx`](../apps/web/src/components/admin/AdminCompanyClient.tsx)): banner cảnh báo placeholder khi `isPlaceholder = true`, form chỉnh sửa + khối xác nhận ngay trên trang (operator chỉ xem được lịch sử, không hiện form ghi), lịch sử phiên bản kèm field diff.
    - `/[locale]/admin/settings/providers` ([`AdminProvidersClient.tsx`](../apps/web/src/components/admin/AdminProvidersClient.tsx)): tab chọn `vnpay` / `mock`, trường secret write-only (`placeholder` / nhãn mask `•••• <last4>`), khối xác nhận lưu trên trang và lịch sử phiên bản.

---

## 2. Bảng Mutation Testing (`a`–`e`)

Mỗi mutation được tiêm thủ công lần lượt vào mã nguồn, chạy `apps/api/src/modules/settings/settings.spec.ts` để xác nhận test bắt được (**KILLED**), sau đó hoàn nguyên nguyên trạng:

| #       | Mutation đã tiêm                                                                                    | Điểm kiểm tra / File nguồn                                                                          | Kết quả    | Assertion bắt được lỗi (`settings.spec.ts`)                                                                                                   |
| ------- | --------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ---------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| **(a)** | Lưu secret dạng plaintext `Buffer.from(trimmedSecret, 'utf8')` thay vì gọi `encryptSecretAes256Gcm` | [`settings.service.ts`](../apps/api/src/modules/settings/settings.service.ts#L582)                  | **KILLED** | `settings.spec.ts:701` (`expect(rowDumpJson).not.toContain(secret1)`) — phát hiện plaintext secret ngay trong raw DB dump `settings.*`        |
| **(b)** | Dùng IV cố định `Buffer.alloc(SETTINGS_IV_BYTES, 1)` thay vì `randomBytes(SETTINGS_IV_BYTES)`       | [`settings-crypto.ts`](../apps/api/src/modules/settings/settings-crypto.ts#L129)                    | **KILLED** | `settings.spec.ts:75` (2 lần mã hóa cùng input tạo ciphertext giống nhau) & `settings.spec.ts:719` (`v2` và `v3` trùng 12 byte IV đầu tiên)   |
| **(c)** | Để lộ trường `decryptedSecret` trong DTO trả về của `settings-admin.controller.ts`                  | [`settings-admin.controller.ts`](../apps/api/src/modules/settings/settings-admin.controller.ts#L64) | **KILLED** | `settings.spec.ts:655` (`expect(saveText).not.toContain(secret1)`) — response API chứa plaintext secret bị từ chối                            |
| **(d)** | Bỏ qua gọi `auditPort.recordAudit(...)` trong `updateCompanyProfile` và `updatePaymentProvider`     | [`settings.service.ts`](../apps/api/src/modules/settings/settings.service.ts#L379), `#L631`         | **KILLED** | `settings.spec.ts:526`, `:675`, `:967` — thiếu bản ghi `company_profile_update` / `payment_provider_update` trong `audit.admin_actions`       |
| **(e)** | Bỏ `configVersion` khỏi `providerConfigSnapshot` lưu trong `payments.payment_attempts`              | [`payments.service.ts`](../apps/api/src/modules/payments/payments.service.ts#L319), `#L359`         | **KILLED** | `settings.spec.ts:817`, `:858`, `:859` (`expect(attempt1?.providerConfigSnapshot['configVersion']).toBe(1)`) — `configVersion` là `undefined` |

---

## 3. Kiểm chứng Staging & Ảnh chụp 2 trang quản trị (`390px` & `1280px`)

- Khởi động lại staging với [`scripts/staging-up.sh`](../scripts/staging-up.sh):
  - Tự động sinh khóa `SETTINGS_ACTIVE_KEY_ID=k1` + `SETTINGS_ENCRYPTION_KEYS` vào `.env.staging`, áp dụng migration `0023` & `0024` lên PostgreSQL staging.
  - Tunnel staging: `https://mid-linked-discusses-vanilla.trycloudflare.com` (basic auth staging).
- Kiểm chứng end-to-end qua trình duyệt thật trên staging:
  - Trang `/vi/admin/settings/company` hiển thị bản seed `v1` placeholder (`Công ty TNHH Du lịch Đảo Ngọc (Demo)`) với cảnh báo placeholder, giữ thanh điều hướng 1 hàng duy nhất, không tràn ngang ở cả `1280x800` lẫn `390x844`.
  - Trang `/vi/admin/settings/providers` (tab `vnpay`) lưu phiên bản `v2` với `displayName = "VNPay Sandbox (Staging)"`, `tmnCode = "TMN_STAGING_01"`, `returnUrl = "https://sandbox.vnpayment.local/pay"`, `enabled = false`, và write-only secret kết thúc bằng `1a2b`.
  - UI hiển thị badge mask `•••• 1a2b` + không chứa secret plaintext hay ciphertext.
  - Truy vấn PostgreSQL staging xác nhận: `version = 2`, `secret_key_id = 'k1'`, `secret_last4 = '1a2b'`, `octet_length(secret_ciphertext) = 53` bytes (`12B IV + 16B tag + 25B ciphertext`), và dòng audit `payment_provider_update` cho `target_id = 'vnpay:v2'` trong `audit.admin_actions`.

### Ảnh chụp màn hình trên staging

1. **Company Profile (`1280x800`):** ![Admin company settings 1280px](screenshots/r-1/01-admin-company-1280.png)
2. **Company Profile (`390x844`):** ![Admin company settings 390px](screenshots/r-1/02-admin-company-390.png)
3. **Payment Providers — VNPAY v2 (`1280x800`):** ![Admin provider settings 1280px](screenshots/r-1/03-admin-providers-1280.png)
4. **Payment Providers — VNPAY v2 (`390x844`):** ![Admin provider settings 390px](screenshots/r-1/04-admin-providers-390.png)

---

## 4. Kết quả kiểm tra cục bộ & CI

### Cục bộ (sau chỉnh sửa mã nguồn cuối cùng)

- `git diff --exit-code pnpm-lock.yaml`: **PASS** (0 thay đổi dependency).
- `pnpm format:check`: **PASS**.
- `pnpm lint`: **PASS** (toàn bộ workspace + `tools`).
- `pnpm lint:boundaries`: **PASS** (`183 modules, 938 dependencies cruised`, 0 vi phạm).
- `pnpm typecheck`: **PASS**.
- `pnpm build`: **PASS**.
- `pnpm db:generate`: **PASS** (`Nothing to generate`).
- `pnpm licenses:check` & `pnpm audit --prod --audit-level high`: **PASS** (`tools/check-licenses.spec.ts` `16 passed (16)`).
- `pnpm test` (`DATABASE_URL=postgresql://ota_user:ota_password@localhost:55432/ota_dev`):
  - `packages/shared`: `2 files / 2 passed`
  - `packages/time`: `1 file / 19 passed`
  - `packages/money`: `2 files / 41 passed`
  - `packages/i18n`: `2 files / 21 passed`
  - `packages/db`: `2 files / 24 passed`
  - `apps/web`: `4 files / 23 passed` (bao gồm check zero hardcoded UI strings & admin web specs)
  - `apps/api`: `20 files / 164 passed` (70.80s; bao gồm `src/modules/settings/settings.spec.ts` `7 passed (7)`)
- `APP_ENV=test FAULT_INJECTION=1 pnpm test:failure-scenarios`: **PASS** (`8 files / 9 passed (9)`, `24.39s`).

### GitHub Actions CI & Fresh Clone

- Fresh-clone check & GitHub Actions CI URL sẽ được cập nhật sau khi push nhánh `task/R-1-platform-settings` và mở PR `[R-1] Platform settings + encrypted provider secrets`.
