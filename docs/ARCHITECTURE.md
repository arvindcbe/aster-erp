# Aster v3 ("Neon") — ERP/MES Architecture for Commercial Heat Treatment Shops

| | |
|---|---|
| **Status** | Proposed Architecture Blueprint (no application code implemented) |
| **Date** | 2026-12-08 |
| **Branch** | `doc-aster-v3-design-by-neon` |
| **Companion Documents** | [SCHEMA.md](./SCHEMA.md) (PostgreSQL DDL & ER Diagrams) · [ROADMAP.md](./ROADMAP.md) (Phased Vertical-Slice Plan) |
| **Reference Baseline** | Prototype [ER-Diagram.md](../ER-Diagram.md) · v2 Architecture [aster_architecture_by_claude.md](../aster_architecture_by_claude.md) · v2 Schema [aster_schema_by_claude.md](../aster_schema_by_claude.md) |
| **Target Profile** | Micro & small commercial Heat Treatment job shops (< 500 active customers, ~6,000 work orders/month, 5–30 staff) |
| **Processes Supported** | Hardening, Tempering, Carburizing, Carbonitriding, Nitriding, Annealing, Normalizing, Stress Relieving, Induction & Vacuum Treatment |
| **Deployment Modes** | Cloud SaaS (Neon Serverless Postgres + Next.js container) **and** Factory On-Premises (Docker Postgres + Next.js container) |

---

## 1. Executive Summary

Aster v3 ("Neon") is a lightweight, **modular-monolith ERP/MES** built on **Next.js App Router (TypeScript)**, **PostgreSQL**, **Drizzle ORM**, **Tailwind CSS**, and **shadcn/ui**. It evolves the ForgeFlow prototype and Claude's v2 commercial-ERP blueprint into a true **metallurgical Manufacturing Execution System (MES)** aligned with **ISO 9001** and **AIAG CQI-9** traceability principles—without sacrificing the speed needed for high-volume Indian/global job-shop receiving, UPI/cash counter collections, and WhatsApp status updates.

Key architectural pillars:

1. **Unified Next.js App Router Monolith (`output: 'standalone'`)**: React Server Components (RSC), TypeScript Server Actions, Route Handlers (webhooks, PDF streams, public verification), and in-process background workers ship in a single container image with **zero external stateful infrastructure** beyond PostgreSQL and S3/local filesystem object storage.
2. **Dual-Mode PostgreSQL (Neon Cloud + Factory On-Prem)**: Runs on **Neon Serverless Postgres** (with instant copy-on-write branching for CI/staging) in SaaS mode, or local **PostgreSQL 17/18** in Docker Compose on a factory mini-PC. Tenant isolation is enforced by PostgreSQL Row-Level Security (RLS) and composite foreign keys.
3. **True M:N Lot-to-Batch Traceability via Split Sublots**: A received `work_orders` group can split across multiple `furnace_batches`—both **in parallel** (e.g., 120 pieces split across two furnace runs for capacity) and **sequentially** (Sealed Quench Austenitize/Carburize -> As-Quenched Lab Check -> Temper 1 -> Temper 2)—while a single furnace batch combines compatible work orders/sublots from multiple customers.
4. **Versioned Recipes & CQI-9 Pyrometry Discipline**: `process_recipes` and ordered `recipe_steps` (temperatures, soak bounds, atmosphere/carbon potential, vacuum pressure, quench media, transfer time limits, and target HRC/HV/case-depth limits) are locked once `APPROVED`. Any furnace/recipe deviation requires a `METALLURGIST_QA`-approved `process_overrides` record linked to an immutable audit entry.
5. **Dual Intake Channels on One Core**: Retains **Primary** (regular account customers, PO/challan, credit terms, consolidated/per-shipment GST invoicing, full CoCs) and **Secondary Express** (walk-in/cash/UPI quick turnaround, 60-second counter intake, cash-drawer session control, pickup OTP/QR) on one unified Work Order and Furnace Batch engine.
6. **Immutable QA & Audit Ledger**: Every QA sign-off, hardness/case-depth result, NCR disposition, recipe override, and CoC issuance writes to a database-protected, SHA-256 hash-chained `audit_logs` ledger (`UPDATE` and `DELETE` revoked and blocked by trigger).

---

## 2. Evolution Matrix: Prototype -> Claude v2 -> Aster v3 ("Neon")

