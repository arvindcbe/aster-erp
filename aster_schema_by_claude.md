# Aster v2 — MVP Database Schema (PostgreSQL)

| | |
|---|---|
| **Status** | Finalized MVP design (ready for development) |
| **Date** | 2026-12-09 |
| **Author** | Claude |
| **Companion documents** | [aster_architecture_by_claude.md](aster_architecture_by_claude.md) · [ER_diagram_by_claude.md](ER_diagram_by_claude.md) |
| **Target** | PostgreSQL 18 (uses native `uuidv7()`). On PostgreSQL 17, generate UUIDv7 in the application and drop the defaults |

This document is the reference MVP DDL for Aster v2. It trims non-essential tables from the initial v2 design while preserving:
- **2 Inward channels:** Primary (regular, challan/credit) and Secondary (walk-in, cash/UPI, quick turnaround).
- **QR & WhatsApp:** Gate/customer QR pre-inward, job tags, UPI intent QR, automated Email/WhatsApp follow-up.
- **Customer-agreed requirements:** Advances, part payments & **TDS** (`payment_allocation`), ERPMET test reports (`test_certificate` + `certificate_component`), **same-number cancellation & regeneration** of DCs/Invoices, and **unprocessed/tray return** tracking.
- **Extension provisions:** Nullable foreign-key hooks (`sales_order_id`, `sales_order_line_id`) and clean boundaries to add **Sales Order Management** and **Purchase Management** in Phase 2 without breaking the MVP schema.

---

## 1. Conventions

| Convention | Rule |
|---|---|
| Primary keys | `id uuid DEFAULT uuidv7()`: time-ordered, index-friendly. Human document numbers (`job_no`, `invoice_no` …) are separate columns |
| Public identifiers | Random Crockford base32 `public_code` (≥ 50 bits) for QR, tracking, pay and verify links. Never sequential, never PII |
| Tenancy | Every business table has `tenant_id uuid NOT NULL` + `UNIQUE (tenant_id, id)`. **All FKs between tenant tables are composite** `(tenant_id, x_id)` |
| Row-level security | Every tenant table: `ENABLE` + `FORCE ROW LEVEL SECURITY`, policy `tenant_id = app.current_tenant()` for `aster_app`. See §13 |
| Money | `bigint` **minor units** (paise, cents) + `currency char(3)` on the document. Never floating point |
| Weight | `numeric(12,3)` kilograms (exact decimal). **Only groups have weight**. Components never do |
| Tax rates | `integer` basis points (`1800` = 18.00 %) |
| Concurrency | Mutable aggregates carry `version integer`. Updates use `WHERE id = $1 AND version = $2` and return **409** on 0 rows |
| Deletion | Business documents are cancelled, never deleted. Masters are archived (`archived_at`). `aster_app` has no `DELETE` on document tables |

---

## 2. Bootstrap: extensions, roles, domains and helpers

```sql
CREATE EXTENSION IF NOT EXISTS citext;
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE SCHEMA IF NOT EXISTS app;

-- Roles:
--   aster_owner : NOLOGIN, BYPASSRLS. Owns objects, runs migrations & SECURITY DEFINER functions.
--   aster_auth  : LOGIN, BYPASSRLS. Used ONLY by the identity module.
--   aster_app   : LOGIN, NOBYPASSRLS. Runtime role for all business modules. RLS always applies.

CREATE OR REPLACE FUNCTION app.current_tenant() RETURNS uuid
  LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('app.tenant_id', true), '')::uuid $$;

CREATE OR REPLACE FUNCTION app.current_user_id() RETURNS uuid
  LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('app.user_id', true), '')::uuid $$;

CREATE DOMAIN d_phone      AS text          CHECK (VALUE ~ '^\+[1-9][0-9]{7,14}$');
CREATE DOMAIN d_gstin      AS text          CHECK (VALUE ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$');
CREATE DOMAIN d_state_code AS char(2)       CHECK (VALUE ~ '^[0-9]{2}$');
CREATE DOMAIN d_currency   AS char(3)       CHECK (VALUE ~ '^[A-Z]{3}$');
CREATE DOMAIN d_weight_kg  AS numeric(12,3) CHECK (VALUE > 0);
CREATE DOMAIN d_channel    AS text          CHECK (VALUE IN ('PRIMARY','SECONDARY'));
CREATE DOMAIN d_public_code AS text         CHECK (VALUE ~ '^[0-9A-HJKMNP-TV-Z]{10,16}$');
CREATE DOMAIN d_qc_parameter AS text CHECK (VALUE IN (
  'SURFACE_HARDNESS','CORE_HARDNESS','CASE_DEPTH','EFFECTIVE_CASE_DEPTH',
  'WHITE_LAYER','COMPOUND_LAYER','MICROSTRUCTURE','DISTORTION','OTHER'));
CREATE DOMAIN d_qc_unit AS text CHECK (VALUE IN ('HV','HRC','HRB','HRA','HB','MM','UM','PERCENT','TEXT'));
CREATE DOMAIN d_billing_basis AS text CHECK (VALUE IN ('PER_KG','PER_PIECE','PER_LOT'));
```

---

## 3. Platform and identity

```sql
CREATE TABLE tenant (
  id               uuid PRIMARY KEY DEFAULT uuidv7(),
  slug             text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9][a-z0-9-]{2,39}$'),
  legal_name       text NOT NULL,
  trade_name       text,
  country_code     char(2) NOT NULL DEFAULT 'IN',
  gstin            d_gstin,
  pan              text,
  state_code       d_state_code,
  address          jsonb NOT NULL DEFAULT '{}'::jsonb,
  base_currency    d_currency NOT NULL DEFAULT 'INR',
  timezone         text NOT NULL DEFAULT 'Asia/Kolkata',
  locale           text NOT NULL DEFAULT 'en-IN',
  fy_start_month   smallint NOT NULL DEFAULT 4 CHECK (fy_start_month BETWEEN 1 AND 12),
  deployment_mode  text NOT NULL DEFAULT 'SAAS' CHECK (deployment_mode IN ('SAAS','ONPREM')),
  status           text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('TRIAL','ACTIVE','SUSPENDED','CLOSED')),
  settings         jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at       timestamptz NOT NULL DEFAULT now(),
  version          integer NOT NULL DEFAULT 1
);

CREATE TABLE app_user (
  id                 uuid PRIMARY KEY DEFAULT uuidv7(),
  display_name       text NOT NULL,
  email              citext UNIQUE,
  phone              d_phone UNIQUE,
  email_verified_at  timestamptz,
  phone_verified_at  timestamptz,
  status             text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','DISABLED')),
  preferred_locale   text NOT NULL DEFAULT 'en-IN',
  created_at         timestamptz NOT NULL DEFAULT now(),
  last_login_at      timestamptz,
  CHECK (email IS NOT NULL OR phone IS NOT NULL)
);

CREATE TABLE user_credential (
  user_id              uuid PRIMARY KEY REFERENCES app_user(id) ON DELETE CASCADE,
  password_hash        text NOT NULL,                        -- argon2id
  password_changed_at  timestamptz NOT NULL DEFAULT now(),
  failed_attempts      smallint NOT NULL DEFAULT 0,
  locked_until         timestamptz
);

CREATE TABLE user_mfa_totp (
  user_id         uuid PRIMARY KEY REFERENCES app_user(id) ON DELETE CASCADE,
  secret_enc      bytea NOT NULL,
  secret_key_id   text NOT NULL,
  confirmed_at    timestamptz,
  last_used_step  bigint
);

CREATE TABLE user_recovery_code (
  id         uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id    uuid NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  code_hash  text NOT NULL,
  used_at    timestamptz
);
```

---

## 4. Tenancy, sessions, integrations and platform plumbing

