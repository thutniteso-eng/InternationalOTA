# TASK-R-4 Report — Legal Pages (Versioned Drafts Pending Legal Review) + Recorded Customer Consent

## 1. Phạm vi triển khai (`TASK-R-4`)

### 1.1 Renderer Markdown an toàn & Hợp đồng dùng chung (`packages/shared`)

- [`packages/shared/src/legal-markdown.ts`](../packages/shared/src/legal-markdown.ts):
  - Tự triển khai Markdown-to-HTML renderer nội bộ (`renderSafeMarkdownToHtml`, `escapeHtml`), không thêm bất kỳ dependency bên ngoài nào. Escape toàn bộ ký tự HTML (`&`, `<`, `>`, `"`, `'`), tuyệt đối không cho phép HTML thô (raw HTML passthrough).
  - Chỉ cho phép liên kết `https://` hợp lệ (chặn URL có thông tin đăng nhập/ký tự điều khiển) và `mailto:` với `rel="noopener nofollow"`; chặn hoàn toàn `javascript:`, `data:`, `vbscript:` và HTML event handler.
  - Chuẩn hóa 6 loại tài liệu `LEGAL_DOC_TYPES` (`terms`, `privacy`, `cancellation_refund`, `payment`, `complaints`, `operating_rules`), danh sách trường thay thế công ty cho phép `ALLOWED_LEGAL_PLACEHOLDERS` (`{{company.legal_name}}`, `{{company.tax_code}}`, `{{company.address}}`, `{{company.email}}`, `{{company.phone}}`, `{{company.website}}`, `{{company.travel_licence_no}}`, `{{company.ecommerce_registration_no}}`), cùng `findUnknownLegalPlaceholders` và `resolveLegalPlaceholders`.
- [`packages/shared/src/line-diff.ts`](../packages/shared/src/line-diff.ts): `computeLineDiff(beforeText, afterText)` dựa trên LCS phục vụ xem khác biệt dòng trong màn hình quản trị.
- [`packages/shared/src/legal-contracts.ts`](../packages/shared/src/legal-contracts.ts) & [`packages/shared/src/index.ts`](../packages/shared/src/index.ts): định nghĩa `LEGAL_CONSENT_PORT`, `SignUpAcceptedDocs`, `BookingAcceptedDocs`, `RecordedLegalConsentDto`, và bổ sung `legal_draft_create`, `legal_document_publish`, `legal_lawyer_review_update` vào `AdminAuditAction`.
- Kiểm thử tại [`packages/shared/src/legal-markdown.spec.ts`](../packages/shared/src/legal-markdown.spec.ts): bao phủ cấu trúc Markdown, snapshot đầu ra, 17 vector XSS corpus và kiểm tra placeholder công ty.

### 1.2 Lược đồ CSDL, Trigger bất biến & Dữ liệu bản nháp ban đầu (`packages/db`)

- [`packages/db/src/schema/legal.ts`](../packages/db/src/schema/legal.ts): thêm schema `legal` với hai bảng:
  - `legal.documents` (`doc_type`, `version`, `locale`, `title`, `body_markdown`, `status`, `effective_from`, `is_lawyer_reviewed`, dấu vết người tạo/công bố/luật sư xem xét).
  - `legal.consents` (`subject_type`, `subject_id`, `doc_type`, `doc_version`, `locale`, `accepted_at`, `ip_hash`, `user_agent_hash` với ràng buộc `CHECK (ip_hash ~ '^[0-9a-f]{64}$')` và `CHECK (user_agent_hash ~ '^[0-9a-f]{64}$')` — **tuyệt đối không lưu IP thô**).
- [`packages/db/migrations/0026_jittery_valkyrie.sql`](../packages/db/migrations/0026_jittery_valkyrie.sql) & [`packages/db/migrations/0027_legal_immutability_and_seed.sql`](../packages/db/migrations/0027_legal_immutability_and_seed.sql):
  - Trigger chặn `DELETE`/`TRUNCATE` và khóa bất biến nội dung sau khi công bố (`draft -> published` hoặc bật/tắt `is_lawyer_reviewed`; cấm sửa `body_markdown`/`title`/`effective_from` sau publish); `legal.consents` hoàn toàn append-only.
  - Seed sẵn `12` bản nháp v1 (`6` loại tài liệu × `2` ngôn ngữ `vi`/`en`), toàn bộ đặt `status='published'`, `is_lawyer_reviewed=false`, kèm thông báo **"Bản nháp — chờ luật sư xem xét"** / **"Draft — pending legal review"**, cấu trúc mục lục trung tính tham chiếu khung pháp lý Việt Nam (Luật Bảo vệ dữ liệu cá nhân `91/2025/QH15`, Nghị định `356/2025/NĐ-CP`, Nghị định `330/2026/NĐ-CP`, Luật Thương mại điện tử `122/2025/QH15`, Nghị định `248/2026/NĐ-CP` và D-004).
