# Aster v2 — Architecture for a Heat-Treatment Job-Work Platform (India-first)

| | |
|---|---|
| **Status** | Finalized MVP design (ready for development) |
| **Date** | 2026-12-09 |
| **Author** | Claude, building on the Aster ERP prototype in this repository |
| **Companion documents** | [aster_schema_by_claude.md](aster_schema_by_claude.md) (PostgreSQL schema) · [ER_diagram_by_claude.md](ER_diagram_by_claude.md) (entity-relationship diagrams) |
| **Target customer** | Small and micro heat-treatment job shops in India, with fewer than 500 customers and about 6,000 jobs per month |
| **Delivery models** | Multi-tenant SaaS **and** single-tenant on-prem, built from one codebase and one container image |

---

## 1. Summary

Aster v2 is a **modular monolith** written in **TypeScript**. It runs on **PostgreSQL** and nothing else is required: no Redis, no Kafka and no Kubernetes. The same Docker image runs as multi-tenant SaaS in an Indian cloud region or as an on-prem install on a mini-PC in the factory.

- **Two inward channels:** **Primary** for regular account customers, with challans, credit terms and certificates, and **Secondary** for walk-in and cash jobs, low-value work and quick turnaround. They share the same job core, furnace loads, quality rules and audit trail.
- **QR everywhere:** customers pre-register an inward by scanning a gate QR code. Every container gets a QR job tag. Furnace loading, inspection, dispatch and pickup are driven by scans. UPI payment QR codes appear on receipts and invoices.
- **Payments as plugins:** a `PaymentProvider` interface supports **UPI Direct** (zero-fee UPI intent QR plus UTR reconciliation), Indian gateways (**Razorpay, Cashfree, PhonePe**), **Stripe** for other countries, and manual methods (cash, cheque, NEFT).
- **WhatsApp as a plugin:** a `MessagingProvider` interface uses the **official WhatsApp Business Platform** (Meta Cloud API directly or through a BSP), with approved utility templates and recorded opt-in. SMS and email are fallbacks.
- **Simple but strong auth:** server-side sessions, passkeys or TOTP for anyone who touches money or admin settings, **device-bound PINs** for shop-floor tablets, **OTP-only** customer portal, and tenant isolation enforced **in the database** with row-level security (RLS) and composite foreign keys. Every sensitive action is written to a hash-chained audit log.

---

## 2. What we keep from the prototype, and what changes

The prototype (Vinext/React on Cloudflare Workers, D1, R2) proved the workflow. v2 keeps the domain rules and changes the platform.

| Area | Prototype | Aster v2 | Why |
|---|---|---|---|
| Data model | One JSON document per user (`workspace.data`) with an optimistic `version` | Normalized relational tables with a per-row `version` | Reporting, constraints, concurrency at 6k jobs/month, auditability |
| Tenancy | Private demo workspace per signed-in user | **Tenant** (company) with **memberships** and roles | Real businesses have many staff with different duties |
| Runtime | Cloudflare Workers + D1 + R2 | Node.js + PostgreSQL + filesystem or S3-compatible storage | Must also run **on-prem**. D1 cannot be self-hosted |
| Auth | Hosted sign-in from Sites | Embedded auth library (Better Auth) + device PINs + customer OTP | Works offline on a LAN. No vendor lock-in |
| Secondary inward | `secondary_access` + `secondary_inward` tables | `inward.channel = 'SECONDARY'` + `COUNTER_CASHIER` role + cash sessions | One job core, two channels |
| Payments | `Cash` / `UPI` + reference embedded on the job | `payment_intent`, `payment`, `payment_allocation` + provider plugins | Reconciliation, gateways, Stripe, refunds |
| Messaging | `message_outbox`, `job_contact` | Outbox + templates + consent ledger + delivery receipts | WhatsApp policy compliance, retries, cost control |
| Documents | Previews generated on the fly | Issued, numbered and stored documents (DC, invoice, certificate) | GST and traceability |
| Shared UI | shadcn/ui + Tailwind | **Reused** (same component library) | Lower cost to build |

**Domain rules carried over unchanged** (from `AGENTS.md`):

1. Customer-owned goods are a **group**. The combined group weight is stored **once**.
2. Component identities and piece counts are preserved through processing and return.
3. Packaging type and container count are separate from component quantity.
4. A furnace load may contain several customers, and every group allocation is preserved.
5. Quality must pass before dispatch. Permitted weight variance is enforced **on the server**, with a database constraint as a backstop.
6. A certificate covers every component explicitly listed in its group.
7. Never infer individual part weights from a combined measurement. There is **no per-component weight column**.

---

## 3. Sizing and non-functional requirements

| Metric | Assumption | Design consequence |
|---|---|---|
| Customers per tenant | < 500 | Simple indexes. Trigram search on names is enough |
| Jobs per month | ~6,000 (about 230 per working day) | ~72k jobs/year. Postgres handles this on a single small node |
| Peak inward | ~25–40 jobs/hour in the morning rush | < 5 req/s peak. A single Node process is more than enough |
| Rows per year per tenant | ~4–5 M across all tables (audit log is the largest) | No partitioning needed for years. Revisit beyond 50 M rows |
| Photos | ~3 per job × ~150–250 KB (compressed WebP) | **~30–45 GB/year**. Storage needs a retention policy |
| WhatsApp messages | 3–5 per job, less with digests | ~15–30k/month. Cost control through preferences and digests |
| Availability (SaaS) | 99.5% during business hours (IST) | Single VM + managed or replicated Postgres + PITR backups |
| Availability (on-prem) | LAN keeps working when the internet is down | Outbox queues WhatsApp and payment calls until online |
| RPO / RTO | SaaS ≤ 5 min / ≤ 2 h. On-prem ≤ 24 h (≤ 1 h with WAL shipping) / ≤ 4 h | WAL archiving (SaaS). Nightly encrypted backups (on-prem) |
| Devices | Android phones and tablets, a counter PC, USB/Bluetooth scanners, thermal label printer | PWA, camera QR scanning, keyboard-wedge scanners, PDF labels |
| Languages | English + Hindi + one regional language | i18n from day one. WhatsApp templates per language |

> [!NOTE]
> Load is very low. The main risks are **correctness** (double dispatch, double billing, reused UPI UTRs, lost updates), **cash leakage**, **data loss on on-prem hardware** and **auth mistakes**, not throughput. The architecture is tuned for those risks.

---

## 4. Architecture principles

1. **Modular monolith, not microservices.** One deployable unit with strict module boundaries. Modules talk through service interfaces and domain events, never through each other's tables.
2. **PostgreSQL is the only stateful dependency.** It holds data, the job queue (pg-boss), the transactional outbox, sessions and the audit log. Files go to the filesystem or S3-compatible storage behind an adapter.
3. **One artifact, two deployment modes.** `DEPLOYMENT_MODE=saas|onprem` changes configuration, not code. On-prem is "SaaS with one tenant".
4. **Every rule is enforced on the server**, with the database as the last line of defence (CHECK constraints, unique indexes, composite FKs, RLS). The UI only helps users.
5. **Plugins behind interfaces** for payments, messaging, storage, accounting export and e-invoicing. Plugins are compiled in and enabled per tenant. They are never runtime-loaded third-party code.
6. **Boring, open-source, well-documented components.** Every core dependency has a permissive license (MIT, Apache-2.0, BSD or PostgreSQL).
7. **Idempotent everything.** Shop-floor Wi-Fi is flaky, so every mutating request accepts an `Idempotency-Key`, and every webhook is de-duplicated.
8. **Append-only history.** Business documents are cancelled, never deleted. Status changes produce `job_event` rows, and sensitive actions produce `audit_log` rows.

---

## 5. Recommended technology stack