```sql
CREATE TABLE membership (
  id             uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id      uuid NOT NULL REFERENCES tenant(id),
  user_id        uuid NOT NULL REFERENCES app_user(id),
  roles          text[] NOT NULL CHECK (
                   cardinality(roles) > 0 AND
                   roles <@ ARRAY['OWNER','ADMIN','ACCOUNTS','SUPERVISOR','INWARD_CLERK',
                                  'COUNTER_CASHIER','OPERATOR','QC_INSPECTOR','DISPATCH','VIEWER']::text[]),
  employee_code  text,
  status         text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('INVITED','ACTIVE','SUSPENDED')),
  created_at     timestamptz NOT NULL DEFAULT now(),
  created_by     uuid REFERENCES app_user(id),
  version        integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, user_id),
  UNIQUE (tenant_id, employee_code)
);

CREATE TABLE invitation (
  id           uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id    uuid NOT NULL REFERENCES tenant(id),
  email        citext,
  phone        d_phone,
  roles        text[] NOT NULL,
  token_hash   bytea NOT NULL UNIQUE,
  invited_by   uuid NOT NULL REFERENCES app_user(id),
  expires_at   timestamptz NOT NULL,
  accepted_at  timestamptz,
  revoked_at   timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  CHECK (email IS NOT NULL OR phone IS NOT NULL)
);

CREATE TABLE session (
  id                   uuid PRIMARY KEY DEFAULT uuidv7(),
  token_hash           bytea NOT NULL UNIQUE,                -- SHA-256 of __Host-aster_sid token
  actor_type           text NOT NULL CHECK (actor_type IN ('STAFF','CUSTOMER')),
  user_id              uuid REFERENCES app_user(id),
  customer_contact_id  uuid,                                 -- FK added in §5 (customer portal)
  tenant_id            uuid REFERENCES tenant(id),
  auth_method          text NOT NULL CHECK (auth_method IN ('PASSWORD','PASSWORD_TOTP','PHONE_OTP','EMAIL_OTP')),
  strong_auth_at       timestamptz,                          -- step-up check
  ip                   inet,
  user_agent           text,
  created_at           timestamptz NOT NULL DEFAULT now(),
  last_seen_at         timestamptz NOT NULL DEFAULT now(),
  idle_expires_at      timestamptz NOT NULL,
  absolute_expires_at  timestamptz NOT NULL,
  revoked_at           timestamptz,
  revoke_reason        text,
  CHECK ((actor_type = 'CUSTOMER') = (customer_contact_id IS NOT NULL)),
  CHECK (actor_type = 'CUSTOMER' OR user_id IS NOT NULL)
);
CREATE INDEX session_user_live ON session (user_id) WHERE revoked_at IS NULL;

CREATE TABLE verification_code (
  id           uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id    uuid REFERENCES tenant(id),
  purpose      text NOT NULL CHECK (purpose IN
                 ('PORTAL_LOGIN','PHONE_VERIFY','EMAIL_VERIFY','PASSWORD_RESET','PICKUP','STEP_UP')),
  destination  text NOT NULL,
  code_hash    text NOT NULL,
  attempts     smallint NOT NULL DEFAULT 0 CHECK (attempts <= 5),
  related_id   uuid,
  expires_at   timestamptz NOT NULL,
  consumed_at  timestamptz,
  ip           inet,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX verification_open ON verification_code (destination, purpose) WHERE consumed_at IS NULL;

CREATE TABLE tenant_integration (
  id               uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id        uuid NOT NULL REFERENCES tenant(id),
  kind             text NOT NULL CHECK (kind IN ('PAYMENT','MESSAGING','STORAGE','ACCOUNTING')),
  provider         text NOT NULL,     -- UPI_DIRECT, RAZORPAY, CASHFREE, PHONEPE, STRIPE, META_WHATSAPP, GUPSHUP, MSG91_SMS, SMTP, TALLY_XML
  display_name     text NOT NULL,
  config           jsonb NOT NULL DEFAULT '{}'::jsonb,
  secret_enc       bytea,
  secret_key_id    text,
  is_default       boolean NOT NULL DEFAULT false,
  status           text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','DISABLED','ERROR')),
  last_health_at   timestamptz,
  last_error       text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid REFERENCES app_user(id),
  version          integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, kind, display_name),
  CHECK ((secret_enc IS NULL) = (secret_key_id IS NULL))
);
CREATE UNIQUE INDEX tenant_integration_one_default
  ON tenant_integration (tenant_id, kind) WHERE is_default AND status = 'ACTIVE';

CREATE TABLE license (                                       -- on-prem only
  id            uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id     uuid NOT NULL REFERENCES tenant(id),
  payload       jsonb NOT NULL,
  signature     bytea NOT NULL,
  valid_from    date NOT NULL,
  valid_to      date NOT NULL,
  installed_at  timestamptz NOT NULL DEFAULT now(),
  installed_by  uuid REFERENCES app_user(id),
  UNIQUE (tenant_id, id)
);

CREATE TABLE audit_log (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id      uuid REFERENCES tenant(id),
  occurred_at    timestamptz NOT NULL DEFAULT now(),
  actor_type     text NOT NULL CHECK (actor_type IN ('STAFF','CUSTOMER','SYSTEM','WEBHOOK')),
  actor_user_id  uuid,
  session_id     uuid,
  action         text NOT NULL,
  entity_type    text NOT NULL,
  entity_id      uuid,
  before_data    jsonb,
  after_data     jsonb,
  ip             inet,
  request_id     text,
  prev_hash      bytea,
  row_hash       bytea NOT NULL
);
CREATE INDEX audit_entity ON audit_log (tenant_id, entity_type, entity_id);
CREATE INDEX audit_time ON audit_log (tenant_id, occurred_at);

CREATE TABLE domain_event (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id       uuid NOT NULL REFERENCES tenant(id),
  aggregate_type  text NOT NULL,
  aggregate_id    uuid NOT NULL,
  event_type      text NOT NULL,
  payload         jsonb NOT NULL,
  occurred_at     timestamptz NOT NULL DEFAULT now(),
  published_at    timestamptz
);
CREATE INDEX domain_event_pending ON domain_event (id) WHERE published_at IS NULL;

CREATE TABLE request_idempotency (
  tenant_id     uuid NOT NULL REFERENCES tenant(id),
  key           text NOT NULL,
  user_id       uuid,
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

## 5. Masters

```sql
CREATE TABLE tax_rate (
  id          uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id   uuid NOT NULL REFERENCES tenant(id),
  name        text NOT NULL,
  tax_system  text NOT NULL DEFAULT 'IN_GST' CHECK (tax_system IN ('IN_GST','VAT','SALES_TAX','NONE')),
  rate_bp     integer NOT NULL CHECK (rate_bp BETWEEN 0 AND 10000),
  valid_from  date NOT NULL,
  valid_to    date,
  UNIQUE (tenant_id, id),
  CHECK (valid_to IS NULL OR valid_to >= valid_from)
);

CREATE TABLE customer (
  id                           uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id                    uuid NOT NULL REFERENCES tenant(id),
  code                         text NOT NULL CHECK (code ~ '^[A-Z0-9-]{2,12}$'),
  ledger_name                  text NOT NULL,
  short_name                   text,
  group_name                   text NOT NULL DEFAULT 'Sundry Debtors',
  customer_type                text NOT NULL DEFAULT 'ACCOUNT' CHECK (customer_type IN ('ACCOUNT','WALK_IN')),
  gst_treatment                text NOT NULL DEFAULT 'REGISTERED' CHECK (gst_treatment IN
                                 ('REGISTERED','UNREGISTERED','COMPOSITION','SEZ','OVERSEAS','CONSUMER')),
  gstin                        d_gstin,
  pan                          text,
  state_code                   d_state_code,
  billing_address              jsonb NOT NULL DEFAULT '{}'::jsonb,
  shipping_address             jsonb,
  credit_limit_minor           bigint CHECK (credit_limit_minor >= 0),
  credit_days                  smallint CHECK (credit_days >= 0),
  credit_control               text NOT NULL DEFAULT 'WARN' CHECK (credit_control IN ('NONE','WARN','BLOCK_DISPATCH')),
  opening_balance_minor        bigint NOT NULL DEFAULT 0,
  default_weight_tolerance_kg  numeric(10,3) CHECK (default_weight_tolerance_kg >= 0),
  certificate_required         boolean NOT NULL DEFAULT true,
  notify_policy                text NOT NULL DEFAULT 'KEY_EVENTS' CHECK (notify_policy IN ('ALL','KEY_EVENTS','DAILY_DIGEST','NONE')),
  preferred_language           text NOT NULL DEFAULT 'en',
  accounting_ref               text,
  rep_name                     text,
  area_name                    text,
  bank_details                 jsonb,
  notes                        text,
  archived_at                  timestamptz,
  created_at                   timestamptz NOT NULL DEFAULT now(),
  created_by                   uuid REFERENCES app_user(id),
  updated_at                   timestamptz NOT NULL DEFAULT now(),
  version                      integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, code),
  CHECK (gst_treatment NOT IN ('REGISTERED','COMPOSITION','SEZ') OR gstin IS NOT NULL)
);
CREATE INDEX customer_gstin ON customer (tenant_id, gstin) WHERE gstin IS NOT NULL;
CREATE INDEX customer_name_trgm ON customer USING gin (ledger_name gin_trgm_ops);

CREATE TABLE customer_contact (
  id             uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id      uuid NOT NULL REFERENCES tenant(id),
  customer_id    uuid NOT NULL,
  name           text NOT NULL,
  phone          d_phone,
  email          citext,
  designation    text,
  notify_events  text[] NOT NULL DEFAULT
                   '{JOB_RECEIVED,JOB_READY,JOB_DISPATCHED,INVOICE_ISSUED,PAYMENT_RECEIVED,PAYMENT_REMINDER}',
  is_primary     boolean NOT NULL DEFAULT false,
  portal_access  boolean NOT NULL DEFAULT false,
  archived_at    timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  version        integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customer (tenant_id, id),
  CHECK (phone IS NOT NULL OR email IS NOT NULL)
);
CREATE INDEX customer_contact_phone ON customer_contact (tenant_id, phone);

