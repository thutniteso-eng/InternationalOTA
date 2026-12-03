# TASK-R-3 Report — Admin Console: Suppliers, Tours, Prices, Policies & Departures

## 1. Phạm vi triển khai (`TASK-R-3`)

### 1.1 Scope A — API Hardening, Fail-Closed Admin Audit & Domain Guards

- **Shared & Time/Money Foundations:**
  - [`packages/shared/src/index.ts`](../packages/shared/src/index.ts): mở rộng `AdminAuditAction` với đầy đủ 14 hành động ghi: `supplier_create`, `supplier_update`, `supplier_suspend`, `supplier_reactivate`, `product_create`, `product_update`, `product_translation_upsert`, `product_images_replace`, `product_publish`, `product_archive`, `price_list_create`, `policy_create`, `departures_generate`, `departure_update`.
  - [`packages/time/src/time.ts`](../packages/time/src/time.ts): bổ sung `todayInTimeZone(tz, instantUtc?)` phục vụ kiểm tra ngày khởi hành quá khứ theo múi giờ sản phẩm.
  - [`packages/money/src/money-input.ts`](../packages/money/src/money-input.ts) & [`packages/money/test/money.spec.ts`](../packages/money/test/money.spec.ts): bổ sung `parseFormattedMoneyInput(raw, currency)` dùng số nguyên `bigint`, hỗ trợ nhập có dấu phân cách nhóm (`"1.250.000"`, `"1,250,000"`), từ chối số thập phân cho `VND` (`{ ok: false, error: 'fractional' }`), tuyệt đối không dùng `parseFloat`.
- **Fail-Closed Transactional Admin Audit & `GET /admin/audit`:**
  - [`apps/api/src/common/ports/admin-audit.helper.ts`](../apps/api/src/common/ports/admin-audit.helper.ts): mọi thao tác ghi trên Supply, Catalog, Pricing và Inventory đều yêu cầu `ADMIN_AUDIT_PORT` và ghi audit log trong cùng transaction; nếu thiếu `ADMIN_AUDIT_PORT`, request fail-closed với `503` và rollback transaction.
  - Bổ sung endpoint `GET /admin/audit` ở module `ops` để truy xuất nhật ký thao tác admin theo actor, action và entity.
- **RBAC Phân Quyền Rõ Ràng (`admin` vs `operator`):**
  - Chỉ role `admin` được phép tạo/tạm ngưng/kích hoạt lại nhà cung cấp (`POST /admin/suppliers`, `suspend`, `reactivate`); role `operator` nhận `403 Forbidden`.
  - Cả `admin` và `operator` đều được phép đọc và thực hiện các thao tác quản trị catalog, pricing, policies, inventory, supply read/update.
- **Guard L5, Preview Khởi Hành, Slugify, Reference & Image Check:**
  - Từ chối `fromDate < todayInTimeZone(productTimezone)` (`422`) và `> 24` khung giờ `localTimes` (`422`) khi tạo/xem trước lịch khởi hành (`inventory.service.ts`).
  - Hỗ trợ xem trước lịch khởi hành ở cả hai route `POST /admin/products/:id/departures/preview` và `POST /admin/inventory/products/:productId/departures/preview`.
  - Bổ sung `GET /admin/slugify` (nhận `productId` hoặc `excludeProductId` để kiểm tra khả dụng), `GET /admin/reference` (trả về danh mục tham chiếu thành phố/múi giờ/tiền tệ/ngôn ngữ), lọc tìm kiếm trên `GET /admin/products?q=`, từ chối số lẻ VND khi tạo bảng giá, và kiểm tra `HEAD` không chặn khi `PUT /admin/products/:id/images` (trả danh sách cảnh báo cho các URL không hợp lệ/không phản hồi).
  - Test tích hợp [`apps/api/src/modules/catalog/admin-catalog-ops.spec.ts`](../apps/api/src/modules/catalog/admin-catalog-ops.spec.ts) bao phủ fail-closed `503` + rollback, 14 audit actions, RBAC, L5, preview parity, slugify, reference, HEAD warnings và fractional VND.