| Dimension | ForgeFlow Prototype | Claude v2 Design | Aster v3 ("Neon") Blueprint |
|---|---|---|---|
| **Application Runtime** | Vinext/React on Cloudflare Workers + D1 + R2 | Separate Fastify 5 API + React/Vite SPA | **Next.js App Router Modular Monolith** (RSC + Server Actions + Route Handlers, `output: 'standalone'`) |
| **Database & Portability** | Single JSON blob per user (`workspace.data`) in D1 | Self-managed PostgreSQL 18 | **PostgreSQL 17/18** on **Neon Serverless** (SaaS + DB branching) or **Docker Postgres** (On-Prem), via pooled connections for RLS |
| **Master Data** | Flat customer ledger + process name string | Customer ledger + flat process + default spec | **Customer Masters, Material Grades (`4140`, `8620`, `D2`, `H13`, `17-4PH`, `SS420`), Customer Specs (`AMS 2759`, `CQI-9`), Part Masters, and Versioned Multi-Step Process Recipes** |
| **Lot-to-Batch Traceability** | 1 Job : 1 Batch string | `batch_allocation` M:N without sublot state or multi-step routing | **Full M:N Sublot Routing (`work_order_sublots` + `furnace_batch_allocations`)** for parallel capacity splits, sequential thermal steps, and isolated sublot rework |
| **Furnace Telemetry** | Furnace string + batch status | `set_params` / `actual_params` JSONB | **CQI-9 Furnace Masters (TUS/SAT validity)**, cycle milestone timestamps, **Manual + CSV/PLC Time-Temperature Chart Logs** (SHA-256 verified + excursion detection) |
| **QA & Rework Loops** | Readings array + single pass boolean | `inspection` (`INCOMING`, `FINAL`) + basic NCR | **Stage-gated Lab (`INCOMING`, `AS_QUENCHED`, `POST_TEMPER_INTERIM`, `FINAL_RELEASE`)**, microhardness case-depth traverses, instrument calibration, destructive sample tracking, **`REWORK_TEMPER_ONLY` vs. `REWORK_FULL_REHEAT` (capped by `max_reheat_cycles`)** |
| **Overrides & Audit** | Activity log text array | Hash-chained `audit_log` | **Hash-chained `audit_logs` (DB-blocked mutation) + First-Class `process_overrides`** + frozen JSONB/PDF SHA-256 **Certificates of Conformance (CoC)** |
| **Intake & Payments** | DC / No DC + Cash/UPI fields | Primary + Secondary + Payment/WhatsApp plugins | **Retains Primary + Secondary Express**, UPI Direct / Razorpay / Cashfree / PhonePe / Stripe plugins, cash drawer sessions, and WhatsApp/Email outbox |

---

## 3. Non-Negotiable Domain & CQI-9 Invariants (11 Rules)

Rules 1–7 carry forward verbatim from the repository's `AGENTS.md` domain contract; Rules 8–11 extend the prototype into an ISO 9001 / CQI-9 commercial MES. Every invariant is enforced in the TypeScript domain service **and** backed by PostgreSQL constraints (`CHECK`, composite `FOREIGN KEY`, partial `UNIQUE` indexes, or triggers).

1. **Combined Group Weight Stored Once**: Customer-owned inventory is grouped at the `work_orders` level. The combined net weight (`received_weight_kg`) is stored **once** per Work Order.
2. **Component Identities & Piece Counts Preserved**: `work_order_components` preserves part descriptions, part/drawing numbers, material grades, and exact piece counts from receiving through sublot routing, CoC issuance, and shipping.
3. **Packaging Separate from Component Quantity**: `work_order_packages` (trays, boxes, gunny bags, pallets, bins, and container counts) is modeled separately from `work_order_components.received_qty`.
4. **Multi-Customer Shared Furnace Loads**: A single `furnace_batches` run may process compatible work orders/sublots from multiple customers simultaneously, preserving every customer allocation row (`furnace_batch_allocations`).
5. **Quality Gate & Weight Variance Before Shipping**: `work_orders.status = 'SHIPPED'` is impossible unless `qa_status IN ('PASSED','CONCESSION')` (enforced by DB `CHECK`). At shipping, the net dispatched weight reconciled against `received_weight_kg - destructive_sample_weight_allowance_kg` must stay within `permitted_weight_variance_kg` (enforced by server + DB `CHECK`).
6. **CoC Covers Every Component in the Group**: An issued `certificates_of_conformance` document explicitly lists every `work_order_components` line in `coc_components` and links every contributing `furnace_batches` run and final passing inspection in `coc_batch_lineage`.
7. **Never Infer Individual Part Weights**: There is **no** per-component or per-piece weight column on `part_masters` or `work_order_components`, and billing/splitting never computes `piece_count * derived_unit_weight`. If a sublot or batch is weighed on a physical scale, its `measured_sublot_weight_kg` / `measured_load_weight_kg` is recorded explicitly; otherwise it stays `NULL`.
8. **Full M:N Lot-to-Batch Traceability**: One Work Order may split across N furnace batches (parallel splits or sequential Harden -> Temper -> Stress-Relieve steps), and one Furnace Batch may hold M Work Orders/Sublots.
9. **Recipe Compatibility Gate & Approved Overrides**: Scanning a Work Order/Sublot into a Furnace Batch validates furnace capability, TUS/SAT calibration currency, recipe step type, soak temperature band, atmosphere/carbon potential, and quench medium. Incompatible mixes or temperature/soak deviations are blocked unless a `METALLURGIST_QA` user records an authenticated `process_overrides` approval.
10. **Immutable QA, Recipe & Audit Ledger**: Once `APPROVED`, a `process_recipes` revision is immutable (changes require a new `version_no`). Once `ISSUED`, a `certificates_of_conformance` row and its `certified_payload_snapshot` cannot be edited (only `REVOKED` with reason). `audit_logs` blocks `UPDATE` and `DELETE` at the database level and links every row with a SHA-256 hash chain.
11. **Shop-Floor Commercial Redaction**: `FURNACE_OPERATOR` API payloads, RSC props, and Server Action responses never include unit rates, customer credit limits, invoice totals, or payment balances—shaping occurs strictly on the server.

---

## 4. Tech Stack & Next.js App Router Architecture

### 4.1 Technology Stack & Rationale

