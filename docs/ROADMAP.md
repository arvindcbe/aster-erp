# Aster v3 ("Neon") — Phased Vertical-Slice Implementation Roadmap

| | |
|---|---|
| **Status** | Proposed Delivery Plan (no application code implemented yet) |
| **Date** | 2026-12-08 |
| **Branch** | `doc-aster-v3-design-by-neon` |
| **Companion Documents** | [ARCHITECTURE.md](./ARCHITECTURE.md) · [SCHEMA.md](./SCHEMA.md) |
| **Target Horizon** | 14 weeks across 5 phases (0 through 4), delivered as vertical slices |

---

## 1. Delivery Philosophy & Vertical-Slice Contract

Aster v3 is built as **end-to-end vertical slices** rather than horizontal layers (no "4 weeks of schema-only followed by 4 weeks of UI"). Every slice delivers:

1. **PostgreSQL + Drizzle Slice**: Migration tables, `CHECK` constraints, composite FKs, and RLS policies verified on a real PostgreSQL instance (Neon branch in CI or Testcontainers locally).
2. **Domain Service + Server Actions**: Typed Zod validation, `withTenantTransaction()`, `Idempotency-Key` guard, role/step-up authorization, and hash-chained `audit_logs` emission.
3. **Next.js App Router UI**: Responsive desktop and tablet screens built with `shadcn/ui` and Tailwind CSS, enforcing server-side price redaction for `FURNACE_OPERATOR`.
4. **Automated Regression Proof**: Vitest integration tests (including negative security/constraint tests) and Playwright E2E tests on desktop (`1280×800`) and floor-tablet (`800×1280` / `390×844`) viewports before the slice merges.

### Vertical-Slice Dependency Flow

```mermaid
flowchart LR
    P0["Phase 0: Foundation<br/>Next.js, Auth/PIN, RLS, Audit"] --> P1A["Phase 1A: Masters<br/>Customers, Grades, Specs, Parts"]
    P1A --> P1B["Phase 1B: Recipes<br/>Multi-Step Recipes & QA Approval"]
    P1B --> P1C["Phase 1C: Receiving<br/>Primary/Secondary Intake & QR Tags"]
    P1C --> P2A["Phase 2A: Furnaces<br/>Furnaces & TUS/SAT Readiness"]
    P2A --> P2B["Phase 2B: Floor PWA<br/>Tablet QR Scan, Rush Queue & Splits"]
    P2B --> P2C["Phase 2C: Batching<br/>M:N Batching, Gate & Overrides"]
    P2C --> P2D["Phase 2D: Telemetry<br/>Cycle Milestones & CSV/PLC Logs"]
    P2D --> P3A["Phase 3A: Lab QA<br/>Hardness, Case Depth & Samples"]
    P3A --> P3B["Phase 3B: NCR & Rework<br/>Re-Temper vs Re-Heat Loops"]
    P3A --> P3C["Phase 3C: CoC PDF<br/>Multi-Batch Lineage & Verify QR"]
    P3B --> P3C
    P3C --> P3D["Phase 3D: Shipping<br/>Scale Variance Gate & DC"]
    P3D --> P4A["Phase 4A: Billing<br/>Rate Cards, GST & Surcharges"]
    P4A --> P4B["Phase 4B: Payments<br/>UPI, Cash Drawer & Tally"]
    P4B --> P4C["Phase 4C: Cutover<br/>WhatsApp, Recall & On-Prem Drill"]
```

---

## 2. Phase 0: Foundation — Monolith, Auth/RBAC, RLS & Immutable Audit (Weeks 1–2)

**Goal**: Stand up the Next.js App Router modular monolith, database isolation guarantees, authentication modes, and CI gates before writing any MES business logic.

| Item | Deliverables |
|---|---|
| **Next.js & Boundaries** | Initialize `src/app/` route groups (`(auth)`, `(office)`, `(receiving-shipping)`, `(lab)`, `(shop-floor)`, `(public)`), `output: 'standalone'`, and `eslint-plugin-boundaries` enforcing strict `src/modules/<name>` encapsulation. |
| **PostgreSQL & RLS** | Bootstrap `aster_owner` / `aster_app` roles, `app.current_tenant()`, `tenants`, `users`, `tenant_memberships`, `enrolled_devices`, `sessions`, `request_idempotency`, and `withTenantTransaction()` using `@neondatabase/serverless` WebSocket `Pool` (SaaS) / `pg.Pool` (On-Prem). |
| **Auth & Step-Up MFA** | Better Auth setup with Passkeys/WebAuthn + Password/TOTP for `ADMIN` and `METALLURGIST_QA`; Enrolled-Device (`__Host-aster_dev`) + 6-digit PIN login for `FURNACE_OPERATOR` tablets with 5-min idle auto-lock. |
| **Immutable Audit** | Implement `audit_logs` + `app.audit_hash_chain()` + `app.block_audit_mutation()` triggers and an admin chain-verification utility. |
| **Infra & Adapters** | `StorageAdapter` (`s3` + `fs`), `pg-boss` worker bootstrap, Caddyfile TLS config, and CI workflow (typecheck, boundary lint, Neon-branch/Testcontainers Vitest, Playwright). |