ALTER TABLE session ADD CONSTRAINT session_customer_contact_fk
  FOREIGN KEY (customer_contact_id) REFERENCES customer_contact (id);

CREATE TABLE contact_consent (
  id           uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id    uuid NOT NULL REFERENCES tenant(id),
  address      text NOT NULL,
  channel      text NOT NULL CHECK (channel IN ('WHATSAPP','SMS','EMAIL')),
  purpose      text NOT NULL DEFAULT 'JOB_UPDATES' CHECK (purpose IN ('JOB_UPDATES','PAYMENT_REMINDERS','MARKETING')),
  status       text NOT NULL CHECK (status IN ('OPTED_IN','OPTED_OUT')),
  source       text NOT NULL CHECK (source IN
                 ('PRE_INWARD_FORM','COUNTER','STAFF_RECORDED','PORTAL','INBOUND_STOP','INBOUND_START')),
  evidence     text,
  recorded_by  uuid REFERENCES app_user(id),
  recorded_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, address, channel, purpose)
);

CREATE TABLE process (
  id                     uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id              uuid NOT NULL REFERENCES tenant(id),
  code                   text NOT NULL,
  name                   text NOT NULL,
  category               text NOT NULL CHECK (category IN ('CASE_HARDENING','THROUGH_HARDENING','SURFACE_HARDENING',
                           'NITRIDING','ANNEALING_NORMALIZING','STRESS_RELIEVING','TEMPERING','OTHER')),
  sac_code               text NOT NULL,
  tax_rate_id            uuid NOT NULL,
  default_billing_basis  d_billing_basis NOT NULL DEFAULT 'PER_KG',
  default_rate_minor     bigint CHECK (default_rate_minor >= 0),
  min_charge_minor       bigint NOT NULL DEFAULT 0 CHECK (min_charge_minor >= 0),
  default_tat_hours      integer CHECK (default_tat_hours > 0),
  active                 boolean NOT NULL DEFAULT true,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, code),
  FOREIGN KEY (tenant_id, tax_rate_id) REFERENCES tax_rate (tenant_id, id)
);

CREATE TABLE process_parameter (
  id                 uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id          uuid NOT NULL REFERENCES tenant(id),
  process_id         uuid NOT NULL,
  parameter          d_qc_parameter NOT NULL,
  unit               d_qc_unit NOT NULL,
  default_min        numeric(10,3),
  default_max        numeric(10,3),
  readings_required  smallint NOT NULL DEFAULT 1 CHECK (readings_required BETWEEN 1 AND 50),
  mandatory          boolean NOT NULL DEFAULT true,
  UNIQUE (tenant_id, id),
  UNIQUE (process_id, parameter),
  FOREIGN KEY (tenant_id, process_id) REFERENCES process (tenant_id, id),
  CHECK (default_min IS NULL OR default_max IS NULL OR default_min <= default_max)
);

CREATE TABLE furnace (
  id           uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id    uuid NOT NULL REFERENCES tenant(id),
  code         text NOT NULL,
  name         text NOT NULL,
  type         text NOT NULL CHECK (type IN ('SEALED_QUENCH','PIT','VACUUM','GAS_NITRIDING','PLASMA_NITRIDING',
                 'INDUCTION','TEMPERING','BOX','SALT_BATH','OTHER')),
  capacity_kg  numeric(10,1) CHECK (capacity_kg > 0),
  max_temp_c   integer CHECK (max_temp_c > 0),
  active       boolean NOT NULL DEFAULT true,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, code)
);

CREATE TABLE packaging_type (
  id          uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id   uuid NOT NULL REFERENCES tenant(id),
  name        text NOT NULL,
  active      boolean NOT NULL DEFAULT true,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, name)
);

CREATE TABLE number_series (
  id          uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id   uuid NOT NULL REFERENCES tenant(id),
  doc_type    text NOT NULL CHECK (doc_type IN ('PRE_INWARD','INWARD','JOB_PRIMARY','JOB_SECONDARY','BATCH',
                'CERTIFICATE','DISPATCH','TAX_INVOICE','BILL_OF_SUPPLY','RECEIPT')),
  fy_label    text NOT NULL CHECK (fy_label ~ '^[0-9]{4}-[0-9]{2}$'),
  prefix      text NOT NULL,
  next_value  bigint NOT NULL DEFAULT 1 CHECK (next_value > 0),
  pad_width   smallint NOT NULL DEFAULT 5,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, doc_type, fy_label),
  CHECK (char_length(prefix) + pad_width <= 16)
);
```

---

## 6. Inward: QR pre-registration, inward, jobs (groups)

> [!NOTE]
> **Extension hook for Sales Order Management (Phase 2):** `inward.sales_order_id` and `job.sales_order_line_id` are nullable `uuid` columns reserved for linking inward jobs to customer Sales Orders / PO balance tracking later without altering core tables.

```sql
CREATE TABLE inward_qr (
  id           uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id    uuid NOT NULL REFERENCES tenant(id),
  kind         text NOT NULL CHECK (kind IN ('GATE','CUSTOMER')),
  customer_id  uuid,
  token_hash   bytea NOT NULL UNIQUE,
  label        text NOT NULL,
  active       boolean NOT NULL DEFAULT true,
  expires_at   timestamptz,
  created_by   uuid NOT NULL REFERENCES app_user(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customer (tenant_id, id),
  CHECK ((kind = 'CUSTOMER') = (customer_id IS NOT NULL))
);

CREATE TABLE pre_inward (
  id                    uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id             uuid NOT NULL REFERENCES tenant(id),
  pre_inward_no         text NOT NULL,
  inward_qr_id          uuid NOT NULL,
  customer_id           uuid,
  short_code            text NOT NULL CHECK (short_code ~ '^[0-9A-HJKMNP-TV-Z]{6}$'),
  submitter_name        text NOT NULL,
  submitter_phone       d_phone NOT NULL,
  company_name_entered  text,
  dc_number             text,
  dc_date               date,
  po_number             text,
  requested_channel     d_channel NOT NULL DEFAULT 'PRIMARY',
  lines                 jsonb NOT NULL,
  whatsapp_opt_in       boolean NOT NULL DEFAULT false,
  status                text NOT NULL DEFAULT 'SUBMITTED' CHECK (status IN ('SUBMITTED','CONVERTED','REJECTED','EXPIRED')),
  submitted_at          timestamptz NOT NULL DEFAULT now(),
  submitted_ip          inet,
  expires_at            timestamptz NOT NULL,
  handled_by            uuid REFERENCES app_user(id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, pre_inward_no),
  FOREIGN KEY (tenant_id, inward_qr_id) REFERENCES inward_qr (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customer (tenant_id, id),
  CHECK (jsonb_typeof(lines) = 'array' AND jsonb_array_length(lines) BETWEEN 1 AND 50)
);
CREATE UNIQUE INDEX pre_inward_code_live ON pre_inward (tenant_id, short_code) WHERE status = 'SUBMITTED';

CREATE TABLE inward (
  id                       uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id                uuid NOT NULL REFERENCES tenant(id),
  inward_no                text NOT NULL,
  channel                  d_channel NOT NULL,
  customer_id              uuid NOT NULL,
  pre_inward_id            uuid,
  sales_order_id           uuid,                             -- Phase 2 extension hook (Sales Order)
  inward_kind              text NOT NULL DEFAULT 'REGULAR' CHECK (inward_kind IN ('REGULAR','FREE_TRIAL','REWORK','DELAYED_CHALLAN')),
  dc_number                text,
  dc_date                  date,
  po_number                text,
  po_date                  date,
  eway_bill_no             text,
  vehicle_no               text,
  delivered_by_name        text,
  delivered_by_phone       d_phone,
  challan_total_weight_kg  d_weight_kg,
  received_at              timestamptz NOT NULL DEFAULT now(),
  received_by              uuid NOT NULL REFERENCES app_user(id),
  status                   text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','ACCEPTED','CANCELLED')),
  cancel_reason            text,
  remarks                  text,
  created_at               timestamptz NOT NULL DEFAULT now(),
  version                  integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, id, channel, customer_id),
  UNIQUE (tenant_id, inward_no),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customer (tenant_id, id),
  FOREIGN KEY (tenant_id, pre_inward_id) REFERENCES pre_inward (tenant_id, id),
  CHECK (status <> 'CANCELLED' OR cancel_reason IS NOT NULL)
);
CREATE UNIQUE INDEX inward_dc_once ON inward (tenant_id, customer_id, dc_number, dc_date)
  NULLS NOT DISTINCT WHERE dc_number IS NOT NULL AND status <> 'CANCELLED';
CREATE UNIQUE INDEX inward_pre_inward_once ON inward (pre_inward_id) WHERE pre_inward_id IS NOT NULL;

CREATE TABLE job (
  id                   uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id            uuid NOT NULL REFERENCES tenant(id),
  job_no               text NOT NULL,
  inward_id            uuid NOT NULL,
  channel              d_channel NOT NULL,
  customer_id          uuid NOT NULL,
  sales_order_line_id  uuid,                                 -- Phase 2 extension hook (Sales Order Line)
  public_code          d_public_code NOT NULL UNIQUE,
  process_id           uuid NOT NULL,
  material_text        text,
  customer_ref         text,
  priority             text NOT NULL DEFAULT 'NORMAL' CHECK (priority IN ('NORMAL','URGENT','EXPRESS')),
  promised_at          timestamptz,
  challan_weight_kg    d_weight_kg,
  net_weight_kg        d_weight_kg NOT NULL,                 -- combined group weight, stored once
  weight_tolerance_kg  numeric(10,3) NOT NULL CHECK (weight_tolerance_kg >= 0),
  billing_basis        d_billing_basis NOT NULL,
  rate_minor           bigint NOT NULL CHECK (rate_minor >= 0),
  min_charge_minor     bigint NOT NULL DEFAULT 0 CHECK (min_charge_minor >= 0),
  currency             d_currency NOT NULL DEFAULT 'INR',
  status               text NOT NULL DEFAULT 'RECEIVED' CHECK (status IN ('RECEIVED','QUEUED','IN_PROCESS',
                         'QC_PENDING','ON_HOLD','REWORK','READY','DISPATCHED','RETURNED_NC','RETURNED_UNPROCESSED','CANCELLED')),
  qc_status            text NOT NULL DEFAULT 'PENDING' CHECK (qc_status IN ('PENDING','PASSED','FAILED')),
  billing_status       text NOT NULL DEFAULT 'UNBILLED' CHECK (billing_status IN ('UNBILLED','BILLED','NO_CHARGE')),
  hold_reason          text,
  hold_disposition     text CHECK (hold_disposition IN ('REWORK','RETURN_NONCONFORMING')),
  cancel_reason        text,
  notes                text,
  closed_at            timestamptz,
  created_at           timestamptz NOT NULL DEFAULT now(),
  created_by           uuid REFERENCES app_user(id),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  version              integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, id, customer_id),
  UNIQUE (tenant_id, job_no),
  FOREIGN KEY (tenant_id, inward_id, channel, customer_id) REFERENCES inward (tenant_id, id, channel, customer_id),
  FOREIGN KEY (tenant_id, process_id) REFERENCES process (tenant_id, id),
  CHECK (status <> 'DISPATCHED' OR qc_status = 'PASSED'),
  CHECK (status <> 'ON_HOLD' OR hold_reason IS NOT NULL),
  CHECK (status <> 'CANCELLED' OR cancel_reason IS NOT NULL)
);
CREATE INDEX job_open ON job (tenant_id, channel, status, promised_at)
  WHERE status NOT IN ('DISPATCHED','RETURNED_NC','RETURNED_UNPROCESSED','CANCELLED');