- [`packages/db/src/roles.ts`](../packages/db/src/roles.ts): cấp quyền tối thiểu cần thiết cho vai trò `ota_app` (`SELECT, INSERT, UPDATE` có giới hạn trên `legal.documents`; `SELECT, INSERT` append-only trên `legal.consents`).

### 1.3 API & Ghi nhận đồng ý giao dịch (`apps/api`)

- [`apps/api/src/modules/legal/`](../apps/api/src/modules/legal):
  - **Public API** ([`legal-public.controller.ts`](../apps/api/src/modules/legal/legal-public.controller.ts)): `GET /public/legal/current`, `GET /public/legal/:docType` (chỉ trả bản đang hiệu lực với `effective_from <= now()`, hoặc bản đã công bố cụ thể theo `?version=`), `GET /public/legal/:docType/versions`. Giá trị công ty (`{{company.*}}`) được thay trực tiếp tại thời điểm đọc từ `SettingsService`.
  - **Admin API** ([`legal-admin.controller.ts`](../apps/api/src/modules/legal/legal-admin.controller.ts)): `GET /admin/legal`, `GET /admin/legal/:docType/:locale`, `POST /admin/legal/:docType/:locale/preview`, `POST /admin/legal/:docType/:locale/drafts` (`admin` + `operator`, `@Idempotent()`), `POST /admin/legal/:docType/:locale/versions/:version/publish` (`admin` only, `@Idempotent()`, chặn `422 legal.unknown_placeholder` nếu còn trường chưa khai báo), `POST /admin/legal/:docType/:locale/versions/:version/lawyer-review` (`admin` only, `@Idempotent()`). Mọi thao tác ghi đều fail-closed qua `ADMIN_AUDIT_PORT` (`503` + rollback nếu thiếu).
- **Ghi nhận đồng ý khi đăng ký & giữ chỗ:**
  - [`apps/api/src/common/observability/request-context.ts`](../apps/api/src/common/observability/request-context.ts) & [`apps/api/src/modules/identity/identity.service.ts`](../apps/api/src/modules/identity/identity.service.ts): Better Auth hook kiểm tra `acceptedDocs: { terms, privacy }` trước khi tạo user (`422` nếu thiếu, `409 legal_version_changed` nếu cũ), ghi hai bản ghi đồng ý vào `legal.consents` kèm SHA-256 keyed hash của IP và User-Agent (`CONSENT_HASH_PEPPER` hoặc dẫn xuất HMAC-SHA256 từ `BETTER_AUTH_SECRET`).
  - [`apps/api/src/modules/booking/booking.service.ts`](../apps/api/src/modules/booking/booking.service.ts): `createHold` kiểm tra `acceptedDocs: { terms, privacy, cancellation_refund }` (`422` nếu thiếu, `409 legal_version_changed` kèm `currentVersions` nếu lệch phiên bản hiệu lực — được giữ nguyên qua [`problem-details.filter.ts`](../apps/api/src/common/http/problem-details.filter.ts)), và ghi atomically 4 bản ghi vào `legal.consents` trong cùng transaction (`terms`, `privacy`, `cancellation_refund`, `tour_cancellation_policy`); trả danh sách `legalConsents` trên `AdminBookingDetailDto`.

### 1.4 Giao diện Web (`apps/web`) & Song ngữ (`packages/i18n`)