**Exit Gate**: Automated tests prove (1) querying any tenant table without `app.tenant_id` returns 0 rows, (2) `UPDATE`/`DELETE` on `audit_logs` throws a DB exception, and (3) a PIN login fails without an active enrolled-device cookie.

---

## 3. Phase 1: Core Master Data, Metallurgical Recipes & QR Receiving (Weeks 3–5)

**Goal**: Replace the prototype's flat strings with true metallurgical masters and launch fast, QR-tagged Primary & Secondary Express receiving.

### Slice 1A — Customers, Material Grades, Specifications & Part Masters
- **Tables**: `customers`, `customer_contacts`, `material_grades`, `customer_specifications`, `part_masters`, `number_series`.
- **Features**:
  - Pre-seed common heat-treat grades (`4140`, `8620`, `D2`, `H13`, `1045`, `17-4PH`, `SS420`) with chemistry JSONB ranges.
  - Customer Specification manager (`max_reheat_cycles`, `requires_time_temp_chart`, `requires_as_quenched_check`).
  - Part Master catalog linking `customer + grade + spec + default_recipe + max_section_thickness_mm` (explicitly **zero** per-piece billing weight fields).
  - Tally-compatible customer ledger fields + GSTIN shape/checksum validation + FY financial-year `number_series` allocator.

### Slice 1B — Multi-Step Heat Treat Process Recipes & QA Approval
- **Tables**: `process_recipes`, `recipe_steps`.
- **Features**:
  - Authoring UI for multi-step thermal cycles (`PREHEAT` -> `AUSTENITIZE` / `CARBURIZE_BOOST` / `CARBURIZE_DIFFUSE` -> `QUENCH` -> `CRYOGENIC` -> `TEMPER` 1 & 2 -> `STRESS_RELIEVE` / `ANNEAL_COOL`).
  - Target temp + `+/-` tolerances, atmosphere/carbon potential `%C`, vacuum `mbar`, quench media, max transfer seconds, `max_delay_to_next_step_min`, and `requires_lab_gate` toggle.
  - Step-up MFA approval workflow (`DRAFT` -> `APPROVED`) restricted to `METALLURGIST_QA`, backed by DB trigger locking approved recipes against silent mutation.

### Slice 1C — Primary & Secondary Express Receiving + QR Traveler Tags
- **Tables**: `receiving_receipts`, `work_orders`, `work_order_components`, `work_order_packages`, `work_order_sublots`, `work_order_sublot_components`, `file_attachments`.
- **Features**:
  - **Primary Intake**: Customer DC/PO capture, duplicate-DC protection (`receiving_dc_dedupe`), multi-line components, packaging container counts (separate from piece counts), **single combined `received_weight_kg`**, and permitted shipping weight variance.
  - **Secondary Express Intake**: 60-second counter screen for walk-in/cash/UPI jobs (mobile lookup, auto `WALK_IN` customer, photo capture).
  - Automatic creation of initial `Sublot A` (`work_order_sublots`) holding 100% of received pieces.
  - Priority selector (`STANDARD`, `RUSH`, `HOT_BREAKDOWN`) with promised-time SLA.
  - Thermal PDF generator (75×50 mm & 50×25 mm) printing **one QR tag per physical container** (`Tray 1 of 3`...) plus optional Gate Pre-Inward QR draft intake.

**Exit Gate**: Intake creates a Work Order with 4 component lines, 3 trays, and 1 combined net weight; duplicate DC submission fails with `409`; thermal QR PDF prints cleanly; no per-part weight column exists anywhere.

---

## 4. Phase 2: Furnace Batching, Split-Lot Routing & Tablet Shop-Floor View (Weeks 6–8)

**Goal**: Empower operators on the heat-treat floor with a zero-price, scan-first tablet PWA supporting multi-customer furnace batching, parallel/sequential split lots, and CQI-9 cycle logging.

