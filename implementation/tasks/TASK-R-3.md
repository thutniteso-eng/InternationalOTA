# TASK R-3 — Admin console for suppliers, tours, prices, policies and departures (D-024)

## OBJECTIVE
Staff can onboard a real supplier and put a **new tour on sale entirely from the admin console**, with no engineer and no scripts. They create the supplier, then the tour (vi/en content, location, time zone, images by URL), the price list and the cancellation policy, then generate the departures and publish. The tour is then visible publicly and bookable through Mock/VNPay.

Every write is audited.

## BACKGROUND
The admin **APIs already exist**:
- suppliers: `POST/PATCH /admin/suppliers`, suspend/reactivate, list/detail;
- products: `POST/PATCH /admin/products`, `PUT …/translations/:locale`, `PUT …/images`, publish/archive, list/detail;
- pricing: price-list and policy versions (P2-03);
- inventory: schedule generation, departure edit/close/reopen/cancel (P2-02, P2-10).

Read:
- the P2-10 admin web shell, `ADMIN_AUDIT_PORT` (fail-closed), the R-1 settings pages as UI reference;
- the P2-01 publish rules; the P2-02 limitations **L5** (generation accepts past dates and unbounded times) and the DST rule; the P2-03 validation rules (monotonic policy, no overlapping age bands, currency lock);
- P1-05 reference data (ISO 3166 countries, IANA time zones).

## SCOPE
### A. API hardening (small, only what the UI needs)
1. **Audit every write** listed above through `ADMIN_AUDIT_PORT` (fail-closed, same transaction).
   - Action names: `supplier_create`, `supplier_update`, `supplier_suspend`, `supplier_reactivate`, `product_create`, `product_update`, `product_translation_upsert`, `product_images_replace`, `product_publish`, `product_archive`, `price_list_create`, `policy_create`, `departures_generate`, `departure_update`.
   - Departure close/reopen/cancel are already audited.
2. **Role rules:** supplier create/suspend/reactivate are **admin** only. Everything else here is admin or operator.
3. **L5 carry-over:** `departures_generate` rejects `fromDate` < today in the product time zone and more than 24 `localTimes` (422 + `i18nKey`). Add **`POST /admin/products/:id/departures/preview`** with the same input, returning `{toCreate, toSkip, sample[≤10]}` without writing.
4. **Slug helper:** `GET /admin/slugify?text=&locale=` returns the ASCII slug and whether it is already taken for that locale.
5. **Image URLs:** `PUT …/images` keeps accepting only `https://` URLs. Add a server-side `HEAD` check: max 5 s, `image/*`, ≤ 10 MB. It is a warning, not blocking. Record the result and never proxy the image.

### B. Admin web (`/{locale}/admin/...`, no new deps, vi/en, in-page confirms only, DEMO banner)
1. **Suppliers:**
   - list with status filter and search;
   - create/edit (name, country select, contact email/phone, status);
   - suspend/reactivate with a reason.
2. **Tours:**
   - **List:** all statuses, filters for supplier, status, kind and text; columns for title (vi), supplier, status, next departure and price from.
   - **Editor**, in tabs:
     1. **General:** supplier, kind, region, country, location as lat/lng inputs with an "Open on OpenStreetMap" preview link, time zone select (IANA list), duration (h/min), meeting point note.
     2. **Content (vi / en side by side):** title; slug (auto-suggest via the slug helper, editable, uniqueness shown live); summary; description; highlights, inclusions and exclusions as add/remove/reorder lists.
     3. **Images:** add by https URL, alt vi/en, reorder, remove, plus the HEAD-check warning badge.
     4. **Publish:** shows the publish rule checklist (supplier active, all locales translated, location set, time zone set) and the API's exact errors, then Publish / Archive with a reason.
3. **Prices and policy** (tab on the tour):
   - **Price lists:** version history (read-only) and a "New version" form with validity from/to (product-local dates); per pax type the amount (VND input with thousands separators, converted to an integer, **never float**), min/max age and occupies seat. Shows client-side validation identical to the server rules, and displays the server's 422 messages.
   - **Cancellation policy:** a rule builder ("≥ N hours before start → X% refund"), live-sorted, which shows the customer-facing sentences (the shared U1 formatter) as a preview. Creates a new version.
4. **Departures** (tab on the tour):
   - a generator form (date range, weekdays, times, capacity, cutoff) with **Preview** (calls the preview endpoint) and then **Generate**;
   - a list or calendar of departures per range with capacity edit (it cannot go below `allocated`; the server 422 is shown), close/reopen/cancel (the existing P2-10 actions).
5. Navigation from the dashboard and from booking detail to the related tour and departure.

### C. Evidence script
`scripts/e2e-admin-catalog.mjs` (fetch only), against a running stack:
1. admin sign-in;
2. create a supplier `Biển Xanh Tours (Demo)`;
3. create the tour "Lặn ngắm san hô Hòn Móng Tay (Demo)" with vi/en content and 1 image URL;
4. create a price list (adult 890,000 / child 590,000 / infant 0) and a policy (48h → 100%, 24h → 50%);
5. preview, then generate departures for 30 days at 08:00 with capacity 20, then publish;
6. a customer finds the tour via public search `hon mong tay`, holds 2 adults, pays with **VNPay (simulator)**, and gets `confirmed`;
7. an admin audit query shows every step.

Exit 0 with a summary.

## OUT OF SCOPE
Image file upload/storage (URLs only for now), bulk import/CSV, supplier self-service portal, translations beyond vi/en, rich-text editor (plain text with line breaks), map widget.

## ACCEPTANCE CRITERIA
1. **Audit:** each write action in A1 creates exactly one audit row in the same transaction; with the audit port missing → 503 and no change (one representative test per module, plus a table test over all actions).
2. **Roles:** operator → 403 on supplier create/suspend/reactivate and allowed on the rest; customer → 403; anonymous → 401.
3. **L5:** a past `fromDate` → 422; 25 times → 422; the preview matches the subsequent generate counts exactly (test).
4. **Money input:** `"1.250.000"` (vi) and `"1,250,000"` (en) → `1250000`. Invalid or fractional VND is rejected client-side and server-side. There is no `parseFloat` in money paths (lint rule or test).
5. **Web (Vitest):**
   - the publish checklist reflects server errors;
   - slug auto-suggest plus uniqueness;
   - the policy builder sorts and previews the sentences;
   - capacity below allocated shows the server error;
   - no `alert`/`confirm`.
6. `e2e-admin-catalog.mjs` passes against local **and** staging (output in the report); the new tour appears in the public list (count 9 on staging) and the booking is confirmed via VNPay sim.
7. **Mutation evidence** (each kills ≥ 1 test):
   - (a) skip the audit on `product_publish`;
   - (b) allow an operator to create a supplier;
   - (c) drop the past-date check;
   - (d) parse money with `parseFloat`.
   Also `lint:boundaries`, fresh clone + CI green, and screenshots at 390/1280px (vi) of the tour editor tabs, the price form, the policy builder and the departure generator preview.

## DELIVERABLES
Branch `task/R-3-admin-catalog`, PR `[R-3] Admin console: suppliers, tours, prices, departures`, report `reports/TASK-R-3-report.md` and `git ls-remote` proof.