| Layer | Choice | License | Why this choice | Alternatives considered |
|---|---|---|---|---|
| Language | **TypeScript** (strict) on **Node.js 24 LTS** | MIT | One language end to end. Reuses prototype code and skills | Python/Django (good, but a second language) |
| HTTP API | **Fastify 5** + `@fastify/helmet`, `rate-limit`, `multipart`, `swagger` | MIT | Fast, mature, schema-first, good plugin ecosystem | Hono (lighter), NestJS (heavier) |
| Validation and contracts | **Zod** schemas shared by client and server, with OpenAPI generated from them | MIT | One source of truth for request validation | TypeBox |
| Database | **PostgreSQL 18** (17 also works; generate UUIDv7 in the app) | PostgreSQL | RLS, partial and unique indexes, JSONB, `uuidv7()`, mature backups | SQLite (no RLS; two databases to support), MySQL |
| ORM and migrations | **Drizzle ORM** + drizzle-kit, plus hand-written SQL for RLS, triggers and views | Apache-2.0 | Already used in the prototype. SQL-first. Typed | Kysely, Prisma |
| Jobs and scheduling | **pg-boss** (queue in Postgres) | MIT | Retries, cron, no Redis. Transactional with business writes | BullMQ + Valkey (extra service) |
| Auth | **Better Auth** (sessions, passkeys, TOTP, phone OTP, organizations) + custom device-PIN plugin. `@node-rs/argon2` for hashing | MIT | Embedded (works offline on-prem), TypeScript, Postgres adapter | Keycloak or Zitadel (strong, but heavy for micro on-prem). Kept as an optional OIDC upstream |
| Web app | **React 19 + Vite**, TanStack Router + TanStack Query, **shadcn/ui + Tailwind 4** (reused) | MIT | Fast SPA for internal users. Installable PWA for tablets | Next.js (SSR not needed for an internal app) |
| PWA | `vite-plugin-pwa` (Workbox) | MIT | Installable on tablets. App shell works offline | — |
| i18n | i18next + ICU number formats (`en-IN` lakh/crore grouping) | MIT | Hindi and regional UI. INR formatting | — |
| QR generation | `qrcode` | MIT | Labels, receipts, UPI QR, verification QR | — |
| QR scanning | Native `BarcodeDetector` with `zxing-wasm` as fallback. USB/Bluetooth HID scanners as keyboard input | MIT / Apache-2.0 | Works on cheap Android phones. Camera access needs HTTPS | html5-qrcode |
| PDF documents | **Typst** (templated, fast, single binary) or **pdfmake** (pure JS) | Apache-2.0 / MIT | DC, tax invoice, certificate, 50×25 mm and 75×50 mm thermal labels | Gotenberg/Chromium (≈1 GB image) |
| Raw label printing (optional) | QZ Tray for TSPL/ZPL on TSC, TVS or Zebra printers | LGPL-2.1 | When PDF printing to a thermal printer is not good enough | Browser print to driver (default) |
| File storage | `StorageAdapter`: **local filesystem** (on-prem) or **S3 API** (AWS S3 Mumbai, Cloudflare R2, Garage, SeaweedFS) | — / AGPL / Apache | Same code in both modes | MinIO (community edition distribution has changed; check before adopting) |
| Reverse proxy and TLS | **Caddy 2** (automatic HTTPS, DNS-01 for LAN hostnames, or internal CA) | Apache-2.0 | One-line TLS. Required for secure cookies and camera access | Nginx + certbot |
| Logs, metrics, traces | pino → OpenTelemetry. SaaS: Grafana + Prometheus + Loki (or SigNoz). Error tracking with GlitchTip. Uptime Kuma | MIT / Apache / AGPL | Open source, self-hostable | Hosted APM |
| Backups | SaaS: **pgBackRest** or **WAL-G** (PITR). On-prem: `pg_dump` + **restic** (encrypted) to USB/NAS and optionally cloud | MIT / Apache / BSD | Tested restores. Encryption at rest | — |
| Packaging | Docker Compose: `app`, `postgres`, `caddy`. Signed images (cosign), SBOM (syft) | Apache-2.0 | One command install and upgrade | Kubernetes (overkill) |
| Testing | Vitest, Testcontainers (real Postgres), Playwright (e2e and mobile viewports), k6 (load) | MIT / Apache / AGPL | Real-database tests for RLS and constraints | — |
| Monorepo | pnpm workspaces (+ Turborepo optional), ESLint boundaries or dependency-cruiser for module rules | MIT | Enforces module boundaries in CI | Nx |

**Paid or proprietary services you can't avoid** (each behind a plugin): the WhatsApp Business Platform (Meta, charged per template message), payment gateways (fees vary, and UPI P2M has had zero MDR under current regulation, but gateway platform fees may apply, so confirm current pricing), SMS (needs TRAI DLT registration), and optional e-invoice GSP/IRP access.

---

## 6. System context

```mermaid
flowchart LR
    subgraph People
        OWN["Owner / Accounts"]
        CLK["Inward clerk - Primary"]
        CSH["Counter cashier - Secondary"]
        OPR["Furnace operator"]
        QCI["QC inspector"]
        DSP["Dispatch staff"]
        CUS["Customer staff / driver"]
        WLK["Walk-in customer"]
    end

    ASTER["Aster v2 platform"]

    subgraph External
        WA["WhatsApp Business Platform - Meta Cloud API or BSP"]
        UPI["UPI apps / bank VPA"]
        PG["Payment gateways - Razorpay, Cashfree, PhonePe"]
        STR["Stripe - other countries"]
        SMS["SMS provider - DLT"]
        GSP["e-Invoice IRP / GSP - optional"]
        TALLY["Tally Prime - export"]
    end

    OWN --> ASTER
    CLK --> ASTER
    CSH --> ASTER
    OPR --> ASTER
    QCI --> ASTER
    DSP --> ASTER
    CUS -- "scan gate QR, track, pay" --> ASTER
    WLK -- "token slip QR, pay UPI" --> ASTER
    ASTER -- "status templates" --> WA
    WA -- "replies, delivery receipts" --> ASTER
    ASTER -- "upi intent QR" --> UPI
    ASTER <--> PG
    ASTER <--> STR
    ASTER --> SMS
    ASTER <--> GSP
    ASTER --> TALLY
```

---

## 7. Logical architecture (modules)

```mermaid
flowchart TB
    subgraph Clients
        WEB["Staff web app - React PWA"]
        FLOOR["Floor tablet mode - PIN, scan-first"]
        COUNTER["Counter mode - Secondary inward and cash"]
        PUBLIC["Public pages - pre-inward form, tracking, pay, certificate verify"]
    end

    subgraph Server["Aster server - Node.js modular monolith"]
        API["HTTP API - Fastify, Zod, auth guard, tenant context"]
        subgraph Core["Domain modules"]
            IDN["identity"]
            TEN["tenancy"]
            MAS["masters"]
            INW["inward"]
            PRD["production"]
            QLT["quality"]
            DIS["dispatch"]
            BIL["billing"]
            PAY["payments"]
            NTF["notifications"]
            DOC["documents"]
            FIL["files"]
            RPT["reporting"]
        end
        subgraph Plugins
            PP["payment providers"]
            MP["messaging providers"]
            SP["storage adapters"]
            AP["accounting exporters"]
        end
        WRK["Workers - pg-boss: outbox relay, messages, reminders, digests, backups check"]
    end

    PGDB[("PostgreSQL - data, RLS, queue, outbox, audit")]
    OBJ[("File storage - filesystem or S3")]

    WEB --> API
    FLOOR --> API
    COUNTER --> API
    PUBLIC --> API
    API --> Core
    Core --> PGDB
    WRK --> PGDB
    PAY --> PP
    NTF --> MP
    FIL --> SP
    SP --> OBJ
    BIL --> AP
```

### 7.1 Module responsibilities

