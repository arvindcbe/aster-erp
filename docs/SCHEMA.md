# Aster v3 ("Neon") — PostgreSQL Relational Schema & Audit Design

| | |
|---|---|
| **Status** | Proposed Schema Blueprint (no application code or migrations implemented yet) |
| **Date** | 2026-12-08 |
| **Branch** | `doc-aster-v3-design-by-neon` |
| **Companion Documents** | [ARCHITECTURE.md](./ARCHITECTURE.md) · [ROADMAP.md](./ROADMAP.md) |
| **Target Engine** | PostgreSQL 17 / 18 (Neon Serverless Postgres or Docker Postgres 17/18) + Drizzle ORM |

This document defines the complete normalized PostgreSQL schema for **Aster v3 ("Neon")**, evolving [aster_schema_by_claude.md](../aster_schema_by_claude.md) with first-class **Part Masters**, **Material Grades**, **Customer Specifications**, **Versioned Multi-Step Heat Treat Process Recipes**, **Split-Lot Sublot Routing (`work_order_sublots`)**, **CQI-9 Furnace Cycle Logs & Calibration**, **First-Class Process Overrides**, **As-Quenched & Case-Depth Lab Testing**, **Certificates of Conformance (CoC)**, and **ISO 9001 / CQI-9 Immutable Hash-Chained Audit Logging**.

---

## 1. Schema Conventions & Physical vs. JSONB Storage Boundary

| Convention | Rule |
|---|---|
| **Primary Keys** | `id uuid PRIMARY KEY DEFAULT uuidv7()` (PG 18 native `uuidv7()`; on PG 17, supply UUIDv7 from Drizzle `$defaultFn(() => uuidv7())`). |
| **Public Codes** | Random Crockford Base32 `public_code` (`d_public_code`, ≥ 50 bits) for QR tags, tracking, pay pages, and CoC verification—never sequential IDs or PII. |
| **Tenant Isolation** | Every business table carries `tenant_id uuid NOT NULL`, `UNIQUE (tenant_id, id)`, and **composite foreign keys** `(tenant_id, ...)` plus PostgreSQL Row-Level Security (`FORCE ROW LEVEL SECURITY`). |
| **Exact Numerics** | Weights: `numeric(12,3)` kg (`d_weight_kg`). Temperatures: `numeric(6,1)` °C. Case depths: `numeric(6,3)` mm. White layer: `numeric(6,1)` µm. Money: `bigint` minor units (paise/cents) + `currency char(3)`. |
| **No Inferred Part Weights** | `part_masters` and `work_order_components` store **no per-piece weight column**. Only `work_orders.received_weight_kg` (group weight), explicit physical scale measurements (`measured_sublot_weight_kg`, `measured_load_weight_kg`), and `shipment_work_orders.dispatched_weight_kg` exist. |
| **Optimistic Concurrency** | Mutable aggregates (`work_orders`, `work_order_sublots`, `furnace_batches`, `invoices`, `payments`) carry `version integer NOT NULL DEFAULT 1` checked on `UPDATE` (`409 Conflict` on mismatch). |

### Physical Relational Tables vs. Bounded JSONB Columns

| Storage Kind | Examples | Why |
|---|---|---|
| **Physical Relational Tables** | `tenants`, `tenant_memberships`, `customers`, `material_grades`, `customer_specifications`, `part_masters`, `process_recipes`, `recipe_steps`, `receiving_receipts`, `work_orders`, `work_order_components`, `work_order_packages`, `work_order_sublots`, `furnaces`, `furnace_batches`, `furnace_batch_allocations`, `furnace_cycle_logs`, `process_overrides`, `qa_inspections`, `qa_hardness_readings`, `qa_case_depth_results`, `non_conformances`, `certificates_of_conformance`, `shipments`, `invoices`, `payments`, `audit_logs` | Enforces foreign-key traceability, CQI-9 recall queries, `CHECK` constraints, partial unique indexes, and RLS |
| **Bounded JSONB Columns** | `material_grades.chemistry_spec_json`, `furnace_batches.setpoint_snapshot`, `furnace_cycle_logs.downsampled_time_temp_series`, `certificates_of_conformance.certified_payload_snapshot`, `audit_logs.before_data` / `after_data`, `invoices.billing_address_snapshot` | Immutable point-in-time snapshots, variable PLC time-series curves, or flexible config without polluting relational FKs |

---

## 2. Entity-Relationship Diagrams

### 2.1 Master Data, Recipes, Receiving & Split Sublots

```mermaid
erDiagram
    TENANT ||--o{ TENANT_MEMBERSHIP : has
    TENANT ||--o{ CUSTOMER : owns
    TENANT ||--o{ MATERIAL_GRADE : defines
    TENANT ||--o{ CUSTOMER_SPECIFICATION : defines
    TENANT ||--o{ PART_MASTER : defines
    TENANT ||--o{ PROCESS_RECIPE : defines
    TENANT ||--o{ RECEIVING_RECEIPT : records
    TENANT ||--o{ WORK_ORDER : tracks

    CUSTOMER ||--o{ CUSTOMER_CONTACT : has
    CUSTOMER ||--o{ CUSTOMER_SPECIFICATION : requires
    CUSTOMER ||--o{ PART_MASTER : owns
    MATERIAL_GRADE ||--o{ PART_MASTER : alloy
    CUSTOMER_SPECIFICATION ||--o{ PART_MASTER : governs
    PROCESS_RECIPE ||--o{ PART_MASTER : default_route
    PROCESS_RECIPE ||--|{ RECIPE_STEP : contains

    CUSTOMER ||--o{ RECEIVING_RECEIPT : delivers
    RECEIVING_RECEIPT ||--|{ WORK_ORDER : creates
    CUSTOMER ||--o{ WORK_ORDER : owns
    PROCESS_RECIPE ||--o{ WORK_ORDER : targets
    CUSTOMER_SPECIFICATION ||--o{ WORK_ORDER : applies

    WORK_ORDER ||--|{ WORK_ORDER_COMPONENT : lists
    PART_MASTER o|--o{ WORK_ORDER_COMPONENT : references
    WORK_ORDER ||--|{ WORK_ORDER_PACKAGE : arrives_in
    WORK_ORDER ||--|{ WORK_ORDER_SUBLOT : splits_into
    WORK_ORDER_SUBLOT ||--|{ WORK_ORDER_SUBLOT_COMPONENT : allocates_qty

    TENANT {
        uuid id PK
        text slug
        text deployment_mode
    }
    CUSTOMER {
        uuid id PK
        text code
        text ledger_name
        text customer_type
    }
    MATERIAL_GRADE {
        uuid id PK
        text code "4140, 8620, D2, H13"
        text standard
    }
    CUSTOMER_SPECIFICATION {
        uuid id PK
        text spec_code "AMS 2759, CQI-9"
        smallint max_reheat_cycles
    }
    PART_MASTER {
        uuid id PK
        text part_number
        numeric max_section_thickness_mm "soak reference only"
    }
    PROCESS_RECIPE {
        uuid id PK
        text recipe_code
        integer version_no
        text status "DRAFT, APPROVED, RETIRED"
        text process_category
    }
    RECIPE_STEP {
        uuid id PK
        smallint step_no
        text step_type "AUSTENITIZE, CARBURIZE, QUENCH, TEMPER"
        numeric target_temp_c
        text quench_medium
    }
    RECEIVING_RECEIPT {
        uuid id PK
        text receipt_no
        text channel "PRIMARY, SECONDARY_EXPRESS"
        text customer_dc_number
    }
    WORK_ORDER {
        uuid id PK
        text work_order_no
        numeric received_weight_kg "Combined group weight stored once"
        numeric permitted_weight_variance_kg
        text priority "STANDARD, RUSH, HOT_BREAKDOWN"
        text qa_status
        text status
    }
    WORK_ORDER_COMPONENT {
        uuid id PK
        integer received_qty "No weight column"
        integer destructive_sample_qty
        integer scrap_qty
    }
    WORK_ORDER_PACKAGE {
        uuid id PK
        text packaging_type
        integer container_count
    }
    WORK_ORDER_SUBLOT {
        uuid id PK
        text sublot_code "A, B, R1"
        numeric measured_sublot_weight_kg "NULL unless physically weighed"
        text status
    }
    WORK_ORDER_SUBLOT_COMPONENT {
        uuid id PK
        integer piece_qty
    }
```

### 2.2 Furnaces, M:N Batching, QA Lab, Overrides, CoC, Shipping & Audit

