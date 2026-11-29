# TASK R-2 — VNPay adapter (protocol v2.1.0) + VNPay protocol simulator (D-024)

## OBJECTIVE
Add a production-grade **VNPay** adapter behind the existing `PaymentProvider` port. It must pass the same checkout saga, the reconciliation checks and **all 8 failure scenarios** that the Mock passes today.

Because the Owner has asked us to treat VNPay as already registered (D-024), but no real credentials exist on this laptop, we also build a **VNPay protocol simulator** that speaks the VNPay wire protocol. It lets local/staging run end-to-end. Production simply points the configured URLs at VNPay.

## BACKGROUND
Read:
- D-020, D-022, D-024;
- R-1 settings (`resolveProviderCredentials('vnpay')`, `configVersion`);
- P2-05 (`createCheckout`, `verifyWebhook`, `getStatus`, `getCheckoutByAttemptId`, inbox dedupe, amount/currency checks, reconciliation job);
- P2-07 refunds (**adapters MUST implement refunds idempotently keyed by our `refundId`**, carry-forward from P2-11);
- P2-11 failure suite;
- P1-04 money (VND exponent 0).

**VNPay facts to implement** (verify against the official integration docs at `sandbox.vnpayment.vn/apis/docs` before coding; list any discrepancy in the report):
- **Payment URL:**
  - query parameters `vnp_Version=2.1.0`, `vnp_Command=pay`, `vnp_TmnCode`, `vnp_Amount` (= amount × 100, integer), `vnp_CurrCode=VND`, `vnp_TxnRef`, `vnp_OrderInfo`, `vnp_OrderType`, `vnp_Locale` (`vn`/`en`), `vnp_ReturnUrl`, `vnp_IpAddr`, `vnp_CreateDate` and `vnp_ExpireDate` (`yyyyMMddHHmmss` in GMT+7);
  - `vnp_SecureHash` = HMAC-SHA512(hashSecret, hashData), lowercase hex;
  - `hashData` = parameters **sorted by key**, each `urlencode(key)=urlencode(value)` joined by `&`, excluding `vnp_SecureHash` / `vnp_SecureHashType`. Use VNPay's sample encoding (form-encoding: space → `+`).
- **IPN:**
  - VNPay calls the merchant IPN URL (GET with query parameters) server-to-server;
  - the merchant must verify the signature and respond **HTTP 200 JSON** `{"RspCode":"..","Message":".."}`:
    - `97` invalid signature;
    - `01` order not found;
    - `04` invalid amount;
    - `02` order already confirmed;
    - `00` success (also for a correctly recorded failed payment);
    - `99` unknown error;
  - success means `vnp_ResponseCode = '00'` **and** `vnp_TransactionStatus = '00'`;
  - VNPay may resend IPN until it receives a proper response.
- **Return URL:** signature check for display only. Never update state from it.
- **Query (`querydr`) and refund APIs:** JSON POST to the merchant API endpoint with `vnp_RequestId`, `vnp_Command` (`querydr` / `refund`), `vnp_TransactionType` (refund `02` full / `03` partial), `vnp_TxnRef`, `vnp_TransactionDate`, `vnp_CreateBy`, `vnp_IpAddr` and a pipe-joined HMAC-SHA512 checksum. Follow the doc's exact field order.

## SCOPE
### A. `VnpayPaymentProvider`
- **Credentials:** `tmnCode`, `hashSecret`, `paymentUrl` and `apiUrl` come only from R-1 settings; the adapter is unavailable (`not_configured`) without them.
- **`createCheckout`:**
  - `vnp_TxnRef` is a deterministic short form of the attempt id (≤ 34 chars, `[A-Za-z0-9]`);
  - **VND only** (other currencies → the provider is not offered);
  - `vnp_Amount` uses bigint × 100 via the money package;
  - `vnp_ExpireDate = min(hold_expires_at, now + 15 min)` in GMT+7;
  - `vnp_OrderInfo` is ASCII-only: booking reference plus an accent-stripped tour title, ≤ 255 chars;
  - `vnp_IpAddr` is the trusted client IP from P1-12 proxy logic.
- **IPN endpoint** `GET /webhooks/vnpay/ipn`:
  - goes through the inbox. Dedupe key = signed `vnp_TxnRef` + `vnp_TransactionNo` + `vnp_ResponseCode` + `vnp_PayDate`; extend the inbox to accept GET query payloads for this provider (stored canonicalised);
  - maps outcomes to **exact** `RspCode` responses;
  - uses the same amount and currency checks and the same confirm/`refund_required` paths as P2-05.