CREATE INDEX job_customer ON job (tenant_id, customer_id, created_at DESC);

CREATE TABLE job_component (                                 -- NO weight column
  id                  uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id           uuid NOT NULL REFERENCES tenant(id),
  job_id              uuid NOT NULL,
  line_no             smallint NOT NULL CHECK (line_no > 0),
  description         text NOT NULL,
  part_number         text,
  drawing_number      text,
  material_text       text,
  material_condition  text,
  challan_qty         integer CHECK (challan_qty >= 0),
  received_qty        integer NOT NULL CHECK (received_qty > 0),
  uom                 text NOT NULL DEFAULT 'PCS',
  remarks             text,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, job_id, id),
  UNIQUE (job_id, line_no),
  FOREIGN KEY (tenant_id, job_id) REFERENCES job (tenant_id, id)
);
CREATE INDEX job_component_part_trgm ON job_component USING gin (description gin_trgm_ops);

CREATE TABLE job_package (
  id                 uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id          uuid NOT NULL REFERENCES tenant(id),
  job_id             uuid NOT NULL,
  packaging_type_id  uuid NOT NULL,
  container_count    integer NOT NULL CHECK (container_count > 0),
  returned_count     integer NOT NULL DEFAULT 0 CHECK (returned_count >= 0),
  remarks            text,
  UNIQUE (tenant_id, id),
  UNIQUE (job_id, packaging_type_id),
  FOREIGN KEY (tenant_id, job_id) REFERENCES job (tenant_id, id),
  FOREIGN KEY (tenant_id, packaging_type_id) REFERENCES packaging_type (tenant_id, id)
);

CREATE TABLE job_spec (
  id                 uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id          uuid NOT NULL REFERENCES tenant(id),
  job_id             uuid NOT NULL,
  parameter          d_qc_parameter NOT NULL,
  unit               d_qc_unit NOT NULL,
  min_value          numeric(10,3),
  max_value          numeric(10,3),
  readings_required  smallint NOT NULL DEFAULT 1 CHECK (readings_required BETWEEN 1 AND 50),
  mandatory          boolean NOT NULL DEFAULT true,
  source             text NOT NULL DEFAULT 'PROCESS_DEFAULT' CHECK (source IN ('PROCESS_DEFAULT','CUSTOMER_DRAWING','MANUAL')),
  UNIQUE (tenant_id, id),
  UNIQUE (job_id, parameter),
  FOREIGN KEY (tenant_id, job_id) REFERENCES job (tenant_id, id),
  CHECK (min_value IS NULL OR max_value IS NULL OR min_value <= max_value),
  CHECK (unit = 'TEXT' OR min_value IS NOT NULL OR max_value IS NOT NULL)
);

CREATE TABLE job_event (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id        uuid NOT NULL REFERENCES tenant(id),
  job_id           uuid NOT NULL,
  event_type       text NOT NULL CHECK (event_type IN ('RECEIVED','LABEL_PRINTED','QUEUED','LOADED','UNLOADED',
                     'QC_PASSED','QC_FAILED','ON_HOLD','RELEASED_FROM_HOLD','REWORK','READY','DISPATCHED',
                     'RETURNED_NC','RETURNED_UNPROCESSED','INVOICED','PAYMENT_RECEIVED','CANCELLED','NOTE')),
  from_status      text,
  to_status        text,
  actor_type       text NOT NULL CHECK (actor_type IN ('STAFF','CUSTOMER','SYSTEM','WEBHOOK')),
  actor_user_id    uuid REFERENCES app_user(id),
  occurred_at      timestamptz NOT NULL DEFAULT now(),
  data             jsonb NOT NULL DEFAULT '{}'::jsonb,
  customer_visible boolean NOT NULL DEFAULT true,
  FOREIGN KEY (tenant_id, job_id) REFERENCES job (tenant_id, id)
);
CREATE INDEX job_event_job ON job_event (tenant_id, job_id, occurred_at);

CREATE TABLE file_object (
  id               uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id        uuid NOT NULL REFERENCES tenant(id),
  storage_backend  text NOT NULL CHECK (storage_backend IN ('FS','S3')),
  storage_key      text NOT NULL UNIQUE,
  content_type     text NOT NULL CHECK (content_type IN ('image/jpeg','image/png','image/webp','application/pdf')),
  byte_size        bigint NOT NULL CHECK (byte_size BETWEEN 1 AND 15728640),
  sha256           bytea NOT NULL,
  entity_type      text NOT NULL CHECK (entity_type IN ('PRE_INWARD','INWARD','JOB','BATCH','INSPECTION',
                     'DISPATCH','INVOICE','CERTIFICATE','PAYMENT')),
  entity_id        uuid NOT NULL,
  purpose          text NOT NULL CHECK (purpose IN ('PHOTO','DC_SCAN','DOCUMENT_PDF','LABEL_PDF','PAYMENT_PROOF','CUSTOMER_ACK','OTHER')),
  uploaded_by      uuid REFERENCES app_user(id),
  uploaded_at      timestamptz NOT NULL DEFAULT now(),
  retention_until  date,
  deleted_at       timestamptz,
  UNIQUE (tenant_id, id)
);
CREATE INDEX file_entity ON file_object (tenant_id, entity_type, entity_id);
```

---

## 7. Production: furnace loads

```sql
CREATE TABLE furnace_batch (
  id               uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id        uuid NOT NULL REFERENCES tenant(id),
  batch_no         text NOT NULL,
  furnace_id       uuid NOT NULL,
  process_id       uuid NOT NULL,
  cycle_code       text,
  status           text NOT NULL DEFAULT 'PLANNED' CHECK (status IN ('PLANNED','LOADING','RUNNING','COMPLETED','ABORTED')),
  planned_start_at timestamptz,
  started_at       timestamptz,
  ended_at         timestamptz,
  set_params       jsonb NOT NULL DEFAULT '{}'::jsonb,
  actual_params    jsonb NOT NULL DEFAULT '{}'::jsonb,
  load_weight_kg   d_weight_kg,
  operator_id      uuid REFERENCES app_user(id),
  supervisor_id    uuid REFERENCES app_user(id),
  remarks          text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  version          integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, batch_no),
  FOREIGN KEY (tenant_id, furnace_id) REFERENCES furnace (tenant_id, id),
  FOREIGN KEY (tenant_id, process_id) REFERENCES process (tenant_id, id),
  CHECK (status NOT IN ('RUNNING','COMPLETED') OR started_at IS NOT NULL),
  CHECK (ended_at IS NULL OR (started_at IS NOT NULL AND ended_at >= started_at))
);
CREATE UNIQUE INDEX furnace_one_running ON furnace_batch (tenant_id, furnace_id) WHERE status = 'RUNNING';

