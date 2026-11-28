# TASK R-1 — Platform settings: company profile (placeholder) + payment-provider settings with encrypted secrets (D-020, D-024)

## OBJECTIVE
Admins can maintain the operating company's identity and the payment-provider configuration **from the admin console**, without engineers or file edits.
- The company profile starts as a clearly fictional placeholder that the Owner replaces later.
- Provider secrets (e.g. VNPay `HashSecret`) are entered in the admin UI but are **never stored or shown in plaintext**.

## BACKGROUND
Read:
- **D-020** (adapters; admin settings may enable/disable providers, order and display fees; secrets encrypted at rest with a key from env, admin-only, audit-logged, masked; each payment attempt snapshots the provider config version);
- **D-024** (placeholder company; VNPay treated as registered; VPS/domain later);
- P2-05 `PaymentProvider` registry and `payment_attempts.provider_config_snapshot`;
- P2-10 `ADMIN_AUDIT_PORT` (fail-closed) and the admin web shell;
- P1-10 redaction;
- P2-08 email templates;
- P2-09 web footer/layout.

## SCOPE
### A. Module `settings` (new schema, forward-only migration)
- **`settings.company_profile_versions`** (insert-only; the current profile is the latest version):
  - columns: `version`, `legal_name`, `trade_name`, `tax_code`, `business_registration_no`, `address`, `phone`, `email`, `website`, `representative_name`, `travel_licence_no` (nullable), `ecommerce_registration_no` (nullable), `is_placeholder boolean`, `created_by`, `created_at`;
  - seeded v1 (migration or seed) with a **fictional** placeholder:
    - legal name `Công ty TNHH Du lịch Đảo Ngọc (Demo)`, trade name `Dao Ngoc Travel (Demo)`;
    - tax code `0000000000`, address `Phú Quốc, Kiên Giang (Demo)`;
    - email `contact@daongoc.demo.invalid`;
    - `is_placeholder = true`.
- **`settings.payment_provider_versions`** (insert-only; per-provider current = latest):
  - columns: `provider` (`mock` | `vnpay`), `version`, `enabled`, `display_order`, `environment` (`sandbox` | `production`), `config jsonb` (non-secret, e.g. `tmnCode`, `paymentUrl`, `apiUrl`), `secret_ciphertext bytea NULL`, `secret_key_id text NULL`, `secret_last4 text NULL`, `created_by`, `created_at`.
- **Encryption:**
  - AES-256-GCM via `node:crypto` (no new dependency) with a random 12-byte IV per record; store IV + tag + ciphertext;
  - key from env `SETTINGS_ENCRYPTION_KEYS`, a JSON map `{ keyId: base64(32 bytes) }` plus `SETTINGS_ACTIVE_KEY_ID`;
  - boot fails in `production` if they are missing or invalid; local/test/staging generate or require them via `staging-up.sh` (never committed);
  - script `pnpm settings:rotate-key` re-encrypts the current versions under the active key as new versions (audited).
- **Public API** (`settings/index.ts`):
  - `getCompanyProfile()`;
  - `getEnabledPaymentProviders()` (ordered, non-secret);
  - `resolveProviderCredentials(provider)`: server-only, returns a decrypted secret **plus** `configVersion`; never logged; used by payment adapters;
  - `getProviderConfigSnapshot(provider)` for `payment_attempts.provider_config_snapshot`, which now includes `configVersion` and never secrets.
- **Wiring into payments:** checkout uses `getEnabledPaymentProviders()`. If more than one is enabled, `POST /bookings/:reference/checkout` accepts `provider`; if one, it is the default; if none, 503 `no_provider`. The Mock adapter remains refused in production (D-020).

### B. Admin API + web (role **admin** only for writes; operator may read non-secret settings)
- **Company profile:** view and edit (creates a new version), with a field-level history list.
- **Payment providers:** list, enable/disable, display order, environment, non-secret config, and **write-only** secret fields.
  - The UI shows `•••• 1a2b` (last 4) and "Replace secret". The API never returns ciphertext or plaintext.
- Every write is audited through `ADMIN_AUDIT_PORT` (fail-closed). The audit `reason` is required for provider changes.
- In-page confirmations only (no `alert`/`confirm`); vi/en; DEMO banner.

### C. Use of the company profile
- Web footer on all customer pages: legal name, tax code, address, contact; "(Demo)" stays visible while `is_placeholder = true`.
- Email footer (P2-08 templates): legal name, address, contact.
- A `GET /public/company` read-only endpoint for the web.

## OUT OF SCOPE
The VNPay adapter itself (R-2), legal pages (R-4), multi-company/tenant, invoice issuance.

## ACCEPTANCE CRITERIA
1. **No plaintext anywhere:**
   - after saving a secret `S3cr3t-…`, a raw dump of `settings.*` (`pg_dump --data-only` for the schema) does not contain the plaintext or its base64;
   - API responses, logs (redaction test) and audit rows do not contain it;
   - only `last4` is visible.
2. **Crypto correctness:**
   - decrypt(encrypt(x)) = x;
   - a tampered ciphertext or tag → decryption error (no partial plaintext);
   - each version uses a distinct IV;
   - key rotation re-encrypts, and the old key can be removed afterwards (test with 2 keys).
3. **Production guard:** missing or invalid `SETTINGS_ENCRYPTION_KEYS` in production → boot fails with a clear message; Mock provider enabled in production → refused (both tested).
4. **Versioning:**
   - every change creates a new version;
   - UPDATE/DELETE/TRUNCATE are blocked by triggers (raw SQL test);
   - `payment_attempts.provider_config_snapshot.configVersion` equals the version current at checkout, and later changes don't alter existing attempts.
5. **Access:** operator → 403 on writes; customer → 403; anonymous → 401; audit rows exist for each write, and the write rolls back when audit is unavailable.
6. **Checkout:**
   - with mock+vnpay enabled, the `provider` param is required and validated;
   - with only mock enabled, the default applies;
   - with all disabled → 503 `no_provider`.
   (The VNPay adapter may still be a stub that reports `not_configured` until R-2.)
7. **Web:** the footer shows the placeholder company with "(Demo)"; editing the profile in admin updates the footer; secret fields are write-only (Vitest).
8. **Mutation evidence** (each kills ≥ 1 test):
   - (a) store the secret unencrypted;
   - (b) reuse a fixed IV;
   - (c) return the secret from the API;
   - (d) skip the audit;
   - (e) skip the config-version snapshot.
   Also `lint:boundaries`, fresh clone + CI green, staging migrate + key wiring, and 390/1280px screenshots of both admin pages.

## DELIVERABLES
Branch `task/R-1-platform-settings`, PR `[R-1] Platform settings + encrypted provider secrets`, report `reports/TASK-R-1-report.md` and `git ls-remote` proof.