### Slice 2A — Furnace Master & CQI-9 Pyrometry Calibration
- **Tables**: `furnaces`.
- **Features**: Furnace registry (Sealed Quench, Pit Carburizing, Vacuum, Gas/Plasma Nitriding, Induction, Tempering Air, Box) with `max_load_weight_kg`, usable dimensions, supported atmospheres, quench medium, `cqi9_tus_class`, and `tus_valid_until` / `sat_valid_until` calibration badges.

### Slice 2B — Mobile/Tablet Shop-Floor PWA, QR Scanning & Split-Lot Staging
- **Routes**: `(shop-floor)` PWA (`/shop-floor/queue`, `/shop-floor/scan`, `/shop-floor/split`).
- **Features**:
  - High-contrast dark UI with `>= 56 px` touch targets, `BarcodeDetector` + `@zxing/browser` camera scanner, and USB/Bluetooth HID wedge listener.
  - **Rush Queue**: Sorts `HOT_BREAKDOWN > RUSH > STANDARD`, shows promised-time SLA countdowns and overdue quench-to-temper alerts.
  - **Split-Lot Sublot Builder**: Lets operators/receiving split `Sublot A` (e.g., 200 pcs) into `Sublot A` (120 pcs) and `Sublot B` (80 pcs) while enforcing strict piece conservation (`sum(sublot_pieces) == received_qty`), with optional scale weight (`NULL` if not physically weighed).
  - Server-side price redaction verified across every `(shop-floor)` RSC prop and Server Action response.

### Slice 2C — M:N Furnace Batch Grouping, Capacity Gate & Process Overrides
- **Tables**: `furnace_batches`, `furnace_batch_allocations`, `process_overrides`.
- **Features**:
  - Operator creates a `furnace_batches` run targeting a `process_recipes` + `recipe_steps` entry and scans compatible Work Order/Sublot QR tags into the load (supporting mixed customers).
  - **Compatibility & Capacity Gate**: Server validates furnace type match, TUS/SAT currency, temperature/atmosphere/quench compatibility, non-overlap (a sublot cannot be in two `RUNNING` batches), and load capacity warning.
  - **Process Override Workflow**: When an operator requests a temperature/soak deviation, mixed-recipe load, or provisional run on an overdue furnace, the batch pauses in `LOADING` until a `METALLURGIST_QA` signs a `process_overrides` record (with mandatory justification, step-up MFA, and linked `audit_logs` ID).

### Slice 2D — Cycle Execution, Milestone Timestamps & CSV/PLC Log Ingestion
- **Tables**: `furnace_cycle_logs`.
- **Features**:
  - Single-tap cycle milestone buttons (`Cycle Start`, `Soak Start`, `Soak End`, `Quench Start`, `Quench End`, `Unload`) and `pg-boss` Quench-to-Temper hold-time alerts (`max_delay_to_next_step_min`).
  - Partial unique index `furnace_one_active_run` prevents two simultaneous `RUNNING` batches on one furnace.
  - Unload transitions sublots to `AS_QUENCHED_HOLD` (if `requires_lab_gate`), `READY_FOR_NEXT_STEP` (if more thermal steps remain, e.g., Temper 1 -> Temper 2), or `QC_PENDING` (after final step).
  - Manual summary + **CSV/PLC chart recorder upload** parsed by background worker, SHA-256 hashed, downsampled into `downsampled_time_temp_series`, and auto-flagging `qa_hold_flag = true` on soak/quench excursions.

**Exit Gate**: Multi-customer batch mixes two customers' compatible `4140` sublots; a split `8620` lot traverses `SQF-01` (Carburize+Quench) -> `TP-02` (Temper) sequentially; an unapproved temperature deviation is blocked; all prices are absent from floor network payloads.

---

## 5. Phase 3: QA Lab Testing, Rework Loops, CoC PDF & Shipping (Weeks 9–11)

**Goal**: Close the metallurgical quality loop, support controlled rework without losing traceability, issue tamper-evident CoCs, and enforce shipping weight reconciliation.

### Slice 3A — Lab Workbench, Hardness/Case-Depth & Destructive Sample Accounting
- **Tables**: `lab_instruments`, `qa_inspections`, `qa_hardness_readings`, `qa_case_depth_results`.
- **Features**:
  - Lab instrument registry (Rockwell, Vickers Microhardness, Metallograph) blocking testing on expired calibrations.
  - Stage-aware lab forms (`INCOMING`, `AS_QUENCHED`, `POST_TEMPER_INTERIM`, `FINAL_RELEASE`) supporting Rockwell/Brinell spot readings, Vickers microhardness depth traverses (auto-computing effective case depth at cutoff HV), white layer µm, and micrograph uploads.
  - **Server-computed `in_spec` and `result`**: Clients cannot force `PASS`.
  - Records `destructive_pieces_consumed` and measured `destructive_sample_weight_kg` (updating `work_order_components.destructive_sample_qty`).