| Layer | Choice | License | Architectural Rationale |
|---|---|---|---|
| **Framework** | **Next.js 15/16 (App Router)** + **TypeScript 5.x (strict)** | MIT | Unified SSR/RSC + Server Actions + API Route Handlers in one codebase; compiles to `output: 'standalone'` Docker image for both cloud and factory mini-PC |
| **UI & Styling** | **Tailwind CSS v4** + **shadcn/ui** + **Lucide Icons** | MIT | Directly reuses the existing Aster prototype UI component library (`components/ui/*`), accelerating delivery with accessible primitives |
| **Database** | **PostgreSQL 17/18** (**Neon Serverless** in cloud; **Docker Postgres** on-prem) | PostgreSQL | ACID transactions, composite FKs, partial unique indexes, `CHECK` constraints, `pg_trgm`, native RLS, and Neon copy-on-write DB branching for safe PR testing |
| **ORM & Migrations** | **Drizzle ORM** + `drizzle-kit` + custom SQL migrations | Apache-2.0 | Reuses prototype ORM familiarity; typed TypeScript queries while allowing hand-written SQL for RLS policies, domains, triggers, and reporting views |
| **Validation** | **Zod** | MIT | Single schema source of truth shared between React Hook Form / client forms, Server Actions, Route Handlers, and webhook parsers |
| **Auth & Sessions** | **Better Auth** (PostgreSQL adapter, passkeys/WebAuthn, TOTP, phone OTP) + custom **Enrolled-Device PIN** plugin + `@node-rs/argon2` | MIT | Self-contained (zero dependency on cloud IdPs when factory internet drops); server-side session tokens (`__Host-aster_sid`) |
| **Background Jobs** | **pg-boss** (backed by PostgreSQL) + transactional `domain_events` outbox | MIT | Eliminates Redis/BullMQ; handles CSV chart parsing, WhatsApp/Email retries, payment webhook processing, and quench-to-temper delay alerts |
| **PDF & Thermal Labels** | **Typst** (single static binary) or **@react-pdf/renderer** + `qrcode` | Apache-2.0 / MIT | Generates ISO/CQI-9 Certificates of Conformance, GST Tax Invoices, Delivery Challans, and 50×25 mm / 75×50 mm QR traveler labels without headless Chromium overhead |
| **QR Scanning** | Native `BarcodeDetector` API + `@zxing/browser` fallback + **USB/Bluetooth HID wedge** hook | MIT / Apache-2.0 | Zero-install scanning on Android shop-floor tablets and fast keyboard-wedge scanning at receiving/shipping scales |
| **Object Storage** | `StorageAdapter`: **AWS S3 / Cloudflare R2** (SaaS) or **Local Encrypted/Backed-up Filesystem** (On-Prem) | MIT | Stores incoming part photos, PLC/CSV furnace charts, micrograph images, customer concession letters, and immutable CoC PDFs |
| **Payments & Messaging** | Pluggable `PaymentProvider` (`UPI_DIRECT`, `RAZORPAY`, `CASHFREE`, `PHONEPE`, `STRIPE`) & `MessagingProvider` (`META_WHATSAPP`, `GUPSHUP`, `MSG91_SMS`, `SMTP`) | — | Keeps commercial India-first UPI/WhatsApp flows and international Stripe expansion decoupled from core MES logic |
| **Reverse Proxy / TLS** | **Caddy 2** | Apache-2.0 | Automatic TLS in SaaS and local LAN DNS-01 / internal CA HTTPS on-prem (mandatory for WebAuthn, secure cookies, and tablet camera QR access) |
| **Testing** | **Vitest** + **Testcontainers / Neon Branch** + **Playwright** | MIT / Apache-2.0 | Tests real Postgres RLS/CHECK constraints, concurrent Server Actions, and desktop + tablet viewports |

### 4.2 Critical Neon & PostgreSQL Connection Pooling Rule (RLS Compatibility)

Because Aster v3 enforces multi-tenant isolation via PostgreSQL Row-Level Security using transaction-local session GUCs (`SELECT set_config('app.tenant_id', $1, true)`), **every authenticated database read or write MUST execute inside a stateful pooled transaction** (`db.transaction(...)`).

- **In Cloud SaaS (Neon Serverless)**: Use `@neondatabase/serverless` `Pool` (WebSocket transport) or `pg.Pool` over Neon's connection pooler in **transaction-safe** mode (`set_config(..., true)` resets automatically on `COMMIT`/`ROLLBACK`). Do **not** use Neon's stateless HTTP `neon()` single-query fetch driver for tenant-scoped queries, because `set_config` local state cannot span multiple HTTP statements.
- **In On-Premises Docker**: Use standard `pg.Pool` connected directly to the local PostgreSQL 17/18 container over Docker bridge networking.
- **Long-Running Workers**: Run `pg-boss` and the transactional outbox worker either as a lightweight companion process (`node dist/worker.js`) inside the container or via `instrumentation.ts` / dedicated worker entrypoint in Compose so Next.js request latency stays decoupled from external WhatsApp/payment API calls.

### 4.3 System Context & Deployment Topology