CREATE TABLE batch_allocation (
  id                  uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id           uuid NOT NULL REFERENCES tenant(id),
  batch_id            uuid NOT NULL,
  job_id              uuid NOT NULL,
  purpose             text NOT NULL DEFAULT 'PROCESS' CHECK (purpose IN ('PROCESS','REWORK')),
  pieces_loaded       integer CHECK (pieces_loaded > 0),
  measured_weight_kg  d_weight_kg,
  position            text,
  loaded_at           timestamptz NOT NULL DEFAULT now(),
  loaded_by           uuid REFERENCES app_user(id),
  unloaded_at         timestamptz,
  unloaded_by         uuid REFERENCES app_user(id),
  UNIQUE (tenant_id, id),
  UNIQUE (batch_id, job_id, purpose),
  FOREIGN KEY (tenant_id, batch_id) REFERENCES furnace_batch (tenant_id, id),
  FOREIGN KEY (tenant_id, job_id) REFERENCES job (tenant_id, id)
);
CREATE INDEX batch_allocation_job ON batch_allocation (tenant_id, job_id);
```

---

## 8. Quality: inspections and ERPMET test certificates

```sql
CREATE TABLE inspection (
  id                        uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id                 uuid NOT NULL REFERENCES tenant(id),
  job_id                    uuid NOT NULL,
  batch_id                  uuid,
  stage                     text NOT NULL CHECK (stage IN ('INCOMING','FINAL')),
  result                    text NOT NULL CHECK (result IN ('PASS','FAIL','HOLD')),
  inspector_id              uuid NOT NULL REFERENCES app_user(id),
  inspected_at              timestamptz NOT NULL DEFAULT now(),
  instrument                text,
  supersedes_inspection_id  uuid,
  remarks                   text,                            -- also holds manual part serial numbers when required
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, job_id, id),
  FOREIGN KEY (tenant_id, job_id) REFERENCES job (tenant_id, id),
  FOREIGN KEY (tenant_id, batch_id) REFERENCES furnace_batch (tenant_id, id),
  FOREIGN KEY (tenant_id, job_id, supersedes_inspection_id) REFERENCES inspection (tenant_id, job_id, id)
);
CREATE INDEX inspection_job ON inspection (tenant_id, job_id, inspected_at DESC);

CREATE TABLE inspection_reading (
  id             uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id      uuid NOT NULL REFERENCES tenant(id),
  inspection_id  uuid NOT NULL,
  parameter      d_qc_parameter NOT NULL,
  unit           d_qc_unit NOT NULL,
  sample_no      smallint NOT NULL CHECK (sample_no > 0),
  location       text,
  value_numeric  numeric(10,3),
  value_text     text,
  within_spec    boolean NOT NULL,
  UNIQUE (tenant_id, id),
  UNIQUE (inspection_id, parameter, sample_no),
  FOREIGN KEY (tenant_id, inspection_id) REFERENCES inspection (tenant_id, id),
  CHECK (value_numeric IS NOT NULL OR value_text IS NOT NULL)
);

CREATE TABLE test_certificate (
  id              uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id       uuid NOT NULL REFERENCES tenant(id),
  certificate_no  text NOT NULL,
  job_id          uuid NOT NULL,
  inspection_id   uuid NOT NULL,
  template_format text NOT NULL DEFAULT 'ERPMET_STD',       -- ERPMET standard formats
  public_code     d_public_code NOT NULL UNIQUE,
  remarks         text,                                      -- optional manual part serial numbers
  status          text NOT NULL DEFAULT 'ISSUED' CHECK (status IN ('ISSUED','REVOKED')),
  issued_at       timestamptz NOT NULL DEFAULT now(),
  issued_by       uuid NOT NULL REFERENCES app_user(id),
  file_id         uuid,
  revoked_at      timestamptz,
  revoked_by      uuid REFERENCES app_user(id),
  revoke_reason   text,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, id, job_id),
  UNIQUE (tenant_id, certificate_no),
  FOREIGN KEY (tenant_id, job_id, inspection_id) REFERENCES inspection (tenant_id, job_id, id),
  FOREIGN KEY (tenant_id, file_id) REFERENCES file_object (tenant_id, id),
  CHECK (status <> 'REVOKED' OR (revoked_at IS NOT NULL AND revoke_reason IS NOT NULL))
);
CREATE UNIQUE INDEX certificate_one_live_per_job ON test_certificate (tenant_id, job_id) WHERE status = 'ISSUED';

CREATE TABLE certificate_component (
  tenant_id         uuid NOT NULL REFERENCES tenant(id),
  certificate_id    uuid NOT NULL,
  job_id            uuid NOT NULL,
  job_component_id  uuid NOT NULL,
  qty               integer NOT NULL CHECK (qty > 0),
  PRIMARY KEY (certificate_id, job_component_id),
  FOREIGN KEY (tenant_id, certificate_id, job_id) REFERENCES test_certificate (tenant_id, id, job_id),
  FOREIGN KEY (tenant_id, job_id, job_component_id) REFERENCES job_component (tenant_id, job_id, id)
);
```

---

## 9. Dispatch (including unprocessed returns & DC regeneration)

```sql
CREATE TABLE dispatch (
  id                   uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id            uuid NOT NULL REFERENCES tenant(id),
  dispatch_no          text NOT NULL,
  dispatch_date        date NOT NULL DEFAULT current_date,
  customer_id          uuid NOT NULL,
  channel              d_channel NOT NULL,
  kind                 text NOT NULL DEFAULT 'CONFORMING'
                         CHECK (kind IN ('CONFORMING','RETURN_NONCONFORMING','RETURN_UNPROCESSED','TRAY_RETURN')),
  mode                 text NOT NULL CHECK (mode IN ('CUSTOMER_PICKUP','OWN_VEHICLE','TRANSPORTER','COURIER')),
  vehicle_no           text,
  transporter_name     text,
  lr_number            text,
  eway_bill_no         text,
  collected_by_name    text,
  collected_by_phone   d_phone,
  pickup_verification  text NOT NULL DEFAULT 'NONE' CHECK (pickup_verification IN ('NONE','OTP','TOKEN_SCAN','ID_CHECKED')),
  status               text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','DISPATCHED','CANCELLED')),
  regeneration_of_id   uuid,                                 -- Customisation 1: cancel & regenerate with same number & date
  dispatched_at        timestamptz,
  dispatched_by        uuid REFERENCES app_user(id),
  cancelled_at         timestamptz,
  cancelled_by         uuid REFERENCES app_user(id),
  cancel_reason        text,
  file_id              uuid,
  created_at           timestamptz NOT NULL DEFAULT now(),
  version              integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, id, customer_id, kind),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customer (tenant_id, id),
  FOREIGN KEY (tenant_id, regeneration_of_id) REFERENCES dispatch (tenant_id, id),
  FOREIGN KEY (tenant_id, file_id) REFERENCES file_object (tenant_id, id),
  CHECK (status <> 'DISPATCHED' OR dispatched_at IS NOT NULL),
  CHECK (status <> 'CANCELLED' OR cancel_reason IS NOT NULL),
  CHECK (channel = 'PRIMARY' OR mode <> 'CUSTOMER_PICKUP' OR pickup_verification <> 'NONE')
);
-- Allows regenerating a cancelled DC with the exact same dispatch_no
CREATE UNIQUE INDEX dispatch_no_live ON dispatch (tenant_id, dispatch_no) WHERE status <> 'CANCELLED';

CREATE TABLE dispatch_job (
  id                  uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id           uuid NOT NULL REFERENCES tenant(id),
  dispatch_id         uuid NOT NULL,
  customer_id         uuid NOT NULL,
  kind                text NOT NULL,
  job_id              uuid NOT NULL,
  dispatch_weight_kg  d_weight_kg NOT NULL,
  received_weight_kg  d_weight_kg NOT NULL,
  tolerance_kg        numeric(10,3) NOT NULL CHECK (tolerance_kg >= 0),
  variance_kg         numeric(12,3) GENERATED ALWAYS AS (dispatch_weight_kg - received_weight_kg) STORED,
  tray_return_count   integer NOT NULL DEFAULT 0 CHECK (tray_return_count >= 0),
  active              boolean NOT NULL DEFAULT true,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, job_id, id),
  FOREIGN KEY (tenant_id, dispatch_id, customer_id, kind) REFERENCES dispatch (tenant_id, id, customer_id, kind),
  FOREIGN KEY (tenant_id, job_id, customer_id) REFERENCES job (tenant_id, id, customer_id),
  CHECK (abs(dispatch_weight_kg - received_weight_kg) <= tolerance_kg)
);
CREATE UNIQUE INDEX dispatch_job_once ON dispatch_job (tenant_id, job_id) WHERE active;