- Trang công khai [`/[locale]/legal/[doc]`](../apps/web/src/app/[locale]/legal/[doc]/page.tsx) và lịch sử phiên bản [`/[locale]/legal/[doc]/versions`](../apps/web/src/app/[locale]/legal/[doc]/versions/page.tsx) sử dụng [`LegalDocumentView.tsx`](../apps/web/src/components/legal/LegalDocumentView.tsx): luôn hiển thị banner `"Bản nháp — chờ luật sư xem xét"` / `"Draft — pending legal review"` khi `!doc.isLawyerReviewed`.
- Chân trang [`CompanyFooter.tsx`](../apps/web/src/components/CompanyFooter.tsx) gắn đầy đủ 6 liên kết tài liệu pháp lý; [`CookieNoticeBanner.tsx`](../apps/web/src/components/legal/CookieNoticeBanner.tsx) (nhúng trong [`layout.tsx`](../apps/web/src/app/[locale]/layout.tsx)) thông báo trang web chỉ sử dụng cookie thiết yếu và cho phép đóng thông báo.
- Biểu mẫu đăng ký ([`AuthForm.tsx`](../apps/web/src/components/AuthForm.tsx)) và biểu mẫu giữ chỗ ([`BookingCheckoutClient.tsx`](../apps/web/src/components/BookingCheckoutClient.tsx)) bổ sung ô tích xác nhận bắt buộc gắn liên kết tài liệu, khóa nút gửi khi chưa tích chọn và tự tải lại phiên bản mới khi gặp `409 legal_version_changed`.
- Trang quản trị [`/[locale]/admin/legal`](../apps/web/src/app/[locale]/admin/legal/page.tsx) ([`AdminLegalClient.tsx`](../apps/web/src/components/admin/AdminLegalClient.tsx)) cùng liên kết trong [`AdminShell.tsx`](../apps/web/src/components/admin/AdminShell.tsx) cho phép chọn tài liệu/ngôn ngữ, lưu nháp, xem trước HTML an toàn + so sánh khác biệt dòng (`computeLineDiff`), công bố có hẹn giờ (`effectiveFrom`) và cập nhật trạng thái duyệt luật sư; [`AdminBookingDetailClient.tsx`](../apps/web/src/components/admin/AdminBookingDetailClient.tsx) hiển thị các bản đồng ý đã ghi nhận theo từng đơn.

---

## 2. Kết quả kiểm thử Mutation (a–d)

Tất cả 4 mutation theo yêu cầu đã được tiêm thử nghiệm độc lập, xác nhận test tiêu diệt và hoàn tác sạch trước lượt chạy kiểm chứng cuối:

| Mutation                                          | Vị trí tiêm lỗi & thay đổi                                                                                                                                                                               | Test tiêu diệt & lỗi quan sát được                                                                                                                                                                                      | Trạng thái        |
| :------------------------------------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :---------------- |
| **(a) Render HTML thô không escape**              | Sửa `escapeHtml` trong [`packages/shared/src/legal-markdown.ts:100`](../packages/shared/src/legal-markdown.ts#L100) trả về nguyên chuỗi `input` chưa thoát ký tự                                         | [`legal-markdown.spec.ts:64`](../packages/shared/src/legal-markdown.spec.ts#L64): `AssertionError: expected '<p><script>alert(1)</script></p>' not to match /<script/i`                                                 | Killed & reverted |
| **(b) Bỏ kiểm tra đồng ý khi tạo hold**           | Thay lời gọi `this.legalConsentPort.validateBookingConsentsOrThrow(...)` trong [`booking.service.ts:565`](../apps/api/src/modules/booking/booking.service.ts#L565) bằng giá trị mặc định bỏ qua kiểm tra | [`legal.spec.ts:607`](../apps/api/src/modules/legal/legal.spec.ts#L607): `AssertionError: expected 201 to be 422` khi gọi `POST /bookings` không gửi `acceptedDocs`                                                     | Killed & reverted |
| **(c) Lưu IP thô vào `legal.consents`**           | Sửa `hashMetadataValue` trong [`legal.service.ts:167`](../apps/api/src/modules/legal/legal.service.ts#L167) trả về trực tiếp `trimmed` thay vì mã băm SHA-256 hex                                        | [`legal.spec.ts:96`](../apps/api/src/modules/legal/legal.spec.ts#L96) bị chặn ngay ở CSDL bởi constraint `legal_consents_ip_hash_sha256_check` (`code: '23514'`, `detail: '... 10.44.0.1 ...'` -> HTTP 500 khi sign-up) | Killed & reverted |
| **(d) Tra bản hiện hành bỏ qua `effective_from`** | Bỏ điều kiện lọc `effectiveFilter` trong `resolveCurrentRow` tại [`legal.service.ts:179-192`](../apps/api/src/modules/legal/legal.service.ts#L179-L192)                                                  | [`legal.spec.ts:352`](../apps/api/src/modules/legal/legal.spec.ts#L352): `AssertionError: expected 2 to be 1` (trả nhầm bản hẹn giờ tương lai v2 thay vì bản v1 đang hiệu lực)                                          | Killed & reverted |

---

## 3. Kiểm chứng Staging & Ảnh chụp màn hình (`390px`, tiếng Việt `vi`)

- Đã dựng lại và khởi chạy stack staging qua `./scripts/staging-up.sh` với đầy đủ migration `0026`/`0027` (`12` bản nháp v1 được seed sẵn trong `legal.documents`).
- Kiểm tra API trên staging (`https://transition-environmental-principle-finds.trycloudflare.com`):
  - `GET /api/public/legal/current?locale=vi` trả về 6 tài liệu v1 (`isLawyerReviewed: false`).
  - `POST /api/auth/sign-up/email` không gửi `acceptedDocs` trả về `HTTP 422`.
  - Đăng ký hợp lệ ghi các dòng `legal.consents` với độ dài `ip_hash = 64` (hex SHA-256).
  - `scripts/e2e-demo2.mjs` trên staging hoàn tất xác thực email, đăng nhập, lấy báo giá `350.000 ₫` / `890.000 ₫` và giữ chỗ `PQ-ACNQPH9H` kèm `acceptedDocs`; bước checkout kế tiếp của script dừng ở `400 provider_required` do môi trường staging bật đồng thời `mock` và `vnpay` từ `TASK-R-2` (ngoài phạm vi R-4).
- Bộ ảnh chụp giao diện thực tế trên staging ở khung nhìn mobile `390px` (không tràn ngang, tiếng Việt `vi`) tại [`reports/screenshots/r-4/`](./screenshots/r-4):

| Màn hình (`vi`, `390px`)        | Nội dung đã xác minh                                                                                                    | Tệp ảnh                                                                            |
| :------------------------------ | :---------------------------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------- |
| Chính sách bảo mật (đầu trang)  | Banner vàng **"Bản nháp — chờ luật sư xem xét"**, thông tin phiên bản v1, lịch sử phiên bản, tự điền biến công ty demo  | [`legal-privacy-390px.png`](./screenshots/r-4/legal-privacy-390px.png)             |
| Chính sách bảo mật (cuối trang) | Banner **Chỉ sử dụng cookie thiết yếu** kèm nút Đã hiểu & footer đủ 6 liên kết tài liệu pháp lý                         | [`legal-footer-cookie-390px.png`](./screenshots/r-4/legal-footer-cookie-390px.png) |
| Đăng ký (`/vi/sign-up`)         | Ô tích bắt buộc **"Tôi đã đọc và đồng ý với Điều khoản sử dụng và Chính sách bảo mật."**, nút gửi khóa khi chưa tích    | [`signup-consent-390px.png`](./screenshots/r-4/signup-consent-390px.png)           |
| Đặt chỗ (`/vi/book/...`)        | Ô tích đồng ý Điều khoản sử dụng, Chính sách hủy tour / hoàn tiền và Chính sách bảo mật; nút giữ chỗ khóa khi chưa tích | [`booking-consent-390px.png`](./screenshots/r-4/booking-consent-390px.png)         |
| Quản trị (`/vi/admin/legal`)    | Khung xem trước HTML đã chặn XSS (tự thay `{{company.*}}`) và khung so sánh khác biệt dòng `+`                          | [`admin-legal-diff-390px.png`](./screenshots/r-4/admin-legal-diff-390px.png)       |

---

## 4. Kết quả kiểm tra tự động sau chỉnh sửa cuối

- `git diff --exit-code pnpm-lock.yaml`: **0 thay đổi** (không thêm dependency mới).
- `pnpm format:check`: **Pass** toàn bộ workspace & `tools`.
- `pnpm lint`: **Pass** 0 lỗi trên 7 packages + `tools`.
- `pnpm lint:boundaries`: **Pass** (`no dependency violations found`, 205 modules, 1119 dependencies).
- `pnpm typecheck`: **Pass** toàn bộ packages & apps (`next typegen && tsc --noEmit`).
- `pnpm --filter @internationalota/db exec drizzle-kit check`: **Pass** (schema và migration `0026`/`0027` đồng bộ hoàn toàn).
- `pnpm test`: **Pass** toàn bộ (`packages/shared` 4 files / 10 tests, `packages/i18n` 2 files / 21 tests, `apps/api` 23 files / 179 tests, `apps/web` 6 files / 32 tests bao gồm AST check không literal JSX, `tools` 1 file / 16 tests, cùng `packages/time` / `packages/money` / `packages/db`).
- `APP_ENV=test FAULT_INJECTION=1 pnpm test:failure-scenarios`: **Pass** (8 test files / 18 tests).
- `pnpm build`: **Pass** (build thành công gồm các route mới `/[locale]/legal/[doc]`, `/[locale]/legal/[doc]/versions`, `/[locale]/admin/legal`).
- `pnpm audit --prod --audit-level high`: **Pass** (0 lỗ hổng mức high/critical; 1 moderate).
- `pnpm licenses:check`: **Pass** (473 package licenses hợp lệ).
