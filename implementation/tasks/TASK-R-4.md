# TASK R-4 — Legal & policy pages (versioned, lawyer-review drafts) + recorded customer consent

## OBJECTIVE
The website carries the policy pages a Vietnamese travel e-commerce site needs. The text is **marked as a draft pending lawyer review**, fills in the company details from settings (R-1), is editable and versioned in admin, and is published with an effective date.

Each booking and each sign-up records **which version** of the terms, privacy policy and cancellation policy the customer accepted.

Claude/Antigravity are **not lawyers**: the delivered texts are structured drafts for the Owner's lawyer to review, never presented as final legal advice.

## BACKGROUND
Read:
- D-004 (merchant model still open), D-024 (placeholder company);
- R-1 `getCompanyProfile()`;
- P2-03 policy snapshot (`quote_snapshot.rules`);
- P2-09 sign-up and booking contact step;
- P2-10 audit (fail-closed).

**Legal context to reflect in the draft headings** (cite, don't interpret):
- Personal Data Protection Law **No. 91/2025/QH15**, effective **1 Jan 2026**;
- Decree **356/2025/NĐ-CP**, which guides it and **replaces Decree 13/2023/NĐ-CP** from 1 Jan 2026;
- Decree **330/2026/NĐ-CP**, administrative sanctions for cybersecurity and personal-data-protection violations, effective 19 Aug 2026;
- E-commerce Law **122/2025/QH15** + Decree **248/2026/NĐ-CP** (platform obligations; see D-004 notes).

## SCOPE
### A. Module `legal` (new schema, forward-only)
- `legal.documents`:
  - `doc_type` CHECK IN (`terms`, `privacy`, `cancellation_refund`, `payment`, `complaints`, `operating_rules`);
  - `version`, `locale` (`vi`/`en`), `title`, `body_markdown`, `status` (`draft` | `published`), `effective_from timestamptz NULL`, `is_lawyer_reviewed boolean DEFAULT false`, `created_by`, `created_at`;
  - insert-only (versions); **publishing** is a guarded transition `draft → published` that sets `effective_from` (≥ now).
  - The current document is the latest `published` version with `effective_from ≤ now()`.
- `legal.consents` (insert-only): `subject_type` (`user` | `booking`), `subject_id`, `doc_type`, `doc_version`, `locale`, `accepted_at` (DB clock), `ip_hash` (SHA-256 with a server pepper; never the raw IP), `user_agent_hash`.
- **Markdown rendering:** a small, safe renderer written in-repo. It supports headings, paragraphs, lists, bold/italic and links (https/mailto only, `rel="noopener nofollow"`), and **escapes all HTML**; no raw HTML passthrough. Test it with an XSS corpus. No new dependency.
- **Placeholders** in the markdown, resolved at render time from the R-1 company profile: `{{company.legal_name}}`, `{{company.tax_code}}`, `{{company.address}}`, `{{company.email}}`, `{{company.phone}}`, `{{company.website}}`, `{{company.travel_licence_no}}`, `{{company.ecommerce_registration_no}}`. An unknown placeholder means publish is rejected (422).

### B. Seed drafts (vi + en), all `is_lawyer_reviewed = false`
Each document starts with a visible banner: "Bản nháp — chờ luật sư xem xét" / "Draft — pending legal review". The drafts are structured as below (headings plus short neutral placeholder text; no invented legal claims):
1. **Điều khoản sử dụng / Terms of use:** parties and roles (platform vs supplier; text references D-004 as "to be confirmed"), account, booking contract formation, prices and taxes, changes and cancellations (link to policy), liability, governing law (Vietnam), dispute resolution.
2. **Chính sách bảo mật / Privacy policy:** controller identity (company placeholders); data categories collected (account, contact, booking, payment reference; **no card data stored**); purposes and legal basis (consent / contract performance); processors (payment gateway, email); retention; data-subject rights per Law 91/2025 Art. 4 (to know, consent/withdraw, access, rectify, erase, restrict, object, complain); cross-border transfer statement; contact for requests; cookies (essential only today).
3. **Chính sách hủy & hoàn tiền / Cancellation & refund:** the general rule that each tour shows its own rules at booking (rendered via the U1 formatter example); supplier rejection and weather → 100%; refund method and timing ("N business days", configurable).
4. **Chính sách thanh toán / Payment:** supported methods (VNPay; Mock in non-production only, hidden in production), currency VND, no card data stored by us, failed and duplicate payment handling (auto-refund).
5. **Giải quyết khiếu nại / Complaints:** channels (company placeholders), response timelines as placeholders.
6. **Quy chế hoạt động / Operating rules (platform):** an outline only, with an explicit note "required if registered as an e-commerce platform; depends on D-004".

### C. Web
- Public pages `/{locale}/legal/{doc}` show the current version, "Effective from …" and the version number. The footer links all 6 pages. Version history is at `/{locale}/legal/{doc}/versions`.
- **Sign-up:** a required checkbox "I agree to the Terms and the Privacy policy" (links). Record consents for both documents with versions; the server rejects sign-up without it.
- **Booking contact step:** a required checkbox "I agree to the Terms, the cancellation policy of this tour, and the Privacy policy". Record consents for `booking` (terms, privacy, cancellation_refund, plus the tour policy version already in `quote_snapshot`). The server rejects `POST /bookings` without `acceptedDocs` matching the **current** versions (409 `legal_version_changed` if a newer version was published meanwhile, with the new versions).
- **Cookie notice:** a small dismissible banner stating essential cookies only. No tracking is added.

### D. Admin
`/{locale}/admin/legal`:
- list per doc and locale; edit (creates a draft version);
- preview (with placeholders resolved);
- a diff against the current version (simple line diff written in-repo);
- **Publish** with an effective date and a reason, audited and **admin-only**;
- a toggle "Lawyer reviewed" (admin-only, audited). While false, the draft banner is shown on the public page.

## OUT OF SCOPE
Actual legal advice and final texts; cookie analytics/consent management for tracking; e-signatures; data-subject-request automation (manual via email for now; an export/erase workflow is a later task).

## ACCEPTANCE CRITERIA
1. **Versioning:** UPDATE/DELETE/TRUNCATE are blocked; publish only moves `draft → published`; the current version resolves by `effective_from`, and a future-dated version is not current until its time (test with a DB clock offset).
2. **XSS:** the renderer escapes a corpus (`<script>`, `javascript:` links, `onerror`, data URIs, nested markdown/HTML mixes) with zero executable output (snapshot test).
3. **Placeholders:** they resolve from the company profile; an unknown placeholder → 422 on publish; changing the company profile updates the rendered pages without a new legal version.
4. **Consent:**
   - sign-up without consent → 422;
   - booking without `acceptedDocs` → 422;
   - booking with stale versions → 409 `legal_version_changed`;
   - consents are stored with versions, and with hashed IP/UA only (no raw IP in the DB; test);
   - the booking detail (admin) shows the accepted versions.
5. The 6 documents × 2 locales are seeded, each showing the draft banner, linked from the footer, and the cookie notice works (Vitest).
6. **Access and audit:** publish and the lawyer-reviewed toggle are admin-only and audited (fail-closed); operator → 403.
7. **Mutation evidence** (each kills ≥ 1 test):
   - (a) render raw HTML;
   - (b) skip the consent check on booking;
   - (c) store the raw IP;
   - (d) resolve "current" ignoring `effective_from`.
   Also the failure suite stays green, `lint:boundaries`, fresh clone + CI green, and screenshots (vi, 390px) of the privacy page, the sign-up consent, the booking consent and the admin diff/preview.

## DELIVERABLES
Branch `task/R-4-legal`, PR `[R-4] Legal pages + recorded consent`, report `reports/TASK-R-4-report.md` and `git ls-remote` proof.