### 1.2 Scope B — Admin Console Web (`/[locale]/admin/...`, Song ngữ `vi`/`en`, Không `window.alert`/`confirm`)

- **API Client & Navigation:**
  - [`apps/web/src/lib/admin-catalog-api.ts`](../apps/web/src/lib/admin-catalog-api.ts): client gọi đầy đủ endpoints nhà cung cấp, tour, bản dịch, hình ảnh, bảng giá, chính sách hủy, xem trước/tạo/cập nhật lịch khởi hành và audit.
  - Gắn liên kết điều hướng mới trong [`AdminShell.tsx`](../apps/web/src/components/admin/AdminShell.tsx), [`AdminDashboardClient.tsx`](../apps/web/src/components/admin/AdminDashboardClient.tsx), [`AdminBookingDetailClient.tsx`](../apps/web/src/components/admin/AdminBookingDetailClient.tsx) và cập nhật [`globals.css`](../apps/web/src/styles/globals.css) (trong đó có độ tương phản tab `.adminTabButtonActive` với `--brand: #0b5b6b`).
- **Trang Quản Trị Nhà Cung Cấp & Danh Sách Tour:**
  - `/[locale]/admin/suppliers` ([`AdminSuppliersClient.tsx`](../apps/web/src/components/admin/AdminSuppliersClient.tsx))
  - `/[locale]/admin/tours` ([`AdminToursListClient.tsx`](../apps/web/src/components/admin/AdminToursListClient.tsx))
  - `/[locale]/admin/tours/new` ([`AdminNewTourClient.tsx`](../apps/web/src/components/admin/AdminNewTourClient.tsx))
- **Trình Chỉnh Sửa Tour 6 Tab (`/[locale]/admin/tours/[id]`, [`AdminTourEditorClient.tsx`](../apps/web/src/components/admin/AdminTourEditorClient.tsx)):**
  1. [`AdminTourGeneralTab.tsx`](../apps/web/src/components/admin/tour-editor/AdminTourGeneralTab.tsx): thông tin chung, liên kết OpenStreetMap, khóa múi giờ sau khi có lịch khởi hành.
  2. [`AdminTourContentTab.tsx`](../apps/web/src/components/admin/tour-editor/AdminTourContentTab.tsx): biên tập song song `vi`/`en`, gợi ý slug kèm huy hiệu kiểm tra khả dụng, trình tạo danh sách điểm nổi bật / bao gồm / không bao gồm.
  3. [`AdminTourImagesTab.tsx`](../apps/web/src/components/admin/tour-editor/AdminTourImagesTab.tsx): quản lý URL hình ảnh kèm cảnh báo kiểm tra `HEAD` từ server.
  4. [`AdminTourPricingPolicyTab.tsx`](../apps/web/src/components/admin/tour-editor/AdminTourPricingPolicyTab.tsx): nhập giá theo nhóm phân cách nguyên qua `parseFormattedMoneyInput`, lịch sử phiên bản giá, trình dựng chính sách hủy kèm xem trước câu mô tả U1 trực tiếp (`formatCancellationPolicySentences`).
  5. [`AdminTourDeparturesTab.tsx`](../apps/web/src/components/admin/tour-editor/AdminTourDeparturesTab.tsx): form sinh lịch theo khoảng ngày, bước Xem trước (`Preview`) -> Sinh lịch (`Generate`), sửa sức chứa inline, đóng/mở lại/hủy chuyến.
  6. [`AdminTourPublishTab.tsx`](../apps/web/src/components/admin/tour-editor/AdminTourPublishTab.tsx): danh sách kiểm tra trước khi xuất bản (`Publish`) và lưu trữ (`Archive`).
- **i18n & Unit Tests Web:**
  - Cập nhật khóa dịch đầy đủ trong [`packages/i18n/messages/vi.json`](../packages/i18n/messages/vi.json) và [`packages/i18n/messages/en.json`](../packages/i18n/messages/en.json).
  - Test UI trong [`apps/web/src/app/admin-catalog-web.spec.tsx`](../apps/web/src/app/admin-catalog-web.spec.tsx).