CREATE TABLE dispatch_component (
  tenant_id         uuid NOT NULL REFERENCES tenant(id),
  dispatch_job_id   uuid NOT NULL,
  job_id            uuid NOT NULL,
  job_component_id  uuid NOT NULL,
  qty               integer NOT NULL CHECK (qty > 0),
  PRIMARY KEY (dispatch_job_id, job_component_id),
  FOREIGN KEY (tenant_id, job_id, dispatch_job_id) REFERENCES dispatch_job (tenant_id, job_id, id),
  FOREIGN KEY (tenant_id, job_id, job_component_id) REFERENCES job_component (tenant_id, job_id, id)
);
```

---

## 10. Billing (including same-number Invoice regeneration)

```sql
CREATE TABLE invoice (
  id                   uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id            uuid NOT NULL REFERENCES tenant(id),
  invoice_no           text CHECK (char_length(invoice_no) <= 16),
  doc_type             text NOT NULL CHECK (doc_type IN ('TAX_INVOICE','BILL_OF_SUPPLY')),
  channel              d_channel NOT NULL,
  customer_id          uuid NOT NULL,
  invoice_date         date NOT NULL,
  fy_label             text NOT NULL,
  due_date             date,
  currency             d_currency NOT NULL DEFAULT 'INR',
  supplier_gstin       d_gstin,
  supplier_state_code  d_state_code,
  customer_name        text NOT NULL,
  customer_gstin       d_gstin,
  billing_address      jsonb NOT NULL,
  place_of_supply      d_state_code,
  reverse_charge       boolean NOT NULL DEFAULT false,
  subtotal_minor       bigint NOT NULL CHECK (subtotal_minor >= 0),
  discount_minor       bigint NOT NULL DEFAULT 0 CHECK (discount_minor >= 0),
  taxable_minor        bigint NOT NULL CHECK (taxable_minor >= 0),
  cgst_minor           bigint NOT NULL DEFAULT 0 CHECK (cgst_minor >= 0),
  sgst_minor           bigint NOT NULL DEFAULT 0 CHECK (sgst_minor >= 0),
  igst_minor           bigint NOT NULL DEFAULT 0 CHECK (igst_minor >= 0),
  other_tax_minor      bigint NOT NULL DEFAULT 0 CHECK (other_tax_minor >= 0),
  tax_breakdown        jsonb,
  round_off_minor      bigint NOT NULL DEFAULT 0 CHECK (abs(round_off_minor) <= 100),
  total_minor          bigint NOT NULL CHECK (total_minor >= 0),
  status               text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','ISSUED','CANCELLED')),
  regeneration_of_id   uuid,                                 -- Customisation 1: cancel & regenerate with same number & date
  issued_at            timestamptz,
  issued_by            uuid REFERENCES app_user(id),
  cancelled_at         timestamptz,
  cancelled_by         uuid REFERENCES app_user(id),
  cancel_reason        text,
  file_id              uuid,
  created_at           timestamptz NOT NULL DEFAULT now(),
  version              integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, id, customer_id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customer (tenant_id, id),
  FOREIGN KEY (tenant_id, regeneration_of_id) REFERENCES invoice (tenant_id, id),
  FOREIGN KEY (tenant_id, file_id) REFERENCES file_object (tenant_id, id),
  CHECK (status = 'DRAFT' OR invoice_no IS NOT NULL),
  CHECK (status <> 'CANCELLED' OR cancel_reason IS NOT NULL),
  CHECK (taxable_minor = subtotal_minor - discount_minor),
  CHECK (total_minor = taxable_minor + cgst_minor + sgst_minor + igst_minor + other_tax_minor + round_off_minor),
  CHECK (igst_minor = 0 OR (cgst_minor = 0 AND sgst_minor = 0))
);
-- Allows regenerating a cancelled invoice with the exact same invoice_no and invoice_date
CREATE UNIQUE INDEX invoice_no_live ON invoice (tenant_id, fy_label, invoice_no)
  WHERE invoice_no IS NOT NULL AND status <> 'CANCELLED';
CREATE INDEX invoice_customer ON invoice (tenant_id, customer_id, invoice_date DESC);

CREATE TABLE invoice_line (
  id              uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id       uuid NOT NULL REFERENCES tenant(id),
  invoice_id      uuid NOT NULL,
  customer_id     uuid NOT NULL,
  line_no         smallint NOT NULL CHECK (line_no > 0),
  job_id          uuid,
  description     text NOT NULL,
  sac_code        text NOT NULL,
  charge_type     text NOT NULL CHECK (charge_type IN ('PROCESS','EXTRA')),
  billing_basis   text NOT NULL CHECK (billing_basis IN ('PER_KG','PER_PIECE','PER_LOT')),
  quantity        numeric(12,3) NOT NULL CHECK (quantity > 0),
  uom             text NOT NULL,
  rate_minor      bigint NOT NULL CHECK (rate_minor >= 0),
  amount_minor    bigint NOT NULL CHECK (amount_minor >= 0),
  discount_minor  bigint NOT NULL DEFAULT 0 CHECK (discount_minor >= 0),
  taxable_minor   bigint NOT NULL CHECK (taxable_minor >= 0),
  tax_rate_bp     integer NOT NULL CHECK (tax_rate_bp BETWEEN 0 AND 10000),
  cgst_minor      bigint NOT NULL DEFAULT 0,
  sgst_minor      bigint NOT NULL DEFAULT 0,
  igst_minor      bigint NOT NULL DEFAULT 0,
  active          boolean NOT NULL DEFAULT true,
  UNIQUE (tenant_id, id),
  UNIQUE (invoice_id, line_no),
  FOREIGN KEY (tenant_id, invoice_id, customer_id) REFERENCES invoice (tenant_id, id, customer_id),
  FOREIGN KEY (tenant_id, job_id, customer_id) REFERENCES job (tenant_id, id, customer_id),
  CHECK (taxable_minor = amount_minor - discount_minor)
);
CREATE UNIQUE INDEX invoice_line_job_once ON invoice_line (tenant_id, job_id)
  WHERE job_id IS NOT NULL AND active AND charge_type = 'PROCESS';
```

---

## 11. Payments (with TDS, advances, part payments & cash drawer)

```sql
CREATE TABLE cash_session (
  id                    uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id             uuid NOT NULL REFERENCES tenant(id),
  counter_code          text NOT NULL DEFAULT 'COUNTER-1',
  opened_by             uuid NOT NULL REFERENCES app_user(id),
  opened_at             timestamptz NOT NULL DEFAULT now(),
  opening_float_minor   bigint NOT NULL CHECK (opening_float_minor >= 0),
  closed_by             uuid REFERENCES app_user(id),
  closed_at             timestamptz,
  counted_cash_minor    bigint CHECK (counted_cash_minor >= 0),
  expected_cash_minor   bigint,
  variance_minor        bigint GENERATED ALWAYS AS (counted_cash_minor - expected_cash_minor) STORED,
  variance_approved_by  uuid REFERENCES app_user(id),
  status                text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','CLOSED')),
  remarks               text,
  UNIQUE (tenant_id, id),
  CHECK (status = 'OPEN' OR (closed_at IS NOT NULL AND counted_cash_minor IS NOT NULL AND expected_cash_minor IS NOT NULL))
);
CREATE UNIQUE INDEX cash_session_one_open ON cash_session (tenant_id, counter_code) WHERE status = 'OPEN';