| Module | Owns (tables) | Responsibilities |
|---|---|---|
| **identity** | `app_user`, `user_credential`, `user_mfa_totp`, `user_recovery_code`, `session`, `verification_code` | Login, password + TOTP MFA, customer OTP, session lifecycle, step-up auth |
| **tenancy** | `tenant`, `membership`, `invitation`, `tenant_integration`, `license` | Tenant settings, roles, integrations (encrypted secrets), on-prem license |
| **masters** | `customer`, `customer_contact`, `contact_consent`, `process`, `process_parameter`, `tax_rate`, `furnace`, `packaging_type`, `number_series` | Customer ledger (Tally-compatible fields), processes and specs, pricing, numbering per financial year |
| **inward** | `inward_qr`, `pre_inward`, `inward`, `job`, `job_component`, `job_package`, `job_spec`, `job_event` | QR pre-inward, Primary and Secondary receiving, job tags, job state machine, Phase 2 Sales Order hooks |
| **production** | `furnace_batch`, `batch_allocation` | Furnace loads (multi-customer), loading and unloading by scan |
| **quality** | `inspection`, `inspection_reading`, `test_certificate`, `certificate_component` | Readings against spec, server-computed pass/fail, ERPMET test certificates |
| **dispatch** | `dispatch`, `dispatch_job`, `dispatch_component` | Full-group dispatch, weight variance, outward DC (with same-number regen), unprocessed/tray returns |
| **billing** | `invoice`, `invoice_line` | GST computation, tax invoices (with same-number regen), consolidated billing |
| **payments** | `payment_intent`, `payment`, `payment_allocation`, `cash_session`, `payment_webhook_event` | Provider plugins, UPI QR, webhooks/polling, TDS & part-payment allocations, cash drawer control |
| **notifications** | `notification_template`, `message_outbox` | Event → template mapping, consent checks, digests, quiet hours, automated Email/WhatsApp follow-up |
| **documents** | — (stores via files) | PDF rendering (DC, invoice, ERPMET certificate, labels, receipts) |
| **files** | `file_object` | Upload validation, EXIF stripping, owner-checked download, retention |
| **reporting** | views only | Job board, WIP, outstanding, overdue follow-up, unprocessed/tray returns, cash sessions, GST registers |
| *platform* | `audit_log`, `domain_event`, `request_idempotency` | Audit chain, transactional outbox, idempotent requests |
| *Phase 2 modules* | `sales` (`sales_order*`), `purchase` (`supplier`, `purchase_indent`, `purchase_order`, `grn`, `purchase_bill`, `supplier_payment`) | Reserved modular boundaries; `inward.sales_order_id` and `job.sales_order_line_id` hooks already in MVP schema |

**Boundary rules (checked in CI):**

- A module may only import another module's public `service.ts` or `events.ts`, never its `repo/` or tables.
- Cross-module side effects happen through **domain events** written in the same transaction (`domain_event` outbox) and relayed by a pg-boss worker. For example, `job.ready` → notifications, and `dispatch.completed` → billing (auto-invoice for Secondary).
- Plugins depend on `@aster/core` interfaces only. Domain modules never import a specific provider.

### 7.2 Request lifecycle (tenant safety)

```mermaid
sequenceDiagram
    autonumber
    participant B as Browser or tablet
    participant C as Caddy (TLS)
    participant A as Fastify route
    participant G as Auth guard
    participant S as Domain service
    participant P as PostgreSQL

    B->>C: HTTPS request with __Host-aster_sid cookie and Idempotency-Key
    C->>A: forward
    A->>G: resolve session by SHA-256 of token
    G->>G: check expiry, revoked, device binding, tenant matches host
    G->>G: check permission for route, plus step-up if sensitive
    A->>P: BEGIN, set_config app.tenant_id and app.user_id (transaction-local)
    A->>S: validated command (Zod)
    S->>P: queries scoped by tenant_id, RLS also filters
    S->>P: insert job_event, domain_event, audit_log in same transaction
    A->>P: COMMIT
    A-->>B: 200 with new version, or 409 on version conflict
```

The tenant comes **only** from the server-side session (and must match the subdomain in SaaS). It never comes from a request header, body or query string.

---

## 8. Deployment architecture

### 8.1 SaaS (multi-tenant)

```mermaid
flowchart LR
    U["Users - browsers, tablets"] --> CDN["DNS + optional CDN/WAF"]
    CDN --> CAD["Caddy - TLS, wildcard tenant subdomains"]
    CAD --> APP1["aster-app container - API + SPA + workers"]
    CAD -. "scale out later" .-> APP2["aster-app container 2"]
    APP1 --> PG[("PostgreSQL 18 - primary")]
    APP2 --> PG
    PG -- "WAL archive" --> BK[("Backup bucket - India region, encrypted")]
    PG -. "streaming replica - optional" .-> PGR[("Replica")]
    APP1 --> S3[("S3-compatible object storage - India region")]
    APP1 --> OTEL["OTel collector - Grafana, Loki, GlitchTip"]
    WAH["WhatsApp / gateway webhooks"] --> CAD
```

- **Hosting:** an Indian region for latency and DPDP comfort, such as AWS Mumbai or Hyderabad, Azure Central India, GCP Mumbai or Delhi, DigitalOcean Bangalore, or Indian providers like E2E Networks.
- **Start size:** 1 VM with 4 vCPU and 8 GB (app) plus managed Postgres, or a self-managed Postgres with pgBackRest. This comfortably serves dozens of tenants at 6k jobs/month each.
- **Tenant routing:** `https://{tenant-slug}.aster.example/`. Host-only cookies keep sessions isolated per subdomain. The platform admin console is on a separate hostname.
- **Webhooks:** each integration gets its own URL, `/webhooks/{provider}/{integration_id}`, so the tenant is known before parsing, and the signature is verified with that tenant's secret.

### 8.2 On-prem (single tenant)

```mermaid
flowchart LR
    subgraph LAN["Factory LAN"]
        T1["Floor tablets - PWA"] --> CAD
        T2["Counter PC + label printer + scanner"] --> CAD
        T3["Office PCs"] --> CAD
        CAD["Caddy - TLS for aster.client-domain.in or internal CA"] --> APP["aster-app container"]
        APP --> PG[("PostgreSQL 18")]
        APP --> FS[("Local disk - /var/lib/aster/files")]
        BKP["Nightly restic backup"] --> USB[("USB disk / NAS")]
        PG --> BKP
        FS --> BKP
    end
    APP -- "outbound HTTPS only" --> WA["WhatsApp Cloud API"]
    APP -- "outbound HTTPS: create QR, poll status" --> PGW["Payment gateway API"]
    BKP -. "optional encrypted offsite copy" .-> CLOUD[("Cloud bucket")]
    RELAY["Optional Aster Connect relay - vendor hosted"] -. "webhooks pulled over outbound connection" .-> APP
```

| Topic | Recommendation |
|---|---|
| Hardware | Mini-PC (Intel N100/N150 or Core i5), 16 GB RAM, 1 TB NVMe, **online UPS** (power cuts are common), wired LAN + Wi-Fi AP for tablets |
| OS | Ubuntu Server 24.04 LTS, Docker Engine, unattended security updates |
| TLS | Best: a real hostname (for example `aster.clientname.in` → LAN IP) with a Caddy DNS-01 certificate, so tablets need no CA install. Fallback: Caddy internal CA installed on devices. **HTTPS is mandatory**: secure cookies and camera QR scanning need a secure context |
| Internet down | Everything on the LAN keeps working. WhatsApp and gateway calls wait in the outbox and are sent when the link returns. UPI Direct QR works without the server being online, and staff record the UTR |
| Inbound webhooks | Default: **poll** gateway and WhatsApp status APIs (works behind NAT). Options: Cloudflare Tunnel or Tailscale Funnel, or the optional vendor **Aster Connect relay**. The on-prem app re-verifies provider signatures, so the relay cannot forge events |
| Backups | Nightly `pg_dump` + file sync through **restic** (encrypted) to USB/NAS. Optional offsite. WAL shipping for ≤ 1 h RPO. **Monthly restore drill**, with a WhatsApp alert to the owner if a backup fails or gets old |
| Updates | `aster-ctl update`: backup → pull signed image → verify cosign signature → run migrations → health check → automatic rollback on failure |
| License | Ed25519-signed license file (tenant, modules, expiry), verified offline. After expiry the app goes **read-only with full export**. It never locks the customer out of their data |
| Owner lockout | `aster-ctl reset-owner` on the server console (physical possession = authority), which is audited |