```mermaid
flowchart LR
    subgraph Actors["Shop & External Actors"]
        ADM["ADMIN<br/>Config, Pricing & Audit"]
        QA["METALLURGIST_QA<br/>Recipes, Lab & CoC Sign-Off"]
        OPR["FURNACE_OPERATOR<br/>Tablet QR, Batching & Logs"]
        SHP["SHIPPING_RECEIVING<br/>Intake, Scale & Dispatch"]
        CUS["Customer Staff / Walk-In<br/>Portal, Verify QR & Pay"]
    end

    subgraph Core["Aster v3 Next.js Modular Monolith"]
        APP["Next.js App Router<br/>RSC + Server Actions + API"]
        WRK["In-Process / Worker<br/>pg-boss + Outbox Relay"]
        PG[("PostgreSQL 17/18<br/>Neon Cloud or Local Docker<br/>RLS + Audit Chain")]
        OBJ[("Object Storage<br/>S3/R2 or Local FS")]
    end

    subgraph Plugins["External Pluggable Integrations"]
        WA["WhatsApp Cloud API / BSP"]
        PAY["UPI Direct / Razorpay / Stripe"]
        PLC["Furnace CSV / PLC Export"]
        ACC["Tally XML / Accounting CSV"]
    end

    ADM --> APP
    QA --> APP
    OPR --> APP
    SHP --> APP
    CUS -- "Track / Verify CoC / Pay" --> APP
    PLC -- "CSV Upload" --> APP
    APP <--> PG
    WRK <--> PG
    APP --> OBJ
    WRK --> WA
    APP <--> PAY
    WRK <--> PAY
    APP --> ACC
```

### 4.4 Modular Monolith Structure & Module Boundaries

```text
aster-v3/
├─ src/
│  ├─ app/
│  │  ├─ (auth)/                  # Staff login, TOTP/Passkey setup, Tablet PIN unlock
│  │  ├─ (office)/                # Admin, Masters, Rate Cards, Invoices, Audit Ledger
│  │  ├─ (receiving-shipping)/    # Primary & Secondary intake, Scale gate, DC & CoC print
│  │  ├─ (lab)/                   # Recipe builder, Lab workbench, NCR & CoC Sign-off
│  │  ├─ (shop-floor)/            # High-contrast tablet PWA: QR scan, Batch load, Logs
│  │  ├─ (public)/                # /track/[code], /verify/[cocCode], /pay/[intentCode], /intake/[qrToken]
│  │  └─ api/
│  │     ├─ webhooks/[provider]/[integrationId]/route.ts
│  │     ├─ files/[fileId]/route.ts          # Owner + tenant permission-checked stream
│  │     ├─ pdf/coc/[cocId]/route.ts
│  │     ├─ pdf/labels/[workOrderId]/route.ts
│  │     └─ healthz/route.ts
│  ├─ modules/                    # Strict bounded contexts (enforced by eslint-plugin-boundaries)
│  │  ├─ identity/                # Auth, RBAC guard, device enrolment, step-up MFA
│  │  ├─ masters/                 # Customers, Grades, Specs, Part Masters, Number Series
│  │  ├─ recipes/                 # Versioned process_recipes, recipe_steps, approvals
│  │  ├─ receiving/               # Receipts (Primary/Secondary), work_orders, sublots, QR tags
│  │  ├─ production/              # Furnaces, TUS/SAT, batches, allocations, cycle_logs, overrides
│  │  ├─ quality/                 # Lab instruments, inspections, hardness/case depth, NCR, CoC
│  │  ├─ shipping/                # Scale variance gate, shipments, Delivery Challan
│  │  ├─ billing/                 # Rate cards, GST invoices, credit notes, payment intents & UPI/cash
│  │  ├─ notifications/           # WhatsApp/SMS/Email outbox, consent ledger, templates
│  │  └─ audit/                   # Append-only hash-chained audit_logs writer & verifier
│  ├─ plugins/                    # Compiled adapters behind @/core/interfaces
│  │  ├─ payments/{upi-direct,razorpay,cashfree,phonepe,stripe}/
│  │  ├─ messaging/{meta-whatsapp,gupshup,msg91,smtp}/
│  │  ├─ storage/{s3,fs}/
│  │  └─ accounting/{tally-xml,csv}/
│  ├─ db/
│  │  ├─ index.ts                 # Pool + withTenantTransaction() helper
│  │  ├─ schema/                  # Drizzle pgTable definitions mirroring docs/SCHEMA.md
│  │  └─ migrations/              # Drizzle + custom SQL (RLS, domains, triggers)
│  └─ components/                 # shadcn/ui primitives + QR scanner + industrial UI kit
├─ worker/                        # pg-boss worker entrypoint (outbox, CSV parser, alerts)
└─ deploy/                        # Dockerfile (standalone + Typst), compose.onprem.yml, Caddyfile
```

#### Modular Monolith Diagram

```mermaid
flowchart TB
    subgraph UI["Next.js App Router Views"]
        V_OFF["(office) Admin & Billing"]
        V_RS["(receiving-shipping) Intake & Scale"]
        V_LAB["(lab) Recipes, QA & CoC"]
        V_FLR["(shop-floor) Tablet QR & Furnaces"]
        V_PUB["(public) Verify CoC / Track / Pay"]
    end

    subgraph Modules["Domain Modules (service.ts / actions.ts / queries.ts)"]
        IDN["identity"]
        MAS["masters"]
        RCP["recipes"]
        RCV["receiving"]
        PRD["production"]
        QLT["quality"]
        SHP["shipping"]
        BIL["billing"]
        NTF["notifications"]
        AUD["audit"]
    end

    DB[("PostgreSQL (RLS + Composite FKs)")]

    UI --> Modules
    RCV --> MAS
    RCV --> RCP
    PRD --> RCP
    PRD --> RCV
    QLT --> PRD
    QLT --> RCP
    SHP --> QLT
    SHP --> RCV
    BIL --> SHP
    BIL --> MAS
    Modules --> AUD
    Modules --> DB
    NTF --> DB
```

#### Strict Module Boundary Rules (CI-Enforced)