CREATE TABLE payment_intent (
  id               uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id        uuid NOT NULL REFERENCES tenant(id),
  integration_id   uuid NOT NULL,
  provider         text NOT NULL,
  purpose          text NOT NULL CHECK (purpose IN ('JOB_ADVANCE','JOB_SETTLEMENT','INVOICE','ON_ACCOUNT')),
  customer_id      uuid NOT NULL,
  job_id           uuid,
  invoice_id       uuid,
  amount_minor     bigint NOT NULL CHECK (amount_minor > 0),
  currency         d_currency NOT NULL,
  status           text NOT NULL DEFAULT 'CREATED' CHECK (status IN
                     ('CREATED','PENDING','SUCCEEDED','FAILED','EXPIRED','CANCELLED')),
  provider_ref     text,
  upi_uri          text,
  hosted_url       text,
  public_code      d_public_code NOT NULL UNIQUE,
  idempotency_key  text NOT NULL,
  expires_at       timestamptz NOT NULL,
  created_by       uuid REFERENCES app_user(id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  version          integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, idempotency_key),
  FOREIGN KEY (tenant_id, integration_id) REFERENCES tenant_integration (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customer (tenant_id, id),
  FOREIGN KEY (tenant_id, job_id, customer_id) REFERENCES job (tenant_id, id, customer_id),
  FOREIGN KEY (tenant_id, invoice_id, customer_id) REFERENCES invoice (tenant_id, id, customer_id),
  CHECK (purpose <> 'INVOICE' OR invoice_id IS NOT NULL),
  CHECK (purpose NOT IN ('JOB_ADVANCE','JOB_SETTLEMENT') OR job_id IS NOT NULL)
);
CREATE UNIQUE INDEX payment_intent_provider_ref ON payment_intent (integration_id, provider_ref) WHERE provider_ref IS NOT NULL;
CREATE INDEX payment_intent_pending ON payment_intent (tenant_id, status, expires_at) WHERE status IN ('CREATED','PENDING');

CREATE TABLE payment (
  id                uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id         uuid NOT NULL REFERENCES tenant(id),
  receipt_no        text NOT NULL,
  customer_id       uuid NOT NULL,
  channel           d_channel,
  method            text NOT NULL CHECK (method IN ('UPI','CASH','CARD','NETBANKING','BANK_TRANSFER','CHEQUE','WALLET','OTHER')),
  integration_id    uuid,
  provider          text,
  intent_id         uuid,
  amount_minor      bigint NOT NULL CHECK (amount_minor > 0),   -- net cash/bank received
  tds_minor         bigint NOT NULL DEFAULT 0 CHECK (tds_minor >= 0),   -- TDS deducted by customer
  currency          d_currency NOT NULL,
  fee_minor         bigint NOT NULL DEFAULT 0 CHECK (fee_minor >= 0),
  reference         text,
  provider_txn_id   text,
  payer_vpa         text,
  status            text NOT NULL CHECK (status IN ('PENDING_VERIFICATION','CLEARED','BOUNCED','REVERSED')),
  received_at       timestamptz NOT NULL,
  recorded_by       uuid REFERENCES app_user(id),
  verified_by       uuid REFERENCES app_user(id),
  verified_at       timestamptz,
  cash_session_id   uuid,
  notes             text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  version           integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, id, customer_id),
  UNIQUE (tenant_id, receipt_no),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customer (tenant_id, id),
  FOREIGN KEY (tenant_id, integration_id) REFERENCES tenant_integration (tenant_id, id),
  FOREIGN KEY (tenant_id, intent_id) REFERENCES payment_intent (tenant_id, id),
  FOREIGN KEY (tenant_id, cash_session_id) REFERENCES cash_session (tenant_id, id),
  CHECK (method <> 'CASH' OR cash_session_id IS NOT NULL),
  CHECK (method = 'CASH' OR cash_session_id IS NULL),
  CHECK (method <> 'UPI' OR reference IS NOT NULL OR provider_txn_id IS NOT NULL)
);
CREATE UNIQUE INDEX payment_utr_once ON payment (tenant_id, reference)
  WHERE method IN ('UPI','BANK_TRANSFER') AND reference IS NOT NULL AND status <> 'REVERSED';
CREATE UNIQUE INDEX payment_provider_txn_once ON payment (integration_id, provider_txn_id) WHERE provider_txn_id IS NOT NULL;
CREATE UNIQUE INDEX payment_one_per_intent ON payment (intent_id) WHERE intent_id IS NOT NULL;

CREATE TABLE payment_allocation (
  id            uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id     uuid NOT NULL REFERENCES tenant(id),
  payment_id    uuid NOT NULL,
  customer_id   uuid NOT NULL,
  invoice_id    uuid,
  job_id        uuid,
  amount_minor  bigint NOT NULL CHECK (amount_minor > 0),      -- cash/bank portion settled
  tds_minor     bigint NOT NULL DEFAULT 0 CHECK (tds_minor >= 0),   -- TDS portion settled against this invoice
  allocated_at  timestamptz NOT NULL DEFAULT now(),
  allocated_by  uuid REFERENCES app_user(id),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, payment_id, customer_id) REFERENCES payment (tenant_id, id, customer_id),
  FOREIGN KEY (tenant_id, invoice_id, customer_id) REFERENCES invoice (tenant_id, id, customer_id),
  FOREIGN KEY (tenant_id, job_id, customer_id) REFERENCES job (tenant_id, id, customer_id),
  CHECK (invoice_id IS NOT NULL OR job_id IS NOT NULL)
);
CREATE INDEX payment_allocation_invoice ON payment_allocation (tenant_id, invoice_id);
CREATE INDEX payment_allocation_job ON payment_allocation (tenant_id, job_id);

CREATE TABLE payment_webhook_event (
  id                 uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id          uuid NOT NULL REFERENCES tenant(id),
  integration_id     uuid NOT NULL,
  provider           text NOT NULL,
  provider_event_id  text NOT NULL,
  event_type         text,
  signature_valid    boolean NOT NULL,
  payload            jsonb NOT NULL,
  received_at        timestamptz NOT NULL DEFAULT now(),
  processed_at       timestamptz,
  error              text,
  UNIQUE (tenant_id, id),
  UNIQUE (integration_id, provider_event_id),
  FOREIGN KEY (tenant_id, integration_id) REFERENCES tenant_integration (tenant_id, id)
);
```

---

## 12. Notifications (WhatsApp, SMS, email)

```sql
CREATE TABLE notification_template (
  id                      uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id               uuid REFERENCES tenant(id),
  event_type              text NOT NULL CHECK (event_type IN ('PRE_INWARD_ACK','JOB_RECEIVED','JOB_IN_PROCESS',
                            'JOB_QC_FAILED','JOB_READY','JOB_DISPATCHED','JOB_COLLECTED','INVOICE_ISSUED',
                            'PAYMENT_REQUEST','PAYMENT_RECEIVED','PAYMENT_REMINDER','DAILY_DIGEST','OTP')),
  channel                 text NOT NULL CHECK (channel IN ('WHATSAPP','SMS','EMAIL')),
  language                text NOT NULL,
  provider                text NOT NULL,
  provider_template_name  text,
  category                text NOT NULL CHECK (category IN ('UTILITY','AUTHENTICATION','MARKETING')),
  body_preview            text NOT NULL,
  variables               text[] NOT NULL DEFAULT '{}',
  approval_status         text NOT NULL DEFAULT 'DRAFT' CHECK (approval_status IN ('DRAFT','SUBMITTED','APPROVED','REJECTED','PAUSED')),
  active                  boolean NOT NULL DEFAULT true,
  UNIQUE NULLS NOT DISTINCT (tenant_id, event_type, channel, language, provider)
);

CREATE TABLE message_outbox (
  id                   uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id            uuid NOT NULL REFERENCES tenant(id),
  channel              text NOT NULL CHECK (channel IN ('WHATSAPP','SMS','EMAIL')),
  integration_id       uuid,
  template_id          uuid REFERENCES notification_template(id),
  to_address           text NOT NULL,
  contact_id           uuid,
  language             text NOT NULL,
  event_type           text NOT NULL,
  related_type         text,
  related_id           uuid,
  params               jsonb NOT NULL,
  dedupe_key           text NOT NULL,
  status               text NOT NULL DEFAULT 'PENDING' CHECK (status IN
                         ('PENDING','SENDING','SENT','DELIVERED','READ','RETRY','FAILED','SKIPPED')),
  skip_reason          text CHECK (skip_reason IN ('NO_CONSENT','PREFERENCE','DIGESTED','NO_TEMPLATE','INVALID_ADDRESS')),
  attempts             smallint NOT NULL DEFAULT 0,
  next_attempt_at      timestamptz NOT NULL DEFAULT now(),
  provider_message_id  text,
  last_error           text,
  created_at           timestamptz NOT NULL DEFAULT now(),
  sent_at              timestamptz,
  delivered_at         timestamptz,
  read_at              timestamptz,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, dedupe_key),
  FOREIGN KEY (tenant_id, integration_id) REFERENCES tenant_integration (tenant_id, id),
  FOREIGN KEY (tenant_id, contact_id) REFERENCES customer_contact (tenant_id, id),
  CHECK (status <> 'SKIPPED' OR skip_reason IS NOT NULL)
);
CREATE INDEX message_outbox_due ON message_outbox (next_attempt_at) WHERE status IN ('PENDING','RETRY');
```

---

## 13. Row-level security

```sql
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'membership','invitation','tenant_integration','license',
    'domain_event','request_idempotency',
    'tax_rate','customer','customer_contact','contact_consent','process','process_parameter',
    'furnace','packaging_type','number_series',
    'inward_qr','pre_inward','inward','job','job_component','job_package','job_spec','job_event','file_object',
    'furnace_batch','batch_allocation',
    'inspection','inspection_reading','test_certificate','certificate_component',
    'dispatch','dispatch_job','dispatch_component',
    'invoice','invoice_line',
    'cash_session','payment_intent','payment','payment_allocation','payment_webhook_event',
    'message_outbox'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I TO aster_app
         USING (tenant_id = app.current_tenant())
         WITH CHECK (tenant_id = app.current_tenant())', t);
  END LOOP;