### 8.3 SaaS ↔ on-prem portability

The schema is the same in both modes, so a **tenant export/import** (JSON + files archive, signed) moves a customer from SaaS to on-prem or back. It also serves as the DPDP data-portability answer.

---

## 9. Primary and Secondary inward

Both channels create the same `inward` → `job` records. `channel` is stored on both, and a composite FK keeps them consistent. Number series are separate.

| Aspect | **Primary** (regular, high volume) | **Secondary** (cash, low value, quick turnaround) |
|---|---|---|
| Typical customer | Account customer (OEM, Tier-2/3 supplier) with GSTIN and credit terms | Walk-in, small workshop, one-off buyer. Auto-created as a `WALK_IN` customer keyed by mobile |
| Entry point | Gate QR pre-inward by the customer → clerk verifies. Or the clerk enters it directly | Counter screen, **~60-second form**: mobile, name, item, qty, weight, process, promise time |
| Documents in | Customer DC (number/date), PO, e-way bill ref if any | None required. Photo of the goods |
| Number series | `P/26-27/00001` | `S/26-27/00001` |
| Components | Many lines with part and drawing numbers | Usually one line |
| Spec | From the drawing or process defaults, per parameter | Process default spec |
| Pricing | Customer rate card (per kg, piece or lot, min charge) | Counter price list (`rate_card` with `channel = SECONDARY`) |
| Payment | Credit. Invoice per dispatch or consolidated weekly/monthly. UPI, NEFT, cheque | **Advance or at pickup**. UPI dynamic QR or cash in an **open cash session** |
| Credit control | Warn or block dispatch above credit limit (accounts can override; audited) | Not applicable. The balance must be **zero** before pickup |
| Quality | Full inspection. Certificate per customer setting | Same pass rule. Usually a quick reading set. Certificate on request |
| Dispatch | Outward **job-work delivery challan** quoting the customer's DC, vehicle and LR | **Pickup** verified by token QR + WhatsApp/SMS OTP |
| Invoice | Tax invoice per dispatch or periodic | Auto-generated at pickup |
| WhatsApp | Key events or a **daily digest** to the customer's dispatch/QA contacts | Received → Ready (with pay link) → Collected |
| Work queue | Planning board by due date and furnace | **Express board** with promised-time countdown |
| Shared | Same furnaces and batches (mixed loads allowed), QC gate, weight tolerance, audit trail | |

### 9.1 Job state machine (both channels)

```mermaid
stateDiagram-v2
    [*] --> RECEIVED: inward accepted, tags printed
    RECEIVED --> QUEUED: planned to a furnace
    QUEUED --> IN_PROCESS: scanned into a running batch
    IN_PROCESS --> QC_PENDING: batch completed, unloaded
    QC_PENDING --> READY: final inspection PASS
    QC_PENDING --> ON_HOLD: inspection FAIL or HOLD
    ON_HOLD --> REWORK: NCR disposition REWORK
    REWORK --> IN_PROCESS: scanned into a rework batch
    ON_HOLD --> RETURNED_NC: customer-acknowledged return without certificate
    READY --> DISPATCHED: full group dispatched within weight tolerance
    RECEIVED --> CANCELLED: cancelled before processing, with reason
    DISPATCHED --> [*]
    RETURNED_NC --> [*]
    CANCELLED --> [*]
```

`billing_status` (UNBILLED, BILLED, NO_CHARGE) and payment state are **separate dimensions**. They don't share the production state. A job can be `DISPATCHED` and still unpaid (Primary credit), but a Secondary job cannot be released at pickup until it is paid in full.

> [!IMPORTANT]
> `RETURNED_NC` exists because failed goods that cannot be reworked must still physically go back to their owner. It is **not** a dispatch of conforming goods. It requires an NCR, a recorded customer acknowledgement and supervisor or owner approval. It never issues a certificate, and the DC is printed "Returned without certification". `DISPATCHED` remains strictly gated on `qc_status = PASSED`, enforced by a database CHECK.

### 9.2 Primary inward with QR pre-registration

```mermaid
sequenceDiagram
    autonumber
    actor D as Customer driver
    participant F as Public pre-inward form
    participant S as Aster server
    actor K as Inward clerk (gate tablet)
    participant W as WhatsApp

    D->>F: scan gate or customer QR (https://host/i/token)
    F->>S: resolve token, rate-limit by IP
    S-->>F: tenant branding, customer prefill if customer QR
    D->>F: DC no and date, items, qty, packaging, process, DC photo, WhatsApp opt-in
    F->>S: submit (untrusted draft)
    S-->>F: pre-inward pass with 6-char code and QR on the phone
    S->>W: PRE_INWARD_ACK template (only if opted in)
    D->>K: shows pass QR at the gate
    K->>S: scan pass, open draft inward
    K->>K: count pieces per component, weigh the whole group once, photos
    K->>S: accept inward (Idempotency-Key)
    S->>S: validate, check duplicate DC, allocate numbers, create inward + jobs
    S-->>K: print job tags, one label per container (Tray 1 of 3 ...)
    S->>W: JOB_RECEIVED with pieces, weight, tracking link
```

Notes:

- The public form is untrusted. Nothing becomes a job until staff accept it. The form has rate limits, a size cap and an optional proof-of-work widget (for example ALTCHA). A **customer QR** reveals only that customer's own recent part names.
- Without pre-registration, the clerk does the same flow directly on the inward screen.
- A duplicate challan (same customer + DC number + DC date) is rejected by a unique index.

### 9.3 Secondary counter flow (cash or UPI, quick turnaround)

```mermaid
sequenceDiagram
    autonumber
    actor C as Walk-in customer
    actor K as Counter cashier
    participant S as Aster server
    participant P as Payment provider
    participant W as WhatsApp

    K->>S: open cash session (opening float) if none is open on this device
    C->>K: hands over parts
    K->>S: mobile lookup or create WALK_IN customer, item, qty, weight, process, promise time
    S-->>K: price from counter price list, minimum charge applied
    K->>S: create Secondary inward and job
    alt advance by UPI
        S->>P: create intent (UPI Direct or gateway dynamic QR)
        P-->>S: upi intent / QR
        S-->>K: show QR on customer display or print it on the token slip
        C->>P: pays from any UPI app
        P-->>S: webhook or poll result SUCCEEDED (UPI Direct: cashier enters UTR)
    else advance in cash
        K->>S: record cash against the open session
    end
    S-->>K: print token slip with job QR
    S->>W: JOB_RECEIVED
    Note over S: processing, QC pass, READY
    S->>W: JOB_READY with balance and https pay link
    C->>K: returns with token slip
    K->>S: scan token, verify OTP sent to customer mobile, collect balance
    S->>S: weigh, check tolerance, dispatch, auto-invoice, allocate payments
    S->>W: JOB_COLLECTED with invoice PDF link
```

**Cash controls:** every cash payment and cash refund must reference an **open cash session** bound to a device. At close, the cashier enters the counted cash. The system computes the expected cash, stores the variance, and needs supervisor approval above a threshold. One open session per device is enforced by a unique index.

### 9.4 Furnace loading (multi-customer)