```mermaid
erDiagram
    FURNACE ||--o{ FURNACE_BATCH : runs
    PROCESS_RECIPE ||--o{ FURNACE_BATCH : executes
    RECIPE_STEP ||--o{ FURNACE_BATCH : targets_step
    FURNACE_BATCH ||--|{ FURNACE_BATCH_ALLOCATION : loads
    WORK_ORDER ||--o{ FURNACE_BATCH_ALLOCATION : routed_to
    WORK_ORDER_SUBLOT ||--o{ FURNACE_BATCH_ALLOCATION : processed_in

    FURNACE_BATCH ||--o| FURNACE_CYCLE_LOG : telemetry
    FURNACE_BATCH ||--o{ PROCESS_OVERRIDE : authorizes
    WORK_ORDER_SUBLOT o|--o{ PROCESS_OVERRIDE : scoped_to

    WORK_ORDER ||--o{ QA_INSPECTION : tested_by
    WORK_ORDER_SUBLOT o|--o{ QA_INSPECTION : evaluates
    FURNACE_BATCH o|--o{ QA_INSPECTION : verifies
    LAB_INSTRUMENT ||--o{ QA_INSPECTION : calibrates
    QA_INSPECTION ||--o{ QA_HARDNESS_READING : measures
    QA_INSPECTION ||--o| QA_CASE_DEPTH_RESULT : measures
    QA_INSPECTION ||--o| NON_CONFORMANCE : triggers

    WORK_ORDER ||--o{ CERTIFICATE_OF_CONFORMANCE : certifies
    CERTIFICATE_OF_CONFORMANCE ||--|{ COC_COMPONENT : lists_all
    CERTIFICATE_OF_CONFORMANCE ||--|{ COC_BATCH_LINEAGE : traces_batches

    SHIPMENT ||--|{ SHIPMENT_WORK_ORDER : dispatches
    WORK_ORDER ||--o{ SHIPMENT_WORK_ORDER : shipped_via
    SHIPMENT_WORK_ORDER ||--|{ SHIPMENT_COMPONENT : returns_counts
    INVOICE ||--|{ INVOICE_LINE : bills
    WORK_ORDER o|--o{ INVOICE_LINE : charged_on
    INVOICE ||--o{ PAYMENT : settles
    TENANT ||--o{ AUDIT_LOG : appends

    FURNACE {
        uuid id PK
        text code
        text furnace_type
        numeric max_load_weight_kg
        date tus_valid_until
    }
    FURNACE_BATCH {
        uuid id PK
        text batch_no
        text status
        timestamptz cycle_started_at
        timestamptz quench_started_at
        boolean has_recipe_override
    }
    FURNACE_BATCH_ALLOCATION {
        uuid id PK
        integer pieces_loaded
        numeric measured_load_weight_kg
    }
    FURNACE_CYCLE_LOG {
        uuid id PK
        text source_type "MANUAL, CSV_PLC_IMPORT"
        boolean excursion_detected
        bytea raw_file_sha256
    }
    PROCESS_OVERRIDE {
        uuid id PK
        text override_type
        uuid approved_by FK
        bigint audit_log_id FK
    }
    QA_INSPECTION {
        uuid id PK
        text inspection_stage "INCOMING, AS_QUENCHED, FINAL_RELEASE"
        text result "PASS, FAIL, HOLD"
        integer destructive_pieces_consumed
    }
    QA_HARDNESS_READING {
        uuid id PK
        text scale
        numeric measured_value
        boolean in_spec
    }
    QA_CASE_DEPTH_RESULT {
        uuid id PK
        numeric effective_case_depth_mm
        numeric white_layer_um
    }
    NON_CONFORMANCE {
        uuid id PK
        text ncr_no
        text disposition "REWORK_TEMPER_ONLY, REWORK_FULL_REHEAT, RETURN_NON_CONFORMING"
    }
    CERTIFICATE_OF_CONFORMANCE {
        uuid id PK
        text coc_no
        text status "ISSUED, REVOKED"
        bytea pdf_sha256
    }
    SHIPMENT_WORK_ORDER {
        uuid id PK
        numeric dispatched_weight_kg
        numeric received_weight_kg
        numeric tolerance_kg
    }
    AUDIT_LOG {
        bigint id PK
        text action
        bytea prev_hash
        bytea entry_hash
    }
```

---

## 3. Bootstrap, Extensions, Domains & Identity / RBAC

```sql
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS citext;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE SCHEMA IF NOT EXISTS app;

-- Transaction-local RLS context helpers (set inside withTenantTransaction())
CREATE OR REPLACE FUNCTION app.current_tenant() RETURNS uuid
  LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('app.tenant_id', true), '')::uuid $$;

CREATE OR REPLACE FUNCTION app.current_user_id() RETURNS uuid
  LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('app.user_id', true), '')::uuid $$;

-- Shared MES & commercial domains
CREATE DOMAIN d_weight_kg       AS numeric(12,3) CHECK (VALUE > 0);
CREATE DOMAIN d_temp_c          AS numeric(6,1)  CHECK (VALUE BETWEEN -200.0 AND 1400.0);
CREATE DOMAIN d_hardness_scale  AS text CHECK (VALUE IN ('HRC','HRB','HRA','HV','HB','SHORE_D'));
CREATE DOMAIN d_process_cat     AS text CHECK (VALUE IN (
  'HARDENING','TEMPERING','CARBURIZING','CARBONITRIDING','NITRIDING',
  'ANNEALING','NORMALIZING','STRESS_RELIEVING','INDUCTION','VACUUM','CRYOGENIC'
));
CREATE DOMAIN d_furnace_type    AS text CHECK (VALUE IN (
  'SEALED_QUENCH','PIT_CARBURIZE','VACUUM','GAS_NITRIDING','PLASMA_NITRIDING',
  'INDUCTION','TEMPERING_AIR','BOX_CHAMBER','SALT_BATH','CONTINUOUS_MESH'
));
CREATE DOMAIN d_quench_media    AS text CHECK (VALUE IN (
  'OIL_FAST','OIL_MEDIUM','MARQUENCH_HOT_OIL','POLYMER_PAG','WATER','BRINE',
  'GAS_N2_HIGH_PRESSURE','FORCED_AIR','FURNACE_COOL','NONE'
));
CREATE DOMAIN d_channel         AS text CHECK (VALUE IN ('PRIMARY','SECONDARY_EXPRESS'));
CREATE DOMAIN d_phone           AS text CHECK (VALUE ~ '^\+[1-9][0-9]{7,14}$');
CREATE DOMAIN d_currency        AS char(3) CHECK (VALUE ~ '^[A-Z]{3}$');
CREATE DOMAIN d_gstin           AS text CHECK (VALUE ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$');
CREATE DOMAIN d_state_code      AS char(2) CHECK (VALUE ~ '^[0-9]{2}$');
CREATE DOMAIN d_public_code     AS text CHECK (VALUE ~ '^[0-9A-HJKMNP-TV-Z]{10,16}$');

CREATE TABLE tenants (
  id              uuid PRIMARY KEY DEFAULT uuidv7(),
  slug            text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9][a-z0-9-]{2,39}$'),
  legal_name      text NOT NULL,
  trade_name      text,
  country_code    char(2) NOT NULL DEFAULT 'IN',
  gstin           d_gstin,
  state_code      d_state_code,
  base_currency   d_currency NOT NULL DEFAULT 'INR',
  timezone        text NOT NULL DEFAULT 'Asia/Kolkata',
  fy_start_month  smallint NOT NULL DEFAULT 4 CHECK (fy_start_month BETWEEN 1 AND 12),
  deployment_mode text NOT NULL DEFAULT 'SAAS' CHECK (deployment_mode IN ('SAAS','ONPREM')),
  settings        jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  version         integer NOT NULL DEFAULT 1
);

CREATE TABLE users (
  id                uuid PRIMARY KEY DEFAULT uuidv7(),
  kind              text NOT NULL DEFAULT 'STANDARD' CHECK (kind IN ('STANDARD','FLOOR_ONLY')),
  display_name      text NOT NULL,
  email             citext UNIQUE,
  phone             d_phone UNIQUE,
  password_hash     text,                                   -- argon2id
  totp_secret_enc   bytea,                                  -- AES-256-GCM encrypted TOTP seed
  has_passkey       boolean NOT NULL DEFAULT false,
  status            text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','DISABLED')),
  created_at        timestamptz NOT NULL DEFAULT now(),
  CHECK (kind = 'FLOOR_ONLY' OR email IS NOT NULL OR phone IS NOT NULL)
);

CREATE TABLE tenant_memberships (
  id                   uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id            uuid NOT NULL REFERENCES tenants(id),
  user_id              uuid NOT NULL REFERENCES users(id),
  roles                text[] NOT NULL CHECK (
                         cardinality(roles) > 0 AND
                         roles <@ ARRAY['ADMIN','METALLURGIST_QA','FURNACE_OPERATOR','SHIPPING_RECEIVING']::text[]
                       ),
  employee_code        text,
  pin_hash             text,                                -- argon2id; valid ONLY on enrolled_devices
  pin_failed_attempts  smallint NOT NULL DEFAULT 0,
  pin_locked_until     timestamptz,
  status               text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('INVITED','ACTIVE','SUSPENDED')),
  created_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, user_id),
  UNIQUE (tenant_id, employee_code)
);

CREATE TABLE enrolled_devices (
  id                 uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id          uuid NOT NULL REFERENCES tenants(id),
  name               text NOT NULL,                         -- "SQF Bay Tablet 01"
  kind               text NOT NULL CHECK (kind IN ('FLOOR_TABLET','LAB_WORKSTATION','COUNTER_PC','OFFICE_PC')),
  secret_hash        bytea NOT NULL UNIQUE,                 -- SHA-256 of __Host-aster_dev cookie
  allowed_roles      text[] NOT NULL DEFAULT '{FURNACE_OPERATOR}',
  pin_login_enabled  boolean NOT NULL DEFAULT true,
  locked_until       timestamptz,
  enrolled_by        uuid NOT NULL REFERENCES users(id),
  enrolled_at        timestamptz NOT NULL DEFAULT now(),
  revoked_at         timestamptz,
  UNIQUE (tenant_id, id)
);

CREATE TABLE sessions (
  id                  uuid PRIMARY KEY DEFAULT uuidv7(),
  token_hash          bytea NOT NULL UNIQUE,                -- SHA-256 of __Host-aster_sid
  tenant_id           uuid REFERENCES tenants(id),
  user_id             uuid NOT NULL REFERENCES users(id),
  device_id           uuid REFERENCES enrolled_devices(id),
  auth_method         text NOT NULL CHECK (auth_method IN ('PASSKEY','PASSWORD_TOTP','PASSWORD','DEVICE_PIN')),
  strong_auth_at      timestamptz,                          -- required <= 10 min ago for step-up e-sign
  idle_expires_at     timestamptz NOT NULL,
  absolute_expires_at timestamptz NOT NULL,
  revoked_at          timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  CHECK (auth_method <> 'DEVICE_PIN' OR device_id IS NOT NULL)
);

CREATE TABLE request_idempotency (
  tenant_id     uuid NOT NULL REFERENCES tenants(id),
  key           text NOT NULL,
  method        text NOT NULL,
  path          text NOT NULL,
  request_hash  bytea NOT NULL,
  status_code   smallint,
  response      jsonb,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, key)
);
```

