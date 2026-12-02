# TASK-R-2 Report — VNPay Adapter (v2.1.0) & Protocol Simulator

## 1. Phạm vi triển khai (`TASK-R-2`)

### 1.1 Carry-over từ review `TASK-R-1` (`D` — F-a, F-b)

- **F-a (`resolveSettingsKeyRing` fail-fast cho `staging` & `production`):**
  [`settings-crypto.ts`](../apps/api/src/modules/settings/settings-crypto.ts) chỉ cho phép ephemeral key fallback ở `APP_ENV=local` hoặc `test`. Cả `staging` lẫn `production` đều từ chối khởi động nếu thiếu `SETTINGS_ENCRYPTION_KEYS` hoặc `SETTINGS_ACTIVE_KEY_ID`.
- **F-b (Độ dài bí mật tối thiểu `>= 16` ký tự):**
  Đặt `MIN_PROVIDER_SECRET_LENGTH = 16` trong [`settings-crypto.ts`](../apps/api/src/modules/settings/settings-crypto.ts) và [`settings.errors.ts`](../apps/api/src/modules/settings/settings.errors.ts) (`422 Unprocessable Entity`, `errorCode: 'settings.secret_too_short'`); `extractSecretLast4` trả về `null` nếu bí mật ngắn hơn 16 ký tự và DTO không bao giờ phơi bày `secretLast4` của bí mật ngắn.

### 1.2 Database Schema, Roles & Migration (`0025`)

- Bổ sung 4 bảng vào schema `payments` ([`packages/db/src/schema/payments.ts`](../packages/db/src/schema/payments.ts), migration [`0025_great_mystique.sql`](../packages/db/migrations/0025_great_mystique.sql)):
  - `payments.vnpay_transactions`: theo dõi `attempt_id`, `vnp_txn_ref`, `vnp_create_date`, `vnp_expire_date`, `vnp_order_info`, `last_transaction_no`, `last_response_code`, `last_transaction_status`, `last_querydr_payload`.
  - `payments.vnpay_refund_requests`: lưu `refund_id`, `vnp_request_id`, `provider_refund_ref`, request/response `querydr`/`refund` bảo đảm idempotent theo `refund_id`.
  - `payments.vnpay_sim_transactions` và `payments.vnpay_sim_refunds`: trạng thái mô phỏng giao dịch và hoàn tiền phía simulator.
- Least-privilege [`packages/db/src/roles.ts`](../packages/db/src/roles.ts): cấp `SELECT, INSERT, UPDATE` cho role `ota_app` trên 4 bảng mới.

### 1.3 VNPay Adapter v2.1.0 & Protocol Simulator (`A`, `B`, `C`)