### Slice 3B — NCR & Metallurgical Rework Loops
- **Tables**: `non_conformances`.
- **Features**:
  - Any `FAIL` inspection opens an NCR and locks the affected sublot (`ON_HOLD_NCR`) without blocking sibling sublots that passed.
  - `METALLURGIST_QA` chooses disposition with step-up MFA:
    - `REWORK_TEMPER_ONLY`: creates `process_overrides` for adjusted temper cycle -> routes sublot to `REWORK_TEMPER`.
    - `REWORK_FULL_REHEAT`: verifies `work_orders.rework_cycle_count < max_reheat_cycles` -> increments counter and routes sublot to `REWORK_REHEAT`; blocks if limit reached.
    - `CUSTOMER_CONCESSION_ACCEPT` / `RETURN_NON_CONFORMING`: requires customer acknowledgement upload + QA/Admin co-sign.
  - Re-inspection creates a new `qa_inspections` record linked via `supersedes_inspection_id`, preserving failed history permanently.

### Slice 3C — Certificate of Conformance (CoC) Snapshot & Public QR Verification
- **Tables**: `certificates_of_conformance`, `coc_components`, `coc_batch_lineage`.
- **Features**:
  - Enabled only once **all active sublots** of a Work Order reach `PASSED_READY` (or `SCRAPPED` via closed NCR).
  - Rolls up every contributing `furnace_batches` run (across splits and sequential temper cycles), all `process_overrides`, final lab readings, and **every `work_order_components` line** into an immutable `certified_payload_snapshot`.
  - `METALLURGIST_QA` e-signs (step-up MFA) -> renders CoC PDF (with Typst), stores `pdf_sha256`, and embeds a public verification QR (`https://<host>/verify/<public_verify_code>`).

### Slice 3D — Shipping Scale Weight-Variance Gate & Delivery Challan
- **Tables**: `shipments`, `shipment_work_orders`, `shipment_components`.
- **Features**:
  - Full-group shipping workflow for `PASSED_READY` Work Orders (plus explicit `RETURN_NON_CONFORMING` workflow referencing closed NCR).
  - Server + DB `CHECK` enforces `|dispatched_weight_kg - (received_weight_kg - destructive_sample_weight_allowance_kg)| <= tolerance_kg` and verifies `shipped_qty + destructive_sample_qty + scrap_qty == received_qty`.
  - Secondary Express pickup enforces OTP/token verification and **zero unpaid balance**.
  - Generates outward Job-Work Delivery Challan PDF quoting the customer's inward DC number/date.

**Exit Gate**: Failed hardness opens NCR, blocks shipping, allows 1st re-harden rework, blocks 2nd re-harden if `max_reheat_cycles = 1`, issues CoC PDF listing all components & batches, and rejects out-of-tolerance shipping weight at both service and DB constraint layers.

---

## 6. Phase 4: Billing, Payments, Notifications & Cutover Readiness (Weeks 12–14)

**Goal**: Monetize completed work orders via Indian GST / international invoicing, UPI & cash controls, WhatsApp customer updates, and production cutover hardening.

### Slice 4A — Rate Cards, Rush Surcharges & Invoicing
- **Tables**: `rate_cards`, `invoices`, `invoice_lines`.
- **Features**:
  - Rate resolution (`customer+process+grade` > `customer+process` > `channel+process` > `standard`), supporting `PER_KG` (strictly using `work_orders.received_weight_kg`, never derived part weights), `PER_PIECE`, `PER_LOT`, minimum furnace charges, and `RUSH`/`HOT_BREAKDOWN` surcharges.
  - Primary consolidated weekly/monthly invoicing vs. Secondary Express auto-invoice at pickup.
  - CGST+SGST vs. IGST tax calculation, gapless FY `invoice_no` (`<= 16` chars), and unique index `invoice_line_wo_process_once` preventing double billing.