---

## 4. Customers, Material Grades, Specifications & Part Masters

```sql
CREATE TABLE customers (
  id                           uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id                    uuid NOT NULL REFERENCES tenants(id),
  code                         text NOT NULL CHECK (code ~ '^[A-Z0-9-]{2,16}$'),
  ledger_name                  text NOT NULL,
  short_name                   text,
  customer_type                text NOT NULL DEFAULT 'ACCOUNT' CHECK (customer_type IN ('ACCOUNT','WALK_IN')),
  gst_treatment                text NOT NULL DEFAULT 'REGISTERED' CHECK (
                                 gst_treatment IN ('REGISTERED','UNREGISTERED','COMPOSITION','SEZ','OVERSEAS','CONSUMER')),
  gstin                        d_gstin,
  state_code                   d_state_code,
  credit_limit_minor           bigint CHECK (credit_limit_minor >= 0),
  credit_days                  smallint CHECK (credit_days >= 0),
  credit_control               text NOT NULL DEFAULT 'WARN' CHECK (credit_control IN ('NONE','WARN','BLOCK_SHIPPING')),
  default_weight_tolerance_kg  numeric(10,3) NOT NULL DEFAULT 0.200 CHECK (default_weight_tolerance_kg >= 0),
  notify_policy                text NOT NULL DEFAULT 'KEY_EVENTS' CHECK (notify_policy IN ('ALL','KEY_EVENTS','DAILY_DIGEST','NONE')),
  archived_at                  timestamptz,
  created_at                   timestamptz NOT NULL DEFAULT now(),
  version                      integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, code),
  CHECK (gst_treatment NOT IN ('REGISTERED','COMPOSITION','SEZ') OR gstin IS NOT NULL)
);
CREATE INDEX customers_name_trgm ON customers USING gin (ledger_name gin_trgm_ops);

CREATE TABLE customer_contacts (
  id             uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id      uuid NOT NULL REFERENCES tenants(id),
  customer_id    uuid NOT NULL,
  name           text NOT NULL,
  role_label     text,                                      -- "QA Manager", "Dispatch", "Accounts"
  phone          d_phone,
  email          citext,
  whatsapp_opt_in boolean NOT NULL DEFAULT false,
  notify_events  text[] NOT NULL DEFAULT '{WO_RECEIVED,WO_READY,WO_SHIPPED,INVOICE_ISSUED}',
  is_primary     boolean NOT NULL DEFAULT false,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customers (tenant_id, id),
  CHECK (phone IS NOT NULL OR email IS NOT NULL)
);

CREATE TABLE material_grades (
  id                   uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id            uuid NOT NULL REFERENCES tenants(id),
  code                 text NOT NULL,                       -- e.g. '4140', '8620', 'D2', 'H13', '1045', '17-4PH', 'SS420'
  name                 text NOT NULL,                       -- 'AISI 4140 / EN19 / 42CrMo4'
  standard             text,                                -- 'AISI / SAE / EN / IS / DIN'
  alloy_group          text NOT NULL CHECK (alloy_group IN ('CARBON_STEEL','LOW_ALLOY','CARBURIZING_ALLOY','TOOL_STEEL','STAINLESS','CAST_IRON','OTHER')),
  chemistry_spec_json  jsonb NOT NULL DEFAULT '{}'::jsonb,  -- e.g. {"C":"0.38-0.43","Cr":"0.80-1.10","Mo":"0.15-0.25"}
  active               boolean NOT NULL DEFAULT true,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, code)
);

CREATE TABLE customer_specifications (
  id                           uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id                    uuid NOT NULL REFERENCES tenants(id),
  customer_id                  uuid,                        -- NULL = industry standard (AMS 2759, CQI-9, IS 1570)
  spec_code                    text NOT NULL,               -- e.g. 'AMS-2759-1', 'OEM-HT-402'
  title                        text NOT NULL,
  revision                     text NOT NULL DEFAULT 'Rev 0',
  max_reheat_cycles            smallint NOT NULL DEFAULT 1 CHECK (max_reheat_cycles BETWEEN 0 AND 3),
  requires_time_temp_chart     boolean NOT NULL DEFAULT true,
  requires_as_quenched_check   boolean NOT NULL DEFAULT false,
  notes                        text,
  active                       boolean NOT NULL DEFAULT true,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, spec_code, revision),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customers (tenant_id, id)
);

-- NOTE: part_masters stores max_section_thickness_mm for metallurgical soak rules,
-- NEVER a per-piece weight column for billing or split-lot weight derivation.
CREATE TABLE part_masters (
  id                           uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id                    uuid NOT NULL REFERENCES tenants(id),
  customer_id                  uuid NOT NULL,
  part_number                  text NOT NULL,
  part_name                    text NOT NULL,
  drawing_number               text,
  drawing_revision             text,
  material_grade_id            uuid NOT NULL,
  customer_spec_id             uuid,
  default_recipe_id            uuid,                        -- FK added after process_recipes
  max_section_thickness_mm     numeric(8,2) CHECK (max_section_thickness_mm > 0),
  active                       boolean NOT NULL DEFAULT true,
  created_at                   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, customer_id, part_number),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customers (tenant_id, id),
  FOREIGN KEY (tenant_id, material_grade_id) REFERENCES material_grades (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_spec_id) REFERENCES customer_specifications (tenant_id, id)
);
CREATE INDEX part_masters_search_trgm ON part_masters USING gin (part_name gin_trgm_ops);

CREATE TABLE number_series (
  id          uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  doc_type    text NOT NULL CHECK (doc_type IN (
                'RECEIPT','WO_PRIMARY','WO_SECONDARY','BATCH','NCR','COC','SHIPMENT','INVOICE','PAYMENT')),
  fy_label    text NOT NULL CHECK (fy_label ~ '^[0-9]{4}-[0-9]{2}$'),
  prefix      text NOT NULL,
  next_value  bigint NOT NULL DEFAULT 1 CHECK (next_value > 0),
  pad_width   smallint NOT NULL DEFAULT 5,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, doc_type, fy_label)
);
```

---

## 5. Heat Treat Process Recipes & Ordered Thermal Steps