1. The supervisor creates a `furnace_batch` (furnace, process, cycle/recipe, set parameters).
2. The operator opens the batch on the floor tablet in **Load mode** and scans job tags. Each scan creates a `batch_allocation` row (job ↔ batch). Mixed customers are allowed, and every allocation is kept.
3. The server checks that the process is compatible (same process or a compatible cycle), that the job is in `RECEIVED`/`QUEUED`/`REWORK`, and that the job is not already in another running batch.
4. Start → `IN_PROCESS` for every allocated job. Complete/unload → `QC_PENDING`.
5. If a group is split across loads, the allocation records **counted pieces** (and a weight only if that portion was actually weighed). Nothing is ever pro-rated from the group weight.

### 9.5 Quality and certificate

- Each job has `job_spec` rows (parameter, unit, min, max, readings required), copied from the process defaults and editable at inward for the customer's drawing spec.
- The inspector records readings. The server computes `within_spec` per reading and the inspection result. **The client cannot submit `PASS`.**
- FAIL → `ON_HOLD`, NCR opened, WhatsApp `JOB_QC_FAILED` to the customer's QA contact (if enabled).
- A certificate can be issued only from a FINAL `PASS` inspection of the same job (composite FK). It must list **every** component of the group with its quantity (checked by the server), and gets a verification QR (`/v/{code}`).

### 9.6 Dispatch

- **Full-group dispatch** (v1): every component line is returned with `qty = received_qty`. The group is weighed once and `|dispatch_weight − received_weight| ≤ tolerance` is enforced by the server **and** a DB CHECK.
- Duplicate dispatch is impossible: there is a unique index on `dispatch_job(job_id) WHERE active`.
- The outward DC quotes the customer's inward DC number and date, which supports the customer's job-work reconciliation (ITC-04).
- Primary: optional credit-limit block. Secondary: pickup OTP + balance must be zero.
- Partial dispatch is **not** in v1. The `dispatch_component` table already stores quantities per component so it can be added later without changing the model.

---

## 10. QR code design

| QR | Printed or shown on | Payload | Scanned by | Result |
|---|---|---|---|---|
| **Gate inward QR** | Poster at the gate or reception. Shared on WhatsApp | `https://{host}/i/{token}` (tenant-bound, revocable) | Customer or driver phone camera | Pre-inward form (customer selects or types a name) |
| **Customer inward QR** | Given to each regular customer (printed on their DC pad or sent on WhatsApp) | `https://{host}/i/{token}` (customer-bound) | Customer | Form prefilled with customer, recent parts and processes |
| **Pre-inward pass** | Submitter's phone after submit | `AST-PI:{short_code}` | Gate clerk app | Opens the draft inward |
| **Job tag** | Thermal label, **one per container** ("Tray 2/3") | `https://{host}/j/{public_code}/{container_no}` | Staff app (in-app scanner or HID scanner), or anyone | Staff: context action (load, inspect, dispatch). Public: status only, no prices, no customer name |
| **Batch card** | Furnace batch sheet | `AST-B:{batch_no}` | Operator | Load or unload screen |
| **Counter token** | Secondary receipt slip | Same as job tag | Counter | Pickup flow (OTP still needed) |
| **UPI payment QR** | Receipt, invoice, customer display | `upi://pay?pa=…&pn=…&am=…&cu=INR&tn={doc no}&tr={intent id}` | Customer's UPI app | Payment |
| **Pay link** | WhatsApp message (`upi://` links are not reliably clickable) | `https://{host}/pay/{intent_code}` | Customer | Hosted page with QR + "Pay with UPI app" intent button (+ Stripe Checkout abroad) |
| **Certificate verify** | Test certificate PDF | `https://{host}/v/{certificate_code}` | Customer's QA | Authentic certificate summary (anti-forgery) |
| **e-Invoice signed QR** | Tax invoice, if e-invoicing applies | IRP-signed payload | Tax officers | — |

**Rules:**

- Public codes are **random** (≥ 50 bits, Crockford base32). They are never sequential job numbers and never contain PII or prices.
- Inward QR tokens are stored **hashed**. A lost poster is handled by rotating the token and reprinting.
- The scanner UI is **context-aware**: in *Load* mode a scan adds to the batch, and in *Dispatch* mode it adds to the dispatch and prompts for weight. It shows container completeness ("2 of 3 trays scanned") and warns on duplicate scans.
- Labels: 50×25 mm (container tag) or 75×50 mm (with job no, customer code, process, pieces, due date). They print as PDF to TSC, TVS or Zebra thermal printers, with raw TSPL/ZPL as an option.

---

## 11. Payments architecture

### 11.1 Plugin interface

```ts
// packages/core/src/payments.ts
export type Money = { amountMinor: bigint; currency: string };          // INR paise, USD cents …

export interface PaymentProvider {
  readonly code: 'UPI_DIRECT' | 'RAZORPAY' | 'CASHFREE' | 'PHONEPE' | 'STRIPE' | (string & {});
  readonly capabilities: {
    dynamicQr: boolean; paymentLink: boolean; webhooks: boolean;
    statusPolling: boolean; refunds: boolean; currencies: string[];
  };
  createIntent(ctx: ProviderContext, req: {
    intentId: string; amount: Money; purpose: string; reference: string;   // job/invoice no
    customer: { name: string; phone?: string; email?: string };
    expiresAt: Date;
  }): Promise<{ providerRef: string; upiUri?: string; qrPayload?: string; hostedUrl?: string }>;
  getStatus(ctx: ProviderContext, providerRef: string): Promise<ProviderPaymentStatus>;
  /** Must verify the signature with the integration's secret before returning anything. */
  verifyWebhook(ctx: ProviderContext, raw: { headers: Record<string, string>; body: Buffer }):
    Promise<{ eventId: string; type: string; providerRef?: string; status?: ProviderPaymentStatus }>;
  refund?(ctx: ProviderContext, providerTxnId: string, amount: Money): Promise<{ providerRefundId: string }>;
}
// ProviderContext = decrypted config + secrets for ONE tenant_integration row, plus logger and http client.
```

### 11.2 Providers

| Provider | Region | How money is confirmed | Cost | Best for |
|---|---|---|---|---|
| **UPI Direct** (no gateway) | India | Staff enter the **12-digit UTR** from the customer's screen or the bank/soundbox alert. Optional bank-statement CSV import auto-matches on amount + reference. **Each UTR can be used once** (unique index) | Zero gateway fee | Micro businesses, on-prem, unreliable internet |
| **Razorpay / Cashfree / PhonePe PG** | India | Dynamic QR or payment link. **Webhook** (SaaS) or **status polling** (on-prem). Auto-marked paid, WhatsApp receipt | Gateway pricing (UPI often discounted; confirm) | Hands-off reconciliation, payment links on WhatsApp |
| **Stripe** | Outside India | PaymentIntents / Checkout + webhook | Stripe pricing | International tenants (multi-currency) |
| **Manual: cash** | Any | Recorded in the open cash session | — | Secondary counter |
| **Manual: cheque / NEFT / RTGS / IMPS** | India | Reference/UTR. Cheque status PENDING → CLEARED/BOUNCED | — | Primary account customers |

**UPI notes:** use a **merchant/current-account VPA**, not a personal one. Use **intent/QR (push)** flows, because collect-request (pull) flows are being restricted by NPCI. Put the job or invoice number in `tn` and the intent ID in `tr` so statements can be matched.

### 11.3 Payment rules (server-enforced)