1. Each module in `src/modules/<name>/` may contain internal `repo.ts` and `rules.ts` files, **never** imported by other modules.
2. Cross-module calls go strictly through `<module>/service.ts` (inside the caller's database transaction) or asynchronously via `domain_events` outbox messages defined in `<module>/events.ts`.
3. Only `src/modules/<name>/queries.ts` executes read-only projections for RSC pages, enforcing role-based field projection (e.g., stripping pricing for `FURNACE_OPERATOR`).
4. Every Server Action in `<module>/actions.ts` follows one mandatory pipeline: `authenticateSession()` -> `requirePermission()` -> `requireStepUpIfSensitive()` -> `parseZodInput()` -> `withIdempotencyKey()` -> `withTenantTransaction()`.

### 4.5 Authenticated Server Action & RLS Transaction Flow

```mermaid
sequenceDiagram
    autonumber
    actor U as Staff / Tablet Operator
    participant C as Caddy TLS
    participant N as Next.js Server Action
    participant G as Identity & RBAC Guard
    participant P as PostgreSQL Pool (aster_app)

    U->>C: HTTPS POST Action + __Host-aster_sid + Idempotency-Key
    C->>N: Forward request
    N->>G: Lookup session by SHA-256(token) (aster_auth / narrow lookup)
    G->>G: Verify session active, device binding (if PIN), permission & step-up MFA
    N->>P: BEGIN TRANSACTION
    N->>P: SELECT set_config('app.tenant_id', tid, true), set_config('app.user_id', uid, true)
    N->>P: Check request_idempotency(tenant_id, key)
    N->>P: Execute Drizzle queries (RLS filters tenant_id automatically)
    N->>P: Append work_order_events + domain_events + audit_logs (hash-chained)
    N->>P: COMMIT
    N-->>U: 200 OK (new version) or 409 Conflict (stale version)
```

---

## 5. Role-Based Access Control (RBAC) & Electronic Signatures

Aster v3 defines four operational roles tailored to a micro/small commercial Heat Treatment plant. Because employees in a 10-person shop often wear multiple hats, a `tenant_memberships` record stores `roles text[]`, allowing a trusted Lead Hand or Owner to hold multiple roles while preserving **segregation-of-duties (SoD) controls** on high-risk actions (e.g., `process_overrides` and `certificates_of_conformance` e-signatures always require `METALLURGIST_QA`, and an operator cannot self-approve their own furnace excursion override unless they hold `METALLURGIST_QA` and re-authenticate).

### 5.1 Role Definitions & Authentication Posture

| Role | Primary Workspace | Sign-In Requirement | Commercial Data Access |
|---|---|---|---|
| **`ADMIN`** | `(office)` & all screens | **Passkey (WebAuthn) or Password + TOTP** (mandatory MFA) | Full access: rate cards, GST invoices, credit overrides, audit log, user/device enrolment |
| **`METALLURGIST_QA`** | `(lab)` + recipe/override views | **Passkey or Password + TOTP** (mandatory MFA for ISO 9001/CQI-9 e-sign) | Redacted by default unless also holding `ADMIN` (sees specs, chemistry, hardness, curves, NCRs, CoCs) |
| **`FURNACE_OPERATOR`** | `(shop-floor)` tablet PWA | **Enrolled Device (`__Host-aster_dev`) + 6-digit personal PIN** (auto-locks after 5 min idle) | **Strictly Redacted**: sees zero prices, zero rates, zero invoice/credit status |
| **`SHIPPING_RECEIVING`** | `(receiving-shipping)` & counter | Passkey or Password (+ TOTP if tenant enforces); optional counter-PC PIN for express intake | Sees counter price list, Secondary UPI/Cash collection, and credit-block status (no full P&L or admin margin reports) |

### 5.2 Permission & Step-Up Authentication Matrix

"Step-up" means the active session's `strong_auth_at` (passkey/TOTP) or QA e-sign re-verification occurred within the last **10 minutes**.

| Capability / Operation | `ADMIN` | `METALLURGIST_QA` | `FURNACE_OPERATOR` | `SHIPPING_RECEIVING` | Step-Up E-Sign? | Audit Logged? |
|---|---|---|---|---|---|---|
| Manage users, roles, devices, integrations | ✅ | — | — | — | **Yes** | Yes |
| Create/edit Customers & Contacts | ✅ | — | — | ✅ (incl. Walk-in) | No | Yes |
| Manage Material Grades, Customer Specs, Part Masters | ✅ | ✅ | View only | View only | No | Yes |
| Author & edit `DRAFT` Process Recipes | ✅ | ✅ | — | — | No | Yes |
| **Approve (`APPROVED`) or Retire Process Recipe** | — | **✅** | — | — | **Yes (QA E-Sign)** | **Yes (Immutable)** |
| Create Primary / Secondary Receiving & Work Orders | ✅ | — | — | ✅ | No | Yes |
| Print QR Traveler Tags | ✅ | ✅ | ✅ | ✅ | No | Yes |
| Split Work Order into Sublots (`work_order_sublots`) | ✅ | ✅ | ✅ (staging) | ✅ (at intake) | No | Yes |
| Build Furnace Batch, Load/Unload Scans, Start/End Cycle | ✅ | ✅ | ✅ | — | No | Yes |
| Upload Manual / CSV / PLC Time-Temp Cycle Logs | ✅ | ✅ | ✅ | — | No | Yes |
| Request Recipe / Temperature Override | ✅ | ✅ | ✅ | — | No | Yes |
| **Approve `process_overrides` (Temp/Soak/Mix/Excursion)** | — | **✅** | — | — | **Yes (QA E-Sign)** | **Yes (Immutable)** |
| Record As-Quenched & Final Hardness / Case Depth Readings | ✅ (view) | ✅ | — | — | No | Yes |
| **Approve Final QA Pass & Issue CoC** | — | **✅** | — | — | **Yes (QA E-Sign)** | **Yes (Immutable)** |
| Open NCR & Authorize Rework (`REWORK_TEMPER_ONLY` / `FULL_REHEAT`) | — | **✅** | — | — | **Yes (QA E-Sign)** | **Yes (Immutable)** |
| Authorize `RETURN_NON_CONFORMING` / Customer Concession | ✅ (co-sign) | **✅** | — | — | **Yes (QA E-Sign)** | **Yes (Immutable)** |
| Execute Shipping Scale Check & Dispatch (`SHIPPED`) | ✅ | — | — | ✅ | No | Yes |
| Override Customer Credit Block at Shipping | **✅** | — | — | — | **Yes** | Yes |
| Manage Rate Cards, Issue/Cancel Invoices, Record Refunds | **✅** | — | — | ✅ (Secondary pickup auto-invoice & UPI/Cash only) | **Yes** (rate/cancel/refund) | Yes |
| View Hash-Chained `audit_logs` & Run Integrity Verification | **✅** | ✅ (QA/Recipe scope) | — | — | No | Read-audited |

---

## 6. Mobile/Tablet Shop-Floor UX & QR Code System

Commercial heat-treat floors are dim, noisy, warm, and operators frequently wear cotton or nitrile gloves. The `(shop-floor)` route group is delivered as an **installable PWA** optimized for 8–11" Android tablets and ruggedized phones.

### 6.1 QR Code Taxonomy

| QR Type | Where Printed / Displayed | Payload Format | Scanned By | Behaviour |
|---|---|---|---|---|
| **Work Order / Container Tag** | 75×50 mm or 50×25 mm thermal label on every tray/bin/basket (`Tray 2 of 4`) | `AST-WO:<wo_public_code>:<sublot_code>:<container_no>` (or URL `https://<host>/j/<wo_public_code>`) | Shop-floor tablet camera or HID scanner | Context-aware: in **Batch Load**, appends sublot to active furnace load & validates recipe; in **Lab**, opens reading sheet; in **Shipping**, opens scale check |
| **Furnace Batch Traveler Sheet** | Printed/mounted on furnace clipboard | `AST-FB:<batch_code>` | Operator / QA inspector | Opens the active `furnace_batches` run for cycle milestones, CSV log upload, or batch QA inspection |
| **Gate / Customer Pre-Inward QR** | Poster at receiving gate or customer dispatch desk | `https://<host>/intake/<inward_qr_token>` | Customer driver / dispatcher | Opens pre-inward draft form (untrusted until `SHIPPING_RECEIVING` inspects, counts, and weighs) |
| **CoC Verification QR** | Printed on every Certificate of Conformance PDF | `https://<host>/verify/<coc_verify_code>` | End-customer QA / auditor | Read-only verification page showing CoC number, part numbers, batches, final hardness/case summary, and `ISSUED` vs `REVOKED` status |
| **UPI / Gateway Payment QR** | Secondary counter screen, token slip, Tax Invoice PDF | `upi://pay?pa=...&pn=...&am=...&cu=INR&tn=<doc>&tr=<intent>` (and `https://<host>/pay/<code_>`) | Walk-in or AP team | Opens UPI app or hosted payment page (UPI / Razorpay / Stripe) |

### 6.2 Shop-Floor Ergonomics & Offline-Resilient Scanning

- **Glove-First Touch Targets**: Minimum `56×56 px` buttons, high-contrast slate/amber industrial palette, zero hover-only controls, and instant audio/visual feedback (green chime on compatible batch scan; loud buzzer + red modal on incompatible recipe or expired furnace TUS/SAT calibration).
- **Dual Input Support**: Supports both browser camera scanning (`BarcodeDetector` with `@zxing/browser` fallback) and **USB/Bluetooth 2D HID wedge scanners** via a global keyboard-buffer hook so operators can scan tags even while wearing heavy heat-resistant gloves.
- **Container Completeness Counter**: Scanning container tags tracks `"3 of 4 containers scanned for WO-26-00412 (Sublot A)"` to catch left-behind trays before closing a furnace door.
- **Flaky Wi-Fi Resilience**: Every scan and milestone timestamp attaches a client-generated UUID `Idempotency-Key`. If the tablet briefly loses Wi-Fi near a steel quench tank, queued mutations persist in IndexedDB and replay cleanly once connectivity returns, without creating duplicate batch allocations.

---

## 7. Core Workflows & Edge-Case Engineering

### 7.1 Work Order & Sublot Lifecycle State Machine

Because a Work Order can split into multiple sublots (for capacity or sequential thermal steps), operational execution happens on `work_order_sublots`, while commercial status and final release roll up to `work_orders`.

```mermaid
stateDiagram-v2
    [*] --> RECEIVED: Intake accepted, combined weight stored once, Sublot A created
    RECEIVED --> QUEUED: Assigned to furnace schedule (or Split into Sublots A, B...)
    QUEUED --> IN_FURNACE: Scanned into RUNNING furnace_batch
    IN_FURNACE --> AS_QUENCHED_HOLD: Austenitize/Carburize unloaded; recipe requires lab gate
    IN_FURNACE --> READY_FOR_NEXT_STEP: Step complete; next recipe step (e.g. Temper) pending
    AS_QUENCHED_HOLD --> READY_FOR_NEXT_STEP: As-quenched hardness PASS
    AS_QUENCHED_HOLD --> ON_HOLD_NCR: As-quenched hardness FAIL -> NCR opened
    READY_FOR_NEXT_STEP --> IN_FURNACE: Scanned into Temper / Cryo / Sub-critical batch
    IN_FURNACE --> QC_PENDING: Final thermal step unloaded
    QC_PENDING --> PASSED_READY: Final Lab Inspection PASS (all sublots passed)
    QC_PENDING --> ON_HOLD_NCR: Final Lab Inspection FAIL -> NCR opened
    ON_HOLD_NCR --> REWORK_TEMPER: NCR = REWORK_TEMPER_ONLY (with process_override)
    ON_HOLD_NCR --> REWORK_REHEAT: NCR = REWORK_FULL_REHEAT (rework_count < max_reheat)
    REWORK_TEMPER --> IN_FURNACE: Loaded into higher-temper batch
    REWORK_REHEAT --> IN_FURNACE: Re-austenitize / re-harden batch
    ON_HOLD_NCR --> RETURNED_NC: Customer concession / non-conforming return + QA e-sign
    PASSED_READY --> SHIPPED: Full-group scale weight check PASS & DC issued
    RECEIVED --> CANCELLED: Cancelled before processing (with reason)
```

### 7.2 Edge Case 1: Split Lots (Parallel Capacity Splits & Sequential Multi-Furnace Runs)

1. **Parallel Capacity Split**:
   - *Scenario*: Customer sends 200 pieces of `4140` shafts (`received_weight_kg = 420.000 kg`, `WO-26-00412`). Furnace SQF-1 only fits 120 pieces per basket.
   - *Design*: At staging or loading, the operator splits `Sublot A` (`120 pcs` -> `Sublot A` = 120, `Sublot B` = 80). `work_order_sublot_components` enforces that the sum of `piece_qty` across active sublots equals `work_order_components.received_qty`. **Neither sublot derives weight by multiplying `120/200 * 420`**—`measured_sublot_weight_kg` stays `NULL` unless the operator actually weighs the basket on a scale.
   - `Sublot A` runs in `Batch FB-101` (with another customer's compatible `4140` lot), and `Sublot B` runs in `Batch FB-102`. Both allocations remain traceable to `WO-26-00412`.
2. **Sequential Multi-Furnace Routing**:
   - *Scenario*: `8620` gears require Step 1 (`CARBURIZE_BOOST` + `QUENCH` in Sealed Quench SQF-1), Step 2 (`TEMPER` at 175 °C in Temper Pit TP-2), and Step 3 (`TEMPER` second cycle).
   - *Design*: `furnace_batch_allocations` links `(batch_id, work_order_id, sublot_id, recipe_step_id)`. `Sublot A` therefore accumulates three ordered `furnace_batch_allocations` rows (`FB-101` Step 1, `FB-105` Step 2, `FB-109` Step 3). When the CoC is issued, `coc_batch_lineage` automatically collects **all** contributing batches (`FB-101`, `FB-105`, `FB-109`) onto the single CoC.
3. **Partial Split QA Failure**:
   - *Scenario*: `Sublot A` passes final hardness (`58–62 HRC`), while `Sublot B` (processed in `FB-102`) tests low (`52 HRC`).
   - *Design*: `Sublot A` transitions to `PASSED_READY`, while only `Sublot B` enters `ON_HOLD_NCR` and loops through `REWORK_FULL_REHEAT` (`FB-114`). `WO-26-00412` stays blocked from full-group `SHIPPED` until `Sublot B` also passes—or, if `Sublot B` is scrapped/concessioned via NCR, the `work_order_components.scrap_qty` updates explicitly so shipping reconciles piece counts accurately.

### 7.3 Edge Case 2: Failed Hardness & Case-Depth Rework Cycles

When a `qa_inspections` submission records readings outside `process_recipes` / `customer_specifications` limits, the server automatically computes `result = 'FAIL'` (clients can never submit `PASS` on out-of-spec values) and opens a `non_conformances` (NCR) record:

- **Path A — Over-Hard (`REWORK_TEMPER_ONLY`)**: e.g., target is `42–46 HRC`, measured `50 HRC`. `METALLURGIST_QA` selects `REWORK_TEMPER_ONLY`, creates a `process_overrides` record specifying a higher re-temper temperature (e.g., `+30 °C` above nominal), and routes the sublot directly to a `TEMPER` batch without consuming a full re-austenitize cycle.
- **Path B — Soft / Low Case Depth (`REWORK_FULL_REHEAT`)**: e.g., measured `51 HRC` vs `58–62 HRC`, or effective case depth `0.55 mm` vs `0.80–1.00 mm`. `METALLURGIST_QA` selects `REWORK_FULL_REHEAT`. The server checks `work_orders.rework_cycle_count < effective_max_reheat_cycles` (from `customer_specifications` or `process_recipes`, commonly `1` or `2` to prevent grain coarsening/decarburization/distortion). If the limit is already reached, `REWORK_FULL_REHEAT` is **blocked**, forcing `CUSTOMER_CONCESSION_ACCEPT`, `SCRAP`, or `RETURN_NON_CONFORMING`.
- **Historical Preservation**: Re-inspection creates a new `qa_inspections` row with `supersedes_inspection_id` pointing to the failed inspection; the failed inspection and readings remain permanently visible for CQI-9 audits.

### 7.4 Edge Case 3: Rush & Hot-Breakdown Jobs

1. **Queue Preemption**: Receiving marks `priority = 'RUSH'` or `'HOT_BREAKDOWN'` with a `promised_at` timestamp. Shop-floor and planning boards sort `HOT_BREAKDOWN > RUSH > STANDARD` and highlight SLA countdowns.
2. **Anti-Piggybacking Guardrail**: Operators are **forbidden** from forcing a Rush `4140` lot into an active `8620` carburizing batch just to hit a deadline—the Recipe Compatibility Gate blocks incompatible process categories, temperatures, or quench media unless `METALLURGIST_QA` signs an explicit metallurgical `process_overrides`.
3. **Quench-to-Temper Hold-Time SLA**: For crack-sensitive high-carbon/tool steels (`D2`, `H13`, `52100`), `recipe_steps` defines `max_delay_to_next_step_min` (e.g., `60` minutes from quench end to temper furnace start). A `pg-boss` scheduled check fires an urgent tablet + supervisor alert at 75% elapsed time and flags a potential delayed-temper excursion if exceeded.
4. **Rush Billing Propagation**: Commercial `RUSH` / `HOT_BREAKDOWN` surcharges and dedicated minimum-furnace-load charges are configured on `rate_cards` and applied in `billing`, invisible on `(shop-floor)` screens.

### 7.5 Edge Case 4: Destructive Lab Samples vs. Shipping Weight & Piece Reconciliation

Heat-treatment labs routinely cut or section a sacrificial piece (or witness coupon vs. actual part) for core hardness, case-depth microhardness traverse, and microstructure evaluation.

- When a lab inspector consumes actual customer parts during `qa_inspections`, they record `destructive_pieces_consumed` and the exact `destructive_sample_weight_kg` measured on the lab scale (still never inferred from piece count).
- At shipping (`shipping` module):
  - **Piece Balance**: `shipped_qty + work_order_components.destructive_sample_qty + work_order_components.scrap_qty == work_order_components.received_qty`.
  - **Weight Gate**: `|dispatched_weight_kg - (received_weight_kg - destructive_sample_weight_allowance_kg)| <= permitted_weight_variance_kg` is verified on the server and enforced by a PostgreSQL `CHECK` constraint on `shipment_work_orders`.
  - Both the Delivery Challan and Certificate of Conformance transparently note any lab-consumed pieces so the customer's receiving team never flags a mysterious shortage.

### 7.6 Edge Case 5: Furnace Time-Temperature Excursions & Overdue Calibration

- **Pyrometry Gate**: `furnaces` tracks `tus_valid_until` (Temperature Uniformity Survey) and `sat_valid_until` (System Accuracy Test). Starting a batch on an overdue furnace is blocked (or requires a `METALLURGIST_QA` `process_overrides` if local rules allow provisional run).
- **CSV / PLC Log Excursion Detection**: When the operator uploads the furnace PLC/chart-recorder CSV at cycle end, the worker hashes the raw file (`SHA-256`), validates the soak band (`actual_min_soak_temp_c >= target - tol_minus` and `actual_peak_temp_c <= target + tol_plus` for `>= soak_min`), checks quench oil max temp rise, and sets `excursion_detected = true` if out of bounds—automatically holding all sublots in that batch until `METALLURGIST_QA` inspects or disposition-signs an NCR.

---

## 8. Dual Delivery Modes: Cloud SaaS (Neon) vs. On-Premises

| Aspect | Cloud SaaS (`DEPLOYMENT_MODE=saas`) | Factory On-Prem (`DEPLOYMENT_MODE=onprem`) |
|---|---|---|
| **Compute** | Next.js `standalone` container + worker container behind Caddy | Same Docker Compose (`app`, `worker`, `postgres`, `caddy`) on factory mini-PC (N100/i5, 16 GB RAM, NVMe + **UPS**) |
| **Database** | **Neon Serverless Postgres** (India region `ap-south-1` / Mumbai, autoscaling, PITR + PR DB branching) | **PostgreSQL 17/18** local container + nightly encrypted `restic` backups to USB/NAS (+ optional offsite) |
| **Object Storage** | AWS S3 (Mumbai) or Cloudflare R2 | Local `/var/lib/aster/files` volume backed up with DB |
| **Internet Outages** | Standard cloud availability | **Full factory LAN continuity**: intake, QR scans, furnace loading, lab testing, CoCs, and UPI Direct UTR entry work offline; WhatsApp/gateway calls queue in `message_outbox` until internet recovers |
| **Portability** | Identical schema & migrations in both modes; signed tenant export archive migrates cleanly between Cloud Neon and On-Prem Docker | |

---

## 9. Limits & Non-Goals of This Blueprint

- **Blueprint Only**: No application source files, migrations, or package dependencies are created in this phase; the existing prototype in this repository remains untouched.
- **No Unattended PLC Control**: Aster v3 ingests furnace CSV/PLC export logs and enforces operator/QA gates; it does **not** write setpoints directly to furnace burner/PLC controllers (safety-critical control stays on certified PLC/PID hardware).
- **Full-Group Customer Shipping**: Consistent with `AGENTS.md`, v3 ships completed customer Work Order groups as a whole unit (after all sublots finish processing/NCR resolution) rather than arbitrary partial commercial invoicing/dispatch across open components.
- **Accounting Scope**: Handles job-work rate cards, GST tax invoices, credit/debit notes, UPI/cash receipts, and Tally XML/CSV export; full general ledger, payroll, and consumable inventory remain out of scope.