```sql
CREATE TABLE process_recipes (
  id                          uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id                   uuid NOT NULL REFERENCES tenants(id),
  recipe_code                 text NOT NULL,                -- e.g. 'RCP-4140-QT-45HRC'
  version_no                  integer NOT NULL DEFAULT 1 CHECK (version_no > 0),
  name                        text NOT NULL,
  process_category            d_process_cat NOT NULL,
  compatible_furnace_types    d_furnace_type[] NOT NULL CHECK (cardinality(compatible_furnace_types) > 0),
  material_grade_id           uuid,
  customer_spec_id            uuid,
  -- Target metallurgical acceptance limits
  target_hardness_scale       d_hardness_scale NOT NULL,
  as_quenched_min             numeric(6,1),
  as_quenched_max             numeric(6,1),
  final_hardness_min          numeric(6,1) NOT NULL,
  final_hardness_max          numeric(6,1) NOT NULL,
  core_hardness_min           numeric(6,1),
  core_hardness_max           numeric(6,1),
  effective_case_depth_min_mm numeric(6,3),
  effective_case_depth_max_mm numeric(6,3),
  case_depth_cutoff_hv        numeric(6,1) DEFAULT 550.0,   -- e.g. 550 HV (50 HRC) per ISO 2639 / SAE J423
  compound_layer_max_um       numeric(6,1),                 -- white layer limit for nitriding/nitrocarburizing
  max_reheat_cycles           smallint NOT NULL DEFAULT 1 CHECK (max_reheat_cycles BETWEEN 0 AND 3),
  default_tat_hours           integer NOT NULL DEFAULT 24 CHECK (default_tat_hours > 0),
  sac_code                    text NOT NULL DEFAULT '9988',
  -- Lifecycle & immutable approval
  status                      text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','APPROVED','RETIRED')),
  supersedes_recipe_id        uuid,
  approved_by                 uuid REFERENCES users(id),
  approved_at                 timestamptz,
  created_by                  uuid NOT NULL REFERENCES users(id),
  created_at                  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, recipe_code, version_no),
  FOREIGN KEY (tenant_id, material_grade_id) REFERENCES material_grades (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_spec_id) REFERENCES customer_specifications (tenant_id, id),
  FOREIGN KEY (tenant_id, supersedes_recipe_id) REFERENCES process_recipes (tenant_id, id),
  CHECK (final_hardness_min <= final_hardness_max),
  CHECK (as_quenched_min IS NULL OR as_quenched_max IS NULL OR as_quenched_min <= as_quenched_max),
  CHECK (effective_case_depth_min_mm IS NULL OR effective_case_depth_max_mm IS NULL
         OR effective_case_depth_min_mm <= effective_case_depth_max_mm),
  CHECK (status <> 'APPROVED' OR (approved_by IS NOT NULL AND approved_at IS NOT NULL))
);

ALTER TABLE part_masters ADD CONSTRAINT part_masters_default_recipe_fk
  FOREIGN KEY (tenant_id, default_recipe_id) REFERENCES process_recipes (tenant_id, id);

CREATE TABLE recipe_steps (
  id                       uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id                uuid NOT NULL REFERENCES tenants(id),
  recipe_id                uuid NOT NULL,
  step_no                  smallint NOT NULL CHECK (step_no > 0),
  step_type                text NOT NULL CHECK (step_type IN (
                             'PREHEAT','AUSTENITIZE','CARBURIZE_BOOST','CARBURIZE_DIFFUSE',
                             'CARBONITRIDE','NITRIDE','QUENCH','CRYOGENIC','TEMPER',
                             'STRESS_RELIEVE','ANNEAL_COOL','INDUCTION_HEAT_QUENCH'
                           )),
  step_name                text NOT NULL,
  target_temp_c            d_temp_c NOT NULL,
  temp_tolerance_plus_c    numeric(5,1) NOT NULL DEFAULT 10.0 CHECK (temp_tolerance_plus_c >= 0),
  temp_tolerance_minus_c   numeric(5,1) NOT NULL DEFAULT 10.0 CHECK (temp_tolerance_minus_c >= 0),
  ramp_rate_c_per_hr       numeric(6,1),
  soak_min_minutes         integer NOT NULL CHECK (soak_min_minutes >= 0),
  soak_max_minutes         integer NOT NULL CHECK (soak_max_minutes >= soak_min_minutes),
  -- Atmosphere / Gas / Vacuum settings
  atmosphere_type          text NOT NULL DEFAULT 'ENDO_GAS' CHECK (atmosphere_type IN (
                             'AIR','ENDO_GAS','NITROGEN_METHANOL','AMMONIA_CRACKED','VACUUM','ARGON','SALT')),
  carbon_potential_pct     numeric(4,2) CHECK (carbon_potential_pct BETWEEN 0.00 AND 2.00),
  ammonia_flow_lpm         numeric(6,2),
  vacuum_pressure_mbar     numeric(10,4),
  -- Quench & inter-step metallurgical gates
  quench_medium            d_quench_media NOT NULL DEFAULT 'NONE',
  quench_temp_min_c        d_temp_c,
  quench_temp_max_c        d_temp_c,
  quench_agitation         text CHECK (quench_agitation IN ('LOW','MEDIUM','HIGH','GAS_BAR')),
  max_transfer_seconds     integer CHECK (max_transfer_seconds > 0),
  max_delay_to_next_step_min integer CHECK (max_delay_to_next_step_min > 0), -- e.g. 60 min quench-to-temper rule
  requires_lab_gate        boolean NOT NULL DEFAULT false,  -- true -> AS_QUENCHED_HOLD until lab passes
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, recipe_id, id),
  UNIQUE (recipe_id, step_no),
  FOREIGN KEY (tenant_id, recipe_id) REFERENCES process_recipes (tenant_id, id)
);
```

---

## 6. Receiving, Work Orders (Grouped Lots), Components & Split Sublots

```sql
CREATE TABLE receiving_receipts (
  id                       uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id                uuid NOT NULL REFERENCES tenants(id),
  receipt_no               text NOT NULL,
  channel                  d_channel NOT NULL,
  customer_id              uuid NOT NULL,
  customer_dc_number       text,
  customer_dc_date         date,
  customer_po_number       text,
  vehicle_no               text,
  delivered_by_name        text,
  delivered_by_phone       d_phone,
  challan_total_weight_kg  d_weight_kg,
  received_at              timestamptz NOT NULL DEFAULT now(),
  received_by              uuid NOT NULL REFERENCES users(id),
  status                   text NOT NULL DEFAULT 'ACCEPTED' CHECK (status IN ('OPEN','ACCEPTED','CANCELLED')),
  cancel_reason            text,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, id, channel, customer_id),
  UNIQUE (tenant_id, receipt_no),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customers (tenant_id, id)
);
CREATE UNIQUE INDEX receiving_dc_dedupe ON receiving_receipts (tenant_id, customer_id, customer_dc_number, customer_dc_date)
  NULLS NOT DISTINCT WHERE customer_dc_number IS NOT NULL AND status <> 'CANCELLED';

CREATE TABLE work_orders (
  id                          uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id                   uuid NOT NULL REFERENCES tenants(id),
  work_order_no               text NOT NULL,                -- WO-P/26-27/00001 or WO-S/26-27/00001
  public_code                 d_public_code NOT NULL UNIQUE,
  receipt_id                  uuid NOT NULL,
  channel                     d_channel NOT NULL,
  customer_id                 uuid NOT NULL,
  target_recipe_id            uuid NOT NULL,
  customer_spec_id            uuid,
  customer_heat_cast_no       text,                         -- incoming steel heat/cast traceability
  incoming_condition          text NOT NULL DEFAULT 'CLEAN_MACHINED' CHECK (incoming_condition IN (
                                'CLEAN_MACHINED','AS_FORGED','RUST_SCALE','OILY_GREASY','PRE_HARDENED','DAMAGED_THREADS')),
  priority                    text NOT NULL DEFAULT 'STANDARD' CHECK (priority IN ('STANDARD','RUSH','HOT_BREAKDOWN')),
  promised_at                 timestamptz,
  -- RULE: Combined group weight stored ONCE per Work Order
  challan_weight_kg           d_weight_kg,
  received_weight_kg          d_weight_kg NOT NULL,
  permitted_weight_variance_kg numeric(10,3) NOT NULL CHECK (permitted_weight_variance_kg >= 0),
  rework_cycle_count          smallint NOT NULL DEFAULT 0 CHECK (rework_cycle_count >= 0),
  qa_status                   text NOT NULL DEFAULT 'PENDING' CHECK (qa_status IN ('PENDING','PASSED','FAILED','CONCESSION')),
  status                      text NOT NULL DEFAULT 'RECEIVED' CHECK (status IN (
                                'RECEIVED','IN_PRODUCTION','QC_PENDING','ON_HOLD_NCR',
                                'PASSED_READY','SHIPPED','RETURNED_NC','CANCELLED')),
  billing_status              text NOT NULL DEFAULT 'UNBILLED' CHECK (billing_status IN ('UNBILLED','BILLED','NO_CHARGE')),
  notes                       text,
  created_by                  uuid NOT NULL REFERENCES users(id),
  created_at                  timestamptz NOT NULL DEFAULT now(),
  closed_at                   timestamptz,
  version                     integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, id, customer_id),
  UNIQUE (tenant_id, work_order_no),
  FOREIGN KEY (tenant_id, receipt_id, channel, customer_id) REFERENCES receiving_receipts (tenant_id, id, channel, customer_id),
  FOREIGN KEY (tenant_id, target_recipe_id) REFERENCES process_recipes (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_spec_id) REFERENCES customer_specifications (tenant_id, id),
  CHECK (status <> 'SHIPPED' OR qa_status IN ('PASSED','CONCESSION'))
);
CREATE INDEX work_orders_open ON work_orders (tenant_id, priority, promised_at)
  WHERE status NOT IN ('SHIPPED','RETURNED_NC','CANCELLED');

CREATE TABLE work_order_components (                        -- NO weight column here (Rule 7)
  id                      uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id               uuid NOT NULL REFERENCES tenants(id),
  work_order_id           uuid NOT NULL,
  line_no                 smallint NOT NULL CHECK (line_no > 0),
  part_master_id          uuid,
  description             text NOT NULL,
  part_number_snapshot    text,
  drawing_number_snapshot text,
  material_grade_id       uuid NOT NULL,
  challan_qty             integer CHECK (challan_qty >= 0),
  received_qty            integer NOT NULL CHECK (received_qty > 0),
  destructive_sample_qty  integer NOT NULL DEFAULT 0 CHECK (destructive_sample_qty >= 0),
  scrap_qty               integer NOT NULL DEFAULT 0 CHECK (scrap_qty >= 0),
  uom                     text NOT NULL DEFAULT 'PCS',
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, work_order_id, id),
  UNIQUE (work_order_id, line_no),
  FOREIGN KEY (tenant_id, work_order_id) REFERENCES work_orders (tenant_id, id),
  FOREIGN KEY (tenant_id, part_master_id) REFERENCES part_masters (tenant_id, id),
  FOREIGN KEY (tenant_id, material_grade_id) REFERENCES material_grades (tenant_id, id),
  CHECK (destructive_sample_qty + scrap_qty <= received_qty)
);

CREATE TABLE work_order_packages (                          -- Packaging & container count separate from piece qty
  id              uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  work_order_id   uuid NOT NULL,
  packaging_type  text NOT NULL CHECK (packaging_type IN ('TRAY','BOX','GUNNY_BAG','PALLET','BIN','LOOSE','CRATE','OTHER')),
  container_count integer NOT NULL CHECK (container_count > 0),
  remarks         text,
  UNIQUE (tenant_id, id),
  UNIQUE (work_order_id, packaging_type),
  FOREIGN KEY (tenant_id, work_order_id) REFERENCES work_orders (tenant_id, id)
);

CREATE TABLE work_order_sublots (                           -- Enables M:N parallel splits & isolated rework
  id                         uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id                  uuid NOT NULL REFERENCES tenants(id),
  work_order_id              uuid NOT NULL,
  sublot_code                text NOT NULL,                 -- 'A', 'B', 'A-R1'
  public_code                d_public_code NOT NULL UNIQUE,
  current_recipe_step_no     smallint NOT NULL DEFAULT 1,
  -- NULL unless this split sublot was physically placed on a scale
  measured_sublot_weight_kg  d_weight_kg,
  status                     text NOT NULL DEFAULT 'RECEIVED' CHECK (status IN (
                               'RECEIVED','QUEUED','IN_FURNACE','AS_QUENCHED_HOLD','READY_FOR_NEXT_STEP',
                               'QC_PENDING','ON_HOLD_NCR','REWORK_TEMPER','REWORK_REHEAT',
                               'PASSED_READY','RETURNED_NC','SCRAPPED','CANCELLED')),
  quenched_at                timestamptz,                   -- tracks quench-to-temper max delay SLA
  created_at                 timestamptz NOT NULL DEFAULT now(),
  version                    integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, work_order_id, id),
  UNIQUE (work_order_id, sublot_code),
  FOREIGN KEY (tenant_id, work_order_id) REFERENCES work_orders (tenant_id, id)
);

CREATE TABLE work_order_sublot_components (
  id                       uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id                uuid NOT NULL REFERENCES tenants(id),
  work_order_id            uuid NOT NULL,
  sublot_id                uuid NOT NULL,
  work_order_component_id  uuid NOT NULL,
  piece_qty                integer NOT NULL CHECK (piece_qty > 0),
  UNIQUE (sublot_id, work_order_component_id),
  FOREIGN KEY (tenant_id, work_order_id, sublot_id) REFERENCES work_order_sublots (tenant_id, work_order_id, id),
  FOREIGN KEY (tenant_id, work_order_id, work_order_component_id) REFERENCES work_order_components (tenant_id, work_order_id, id)
);
```

