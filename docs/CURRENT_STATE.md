# Current State — 2026-11-26

Phase: **2 — Booking core** (approved 2026-11-26, D-019). Phase 1 complete, see `reports/PHASE-1-GATE.md`.
Repo: github.com/thutniteso-eng/InternationalOTA (public, D-015). Branch protection on `main`: required checks `verify` + `security`. Claude merges accepted PRs (D-016).
Staging: Owner's WSL + Docker + Cloudflare quick tunnel (D-017), `scripts/staging-up.sh` / `staging-down.sh`; URL changes on each start.

## Phase 1 tasks (all merged)
| Task | PR |
|---|---|
| P1-01 Monorepo skeleton | #1 |
| P1-02 CI (licence + audit gates) | #2 |
| P1-03 DB foundation (Drizzle, row locks) | #3 |
| P1-04 Money / FX / time | #5 |
| P1-05 Reference data | #7 |
| P1-06 Identity (Better Auth behind own module) | #12 |
| P1-07 Idempotency-Key | #9 |
| P1-08 Outbox, pg-boss, webhook inbox | #14 |
| P1-09 Double-entry ledger (DB-enforced) | #16 |
| P1-10 Observability (logs, request id, redaction, tracing) | #18 |
| P1-11 i18n vi/en | #20 |
| P1-12 Staging + all carry-overs closed | #22 |

## Decisions
Approved/decided: D-001…D-003, D-005…D-017 (see DECISIONS.md). **Open: D-004 merchant model (legal/accounting).**
D-018: verified email required before payment. D-020: external integrations via adapters; Mock gateway + Mailpit locally.

## Open items outside code
- Real payment gateway (Owner) — deferred by D-020; P2-06 builds the Mock gateway, no longer blocked.
- Legal/accounting advice for D-004 (Owner) — blocks live sales, not development.
- Real tour data (Owner) — demo set used meanwhile (implementation/demo-data, PR #25).

## Phase 2 tasks
| Task | Status |
|---|---|
| P2-01 Catalog (suppliers, tours/activities, vi/en, search, geo) | MERGED #27 (limitations N1 supplier IN-list, N2 republish keeps published_at) |
| P2-02 Dated inventory (departures, DB-enforced capacity) | MERGED #29 (L1 tz change → P2-03; L2–L5 documented on PR) |
| P2-03 Pricing & cancellation policy (versioned, snapshot) | MERGED #31 (after R1 item-append, R2 fail-open port, R3 tz/generation race) |
| P2-09A Demo 1: demo loader + customer browse web (D-021) | MERGED #34 (UI polish U1–U4 deferred) |
| P2-04 Booking aggregate / holds | MERGED #36 (after R1 core-column lock) |
| P2-05 Checkout saga + Mock payment gateway (D-022) | MERGED #38 (after R1 currency-mismatch test) |
| P2-07 Cancellation & refunds (Mock) | MERGED #40 |
| P2-08 Email notifications (SMTP + Mailpit, D-023) | MERGED #43 (N4 at-least-once on crash window) |
| P2-09 Booking web — Demo 2 (+U2–U4) | MERGED #45 — Demo 2 live on staging |
| H-1 Hygiene: F1, N3, U5, U6 (+R1 cursor precision) | MERGED #47 |
| P2-10 Daily reconciliation + minimal admin | MERGED #51 (after R1 audit fail-closed, R2 audit tests, R3 outbox no_consumer) |
| P2-11 Failure-scenario suite + supplier reject | MERGED #53 — 8/8 scenarios green in CI |

**Phase 2 technically complete. Owner approved release-readiness track (D-024).**

| R task | Status |
|---|---|
| R-1 Platform settings + encrypted provider secrets | MERGED #56 |
| R-2 VNPay adapter + protocol simulator (+F-a, F-b) | MERGED #58 (after R1 OrderInfo charset) |
| R-3 Admin console: suppliers, tours, prices, departures | MERGED #60 (after R1 SSRF fix) |
| R-4 Legal pages + recorded consent | READY — spec in implementation/tasks |
| R-3…R-6 | planned (MASTER_ROADMAP) |


## Pause (2026-11-28 00:10 ICT)
Resolved 2026-11-28: H-1 merged. Claude's desktop control of Antigravity is OFF until the Owner decides otherwise. Next: P2-10 (admin + daily reconciliation), P2-11 (failure suite). Pending Owner: D-004 merchant model / legal advice.