- **Return endpoint** `GET /payments/vnpay/return`: verifies the signature (display only), then redirects to the web return page `/{locale}/bookings/{reference}/return`, which keeps polling.
- **`getStatus` / `getCheckoutByAttemptId`:** `querydr` by `vnp_TxnRef`.
- **`refund`:** the VNPay refund API, **idempotent by our `refundId`** (use it as `vnp_RequestId`; persist the request/response; a retry with the same `refundId` must not create a second refund). The refund result is finalised by the API response, plus `querydr` on reconcile.
- **Reconciliation (P2-10):** the provider check becomes provider-agnostic. VNPay uses `querydr` results stored by the job (a settlement-file import is out of scope).

### B. VNPay protocol simulator (`vnpay-sim`, refused in production like Mock)
- Served by the API under `/vnpay-sim/*`, behind basic auth on staging. It implements:
  - `GET /vnpay-sim/paymentv2/vpcpay.html`: validates the merchant signature exactly as VNPay does (`97`-style error page on a bad hash), shows the amount (÷100) and a bank picker (NCB test bank), and offers buttons **Pay**, **Cancel (24)**, **Insufficient funds (51)**, **Duplicate IPN**, **Delayed IPN (3 min)**, **Wrong amount**;
  - it sends a **signed IPN GET** to the configured merchant IPN URL, records our `RspCode`, and **retries IPN** if the response is not `00`/`02` (bounded retries) to mimic VNPay;
  - it redirects the browser to `vnp_ReturnUrl` with signed parameters;
  - `POST /vnpay-sim/merchant_webapi/api/transaction`: implements `querydr` and `refund` with checksum verification and idempotency by `vnp_RequestId`.
- On staging, R-1 settings point VNPay `paymentUrl`/`apiUrl` at the simulator with sandbox credentials generated by `staging-up.sh`. The Owner replaces them with real ones in admin later.

### C. Web
- If both providers are enabled, the booking page offers a payment-method choice: **VNPay (ATM/QR/thẻ)** and, in non-production only, **Mock**.
- The VNPay error codes from the return redirect are shown as friendly localized messages: 24 cancelled, 51 insufficient funds, 11 timeout, and others generic. Status is still taken from the API.

### D. Carry-over from R-1 review
- **F-a:** the settings key-ring ephemeral fallback is allowed only for `APP_ENV` local/test; staging and production refuse to start without `SETTINGS_ENCRYPTION_KEYS`/`SETTINGS_ACTIVE_KEY_ID` (tests).
- **F-b:** provider secrets must be ≥ 16 characters (422 `settings.secret_too_short`); `last4` is never shown for shorter values (tests).

## OUT OF SCOPE
Real VNPay credentials, OnePay, installment/token payments, settlement file import, VNPay QR-only flows, card storage.

## ACCEPTANCE CRITERIA
1. **Signature vectors:** unit tests with fixed parameters and a fixed secret assert the exact `hashData` string and `vnp_SecureHash` (a vector computed independently in the report with `openssl dgst -sha512 -hmac`). Include Vietnamese text in `vnp_OrderInfo` to prove the encoding rule (it must be stripped/ASCII), plus a space and special characters.
2. **IPN response matrix:** a bad signature → `97`; an unknown TxnRef → `01`; a wrong amount → `04` (attempt failed, not confirmed); an already confirmed booking → `02`; success → `00` and confirmed; a failed payment (24/51) → `00` with the attempt failed and the booking still payable until expiry; an exception → `99`. **No state change** on `97`/`01`/`04`/`99`.
3. **Idempotency:** the same IPN 5× concurrently → 1 confirmation and 1 ledger entry, each answered `00` or `02`; a refund retried with the same `refundId` → a single refund at the simulator.
4. **Failure suite:** the 8 `fs-*` scenarios are **parameterised** to run for both `mock` and `vnpay` (via the simulator), and all pass with reconciliation `ok`. Total CI time is under 10 min.
5. **Lost IPN:** the simulator records success but never sends IPN → `querydr` reconciliation confirms it.
6. **Production guard:** `vnpay-sim` is absent in production (404 + no module), and the adapter refuses to start in production if `paymentUrl`/`apiUrl` point to a non-HTTPS or simulator host.
7. **Return URL:** a tampered return query → an error page with no state change; a valid one → the redirect, where the status page still polls the API.
8. **Mutation evidence** (each kills ≥ 1 test):
   - (a) skip sorting the parameters;
   - (b) forget the ×100;
   - (c) accept `vnp_ResponseCode = '00'` without `vnp_TransactionStatus`;
   - (d) return `00` on a bad signature;
   - (e) a refund that is not idempotent by `refundId`;
   - (f) update state from the return URL.
9. **Staging:** a full VNPay flow via the tunnel (hold → VNPay simulator → IPN → confirmed → cancel → VNPay refund → succeeded), with reconciliation `ok`, plus screenshots (vi) of the simulator page and the confirmed booking.

## DELIVERABLES
Branch `task/R-2-vnpay`, PR `[R-2] VNPay adapter + protocol simulator`, report `reports/TASK-R-2-report.md` (doc-discrepancy list, signature vectors, IPN matrix, mutation table, staging evidence) and `git ls-remote` proof.