---

## 7. Furnace Master, M:N Batching, Cycle Logs & Process Overrides

```sql
CREATE TABLE furnaces (
  id                    uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id             uuid NOT NULL REFERENCES tenants(id),
  code                  text NOT NULL,                      -- 'SQF-01', 'TP-02', 'VAC-01'
  name                  text NOT NULL,
  furnace_type          d_furnace_type NOT NULL,
  max_load_weight_kg    numeric(10,1) NOT NULL CHECK (max_load_weight_kg > 0),
  usable_dimensions_mm  text,                               -- '900 x 600 x 600'
  min_temp_c            d_temp_c NOT NULL DEFAULT 100.0,
  max_temp_c            d_temp_c NOT NULL,
  supported_atmospheres text[] NOT NULL DEFAULT '{AIR}',
  quench_media          d_quench_media NOT NULL DEFAULT 'NONE',
  cqi9_tus_class        smallint CHECK (cqi9_tus_class BETWEEN 1 AND 6), -- CQI-9 Furnace Class (e.g. +/- 5 C Class 2)
  tus_valid_until       date,                               -- Temperature Uniformity Survey expiry
  sat_valid_until       date,                               -- System Accuracy Test expiry
  active                boolean NOT NULL DEFAULT true,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, code),
  CHECK (max_temp_c >= min_temp_c)
);

CREATE TABLE furnace_batches (
  id                         uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id                  uuid NOT NULL REFERENCES tenants(id),
  batch_no                   text NOT NULL,                 -- 'FB-26-04192'
  public_code                d_public_code NOT NULL UNIQUE,
  furnace_id                 uuid NOT NULL,
  target_recipe_id           uuid NOT NULL,
  target_recipe_step_id      uuid NOT NULL,
  run_category               text NOT NULL DEFAULT 'PRODUCTION' CHECK (run_category IN ('PRODUCTION','REWORK','BLANK_CONDITIONING')),
  status                     text NOT NULL DEFAULT 'PLANNED' CHECK (status IN ('PLANNED','LOADING','RUNNING','COMPLETED','ABORTED')),
  -- Cycle timestamps for CQI-9 soak & quench transfer verification
  cycle_started_at           timestamptz,
  soak_started_at            timestamptz,
  soak_ended_at              timestamptz,
  quench_started_at          timestamptz,
  quench_ended_at            timestamptz,
  unloaded_at                timestamptz,
  measured_batch_net_weight_kg d_weight_kg,                 -- ONLY if total basket load was physically weighed
  setpoint_snapshot          jsonb NOT NULL DEFAULT '{}'::jsonb,
  has_recipe_override        boolean NOT NULL DEFAULT false,
  operator_id                uuid NOT NULL REFERENCES users(id),
  qa_hold_flag               boolean NOT NULL DEFAULT false,
  created_at                 timestamptz NOT NULL DEFAULT now(),
  version                    integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, batch_no),
  FOREIGN KEY (tenant_id, furnace_id) REFERENCES furnaces (tenant_id, id),
  FOREIGN KEY (tenant_id, target_recipe_id) REFERENCES process_recipes (tenant_id, id),
  FOREIGN KEY (tenant_id, target_recipe_id, target_recipe_step_id) REFERENCES recipe_steps (tenant_id, recipe_id, id),
  CHECK (status NOT IN ('RUNNING','COMPLETED') OR cycle_started_at IS NOT NULL)
);
CREATE UNIQUE INDEX furnace_one_active_run ON furnace_batches (tenant_id, furnace_id) WHERE status = 'RUNNING';

CREATE TABLE furnace_batch_allocations (                    -- M:N link: 1 Batch <-> M Sublots; 1 WO <-> N Batches
  id                       uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id                uuid NOT NULL REFERENCES tenants(id),
  batch_id                 uuid NOT NULL,
  work_order_id            uuid NOT NULL,
  sublot_id                uuid NOT NULL,
  recipe_step_id           uuid NOT NULL,
  allocation_purpose       text NOT NULL DEFAULT 'PRIMARY_STEP' CHECK (allocation_purpose IN ('PRIMARY_STEP','REWORK_TEMPER','REWORK_REHEAT')),
  pieces_loaded            integer NOT NULL CHECK (pieces_loaded > 0),
  measured_load_weight_kg  d_weight_kg,                     -- NULL unless weighed on loading scale
  rack_grid_position       text,                            -- e.g. 'Basket 1 - Top Tier'
  witness_coupon_ref       text,                            -- optional metallurgical test bar ID
  loaded_by                uuid NOT NULL REFERENCES users(id),
  loaded_at                timestamptz NOT NULL DEFAULT now(),
  unloaded_by              uuid REFERENCES users(id),
  unloaded_at              timestamptz,
  UNIQUE (tenant_id, id),
  UNIQUE (batch_id, sublot_id, recipe_step_id),
  FOREIGN KEY (tenant_id, batch_id) REFERENCES furnace_batches (tenant_id, id),
  FOREIGN KEY (tenant_id, work_order_id, sublot_id) REFERENCES work_order_sublots (tenant_id, work_order_id, id),
  FOREIGN KEY (tenant_id, recipe_step_id) REFERENCES recipe_steps (tenant_id, id)
);
CREATE INDEX batch_alloc_wo_idx ON furnace_batch_allocations (tenant_id, work_order_id);
CREATE INDEX batch_alloc_sublot_idx ON furnace_batch_allocations (tenant_id, sublot_id);

CREATE TABLE furnace_cycle_logs (
  id                           uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id                    uuid NOT NULL REFERENCES tenants(id),
  batch_id                     uuid NOT NULL UNIQUE,
  source_type                  text NOT NULL CHECK (source_type IN ('MANUAL','CSV_PLC_IMPORT')),
  actual_min_soak_temp_c       d_temp_c,
  actual_peak_temp_c           d_temp_c,
  actual_soak_duration_min     integer CHECK (actual_soak_duration_min >= 0),
  actual_carbon_potential_pct  numeric(4,2),
  actual_vacuum_mbar           numeric(10,4),
  quench_bath_start_temp_c     d_temp_c,
  quench_bath_peak_temp_c      d_temp_c,
  quench_transfer_seconds      integer CHECK (quench_transfer_seconds >= 0),
  excursion_detected           boolean NOT NULL DEFAULT false,
  excursion_summary            text,
  downsampled_time_temp_series jsonb,                       -- [{t_min, sp_c, pv_c, cp_pct}]
  raw_log_file_id              uuid,                        -- FK added after file_attachments
  raw_file_sha256              bytea,
  recorded_by                  uuid NOT NULL REFERENCES users(id),
  recorded_at                  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, batch_id) REFERENCES furnace_batches (tenant_id, id)
);

CREATE TABLE process_overrides (                            -- First-class CQI-9 temperature / recipe override sign-off
  id                  uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id           uuid NOT NULL REFERENCES tenants(id),
  batch_id            uuid NOT NULL,
  work_order_id       uuid,
  sublot_id           uuid,
  override_type       text NOT NULL CHECK (override_type IN (
                        'TEMP_DEVIATION','SOAK_TIME_DEVIATION','MIXED_RECIPE_LOAD',
                        'REWORK_TEMPER_ADJUSTMENT','QUENCH_DELAY_WAIVER','CALIBRATION_PROVISIONAL')),
  parameter_name      text NOT NULL,
  baseline_value      text NOT NULL,
  override_value      text NOT NULL,
  justification       text NOT NULL,
  requested_by        uuid NOT NULL REFERENCES users(id),
  requested_at        timestamptz NOT NULL DEFAULT now(),
  approved_by         uuid NOT NULL REFERENCES users(id),   -- MUST hold METALLURGIST_QA
  approved_at         timestamptz NOT NULL DEFAULT now(),
  audit_log_id        bigint NOT NULL,                      -- links immutable audit_logs entry
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, batch_id) REFERENCES furnace_batches (tenant_id, id),
  FOREIGN KEY (tenant_id, work_order_id) REFERENCES work_orders (tenant_id, id)
);
```

---

## 8. Quality Assurance, Lab Testing & Non-Conformance / Rework Loops