1. The amount is **always** computed on the server from the job or invoice. A client-supplied amount is only accepted for on-account receipts by `ACCOUNTS`.
2. A payment counts as received **only** after a verified webhook, a successful status poll, a cash entry in an open session, or a UTR entry (optionally needing a second person's verification above a threshold).
3. Webhooks: verify the signature → insert into `payment_webhook_event` (unique on provider event ID, which makes it idempotent) → process in a worker → reconcile the amount and currency against the intent. Mismatches go to an exceptions queue and are never auto-accepted.
4. Allocations: one payment can settle many invoices, and one invoice can be settled by many payments. Secondary advances are allocated to the **job** first and moved to the invoice when it is generated at pickup.
5. Refunds need `payment.refund` permission + step-up auth. Cash refunds reduce the expected cash of the session.

```mermaid
sequenceDiagram
    autonumber
    participant S as Aster server
    participant G as Gateway (e.g. Razorpay)
    participant C as Customer UPI app
    participant Q as Worker (pg-boss)
    participant W as WhatsApp

    S->>S: create payment_intent (amount from invoice, Idempotency-Key)
    S->>G: create dynamic QR / payment link (reference = intent id)
    G-->>S: provider_ref, QR, link
    S->>W: PAYMENT_REQUEST with https pay link
    C->>G: pays
    G->>S: webhook to the per-integration URL
    S->>S: verify signature, insert payment_webhook_event (dedupe)
    S->>Q: enqueue process-payment-event
    Q->>G: optional getStatus to double-check
    Q->>S: create payment, allocate to invoice, intent SUCCEEDED, job_event, audit
    Q->>W: PAYMENT_RECEIVED receipt
```

---

## 12. WhatsApp and notifications

### 12.1 Provider choice

| Option | Use when | Notes |
|---|---|---|
| **Meta WhatsApp Cloud API (direct)** | Default | Official. Pay Meta per template message. Needs Meta Business verification and a dedicated number |
| **BSP adapter** (Gupshup, Interakt, AiSensy, WATI, Twilio, 360dialog …) | The client wants Indian billing, GST invoices, local support or a shared inbox | Same templates. Adapter per BSP |
| **SMS** (MSG91 or similar, DLT-registered) | Fallback when WhatsApp fails or the customer has no WhatsApp, and for OTPs | TRAI DLT entity + template registration required |
| **Email** (SMTP) | Invoices and certificates to accounts/QA teams | — |
| ~~Unofficial libraries (Baileys, whatsapp-web.js)~~ | **Never** | Against WhatsApp terms. The number can be banned, and there is no delivery guarantee |

### 12.2 Pipeline

```mermaid
flowchart LR
    EV["Domain event - job.ready"] --> RL["Rules: customer notify_policy, contact notify_events, quiet hours"]
    RL --> CS{"Consent OPTED_IN for WhatsApp?"}
    CS -- "no" --> SK["outbox row SKIPPED - NO_CONSENT, try SMS if allowed"]
    CS -- "yes" --> DG{"Digest customer?"}
    DG -- "yes" --> DQ["hold for daily digest at 18:00 IST"]
    DG -- "no" --> OB["message_outbox PENDING with dedupe_key"]
    DQ --> OB
    OB --> WK["Worker - send via MessagingProvider"]
    WK --> PR["Provider API"]
    PR -- "delivery receipts" --> ST["message_status_event: SENT, DELIVERED, READ, FAILED"]
    WK -- "transient error" --> RT["RETRY with exponential backoff"]
```

| Event | Template (utility) | Primary default | Secondary default |
|---|---|---|---|
| `PRE_INWARD_ACK` | Pre-registration received, code | ✅ | — |
| `JOB_RECEIVED` | Job no, pieces, combined weight, promised date, tracking link | ✅ (or digest) | ✅ |
| `JOB_IN_PROCESS` | Loaded in furnace | optional | optional |
| `JOB_QC_FAILED` | On hold, we will call | ✅ to QA contact | ✅ |
| `JOB_READY` | Ready, amount due, pay link | ✅ | ✅ |
| `JOB_DISPATCHED` / `JOB_COLLECTED` | DC no, vehicle, certificate/invoice links | ✅ | ✅ |
| `INVOICE_ISSUED`, `PAYMENT_RECEIVED`, `PAYMENT_REMINDER` | Accounts contacts | ✅ | receipt only |
| `DAILY_DIGEST` | All of today's movements for the customer | opt-in | — |

**Policy and practical points:**

- **Opt-in is recorded** (`contact_consent`) at the pre-inward form, at the counter, or by staff with evidence. Inbound "STOP" opts out immediately. "START" opts back in.
- Templates must be **pre-approved** by Meta, one per language. Keep them in the *utility* category. Promotional wording gets them re-categorised as marketing, at a higher price.
- New WhatsApp numbers start with a **low daily messaging limit**, which ~230 jobs/day with several contacts per customer can reach. **Complete Meta business verification early.** Digests also help.
- Inbound "STATUS" or a job number → automatic reply with that phone's open jobs (free-form replies are allowed inside the customer-service window).
- `dedupe_key` (event + job + contact) prevents double messages on retries.

```ts
export interface MessagingProvider {
  readonly code: 'META_WHATSAPP' | 'GUPSHUP' | 'MSG91_SMS' | 'SMTP' | (string & {});
  readonly channel: 'WHATSAPP' | 'SMS' | 'EMAIL';
  sendTemplate(ctx: ProviderContext, msg: {
    to: string; template: string; language: string;
    params: string[]; buttonUrlSuffix?: string; documentUrl?: string;
  }): Promise<{ providerMessageId: string }>;
  verifyWebhook(ctx: ProviderContext, raw: RawWebhook):
    Promise<Array<{ kind: 'status' | 'inbound'; providerMessageId: string; status?: string; from?: string; text?: string }>>;
}
```

---

## 13. Authentication, authorization and security

### 13.1 Five rules ("simple but strong")

1. **Server-side sessions only.** A random 256-bit token sits in a `__Host-` cookie (HttpOnly, Secure, SameSite=Lax). Only its SHA-256 hash is stored. There are no JWTs in the browser, and sessions can be revoked instantly.
2. **Phishing-resistant or two-factor login for money and admin roles.** OWNER, ADMIN and ACCOUNTS must use a **passkey** (phone fingerprint, synced by Google/Apple) **or** password + TOTP.
3. **Shop-floor PINs only on enrolled devices.** A 6-digit PIN is useless anywhere except a tablet the owner has enrolled.
4. **Customers never get passwords.** They sign in to the portal with a WhatsApp/SMS OTP. Tracking links are read-only and show minimal data.
5. **Tenant isolation lives in the database**: RLS + composite FKs + a transaction-local tenant context, so a missed `WHERE` clause cannot leak data.

### 13.2 Identity types and sign-in

| Who | How they sign in | Session limits | Notes |
|---|---|---|---|
| Owner / Admin / Accounts | Passkey **or** password + TOTP (mandatory). Recovery codes | Idle 2 h, absolute 12 h | Step-up re-auth (≤ 10 min old) for sensitive actions |
| Supervisor / Inward / Dispatch / QC / Cashier (office or counter PC) | Passkey, or password (+ TOTP if the tenant requires it) | Idle 2 h, absolute 12 h | Tenant can force MFA for everyone |
| Floor operator, QC on a tablet | **Enrolled device + personal 6-digit PIN** | Auto-lock to the PIN screen after 5 min idle. Absolute 12 h | PIN allowed only for the roles listed on the device |
| Customer portal user | Phone → WhatsApp/SMS OTP (6 digits, 5 min, 5 attempts) | Idle 30 min, absolute 24 h | Sees only their own customer's jobs, invoices, certificates |
| Public tracking / pay / verify | No login, random code | — | Status only. No prices except on the pay page for that intent |
| Platform (SaaS vendor) admin | Passkey only, separate hostname, IP allowlist/VPN | Idle 15 min | **No tenant data access** without a time-boxed `support_access_grant` approved by the tenant owner |

**Password policy** (in line with NIST SP 800-63B): at least 10 characters, no composition rules or forced rotation, checked against a bundled breached-password list (works offline), and hashed with **argon2id**.

**Rate limits and lockouts:**

- Login: 5 failures per account per 15 min triggers a progressive delay, and there is also a per-IP limit.
- OTP: 3 sends per phone per 15 min and 10 per day. This protects against SMS/WhatsApp pumping fraud.
- PIN: 5 failures locks that membership's PIN for 15 min. 20 failures per device per hour locks the device until an admin unlocks it.

**Device enrolment:** an admin opens *Settings → Devices → Enrol* on the tablet. The server issues a 256-bit device secret in a long-lived `__Host-aster_dev` cookie (stored hashed) and records the device name, kind and allowed roles. The admin can revoke it at any time, which logs out every session on that device.

**Account recovery:** staff are reset by the owner. In SaaS, an owner who has lost every factor gets vendor-assisted recovery with KYC (GSTIN + registered email + video call), which is audited. On-prem, the owner uses `aster-ctl reset-owner` at the console.

### 13.3 Authorization (RBAC)

Roles are **fixed and code-defined**. A membership can hold several roles, because micro businesses wear many hats. Permissions are strings checked by a route guard: `requirePermission('dispatch.create')`.

| Capability | OWNER | ADMIN | ACCOUNTS | SUPERVISOR | INWARD_CLERK | COUNTER_CASHIER | OPERATOR | QC_INSPECTOR | DISPATCH | VIEWER |
|---|---|---|---|---|---|---|---|---|---|---|
| Users, roles, devices, integrations | ✅ | ✅ | — | — | — | — | — | — | — | — |
| Customers and contacts | ✅ | ✅ | ✅ | ✅ | create | create walk-in | — | — | — | view |
| Rate cards, tax rates | ✅ | ✅ | ✅ | view | — | view counter list | — | — | — | — |
| Primary inward | ✅ | ✅ | — | ✅ | ✅ | — | — | — | — | view |
| Secondary inward + cash session | ✅ | ✅ | — | ✅ | — | ✅ | — | — | — | view |
| Furnace batches (plan/load/unload) | ✅ | ✅ | — | ✅ | — | — | ✅ | — | — | view |
| Inspection readings | ✅ | ✅ | — | ✅ | — | — | — | ✅ | — | view |
| Issue or revoke certificate | ✅ | ✅ | — | ✅ | — | — | — | ✅ issue | — | — |
| NCR disposition / return NC | ✅ | ✅ | — | ✅ | — | — | — | — | — | — |
| Dispatch / pickup | ✅ | ✅ | — | ✅ | — | ✅ pickup | — | — | ✅ | — |
| Issue invoice | ✅ | ✅ | ✅ | — | — | ✅ auto at pickup | — | — | — | — |
| Cancel invoice, credit note | ✅ | — | ✅ | — | — | — | — | — | — | — |
| Record payment | ✅ | ✅ | ✅ | — | — | ✅ | — | — | — | — |
| Refund / approve cash variance | ✅ | — | ✅ | approve variance | — | — | — | — | — | — |
| Financial reports, outstanding | ✅ | ✅ | ✅ | — | — | own session | — | — | — | — |
| Audit log | ✅ | ✅ | — | — | — | — | — | — | — | — |

**Field-level rule:** floor roles (OPERATOR, QC_INSPECTOR, DISPATCH) never receive prices, rates or balances in API responses. Responses are shaped per role on the server.

**Step-up (fresh MFA within 10 min) required for:** refunds, invoice cancellation, rate changes, role or device changes, integration secrets, credit-limit override, cash variance approval, tolerance amendment, data export.

### 13.4 Tenant isolation, three layers

1. **Application:** the tenant comes from the session, and a scoped DB helper (`tenantDb(ctx)`) adds `tenant_id` to every query.
2. **Database RLS:** every tenant table has `ENABLE` + `FORCE ROW LEVEL SECURITY` with a policy of `tenant_id = app.current_tenant()`. The runtime role `aster_app` has **no** `BYPASSRLS`. The context is set with `set_config('app.tenant_id', …, true)`, which is transaction-local and safe with pooling.
3. **Referential:** every tenant table has `UNIQUE (tenant_id, id)`, and all FKs are **composite** `(tenant_id, x_id)`, so a row cannot reference another tenant's row even by a bug.

Public endpoints (QR form, tracking, pay page, webhooks) resolve their tenant through narrow `SECURITY DEFINER` functions (for example `app.resolve_public_code`) and then set the context.

### 13.5 Other security controls

| Area | Control |
|---|---|
| CSRF | SameSite=Lax cookies + `Origin` check on every mutation + JSON-only bodies |
| Headers | Strict CSP (no inline scripts), HSTS, `frame-ancestors 'none'`, `Referrer-Policy: same-origin`, `Permissions-Policy` (camera only on scan pages) |
| Files | Type sniffing (JPEG/PNG/WebP/PDF only), size cap, client-side resize to ≤ 1600 px WebP, **EXIF/GPS stripped**, random storage keys, served only after a tenant + entity permission check (streamed, or a 60-second signed URL) |
| Secrets | Integration secrets are AES-256-GCM envelope-encrypted with a key ID (rotation). The master key comes from a Docker secret or KMS and is never in the database or Git |
| Audit | `audit_log` is append-only (UPDATE/DELETE revoked) and hash-chained per tenant. Verification walks the `prev_hash` links |
| Webhooks | Per-integration URL, signature verification, replay window, event-ID dedupe |
| Concurrency | `version` per aggregate → **409 Conflict** with the latest state. Unique indexes guard duplicates (DC, dispatch, billing, UTR) |
| Supply chain | Lockfile, Renovate, osv-scanner, SBOM, cosign-signed images |
| Privacy (DPDP Act 2023 + Rules) | Purpose-limited data, consent ledger, retention per data class (photos default 24 months, financial records per GST retention), export and erasure for walk-in individuals where law allows, breach-notification runbook, India-region hosting |

---

## 14. India-specific design points

> [!WARNING]
> Tax and legal points below are design inputs, not advice. Confirm SAC code, GST rate, invoicing and e-invoice applicability with the client's chartered accountant. Every rate and threshold is **configuration**, never hard-coded.

| Topic | Design |
|---|---|
| GST | `tax_rate` table (basis points, validity dates). CGST+SGST when place of supply = supplier state, otherwise IGST. Job-work SAC under heading 9988, with the exact code and rate configurable |
| Invoice numbering | Per **financial year (April–March)**, consecutive, ≤ 16 characters, unique per FY. Gapless allocation from `number_series` inside the issuing transaction. Drafts have no number |
| Low-value B2C | Secondary invoices are issued per job by default. Daily consolidated invoices for very small unregistered-buyer supplies are an optional, CA-approved setting |
| e-Invoice (IRN) | `EInvoiceProvider` plugin (GSP or IRP API). Stores IRN, ack number and signed QR. Off by default for micro businesses below the threshold |
| Job-work challans | The outward DC quotes the customer's inward DC number and date. The e-way bill number is captured when applicable (generation via plugin later) |
| Tally | `AccountingExporter`: Tally XML for sales vouchers, receipts and ledgers (customer master fields mirror the prototype's Tally-style ledger). On-prem can push straight to Tally's local XML port |
| Numbers and locale | INR with `en-IN` grouping (1,23,456.00), IST, DD-MM-YYYY on documents |
| Languages | English, Hindi + one regional language (Tamil, Marathi, Gujarati, Kannada or Telugu) for UI and templates |
| UPI | See §11. Merchant VPA, intent/QR flows, UTR uniqueness |
| Phone numbers | E.164 storage (`+91XXXXXXXXXX`), validated as in the prototype's `phoneNumber()` |

---

## 15. Observability, backup and operations

- **Health endpoints:** `/healthz` (process) and `/readyz` (DB, storage, queue lag).
- **Key alerts** (to the vendor in SaaS, and to the owner's WhatsApp on-prem): backup older than 26 h, disk > 80%, outbox oldest PENDING > 15 min, webhook signature failures, payment intents pending > 30 min, cash session open > 14 h, licence expiring.
- **Business dashboards:** WIP by status and age, furnace utilisation, promised-time breaches (Secondary), QC failure rate by process, outstanding by age bucket, daily cash summary.
- **Restore drills:** monthly in SaaS (automated restore to a scratch instance + checksum), and a guided quarterly drill on-prem.

---

## 16. Testing and quality gates

These regression checks carry over from the prototype's `AGENTS.md`, now against real Postgres via Testcontainers:

| Area | Test |
|---|---|
| Receiving | Primary with multiple groups per DC. Secondary 60-second flow. Duplicate DC rejected. Pre-inward conversion. Combined weight stored once, no per-part weight |
| Shared batches | Multi-customer load keeps every allocation. A job can't be in two running batches. Split load records counted pieces only |
| Failed inspection | FAIL → ON_HOLD. The client cannot force PASS. Rework → re-inspection. Certificate blocked |
| Release | PASS → READY. The certificate lists **all** components |
| Dispatch weight | Over tolerance → rejected by the service **and** the DB CHECK |
| Duplicate dispatch | Second dispatch of the same job → unique violation → 409 |
| Concurrency | Two tablets edit the same job → second gets 409 with the latest version |
| Payments | Webhook replay is idempotent. Bad signature rejected. Amount mismatch → exception queue. A reused UTR is rejected. Cash without an open session is rejected |
| Messaging | No consent → SKIPPED. STOP → opted out. Dedupe on retry |
| Auth | Unauthenticated → 401. PIN on a non-enrolled device → rejected. Floor role gets no prices. Step-up enforced |
| Isolation | Tenant A cannot read B's job, photo or file by ID (404). RLS test with an unset tenant context returns 0 rows |
| UI | Playwright on desktop and phone viewports for inward, counter, load, inspect and dispatch screens |
| Load | k6 at **10×** the expected peak (≈ 50 req/s) with p95 < 300 ms |

CI gates: typecheck, lint (including module boundaries), unit and integration tests, migration up/down on a copy of seed data, image build + SBOM + signing.

---

## 17. Repository layout (proposed)

```text
aster/
├─ apps/
│  ├─ server/                 # Fastify composition root, routes, workers, CLI (aster-ctl)
│  └─ web/                    # React PWA: office, counter, floor, public pages (code-split)
├─ packages/
│  ├─ core/                   # Money, weight, ids, errors, tenant context, plugin interfaces
│  ├─ db/                     # Drizzle schema, SQL migrations (RLS, triggers, views), seeds
│  ├─ modules/
│  │  ├─ identity/  tenancy/  masters/  inward/  production/  quality/
│  │  ├─ dispatch/  billing/  payments/  notifications/  documents/  files/  reporting/
│  │  └─ <module>/{service.ts, events.ts, routes.ts, repo/, rules/, __tests__/}
│  ├─ plugins/
│  │  ├─ payments-upi-direct/  payments-razorpay/  payments-cashfree/
│  │  ├─ payments-phonepe/     payments-stripe/
│  │  ├─ messaging-meta-whatsapp/  messaging-gupshup/  messaging-msg91/  messaging-smtp/
│  │  ├─ storage-fs/  storage-s3/
│  │  └─ accounting-tally/  einvoice-gsp/
│  └─ ui/                     # shadcn/ui components (migrated from the prototype)
├─ deploy/
│  ├─ compose.saas.yml  compose.onprem.yml  Caddyfile.*
│  └─ scripts/ backup.sh  restore.sh  aster-ctl
└─ docs/  architecture, schema, ER diagram, runbooks
```

---

## 18. Delivery roadmap

Rough sizing assumes 2 full-stack developers + part-time QA. It is an estimate, not a commitment.

| Phase | Scope | Indicative effort |
|---|---|---|
| **0. Foundations** | Monorepo, CI, Postgres + RLS + composite FKs, identity (password + TOTP + OTP), tenancy, audit chain, idempotency, storage adapters, Docker Compose for both modes | 2–3 weeks |
| **1. MVP (go-live)** | Masters, Primary + Secondary inward (incl. free trials, rework, delayed challans), job tags & scanning, furnace batches, inspection & ERPMET certificates, full-group dispatch (with same-number DC/Invoice regen & unprocessed/tray returns), **UPI Direct + cash sessions + TDS/part-payment allocations**, WhatsApp/Email alerts & overdue follow-up, Tally XML export, on-prem installer + backups | 8–10 weeks |
| **2. Phase 2 Extensions** | **Sales Order Management** (PO entry, pending PO qty via `sales_order_id`/`sales_order_line_id` hooks), **Purchase Management** (indents, POs, GRN, purchase bills, supplier payments + Tally XML), QR pre-inward, gateway UPI (Razorpay/Cashfree), customer portal | 6–8 weeks |
| **3. Scale and international** | Stripe + multi-currency + generic tax engine, passkeys & enrolled-device tablet PINs, e-invoice plugin, weighing-scale integration (Web Serial), partial dispatch | Ongoing |

---

## 19. Alternatives considered

| Option | Verdict | Reason |
|---|---|---|
| Keep Cloudflare Workers + D1 + R2 | ❌ | No on-prem path for D1. No RLS. Workers are a poor fit for long-running workers and polling |
| **ERPNext / Frappe** (GPLv3) with a custom app | ⚠️ Viable if the client wants full accounting | Strong India/GST support, but heavy for a micro on-prem box (MariaDB + Redis + bench). Shop-floor scan UX and multi-tenant SaaS packaging take effort. GPL affects distribution |
| Odoo Community (LGPLv3) | ⚠️ | Same trade-off. The MRP module is not a natural fit for customer-owned job work |
| Django + HTMX | ✅ Equal alternative | Great if the team is Python-first (free admin UI). TypeScript is chosen to reuse the prototype UI and run one language |
| Microservices / Kubernetes | ❌ | Operations cost far beyond the value at this scale |
| Redis/BullMQ, Kafka | ❌ for now | pg-boss + outbox cover the need with zero extra services |
| Keycloak / Zitadel as the IdP | Later, optional | Excellent for enterprise SSO, too heavy for a mini-PC. The identity module can accept OIDC later |
| SQLite for on-prem | ❌ | Two databases to support. No RLS. Weaker concurrency for multiple tablets |
| Unofficial WhatsApp automation | ❌ | Against WhatsApp terms. Bans would cut customers off |

---

## 20. Open questions for the client

1. Is **Tally** already in use? If yes, export only or two-way sync?
2. GST registration type and **turnover band** (decides e-invoice applicability and invoice formats)?
3. UPI: a bank **merchant VPA** (UPI Direct) or a **gateway** (auto-reconciliation, fees)? Which bank?
4. Billing basis mix: per kg, per piece, per lot? Minimum charges? Per-customer rate cards?
5. Billing for Primary customers: an invoice **per dispatch**, or consolidated weekly/monthly?
6. Do Secondary customers ever need certificates or credit?
7. Is **partial dispatch** needed in v1? The design supports it later. v1 is full-group, as in the prototype.
8. Is the `RETURNED_NC` path (failed goods returned without certificate after customer acknowledgement) acceptable under the client's quality rules?
9. Weighing scale make/model (RS-232/USB) for direct weight capture?
10. Number of furnaces and types. Is furnace data logging (temperature/time) needed?
11. Languages for staff UI and WhatsApp templates?
12. SaaS or on-prem for this client? Internet reliability at the site? UPS available?

---

## 21. Limits of this document

- This is a **design**. Nothing here is implemented in the current prototype, which keeps its documented limits: full-group dispatch, HV hardness and case-depth checks, per-kg billing, illustrative taxes, preview documents, per-user demo isolation and keyboard-scanner barcode input.
- Provider pricing, WhatsApp policies, NPCI rules and GST rules change. Verify them at implementation time.
- Certificates in v2 are **issued and numbered documents with a verification QR**, not digitally signed PDFs. Digital signatures (DSC/eSign) would be a later plugin.
- Accounting stops at invoices, receipts, allocations and outstanding. A general ledger, payroll and inventory of consumables are out of scope (export to Tally instead).