END $$;

ALTER TABLE tenant ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_self ON tenant TO aster_app
  USING (id = app.current_tenant()) WITH CHECK (id = app.current_tenant());

ALTER TABLE app_user ENABLE ROW LEVEL SECURITY;
CREATE POLICY app_user_same_tenant ON app_user FOR SELECT TO aster_app
  USING (id = app.current_user_id()
         OR EXISTS (SELECT 1 FROM membership m WHERE m.user_id = app_user.id));

ALTER TABLE notification_template ENABLE ROW LEVEL SECURITY;
ALTER TABLE notification_template FORCE ROW LEVEL SECURITY;
CREATE POLICY template_read   ON notification_template FOR SELECT TO aster_app
  USING (tenant_id IS NULL OR tenant_id = app.current_tenant());
CREATE POLICY template_insert ON notification_template FOR INSERT TO aster_app
  WITH CHECK (tenant_id = app.current_tenant());
CREATE POLICY template_update ON notification_template FOR UPDATE TO aster_app
  USING (tenant_id = app.current_tenant()) WITH CHECK (tenant_id = app.current_tenant());

ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;
CREATE POLICY audit_read   ON audit_log FOR SELECT TO aster_app USING (tenant_id = app.current_tenant());
CREATE POLICY audit_insert ON audit_log FOR INSERT TO aster_app WITH CHECK (tenant_id = app.current_tenant());

CREATE OR REPLACE FUNCTION app.resolve_public_code(p_kind text, p_code text)
RETURNS TABLE (tenant_id uuid, entity_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT j.tenant_id, j.id FROM job j WHERE p_kind = 'JOB' AND j.public_code = p_code
  UNION ALL
  SELECT i.tenant_id, i.id FROM payment_intent i WHERE p_kind = 'PAY' AND i.public_code = p_code
  UNION ALL
  SELECT c.tenant_id, c.id FROM test_certificate c WHERE p_kind = 'CERT' AND c.public_code = p_code
  UNION ALL
  SELECT q.tenant_id, q.id FROM inward_qr q
   WHERE p_kind = 'INWARD_QR' AND q.token_hash = digest(p_code, 'sha256')
     AND q.active AND (q.expires_at IS NULL OR q.expires_at > now());
$$;

CREATE OR REPLACE FUNCTION app.resolve_integration(p_integration_id uuid)
RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT tenant_id FROM tenant_integration WHERE id = p_integration_id AND status = 'ACTIVE';
$$;

CREATE OR REPLACE FUNCTION app.due_work(p_limit integer DEFAULT 100)
RETURNS TABLE (kind text, tenant_id uuid, item_id text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  (SELECT 'DOMAIN_EVENT', d.tenant_id, d.id::text FROM domain_event d
    WHERE d.published_at IS NULL ORDER BY d.id LIMIT p_limit)
  UNION ALL
  (SELECT 'MESSAGE', m.tenant_id, m.id::text FROM message_outbox m
    WHERE m.status IN ('PENDING','RETRY') AND m.next_attempt_at <= now()
    ORDER BY m.next_attempt_at LIMIT p_limit)
  UNION ALL
  (SELECT 'PAYMENT_WEBHOOK', w.tenant_id, w.id::text FROM payment_webhook_event w
    WHERE w.processed_at IS NULL AND w.signature_valid ORDER BY w.received_at LIMIT p_limit)
  UNION ALL
  (SELECT 'INTENT_POLL', i.tenant_id, i.id::text FROM payment_intent i
    WHERE i.status IN ('CREATED','PENDING') ORDER BY i.created_at LIMIT p_limit);
$$;

REVOKE ALL ON FUNCTION app.resolve_public_code(text, text), app.resolve_integration(uuid), app.due_work(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.resolve_public_code(text, text), app.resolve_integration(uuid), app.due_work(integer) TO aster_app;
```

---

## 14. Grants (least privilege)

```sql
GRANT USAGE ON SCHEMA public, app TO aster_app, aster_auth;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO aster_app, aster_auth;

GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA public TO aster_app;
REVOKE ALL ON user_credential, user_mfa_totp, user_recovery_code, session, verification_code FROM aster_app;
REVOKE ALL ON app_user FROM aster_app;
GRANT SELECT (id, display_name, status, preferred_locale) ON app_user TO aster_app;
REVOKE UPDATE ON audit_log, job_event, payment_webhook_event, domain_event FROM aster_app;
GRANT UPDATE (published_at) ON domain_event TO aster_app;
GRANT UPDATE (processed_at, error) ON payment_webhook_event TO aster_app;
GRANT DELETE ON job_component, job_package, job_spec, batch_allocation, request_idempotency TO aster_app;

GRANT SELECT, INSERT, UPDATE, DELETE ON app_user, user_credential, user_mfa_totp, user_recovery_code,
      session, verification_code TO aster_auth;
GRANT SELECT ON tenant, customer_contact TO aster_auth;
GRANT SELECT, INSERT, UPDATE ON membership, invitation TO aster_auth;
GRANT INSERT ON audit_log TO aster_auth;
```

---

## 15. Audit hash chain

```sql
CREATE OR REPLACE FUNCTION app.audit_chain() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE prev bytea;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(coalesce(NEW.tenant_id::text, 'platform'), 0));
  SELECT row_hash INTO prev FROM audit_log
   WHERE tenant_id IS NOT DISTINCT FROM NEW.tenant_id ORDER BY id DESC LIMIT 1;
  NEW.prev_hash := prev;
  NEW.row_hash := digest(
      coalesce(prev, '\x'::bytea) || convert_to(concat_ws('|',
        NEW.tenant_id, to_char(NEW.occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US'),
        NEW.actor_type, NEW.actor_user_id, NEW.action, NEW.entity_type, NEW.entity_id,
        NEW.before_data::text, NEW.after_data::text), 'UTF8'),
      'sha256');
  RETURN NEW;
END $$;

CREATE TRIGGER audit_chain BEFORE INSERT ON audit_log
  FOR EACH ROW EXECUTE FUNCTION app.audit_chain();
```

---

## 16. Reporting views

```sql
-- Customer outstanding (receivable, including TDS). Positive = customer owes us.
CREATE VIEW v_customer_outstanding WITH (security_invoker = true) AS
SELECT c.tenant_id, c.id AS customer_id, c.code, c.ledger_name, c.credit_limit_minor,
       c.opening_balance_minor
     + coalesce(inv.billed_minor, 0)
     - coalesce(pay.settled_minor, 0)                         AS outstanding_minor
FROM customer c
LEFT JOIN (SELECT customer_id, sum(total_minor) AS billed_minor
             FROM invoice WHERE status = 'ISSUED' GROUP BY customer_id) inv ON inv.customer_id = c.id
LEFT JOIN (SELECT customer_id, sum(amount_minor + tds_minor) AS settled_minor
             FROM payment WHERE status = 'CLEARED' GROUP BY customer_id) pay ON pay.customer_id = c.id;

-- Paid so far against each job (Secondary pickup check: balance must be 0)
CREATE VIEW v_job_paid WITH (security_invoker = true) AS
SELECT j.tenant_id, j.id AS job_id, j.job_no, j.channel,
       coalesce(sum(pa.amount_minor + pa.tds_minor) FILTER (WHERE p.status = 'CLEARED'), 0) AS paid_minor
FROM job j
LEFT JOIN payment_allocation pa ON pa.job_id = j.id
LEFT JOIN payment p ON p.id = pa.payment_id
GROUP BY j.tenant_id, j.id, j.job_no, j.channel;

-- Expected cash in a drawer session
CREATE VIEW v_cash_session_expected WITH (security_invoker = true) AS
SELECT s.tenant_id, s.id AS cash_session_id, s.counter_code, s.status,
       s.opening_float_minor
     + coalesce((SELECT sum(p.amount_minor) FROM payment p
                  WHERE p.cash_session_id = s.id AND p.status <> 'REVERSED'), 0) AS expected_cash_minor
FROM cash_session s;

-- Unprocessed material & tray return report (Customisation 2)
CREATE VIEW v_unprocessed_returns WITH (security_invoker = true) AS
SELECT d.tenant_id, d.id AS dispatch_id, d.dispatch_no, d.dispatch_date, d.kind,
       c.code AS customer_code, c.ledger_name,
       dj.job_id, j.job_no, dj.dispatch_weight_kg, dj.tray_return_count
FROM dispatch d
JOIN customer c ON c.id = d.customer_id
JOIN dispatch_job dj ON dj.dispatch_id = d.id
JOIN job j ON j.id = dj.job_id
WHERE d.status = 'DISPATCHED'
  AND d.kind IN ('RETURN_UNPROCESSED','TRAY_RETURN');
```