```sql
CREATE TABLE lab_instruments (
  id                     uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id              uuid NOT NULL REFERENCES tenants(id),
  code                   text NOT NULL,                     -- 'HRC-01', 'MICROHV-01'
  name                   text NOT NULL,
  instrument_type        text NOT NULL CHECK (instrument_type IN ('ROCKWELL','VICKERS_MICRO','BRINELL','METALLOGRAPH','OPTICAL_EMISSION')),
  calibration_cert_no    text,
  calibration_valid_until date NOT NULL,
  daily_test_block_ok_at timestamptz,
  active                 boolean NOT NULL DEFAULT true,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, code)
);

CREATE TABLE qa_inspections (
  id                          uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id                   uuid NOT NULL REFERENCES tenants(id),
  work_order_id               uuid NOT NULL,
  sublot_id                   uuid NOT NULL,
  batch_id                    uuid,
  instrument_id               uuid,
  inspection_stage            text NOT NULL CHECK (inspection_stage IN ('INCOMING','AS_QUENCHED','POST_TEMPER_INTERIM','FINAL_RELEASE')),
  sample_source               text NOT NULL DEFAULT 'CUSTOMER_PART' CHECK (sample_source IN ('CUSTOMER_PART','WITNESS_COUPON')),
  destructive_pieces_consumed integer NOT NULL DEFAULT 0 CHECK (destructive_pieces_consumed >= 0),
  destructive_sample_weight_kg numeric(10,3) CHECK (destructive_sample_weight_kg >= 0),
  result                      text NOT NULL CHECK (result IN ('PASS','FAIL','HOLD')), -- server-computed only
  inspector_id                uuid NOT NULL REFERENCES users(id),
  inspected_at                timestamptz NOT NULL DEFAULT now(),
  superseded_by_inspection_id uuid,
  remarks                     text,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, work_order_id, id),
  FOREIGN KEY (tenant_id, work_order_id, sublot_id) REFERENCES work_order_sublots (tenant_id, work_order_id, id),
  FOREIGN KEY (tenant_id, batch_id) REFERENCES furnace_batches (tenant_id, id),
  FOREIGN KEY (tenant_id, instrument_id) REFERENCES lab_instruments (tenant_id, id),
  FOREIGN KEY (tenant_id, work_order_id, superseded_by_inspection_id) REFERENCES qa_inspections (tenant_id, work_order_id, id)
);

CREATE TABLE qa_hardness_readings (
  id              uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  inspection_id   uuid NOT NULL,
  reading_kind    text NOT NULL CHECK (reading_kind IN ('AS_QUENCHED','SURFACE_FINAL','CORE_FINAL','TRAVERSE_POINT')),
  scale           d_hardness_scale NOT NULL,
  sample_no       smallint NOT NULL CHECK (sample_no > 0),
  depth_mm        numeric(6,3) CHECK (depth_mm >= 0),       -- populated for microhardness case-depth traverses
  location_label  text,                                     -- 'Pitch Line', 'Root', 'Mid-Radius'
  measured_value  numeric(7,2) NOT NULL,
  in_spec         boolean NOT NULL,                         -- computed by server against recipe/spec
  UNIQUE (tenant_id, id),
  UNIQUE (inspection_id, reading_kind, sample_no),
  FOREIGN KEY (tenant_id, inspection_id) REFERENCES qa_inspections (tenant_id, id)
);

CREATE TABLE qa_case_depth_results (
  id                        uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id                 uuid NOT NULL REFERENCES tenants(id),
  inspection_id             uuid NOT NULL UNIQUE,
  cutoff_hv                 numeric(6,1) NOT NULL DEFAULT 550.0,
  effective_case_depth_mm   numeric(6,3),
  total_case_depth_mm       numeric(6,3),
  white_layer_um            numeric(6,1),
  retained_austenite_pct    numeric(5,2),
  microstructure_notes      text,
  micrograph_file_id        uuid,
  within_spec               boolean NOT NULL,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, inspection_id) REFERENCES qa_inspections (tenant_id, id)
);

CREATE TABLE non_conformances (
  id                    uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id             uuid NOT NULL REFERENCES tenants(id),
  ncr_no                text NOT NULL,
  work_order_id         uuid NOT NULL,
  sublot_id             uuid NOT NULL,
  inspection_id         uuid NOT NULL,
  failure_mode          text NOT NULL CHECK (failure_mode IN (
                          'HARDNESS_LOW','HARDNESS_HIGH','SOFT_SPOTS','CASE_DEPTH_SHALLOW','CASE_DEPTH_DEEP',
                          'WHITE_LAYER_EXCESS','DISTORTION','QUENCH_CRACK','DECARB_SCALE','TEMP_EXCURSION','OTHER')),
  disposition           text NOT NULL DEFAULT 'PENDING' CHECK (disposition IN (
                          'PENDING','REWORK_TEMPER_ONLY','REWORK_FULL_REHEAT','SPLIT_AND_SORT',
                          'CUSTOMER_CONCESSION_ACCEPT','SCRAP','RETURN_NON_CONFORMING')),
  rework_override_id    uuid,
  customer_ack_name     text,
  customer_ack_at       timestamptz,
  concession_file_id    uuid,
  decided_by            uuid REFERENCES users(id),          -- METALLURGIST_QA
  decided_at            timestamptz,
  status                text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','CLOSED')),
  notes                 text,
  created_by            uuid NOT NULL REFERENCES users(id),
  created_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, work_order_id, id),
  UNIQUE (tenant_id, ncr_no),
  FOREIGN KEY (tenant_id, work_order_id, sublot_id) REFERENCES work_order_sublots (tenant_id, work_order_id, id),
  FOREIGN KEY (tenant_id, work_order_id, inspection_id) REFERENCES qa_inspections (tenant_id, work_order_id, id),
  FOREIGN KEY (tenant_id, rework_override_id) REFERENCES process_overrides (tenant_id, id)
);
```

---

## 9. Files, Certificates of Conformance (CoC), Shipping, Invoicing & Payments