- **Part A (`VnpayPaymentProvider`, `VnpayIpnController`, `VnpayReturnController`, Check 3 Reconciliation):**
  - [`vnpay-crypto.ts`](../apps/api/src/modules/payments/vnpay-crypto.ts): chuẩn hóa UTF-8 sang ASCII (`stripVietnameseToAscii`), mã hóa tham số kiểu form VNPay 2.1.0 (`vnpayFormEncode`), sắp xếp key chữ cái (`buildVnpayHashData`), HMAC-SHA512 (`hmacSha512Hex`), so sánh thời gian hằng (`timingSafeEqualHex`), nhân `× 100` bằng `bigint` qua `@internationalota/money` (`toVnpayAmount`), chuyển múi giờ `Asia/Ho_Chi_Minh` qua `@internationalota/time` (`formatVnpayDateGmt7`), tính `vnp_ExpireDate = min(hold_expires_at, now + 15m)`, và dựng chuỗi pipe-delimited `|`: `buildQueryDrRequestHashData`, `buildRefundRequestHashData`, `verifyMerchantApiResponseSignature`.
  - [`vnpay-payment.provider.ts`](../apps/api/src/modules/payments/vnpay-payment.provider.ts): đọc `tmnCode`, `hashSecret`, `paymentUrl`, `apiUrl` từ `SettingsService` (`503 not_configured` nếu thiếu); từ chối tiền tệ khác `VND`; lưu `lastQuerydrPayload` sau `executeQueryDr`; `getStatus` / `getCheckoutByAttemptId` phục hồi IPN bị rơi; `refund` idempotent theo `refundId` (`immediateOutcome: 'succeeded'`); chặn URL không phải HTTPS hoặc trỏ về `/vnpay-sim` / localhost khi `APP_ENV=production`.
  - [`vnpay-ipn.controller.ts`](../apps/api/src/modules/payments/vnpay-ipn.controller.ts) & [`payments.service.ts`](../apps/api/src/modules/payments/payments.service.ts#L583): `GET /webhooks/vnpay/ipn` đi qua `InboxService.receiveCanonicalizedWebhook`, dedupe theo `vnpTxnRef:vnpTransactionNo:vnpResponseCode:vnpPayDate`, yêu cầu đồng thời `vnp_ResponseCode === '00' && vnp_TransactionStatus === '00'` và đối chiếu chính xác `vnp_Amount = amountMinor × 100`.
  - [`vnpay-return.controller.ts`](../apps/api/src/modules/payments/vnpay-return.controller.ts): `GET /payments/vnpay/return` chỉ xác thực chữ ký để hiển thị và chuyển hướng về `/[locale]/bookings/[reference]/return`, tuyệt đối không sửa trạng thái đơn hàng hoặc thanh toán.
  - Check 3 reconciliation ([`payments.service.ts`](../apps/api/src/modules/payments/payments.service.ts#L1736)): làm mới `executeQueryDr` cho mọi giao dịch VNPay đã thanh toán hoặc chưa có `querydr` đạt `00/00`, đối soát hai chiều giữa `payments.payment_attempts` và `payments.vnpay_transactions.last_querydr_payload` song song với `mock_psp_transactions`.
- **Part B (`VnpaySimModule` & Staging Bootstrap):**
  - [`vnpay-sim.module.ts`](../apps/api/src/modules/vnpay-sim/vnpay-sim.module.ts), [`vnpay-sim.controller.ts`](../apps/api/src/modules/vnpay-sim/vnpay-sim.controller.ts), [`vnpay-sim.service.ts`](../apps/api/src/modules/vnpay-sim/vnpay-sim.service.ts), [`app.module.ts`](../apps/api/src/app.module.ts): `VnpaySimModule` bị loại bỏ khỏi `AppModule` ở `APP_ENV=production` và ném lỗi trong `onModuleInit` nếu bị import trực tiếp (`404` trên mọi route `/vnpay-sim/*`).
  - Hỗ trợ `GET /vnpay-sim/paymentv2/vpcpay.html` (báo `ERROR 97` khi sai chữ ký, hiển thị VND đã chia 100, ngân hàng `NCB` mặc định, 6 nút hành động), `POST /vnpay-sim/paymentv2/action` (gửi IPN GET có chữ ký kèm retry giới hạn hoặc hẹn giờ pg-boss `delayed_ipn_3m`), và `POST /vnpay-sim/merchant_webapi/api/transaction` (`querydr` & `refund` có kiểm tra/ký HMAC-SHA512 pipe-delimited và idempotent theo `vnp_RequestId`).
  - [`scripts/staging-up.sh`](../scripts/staging-up.sh) & [`apps/api/src/scripts/staging-seed-vnpay.ts`](../apps/api/src/scripts/staging-seed-vnpay.ts): tự động seed cấu hình VNPay simulator trên staging nếu chưa trỏ sang gateway thật.
- **Part C (Web & i18n):**
  - [`packages/i18n/messages/vi.json`](../packages/i18n/messages/vi.json) & [`en.json`](../packages/i18n/messages/en.json): bổ sung bản dịch VNPay & lỗi mã trả về (`24`, `51`, `11`, mặc định).
  - [`BookingDetailClient.tsx`](../apps/web/src/components/BookingDetailClient.tsx), [`settings-api.ts`](../apps/web/src/lib/settings-api.ts), [`ReturnStatusClient.tsx`](../apps/web/src/components/ReturnStatusClient.tsx), [`return/page.tsx`](../apps/web/src/app/[locale]/bookings/[reference]/return/page.tsx): tải `/api/public/payment-providers?currency=...` lọc `vnpay` cho `VND`, hiển thị lựa chọn `VNPay (ATM/QR/thẻ)` và `Mock`, trang return luôn poll API lấy trạng thái thật thay vì tin tham số query.

---

## 2. Đối chiếu tài liệu chính thức VNPay v2.1.0 & các điểm khác biệt đã ghi nhận

Trước khi triển khai, chúng tôi đã đối chiếu đặc tả chính thức VNPay API v2.1.0 (`sandbox.vnpayment.vn/apis/docs`):

1. **Định dạng ký API `querydr` & `refund` (pipe-joined cố định, nhiều trường hơn mô tả rút gọn):**
   `Pay` / `IPN` / `Return` dùng chuỗi `key=value` sắp xếp theo bảng chữ cái và form-encode nối `&`; ngược lại, API merchant (`POST /merchant_webapi/api/transaction`) nối các trường **theo thứ tự cố định bằng dấu `|`** (không sắp xếp key, không URL-encode):
   - `querydr` yêu cầu 9 trường: `vnp_RequestId|vnp_Version|vnp_Command|vnp_TmnCode|vnp_TxnRef|vnp_TransactionDate|vnp_CreateDate|vnp_IpAddr|vnp_OrderInfo`.
   - `refund` yêu cầu 13 trường: thêm `vnp_TransactionType`, `vnp_Amount` (VND × 100), `vnp_TransactionNo`, `vnp_CreateBy`, `vnp_TransactionDate` (bên cạnh các trường tóm tắt trong task spec).
   - Phản hồi của `querydr`/`refund` ký theo 13 trường cố định nối `|` (`vnp_ResponseId|vnp_Command|...|vnp_OrderInfo`), cộng thêm `|vnp_PromotionCode|vnp_PromotionAmount` nếu có mặt.
2. **Chi tiết URL-encoding trong `vnpayFormEncode` vs ví dụ mẫu Node.js & PHP của VNPay:**
   - VNPay khuyến nghị thay khoảng trắng thành `+` (`replace(/%20/g, '+')`). Ví dụ mẫu PHP dùng `urlencode()` (mã hóa cả `!*()'`), trong khi mẫu Node.js v2.1.0 dùng `encodeURIComponent(v).replace(/%20/g, '+')` (giữ nguyên `-_.~!*()'`). Adapter và simulator thống nhất dùng `encodeURIComponent().replace(/%20/g, '+')` và khớp từng byte với vector kiểm chứng OpenSSL bên dưới.
3. **Giá trị `vnp_Locale` cho tiếng Việt:**
   Tài liệu chính thức VNPay yêu cầu `vnp_Locale=vn` (không phải `vi`) cho tiếng Việt, và `en` cho tiếng Anh. Adapter ánh xạ `vi* -> 'vn'`, `en* -> 'en'`.
4. **Điều kiện thành công bắt buộc cả `vnp_ResponseCode='00'` lẫn `vnp_TransactionStatus='00'` và tách biệt Return URL:**
   Nhiều ví dụ cộng đồng chỉ kiểm `vnp_ResponseCode='00'` hoặc cập nhật đơn hàng ngay ở `vnp_ReturnUrl`. Theo spec VNPay và `TASK-R-2`, một giao dịch chỉ thành công khi **cả hai** `vnp_ResponseCode === '00'` và `vnp_TransactionStatus === '00'`, và `vnp_ReturnUrl` chỉ mang tính hiển thị.
5. **Ứng xử lặp lại IPN trên đơn thất bại (`24`/`51`) và thanh toán đúp (`double_payment`):**
   - Khi nhận IPN lặp lại cho một attempt đã ghi nhận thất bại đúng số tiền (không phải lỗi `amount_mismatch`), handler trả `{ RspCode: '00', Message: 'Confirm Success' }` theo bảng trạng thái IPN trong `TASK-R-2.md` để VNPay ngừng retry IPN thay vì giữ `02`.
   - Khi giao dịch thứ 2 (`attempt #2`) thành công trên booking đã `confirmed` bởi giao dịch trước, attempt thứ 2 chuyển sang `refund_required` để hoàn tiền tự động (`double_payment`), trong khi IPN trùng trên cùng một `attempt` đã terminal vẫn trả `{ RspCode: '02', Message: 'Order already confirmed' }`.

---

## 3. Vector chữ ký chuẩn xác (OpenSSL-verified)

Vector cố định được kiểm chứng cả trong [`vnpay.spec.ts`](../apps/api/src/modules/payments/vnpay.spec.ts#L70-L122) và qua OpenSSL CLI:

- **HashSecret thử nghiệm:** `VNPAYTESTSECRETKEYR2VNPAY1234567890`
- **Tham số đầu vào:** `vnp_Amount=125000000` (`1_250_000n × 100n`), `vnp_OrderInfo` sau chuẩn hóa từ `"Thanh toán PQ-VEC001 - Đặt tour Phú Quốc: Đảo Ngọc & Hòn Thơm (50%)"` -> `"Thanh toan PQ-VEC001 - Dat tour Phu Quoc: Dao Ngoc & Hon Thom (50%)"`, `vnp_CreateDate=20261205093000`, `vnp_ExpireDate=20261205094500`, `vnp_Locale=vn`, `vnp_TmnCode=STGVNPAY01`, `vnp_TxnRef=01950000000070008000000000000abc`.
- **`hashData` chuẩn sau sắp xếp key & form-encode:**

```text
vnp_Amount=125000000&vnp_Command=pay&vnp_CreateDate=20261205093000&vnp_CurrCode=VND&vnp_ExpireDate=20261205094500&vnp_IpAddr=203.113.152.10&vnp_Locale=vn&vnp_OrderInfo=Thanh+toan+PQ-VEC001+-+Dat+tour+Phu+Quoc%3A+Dao+Ngoc+%26+Hon+Thom+(50%25)&vnp_OrderType=other&vnp_ReturnUrl=https%3A%2F%2Fstaging.example.com%2Fpayments%2Fvnpay%2Freturn&vnp_TmnCode=STGVNPAY01&vnp_TxnRef=01950000000070008000000000000abc&vnp_Version=2.1.0
```

- **Kiểm chứng độc lập bằng OpenSSL (`openssl dgst -sha512 -hmac`):**

```text
SHA2-512(stdin)= b1146615e2d7f59e51484b719c27b9df25334229681f34b7ee7df8f313850da837aa7e00714444332267bf3c4d3e94931badaf1535a34e3851aaffd24418500b
```

---

## 4. Ma trận phản hồi IPN (`GET /webhooks/vnpay/ipn`)

| Tình huống kiểm thử                                              | `RspCode`   | `Message`                                     | Tác động DB & Sổ cái                                                                     | Kiểm thử (`vnpay.spec.ts`) |
| ---------------------------------------------------------------- | ----------- | --------------------------------------------- | ---------------------------------------------------------------------------------------- | -------------------------- |
| Chữ ký `vnp_SecureHash` sai / giả mạo                            | `97`        | `Invalid signature`                           | Không tạo `inbox_messages`, không đổi booking/attempt                                    | `vnpay.spec.ts:526`        |
| Không tìm thấy `vnp_TxnRef`                                      | `01`        | `Order not found`                             | Không ghi state                                                                          | `vnpay.spec.ts:543`        |
| `vnp_ResponseCode='00'` nhưng thiếu `vnp_TransactionStatus='00'` | `00`        | `Confirm Success`                             | Đánh dấu attempt `failed` (không xác nhận booking, không ghi sổ cái)                     | `vnpay.spec.ts:558-568`    |
| Sai số tiền (`1000000` thay vì `100000000`)                      | `04`        | `Invalid amount`                              | Đánh dấu attempt `failed` (`failureReason='amount_mismatch'`), booking `payment_pending` | `vnpay.spec.ts:597-608`    |
| Ngoại lệ hệ thống khi xử lý (ví dụ lỗi DB)                       | `99`        | `Unknown error`                               | Hoàn trả lỗi tạm để VNPay thử lại, không thay đổi booking/ledger                         | `vnpay.spec.ts:639`        |
| Thanh toán thất bại (`24` hủy / `51` không đủ số dư)             | `00`        | `Confirm Success`                             | Attempt `failed`, booking vẫn ở `payment_pending` để thử lại trước khi hết hạn           | `vnpay.spec.ts:672-677`    |
| Thành công hợp lệ (`00/00`, 5 request đồng thời)                 | `00` / `02` | `Confirm Success` / `Order already confirmed` | Đúng **1** `inbox_messages`, **1** booking `confirmed`, **1** cặp bút toán ledger        | `vnpay.spec.ts:696-715`    |
| Gửi lặp IPN sau khi đơn đã `confirmed`                           | `02`        | `Order already confirmed`                     | Idempotent no-op                                                                         | `vnpay.spec.ts:719-722`    |

---

## 5. Bảng Mutation Testing (`a`–`f`)

Mỗi mutation được tiêm trực tiếp một lượt vào mã nguồn, chạy `vitest run src/modules/payments/vnpay.spec.ts` để xác nhận bị tiêu diệt (**KILLED**), sau đó hoàn nguyên nguyên trạng và chạy lại xác nhận `4/4` test pass:

| #       | Mutation đã tiêm                                                                              | Vị trí nguồn                                                                                        | Kết quả    | Assertion bắt được lỗi (`vnpay.spec.ts`)                                                                   |
| ------- | --------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ---------- | ---------------------------------------------------------------------------------------------------------- |
| **(a)** | Bỏ sắp xếp thứ tự key tham số (`entries.sort(...)`) trong `buildVnpayHashData`                | [`vnpay-crypto.ts`](../apps/api/src/modules/payments/vnpay-crypto.ts#L133)                          | **KILLED** | `vnpay.spec.ts:114` (`expect(builtHashData).toBe(expectedHashData)`)                                       |
| **(b)** | Quên nhân 100 (`multiplyByInt(base, 1n)`) trong `toVnpayAmount`                               | [`vnpay-crypto.ts`](../apps/api/src/modules/payments/vnpay-crypto.ts#L93)                           | **KILLED** | `vnpay.spec.ts:78` (`1250000n` vs `125000000n`), `:459` (`vnp_Amount`), `:837` (xác nhận booking thất bại) |
| **(c)** | Chấp nhận `vnpResponseCode === '00'` mà bỏ qua `vnpTransactionStatus === '00'`                | [`vnpay-payment.provider.ts`](../apps/api/src/modules/payments/vnpay-payment.provider.ts#L302)      | **KILLED** | `vnpay.spec.ts:563` (`expect(attemptNoTxStatus?.status).toBe('failed')`)                                   |
| **(d)** | Trả `RspCode: '00'` khi `verifyQuerySignature` thất bại trong `handleVnpayIpn`                | [`payments.service.ts`](../apps/api/src/modules/payments/payments.service.ts#L596)                  | **KILLED** | `vnpay.spec.ts:526` (`expect(await badSigIpn.json()).toEqual({ RspCode: '97', ... })`)                     |
| **(e)** | Bỏ qua `existing?.status === 'succeeded'` và sinh `vnpRequestId` ngẫu nhiên trong `refund()`  | [`vnpay-payment.provider.ts`](../apps/api/src/modules/payments/vnpay-payment.provider.ts#L484-L493) | **KILLED** | `vnpay.spec.ts:773` (`retryRefOut.providerRefundRef` sinh ref khác thay vì tái sử dụng bản refund gốc)     |
| **(f)** | Gọi `processVerifiedOutcomeByProviderRef` từ `verifyVnpayReturnRedirect` khi xử lý Return URL | [`payments.service.ts`](../apps/api/src/modules/payments/payments.service.ts#L865)                  | **KILLED** | `vnpay.spec.ts:518` (`bookingAfterReturn?.status` bị biến thành `'confirmed'` thay vì `'payment_pending'`) |

---

## 6. Bộ 8 kịch bản Failure-Scenarios (`mock` & `vnpay`)

Toàn bộ `apps/api/test/failure-scenarios/fs-01`..`fs-08` đã được tham số hóa qua `describe.each(FAILURE_SUITE_PROVIDERS)` cho cả `'mock'` và `'vnpay'` (`APP_ENV=test FAULT_INJECTION=1 pnpm test:failure-scenarios`):

| File kịch bản                            | Nội dung kiểm chứng (`mock` + `vnpay`)                                                        | Kết quả (`mock` & `vnpay`) |
| ---------------------------------------- | --------------------------------------------------------------------------------------------- | -------------------------- |
| `fs-01-last-seat-concurrency.spec.ts`    | 50 hold tranh ghế cuối cùng + thanh toán -> đúng 1 confirmed, 49 `sold_out`, đối soát `ok`    | **PASS (2/2)**             |
| `fs-02-double-pay-click.spec.ts`         | Trùng `Idempotency-Key` và thanh toán đúp 2 key khác nhau -> tự hoàn tiền, đối soát `ok`      | **PASS (2/2)**             |
| `fs-03-duplicate-early-webhook.spec.ts`  | IPN/webhook đến sớm trước `provider_ref` + 5 bản gửi đồng thời -> dedupe thành 1 confirm      | **PASS (2/2)**             |
| `fs-04-supplier-reject.spec.ts`          | Nhà cung cấp từ chối đơn `confirmed` -> hoàn 100%, nhả chỗ, gửi mail hủy, đối soát `ok`       | **PASS (2/2)**             |
| `fs-05-crash-mid-saga.spec.ts`           | Guard `FaultInjectionModule` ở `production` + phục hồi qua 5 điểm sập cho cả `mock` & `vnpay` | **PASS (4/4)**             |
| `fs-06-hold-expiry-payment-race.spec.ts` | Đua 20 lượt giữ chỗ hết hạn cùng lúc với IPN/webhook thanh toán -> không lệch chỗ/tiền        | **PASS (2/2)**             |
| `fs-07-price-change-before-pay.spec.ts`  | Từ chối hold giá cũ `409 price_changed`, giữ chỗ theo snapshot mới & thanh toán đối soát `ok` | **PASS (2/2)**             |
| `fs-08-cancel-during-confirm.spec.ts`    | Đua 20 lượt hủy đơn đồng thời với xác nhận thanh toán -> trạng thái & sổ cái nhất quán        | **PASS (2/2)**             |

- **Tổng kết failure suite:** **8 test files passed (8), 18 tests passed (18)** trong **44.38s**.

---

## 7. Bằng chứng chạy trực tiếp trên Staging (`vi`)

- Khởi động lại staging qua [`scripts/staging-up.sh`](../scripts/staging-up.sh):
  - Migration `0025_great_mystique.sql` áp dụng lên PostgreSQL staging; `staging-seed-vnpay` cập nhật VNPay simulator thành `v3` (`tmnCode=STGVNPAY01`, `maskedLast4=5f2c`).
  - Public tunnel URL: `https://pastor-sublime-afford-distributor.trycloudflare.com`.
  - Xác nhận API lọc tiền tệ:
    - `GET /api/public/payment-providers?currency=VND` trả cả `vnpay` (`VNPay (ATM/QR/thẻ)`, `displayOrder: 1`) và `mock` (`Mock PSP (Demo)`, `displayOrder: 10`).
    - `GET /api/public/payment-providers?currency=USD` tự động loại `vnpay`, chỉ trả `mock`.
- Kiểm thử luồng E2E thật qua trình duyệt tiếng Việt (`/vi`):
  1. Đặt chỗ tour _Tour cano 4 đảo Nam Phú Quốc – lặn ngắm san hô_ (`950.000 ₫`, khởi hành `08:00 6 thg 12, 2026`), tạo đơn **`PQ-TFSX9XVP`**.
  2. Chọn phương thức **VNPay (ATM/QR/thẻ)** -> chuyển hướng sang `/vnpay-sim/paymentv2/vpcpay.html?...&vnp_Amount=95000000&vnp_Locale=vn&vnp_TxnRef=01a237993b8d729387e487ef880a5b3a`.
  3. Bấm **Thanh toán thành công (00)** -> simulator gửi IPN có chữ ký và chuyển hướng qua `/payments/vnpay/return` về `/vi/bookings/PQ-TFSX9XVP/return` -> poll trạng thái chuyển thành **`Đã xác nhận`**.
  4. Hủy đơn **`PQ-TFSX9XVP`** qua UI -> hệ thống hoàn tiền VNPay 100% (`950.000 ₫ · Đã hoàn tiền thành công`, `provider_refund_ref = vnpay_ref_f5b9d527564147509c3aa9a43eb44daa`).
  5. Chạy **Đối soát hằng ngày** qua Admin UI (`r2-admin@staging.local`): phiên đối soát **`01a2379a-d9a9-7ffd-9d02-f1a27c83d087`** đạt trạng thái **`ok`** (`Đạt`, `{"checks": 6, "errors": 0, "warnings": 0, "totalFindings": 0}`), bảng `payments.vnpay_transactions` xác nhận đã lưu `last_querydr_payload` (`has_querydr = t`).

### Ảnh chụp màn hình thực tế trên Staging (`vi`)

1. **Trang giả lập cổng VNPay (`/vnpay-sim/paymentv2/vpcpay.html`):**

![VNPay sandbox simulator in Vietnamese](screenshots/r-2/vnpay-sim-checkout-vi.png)

2. **Đơn đặt chỗ `PQ-TFSX9XVP` đã xác nhận qua VNPay (`/vi/bookings/PQ-TFSX9XVP`):**

![Confirmed VNPay booking PQ-TFSX9XVP](screenshots/r-2/booking-confirmed-vi.png)

3. **Kết quả đối soát Admin đạt `ok` (`0 lỗi · 0 cảnh báo`):**

![Admin daily reconciliation run ok](screenshots/r-2/admin-reconciliation-ok-vi.png)

---

## 8. Kết quả kiểm tra cục bộ, Fresh Clone & CI

### Cục bộ (sau chỉnh sửa mã nguồn cuối cùng)

- `git diff --exit-code pnpm-lock.yaml`: **PASS** (0 dependency mới).
- `pnpm format:check`: **PASS**.
- `pnpm lint`: **PASS** (toàn bộ packages, apps & `tools`).
- `pnpm lint:boundaries`: **PASS** (`192 modules, 1010 dependencies cruised`, 0 vi phạm).
- `pnpm typecheck`: **PASS**.
- `pnpm build`: **PASS**.
- `pnpm db:generate`: **PASS** (`No schema changes, nothing to migrate`).
- `pnpm licenses:check` & `pnpm audit --prod --audit-level high`: **PASS** (`473 package licenses verified successfully`; 0 lỗ hổng `high`/`critical`).
- `pnpm test` (`DATABASE_URL=... APP_ENV=test`): **PASS**:
  - `packages/money`: 2 files, 41 tests passed (`849ms`)
  - `packages/shared`: 2 files, 2 tests passed (`380ms`)
  - `packages/time`: 1 file, 19 tests passed (`551ms`)
  - `packages/i18n`: 2 files, 21 tests passed (`779ms`)
  - `packages/db`: 2 files, 24 tests passed (`3.79s`)
  - `apps/web`: 4 files, 24 tests passed (`2.54s`)
  - `apps/api` (unit + integration): 21 files, 168 tests passed (`74.15s`)
  - `tools`: 1 file, 16 tests passed (`347ms`)
- `pnpm test:failure-scenarios` (`DATABASE_URL=... APP_ENV=test FAULT_INJECTION=1`): **PASS** (8 files, 18 tests passed, `44.38s`).

### Fresh Clone & GitHub Actions CI

- _(Sẽ cập nhật kết quả Fresh Clone + URL và thời gian chạy CI ngay khi đẩy nhánh & mở PR)._