---

## 2. Kết quả chạy `scripts/e2e-admin-catalog.mjs` (Local & Staging)

### 2.1 Local (`BASE_URL=http://127.0.0.1:4301 MAILPIT_URL=http://127.0.0.1:8025`)

```text
[e2e-admin-catalog] PASS — supplier="Biển Xanh Tours (Demo)", tour="Lặn ngắm san hô Hòn Móng Tay (Demo)" (01a238d9-5e8a-7c28-beb6-404a27f6ed55), publicTotal=12, booking=PQ-V025ZK10, auditVerified=true
```

### 2.2 Staging (`BASE_URL=https://payment-lighter-varieties-pleasant.trycloudflare.com`)

```text
[e2e-admin-catalog] Departures preview: toCreate=30 toSkip=0
[e2e-admin-catalog] Generated departures: created=30 skipped=0
[e2e-admin-catalog] Public catalog tour count = 9
[e2e-admin-catalog] Customer search found slug=lan-ngam-san-ho-hon-mong-tay-demo
[e2e-admin-catalog] Booking confirmed ref=PQ-1VHWB2EG total=1780000 VND via vnpay
[e2e-admin-catalog] PASS — supplier="Biển Xanh Tours (Demo)", tour="Lặn ngắm san hô Hòn Móng Tay (Demo)" (01a238de-80dd-7d03-91dd-0ed1ca965cb6), publicTotal=9, booking=PQ-1VHWB2EG, auditVerified=true
```

---

## 3. Kết quả kiểm thử Mutation (a–d)

Tất cả 4 mutation bắt buộc đều được tiêm thử nghiệm, xác nhận bị test tiêu diệt và hoàn tác sạch trước khi kiểm chứng cuối cùng:

| Mutation | Vị trí tiêm lỗi & thay đổi | Test tiêu diệt & lỗi quan sát được | Trạng thái |
| :--- | :--- | :--- | :--- |
| **(a) Bỏ qua audit khi `product_publish`** | Comment dòng `await auditPort.recordAudit(...)` tại [`catalog.service.ts:936`](../apps/api/src/modules/catalog/catalog.service.ts#L936) | [`admin-catalog-ops.spec.ts:715`](../apps/api/src/modules/catalog/admin-catalog-ops.spec.ts#L715): `AssertionError: missing ops.admin_audit row for product_publish: expected false to be true` | Killed & reverted |
| **(b) Cho phép `operator` tạo supplier** | Đổi `@Roles('admin')` thành `@Roles('admin', 'operator')` tại [`supply-admin.controller.ts:37`](../apps/api/src/modules/supply/supply-admin.controller.ts#L37) | [`admin-catalog-ops.spec.ts:477`](../apps/api/src/modules/catalog/admin-catalog-ops.spec.ts#L477): `AssertionError: expected 201 to be 403` | Killed & reverted |
| **(c) Bỏ kiểm tra `fromDate` quá khứ** | Comment nhánh kiểm tra `fromDate < todayLocal` tại [`inventory.service.ts:448-454`](../apps/api/src/modules/inventory/inventory.service.ts#L448-L454) | [`admin-catalog-ops.spec.ts:752`](../apps/api/src/modules/catalog/admin-catalog-ops.spec.ts#L752): `AssertionError: expected 200 to be 422` | Killed & reverted |
| **(d) Parse tiền tệ bằng `parseFloat`** | Thay nhánh VND trong `parseFormattedMoneyInput` ([`money-input.ts:30-48`](../packages/money/src/money-input.ts#L30-L48)) bằng `Number.parseFloat(cleaned)` | [`money.spec.ts:411`](../packages/money/test/money.spec.ts#L411) & [`admin-catalog-web.spec.tsx:259`](../apps/web/src/app/admin-catalog-web.spec.tsx#L259): `AssertionError: expected { ok: true, amountMinor: 1n } to deeply equal { ok: true, amountMinor: 1250000n }` | Killed & reverted |

---

## 4. Ảnh chụp giao diện Staging (390px & 1280px, ngôn ngữ `vi`)

Tất cả ảnh chụp sau bản dựng cuối (đã sửa độ tương phản tab `--brand: #0b5b6b` và kiểm tra trên mobile `390px` với kết quả không tràn ngang) được lưu tại [`reports/screenshots/r-3/`](./screenshots/r-3):

| Viewport | Màn hình / Tab | Tệp ảnh |
| :--- | :--- | :--- |
| Desktop `1280px` | Tour Editor — Tab Thông tin chung (`General`) | [`01-tour-editor-general-1280.png`](./screenshots/r-3/01-tour-editor-general-1280.png) |
| Desktop `1280px` | Tour Editor — Tab Nội dung song ngữ `vi`/`en` + `Slug khả dụng` | [`02-tour-editor-content-1280.png`](./screenshots/r-3/02-tour-editor-content-1280.png) |
| Desktop `1280px` | Tour Editor — Tab Giá & Chính sách (Form giá) | [`03-pricing-policy-form-1280.png`](./screenshots/r-3/03-pricing-policy-form-1280.png) |
| Desktop `1280px` | Tour Editor — Tab Giá & Chính sách (Lịch sử giá `v1` + Preview U1) | [`04-pricing-policy-preview-1280.png`](./screenshots/r-3/04-pricing-policy-preview-1280.png) |
| Desktop `1280px` | Tour Editor — Tab Lịch khởi hành (Sinh lịch & bảng Preview) | [`05-departures-preview-1280.png`](./screenshots/r-3/05-departures-preview-1280.png) |
| Mobile `390px` | Tour Editor — Tab Thông tin chung (`General`) | [`06-tour-editor-general-390.png`](./screenshots/r-3/06-tour-editor-general-390.png) |
| Mobile `390px` | Tour Editor — Tab Giá & Chính sách (Form nhập giá) | [`07-pricing-form-390.png`](./screenshots/r-3/07-pricing-form-390.png) |
| Mobile `390px` | Tour Editor — Tab Giá & Chính sách (Builder & Preview U1) | [`08-policy-preview-390.png`](./screenshots/r-3/08-policy-preview-390.png) |
| Mobile `390px` | Tour Editor — Tab Lịch khởi hành (Kết quả Xem trước `3 tạo mới / 27 đã có`) | [`09-departures-preview-390.png`](./screenshots/r-3/09-departures-preview-390.png) |

---

## 5. Tổng hợp kiểm chứng & CI

Chạy chuỗi kiểm chứng đầy đủ sau chỉnh sửa cuối (`TOTAL_VERIFICATION_SECONDS=223`s):

- `git diff --exit-code pnpm-lock.yaml`: **0 thay đổi** (`pnpm-lock.yaml` giữ nguyên, không thêm dependency mới).
- `pnpm format:check`, `pnpm lint`, `pnpm typecheck`, `pnpm build`, `pnpm db:generate`, `pnpm licenses:check`, `pnpm audit --prod --audit-level high`: tất cả **PASS**.
- `pnpm lint:boundaries`: **193 modules, 1044 dependencies cruised — 0 violations**.
- `pnpm test` (`APP_ENV=test`):
  - `packages/shared`: 2/2 passed (`426ms`)
  - `packages/time`: 19/19 passed (`583ms`)
  - `packages/money`: 42/42 passed (`943ms`)
  - `packages/i18n`: 21/21 passed (`828ms`)
  - `packages/db`: 24/24 passed (`3.82s`)
  - `apps/api`: 22 test files, 174/174 passed (`75.65s`)
  - `apps/web`: 5 test files, 27/27 passed (`2.89s`)
  - `tools`: 16/16 passed (`291ms`)
- `pnpm test:failure-scenarios` (`APP_ENV=test FAULT_INJECTION=1`): 8 test files (`fs-01`..`fs-08` trên cả `mock` và `vnpay`), 18/18 passed (`42.49s`).