```sql
CREATE TABLE file_attachments (
  id               uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id        uuid NOT NULL REFERENCES tenants(id),
  storage_backend  text NOT NULL CHECK (storage_backend IN ('S3','FS')),
  storage_key      text NOT NULL UNIQUE,
  content_type     text NOT NULL CHECK (content_type IN ('image/jpeg','image/png','image/webp','application/pdf','text/csv')),
  byte_size        bigint NOT NULL CHECK (byte_size BETWEEN 1 AND 26214400),
  sha256           bytea NOT NULL,
  entity_type      text NOT NULL CHECK (entity_type IN (
                     'RECEIPT','WORK_ORDER','BATCH_LOG','INSPECTION','NCR','COC','SHIPMENT','INVOICE','PAYMENT')),
  entity_id        uuid NOT NULL,
  purpose          text NOT NULL CHECK (purpose IN ('PHOTO','DC_SCAN','PLC_CSV','MICROGRAPH','COC_PDF','DC_PDF','CONCESSION','OTHER')),
  uploaded_by      uuid REFERENCES users(id),
  uploaded_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);

ALTER TABLE furnace_cycle_logs ADD CONSTRAINT fcl_raw_file_fk
  FOREIGN KEY (tenant_id, raw_log_file_id) REFERENCES file_attachments (tenant_id, id);
ALTER TABLE qa_case_depth_results ADD CONSTRAINT qacd_micrograph_fk
  FOREIGN KEY (tenant_id, micrograph_file_id) REFERENCES file_attachments (tenant_id, id);
ALTER TABLE non_conformances ADD CONSTRAINT ncr_concession_file_fk
  FOREIGN KEY (tenant_id, concession_file_id) REFERENCES file_attachments (tenant_id, id);

CREATE TABLE certificates_of_conformance (
  id                       uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id                uuid NOT NULL REFERENCES tenants(id),
  coc_no                   text NOT NULL,                   -- 'COC/26-27/00001'
  work_order_id            uuid NOT NULL,
  public_verify_code       d_public_code NOT NULL UNIQUE,
  status                   text NOT NULL DEFAULT 'ISSUED' CHECK (status IN ('ISSUED','REVOKED')),
  certified_payload_snapshot jsonb NOT NULL,                -- frozen recipe, readings, batch summary at sign-off
  signed_by                uuid NOT NULL REFERENCES users(id), -- METALLURGIST_QA
  signed_at                timestamptz NOT NULL DEFAULT now(),
  pdf_file_id              uuid,
  pdf_sha256               bytea,
  revoked_by               uuid REFERENCES users(id),
  revoked_at               timestamptz,
  revoke_reason            text,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, id, work_order_id),
  UNIQUE (tenant_id, coc_no),
  FOREIGN KEY (tenant_id, work_order_id) REFERENCES work_orders (tenant_id, id),
  FOREIGN KEY (tenant_id, pdf_file_id) REFERENCES file_attachments (tenant_id, id),
  CHECK (status <> 'REVOKED' OR (revoked_at IS NOT NULL AND revoke_reason IS NOT NULL))
);
CREATE UNIQUE INDEX coc_one_active_per_wo ON certificates_of_conformance (tenant_id, work_order_id) WHERE status = 'ISSUED';

CREATE TABLE coc_components (                               -- RULE 6: CoC covers EVERY component in its group
  tenant_id                uuid NOT NULL REFERENCES tenants(id),
  coc_id                   uuid NOT NULL,
  work_order_id            uuid NOT NULL,
  work_order_component_id  uuid NOT NULL,
  certified_qty            integer NOT NULL CHECK (certified_qty > 0),
  PRIMARY KEY (coc_id, work_order_component_id),
  FOREIGN KEY (tenant_id, coc_id, work_order_id) REFERENCES certificates_of_conformance (tenant_id, id, work_order_id),
  FOREIGN KEY (tenant_id, work_order_id, work_order_component_id) REFERENCES work_order_components (tenant_id, work_order_id, id)
);

CREATE TABLE coc_batch_lineage (                            -- Links every contributing batch + passing inspection
  tenant_id         uuid NOT NULL REFERENCES tenants(id),
  coc_id            uuid NOT NULL,
  work_order_id     uuid NOT NULL,
  batch_id          uuid NOT NULL,
  sublot_id         uuid NOT NULL,
  inspection_id     uuid NOT NULL,
  PRIMARY KEY (coc_id, batch_id, sublot_id),
  FOREIGN KEY (tenant_id, coc_id, work_order_id) REFERENCES certificates_of_conformance (tenant_id, id, work_order_id),
  FOREIGN KEY (tenant_id, batch_id) REFERENCES furnace_batches (tenant_id, id),
  FOREIGN KEY (tenant_id, work_order_id, sublot_id) REFERENCES work_order_sublots (tenant_id, work_order_id, id),
  FOREIGN KEY (tenant_id, work_order_id, inspection_id) REFERENCES qa_inspections (tenant_id, work_order_id, id)
);

CREATE TABLE shipments (
  id                   uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id            uuid NOT NULL REFERENCES tenants(id),
  shipment_no          text NOT NULL,                       -- 'DC/26-27/00001'
  customer_id          uuid NOT NULL,
  channel              d_channel NOT NULL,
  kind                 text NOT NULL DEFAULT 'CONFORMING' CHECK (kind IN ('CONFORMING','RETURN_NON_CONFORMING')),
  mode                 text NOT NULL CHECK (mode IN ('CUSTOMER_PICKUP','OWN_VEHICLE','TRANSPORTER','COURIER')),
  vehicle_no           text,
  lr_number            text,
  eway_bill_no         text,
  pickup_verification  text NOT NULL DEFAULT 'NONE' CHECK (pickup_verification IN ('NONE','OTP','TOKEN_SCAN','ID_CHECKED')),
  status               text NOT NULL DEFAULT 'DISPATCHED' CHECK (status IN ('DRAFT','DISPATCHED','CANCELLED')),
  dispatched_at        timestamptz,
  dispatched_by        uuid REFERENCES users(id),
  dc_file_id           uuid,
  cancel_reason        text,
  version              integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, id, customer_id, kind),
  UNIQUE (tenant_id, shipment_no),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customers (tenant_id, id),
  FOREIGN KEY (tenant_id, dc_file_id) REFERENCES file_attachments (tenant_id, id)
);

CREATE TABLE shipment_work_orders (
  id                                    uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id                             uuid NOT NULL REFERENCES tenants(id),
  shipment_id                           uuid NOT NULL,
  customer_id                           uuid NOT NULL,
  kind                                  text NOT NULL,
  work_order_id                         uuid NOT NULL,
  coc_id                                uuid,
  ncr_id                                uuid,               -- required when kind = 'RETURN_NON_CONFORMING'
  dispatched_weight_kg                  d_weight_kg NOT NULL,
  received_weight_kg                    d_weight_kg NOT NULL,
  destructive_sample_weight_allowance_kg numeric(10,3) NOT NULL DEFAULT 0 CHECK (destructive_sample_weight_allowance_kg >= 0),
  tolerance_kg                          numeric(10,3) NOT NULL CHECK (tolerance_kg >= 0),
  active                                boolean NOT NULL DEFAULT true,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, work_order_id, id),
  FOREIGN KEY (tenant_id, shipment_id, customer_id, kind) REFERENCES shipments (tenant_id, id, customer_id, kind),
  FOREIGN KEY (tenant_id, work_order_id, customer_id) REFERENCES work_orders (tenant_id, id, customer_id),
  FOREIGN KEY (tenant_id, coc_id, work_order_id) REFERENCES certificates_of_conformance (tenant_id, id, work_order_id),
  FOREIGN KEY (tenant_id, work_order_id, ncr_id) REFERENCES non_conformances (tenant_id, work_order_id, id),
  -- RULE 5: Weight variance backstop (adjusted for weighed destructive lab samples)
  CHECK (abs(dispatched_weight_kg - (received_weight_kg - destructive_sample_weight_allowance_kg)) <= tolerance_kg),
  CHECK (kind = 'CONFORMING' OR ncr_id IS NOT NULL)
);
CREATE UNIQUE INDEX shipment_wo_once ON shipment_work_orders (tenant_id, work_order_id) WHERE active;

CREATE TABLE shipment_components (
  tenant_id                uuid NOT NULL REFERENCES tenants(id),
  shipment_work_order_id   uuid NOT NULL,
  work_order_id            uuid NOT NULL,
  work_order_component_id  uuid NOT NULL,
  shipped_qty              integer NOT NULL CHECK (shipped_qty >= 0),
  PRIMARY KEY (shipment_work_order_id, work_order_component_id),
  FOREIGN KEY (tenant_id, work_order_id, shipment_work_order_id) REFERENCES shipment_work_orders (tenant_id, work_order_id, id),
  FOREIGN KEY (tenant_id, work_order_id, work_order_component_id) REFERENCES work_order_components (tenant_id, work_order_id, id)
);

CREATE TABLE rate_cards (
  id                   uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id            uuid NOT NULL REFERENCES tenants(id),
  customer_id          uuid,
  process_category     d_process_cat NOT NULL,
  material_grade_id    uuid,
  channel              d_channel,
  billing_basis        text NOT NULL CHECK (billing_basis IN ('PER_KG','PER_PIECE','PER_LOT')),
  rate_minor           bigint NOT NULL CHECK (rate_minor >= 0),
  min_charge_minor     bigint NOT NULL DEFAULT 0 CHECK (min_charge_minor >= 0),
  rush_surcharge_bp    integer NOT NULL DEFAULT 0 CHECK (rush_surcharge_bp >= 0),
  currency             d_currency NOT NULL DEFAULT 'INR',
  valid_from           date NOT NULL,
  valid_to             date,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customers (tenant_id, id),
  FOREIGN KEY (tenant_id, material_grade_id) REFERENCES material_grades (tenant_id, id)
);

CREATE TABLE invoices (
  id                       uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id                uuid NOT NULL REFERENCES tenants(id),
  invoice_no               text CHECK (char_length(invoice_no) <= 16),
  doc_type                 text NOT NULL DEFAULT 'TAX_INVOICE' CHECK (doc_type IN ('TAX_INVOICE','BILL_OF_SUPPLY','CREDIT_NOTE')),
  channel                  d_channel NOT NULL,
  customer_id              uuid NOT NULL,
  invoice_date             date NOT NULL,
  fy_label                 text NOT NULL,
  currency                 d_currency NOT NULL DEFAULT 'INR',
  billing_address_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  subtotal_minor           bigint NOT NULL CHECK (subtotal_minor >= 0),
  cgst_minor               bigint NOT NULL DEFAULT 0 CHECK (cgst_minor >= 0),
  sgst_minor               bigint NOT NULL DEFAULT 0 CHECK (sgst_minor >= 0),
  igst_minor               bigint NOT NULL DEFAULT 0 CHECK (igst_minor >= 0),
  total_minor              bigint NOT NULL CHECK (total_minor >= 0),
  status                   text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','ISSUED','CANCELLED')),
  issued_at                timestamptz,
  issued_by                uuid REFERENCES users(id),
  version                  integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, id, customer_id),
  UNIQUE (tenant_id, fy_label, invoice_no),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customers (tenant_id, id),
  CHECK (status = 'DRAFT' OR invoice_no IS NOT NULL),
  CHECK (igst_minor = 0 OR (cgst_minor = 0 AND sgst_minor = 0))
);

CREATE TABLE invoice_lines (
  id              uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  invoice_id      uuid NOT NULL,
  customer_id     uuid NOT NULL,
  line_no         smallint NOT NULL CHECK (line_no > 0),
  work_order_id   uuid,
  charge_type     text NOT NULL CHECK (charge_type IN ('PROCESS','RUSH_SURCHARGE','EXTRA')),
  billing_basis   text NOT NULL CHECK (billing_basis IN ('PER_KG','PER_PIECE','PER_LOT')),
  quantity        numeric(12,3) NOT NULL CHECK (quantity > 0), -- PER_KG uses combined WO weight only
  rate_minor      bigint NOT NULL CHECK (rate_minor >= 0),
  taxable_minor   bigint NOT NULL CHECK (taxable_minor >= 0),
  tax_rate_bp     integer NOT NULL DEFAULT 1800,
  active          boolean NOT NULL DEFAULT true,
  UNIQUE (tenant_id, id),
  UNIQUE (invoice_id, line_no),
  FOREIGN KEY (tenant_id, invoice_id, customer_id) REFERENCES invoices (tenant_id, id, customer_id),
  FOREIGN KEY (tenant_id, work_order_id, customer_id) REFERENCES work_orders (tenant_id, id, customer_id)
);
CREATE UNIQUE INDEX invoice_line_wo_process_once ON invoice_lines (tenant_id, work_order_id)
  WHERE work_order_id IS NOT NULL AND active AND charge_type = 'PROCESS';

CREATE TABLE payments (
  id               uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id        uuid NOT NULL REFERENCES tenants(id),
  receipt_no       text NOT NULL,
  customer_id      uuid NOT NULL,
  invoice_id       uuid,
  work_order_id    uuid,                                    -- Secondary Express advance before invoice
  method           text NOT NULL CHECK (method IN ('UPI','CASH','BANK_TRANSFER','CARD','STRIPE','CHEQUE')),
  provider         text,                                    -- 'UPI_DIRECT','RAZORPAY','CASHFREE','PHONEPE','STRIPE'
  amount_minor     bigint NOT NULL CHECK (amount_minor > 0),
  currency         d_currency NOT NULL DEFAULT 'INR',
  utr_or_ref       text,
  status           text NOT NULL DEFAULT 'CLEARED' CHECK (status IN ('PENDING_VERIFICATION','CLEARED','BOUNCED','REVERSED')),
  received_at      timestamptz NOT NULL DEFAULT now(),
  recorded_by      uuid REFERENCES users(id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, receipt_no),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customers (tenant_id, id),
  FOREIGN KEY (tenant_id, invoice_id, customer_id) REFERENCES invoices (tenant_id, id, customer_id),
  FOREIGN KEY (tenant_id, work_order_id, customer_id) REFERENCES work_orders (tenant_id, id, customer_id)
);
CREATE UNIQUE INDEX payment_utr_unique ON payments (tenant_id, utr_or_ref)
  WHERE method IN ('UPI','BANK_TRANSFER') AND utr_or_ref IS NOT NULL AND status <> 'REVERSED';
```