### Slice 4B — Pluggable Payments (UPI Direct, Gateways, Stripe) & Cash Sessions
- **Tables**: `payments` (defined in [SCHEMA.md](./SCHEMA.md)), extended with `cash_sessions` and `payment_intents` following [aster_schema_by_claude.md](../aster_schema_by_claude.md).
- **Features**:
  - **UPI Direct**: Generates `upi://pay` dynamic QR + enforces 12-digit UTR uniqueness (`payment_utr_unique`).
  - **Razorpay / Cashfree / PhonePe** (India) and **Stripe** (international) behind `PaymentProvider` with signature-verified webhooks and polling fallback for NAT-bound on-prem plants.
  - Counter cash drawer open/close variance reconciliation and Tally XML / CSV accounting export.

### Slice 4C — WhatsApp Notifications, CQI-9 Recall Console & Cutover Drills
- **Features**:
  - Consent-checked `MessagingProvider` outbox (Meta Cloud API / BSP + DLT SMS fallback + Email CoC/Invoice delivery) with `STOP`/`START` handling and daily digest option for high-volume Primary accounts.
  - One-click **CQI-9 Furnace Batch Recall Dashboard** (executing the Section 11.1 recall query and exporting affected customers/CoCs).
  - **Cutover & Resilience Drills**: On-prem Docker Compose + `restic` backup/restore test, Neon PITR restore test, offline-LAN simulation, and k6 load test at `10×` peak (`~50 req/s`, `p95 < 300 ms`).

---

## 7. Cross-Phase Edge-Case Regression Matrix

Every scenario below must be backed by an automated Vitest (real PostgreSQL) or Playwright test before release:

| Edge Case / Invariant | Phase | Trigger Scenario | Required System & Database Behaviour |
|---|---|---|---|
| **Parallel Split Lot** | 2B / 3C | 200 pcs (`420 kg`) split into `Sublot A` (120) & `Sublot B` (80) across `FB-101` & `FB-102` | `sum(sublot pieces) == 200`; neither sublot has inferred weight; CoC lists both batches in `coc_batch_lineage` |
| **Partial Split QA Failure** | 2B / 3B | `Sublot A` passes (`60 HRC`); `Sublot B` fails (`51 HRC`) | Only `Sublot B` enters `ON_HOLD_NCR` & reworks; Work Order remains blocked from `SHIPPED` until `Sublot B` passes or closes via NCR |
| **Sequential Multi-Furnace** | 2C / 2D | `8620` gears: Carburize (`SQF-01`) -> As-Quenched Hold -> Temper (`TP-02`) | `Sublot A` blocked from Temper batch until `AS_QUENCHED` lab reading passes; CoC traces both furnaces |
| **Rework Cycle Cap** | 3B | Soft lot fails twice when `max_reheat_cycles = 1` | 1st `REWORK_FULL_REHEAT` succeeds (`rework_cycle_count = 1`); 2nd `REWORK_FULL_REHEAT` is rejected, forcing Concession/Scrap/Return NC |
| **Over-Hard Re-Temper** | 3B | Measured `50 HRC` vs `42–46 HRC` spec | `REWORK_TEMPER_ONLY` creates `process_overrides` + higher temper setpoint without consuming a full reheat cycle |
| **Rush Anti-Piggyback & Delay** | 2C / 2D | Operator scans `HOT_BREAKDOWN` `4140` lot into an `8620` carburize load, or misses 60-min quench-to-temper window | Incompatible scan blocked without `METALLURGIST_QA` `process_overrides`; `pg-boss` fires delay alert and flags batch if exceeded |
| **Destructive Sample Balance** | 3A / 3D | 100 pcs (`50.0 kg`) received; 1 pc (`0.5 kg`) cut for case depth | Shipping requires `shipped_qty = 99` and compares scale weight against `50.0 - 0.5 = 49.5 kg ± tolerance` |
| **Weight Variance Backstop** | 3D | Client bypasses UI and sends `dispatched_weight_kg` off by `> tolerance_kg` | Rejected by server **and** PostgreSQL `CHECK` constraint on `shipment_work_orders` |
| **Duplicate Dispatch / Bill / UTR** | 3D / 4A / 4B | Concurrent double-click or replay of shipping, invoicing, or UPI UTR | `shipment_wo_once`, `invoice_line_wo_process_once`, `payment_utr_unique`, and `request_idempotency` prevent duplicates |
| **Immutable Audit & Recipe** | 0 / 1B / 3C | Attempt `UPDATE`/`DELETE` on `audit_logs`, `APPROVED` recipe, or `ISSUED` CoC | Database triggers raise exception; `audit_logs` hash chain verifies intact |
| **Floor Price Redaction & RLS** | 0 / 2B | `FURNACE_OPERATOR` queries batch/WO; Tenant A queries Tenant B UUID | Zero price/rate/invoice fields in operator payloads; Tenant B query returns 0 rows (`404`) via RLS |