---

## 10. Immutable Audit Ledger, Triggers, RLS & Drizzle Helpers

### 10.1 Append-Only Hash-Chained Audit Ledger & Immutability Guards

```sql
CREATE TABLE audit_logs (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id      uuid NOT NULL REFERENCES tenants(id),
  occurred_at    timestamptz NOT NULL DEFAULT now(),
  actor_user_id  uuid NOT NULL REFERENCES users(id),
  actor_role     text NOT NULL,
  session_id     uuid,
  device_id      uuid,
  action         text NOT NULL,                             -- 'recipe.approve', 'override.approve', 'qa.sign_coc', 'ship.dispatch'
  entity_type    text NOT NULL,
  entity_id      uuid NOT NULL,
  before_data    jsonb,
  after_data     jsonb,
  reason         text,
  prev_hash      bytea,
  entry_hash     bytea NOT NULL
);
CREATE INDEX audit_logs_entity_idx ON audit_logs (tenant_id, entity_type, entity_id, occurred_at);

-- 1. Cryptographic SHA-256 hash chain per tenant
CREATE OR REPLACE FUNCTION app.audit_hash_chain() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_prev bytea;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.tenant_id::text, 0));
  SELECT entry_hash INTO v_prev
    FROM audit_logs
   WHERE tenant_id = NEW.tenant_id
   ORDER BY id DESC LIMIT 1;

  NEW.prev_hash := v_prev;
  NEW.entry_hash := digest(
    coalesce(v_prev, '\x'::bytea) ||
    convert_to(concat_ws('|',
      NEW.tenant_id,
      to_char(NEW.occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US'),
      NEW.actor_user_id, NEW.actor_role, NEW.action,
      NEW.entity_type, NEW.entity_id,
      coalesce(NEW.before_data::text, ''), coalesce(NEW.after_data::text, '')
    ), 'UTF8'),
    'sha256'
  );
  RETURN NEW;
END $$;

CREATE TRIGGER audit_logs_chain_trg
  BEFORE INSERT ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION app.audit_hash_chain();

-- 2. Block all UPDATE / DELETE on audit_logs (even by elevated roles unless trigger disabled by DBA)
CREATE OR REPLACE FUNCTION app.block_audit_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs is append-only; UPDATE and DELETE are forbidden';
END $$;

CREATE TRIGGER audit_logs_no_update_delete
  BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION app.block_audit_mutation();

-- 3. Lock APPROVED process_recipes (only status -> 'RETIRED' allowed) and ISSUED CoCs (only status -> 'REVOKED')
CREATE OR REPLACE FUNCTION app.lock_approved_recipe() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'APPROVED' AND NOT (NEW.status = 'RETIRED' AND OLD.recipe_code = NEW.recipe_code AND OLD.version_no = NEW.version_no) THEN
    RAISE EXCEPTION 'Approved process_recipes are immutable; create a new version_no instead';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER process_recipes_immutable_trg
  BEFORE UPDATE ON process_recipes
  FOR EACH ROW EXECUTE FUNCTION app.lock_approved_recipe();

CREATE OR REPLACE FUNCTION app.lock_issued_coc() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'ISSUED' AND NEW.status <> 'REVOKED' THEN
    RAISE EXCEPTION 'Issued Certificates of Conformance are immutable; revoke and reissue if needed';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER coc_immutable_trg
  BEFORE UPDATE ON certificates_of_conformance
  FOR EACH ROW EXECUTE FUNCTION app.lock_issued_coc();
```

### 10.2 Row-Level Security (RLS) Policy Loop

Every tenant-scoped table enables and forces RLS for the application role `aster_app`:

```sql
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'tenant_memberships','enrolled_devices','request_idempotency',
    'customers','customer_contacts','material_grades','customer_specifications','part_masters','number_series',
    'process_recipes','recipe_steps','receiving_receipts','work_orders','work_order_components',
    'work_order_packages','work_order_sublots','work_order_sublot_components',
    'furnaces','furnace_batches','furnace_batch_allocations','furnace_cycle_logs','process_overrides',
    'lab_instruments','qa_inspections','qa_hardness_readings','qa_case_depth_results','non_conformances',
    'file_attachments','certificates_of_conformance','coc_components','coc_batch_lineage',
    'shipments','shipment_work_orders','shipment_components',
    'rate_cards','invoices','invoice_lines','payments','audit_logs'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I TO aster_app
         USING (tenant_id = app.current_tenant())
         WITH CHECK (tenant_id = app.current_tenant())', t
    );
  END LOOP;
END $$;
```

### 10.3 Drizzle ORM Transaction Context Pattern (Next.js Server Actions)

```ts
// src/db/index.ts
import { Pool } from '@neondatabase/serverless'; // or 'pg' Pool on-prem
import { drizzle } from 'drizzle-orm/neon-serverless';
import { sql } from 'drizzle-orm';

const pool = new Pool({ connectionString: process.env.DATABASE_URL! });
export const db = drizzle(pool);

export async function withTenantTransaction<T>(
  ctx: { tenantId: string; userId: string },
  fn: (tx: Parameters<Parameters<typeof db.transaction>[0]>[0]) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    // Transaction-local GUCs (is_local = true) reset cleanly on COMMIT/ROLLBACK
    await tx.execute(
      sql`SELECT set_config('app.tenant_id', ${ctx.tenantId}, true),
                 set_config('app.user_id', ${ctx.userId}, true)`
    );
    return fn(tx);
  });
}
```

---

## 11. Reference CQI-9 Recall & Conservation Queries

### 11.1 One-Query CQI-9 Forward/Backward Furnace Recall Trace

Given a suspect furnace batch (e.g., `FB-26-04192` flagged for a late thermocouple drift), trace every affected Work Order, Sublot, Customer, CoC, and Outbound Delivery Challan in a single RLS-protected query:

```sql
SELECT
  fb.batch_no,
  f.code                        AS furnace_code,
  fb.cycle_started_at,
  fb.unloaded_at,
  fcl.excursion_detected,
  c.code                        AS customer_code,
  c.ledger_name                 AS customer_name,
  wo.work_order_no,
  wos.sublot_code,
  fba.pieces_loaded,
  coc.coc_no,
  coc.status                    AS coc_status,
  s.shipment_no                 AS dispatch_dc_no,
  s.dispatched_at
FROM furnace_batches fb
JOIN furnaces f                  ON f.tenant_id = fb.tenant_id AND f.id = fb.furnace_id
JOIN furnace_batch_allocations fba ON fba.tenant_id = fb.tenant_id AND fba.batch_id = fb.id
JOIN work_order_sublots wos      ON wos.tenant_id = fba.tenant_id AND wos.id = fba.sublot_id
JOIN work_orders wo              ON wo.tenant_id = fba.tenant_id AND wo.id = fba.work_order_id
JOIN customers c                 ON c.tenant_id = wo.tenant_id AND c.id = wo.customer_id
LEFT JOIN furnace_cycle_logs fcl ON fcl.tenant_id = fb.tenant_id AND fcl.batch_id = fb.id
LEFT JOIN certificates_of_conformance coc
                                 ON coc.tenant_id = wo.tenant_id AND coc.work_order_id = wo.id AND coc.status = 'ISSUED'
LEFT JOIN shipment_work_orders swo
                                 ON swo.tenant_id = wo.tenant_id AND swo.work_order_id = wo.id AND swo.active
LEFT JOIN shipments s            ON s.tenant_id = swo.tenant_id AND s.id = swo.shipment_id
WHERE fb.batch_no = 'FB-26-04192';
```

### 11.2 Split-Sublot Piece Conservation Check (Pre-Shipping Gate)

Verifies that across all active sublots of a Work Order, zero pieces were lost or double-counted before full-group shipping:

```sql
SELECT
  woc.id AS component_id,
  woc.description,
  woc.received_qty,
  woc.destructive_sample_qty,
  woc.scrap_qty,
  coalesce(sum(wosc.piece_qty) FILTER (WHERE wos.status NOT IN ('CANCELLED','SCRAPPED')), 0) AS active_sublot_pieces
FROM work_order_components woc
LEFT JOIN work_order_sublot_components wosc ON wosc.work_order_component_id = woc.id
LEFT JOIN work_order_sublots wos ON wos.id = wosc.sublot_id
WHERE woc.work_order_id = $1
GROUP BY woc.id, woc.description, woc.received_qty, woc.destructive_sample_qty, woc.scrap_qty;
```
