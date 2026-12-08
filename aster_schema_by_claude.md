# Aster v2 — Database Schema (PostgreSQL)

| | |
|---|---|
| **Status** | Proposed design (not implemented) |
| **Date** | 2026-12-07 |
| **Author** | Claude |
| **Companion documents** | [aster_architecture_by_claude.md](aster_architecture_by_claude.md) · [ER_diagram_by_claude.md](ER_diagram_by_claude.md) |
| **Target** | PostgreSQL 18 (uses native `uuidv7()`). On PostgreSQL 17, generate UUIDv7 in the application and drop the defaults |

This document is the reference DDL for Aster v2. It replaces the prototype's single JSON `workspace` document with **normalized relational tables**, adds **company tenancy with memberships**, and enforces the product rules in the database as a backstop to the server.

---

## 1. Conventions

| Convention | Rule |
|---|---|
| Primary keys | `id uuid DEFAULT uuidv7()`: time-ordered, index-friendly, safe to expose internally. Human document numbers (`job_no`, `invoice_no` …) are separate columns |
| Public identifiers | Random Crockford base32 `public_code` (≥ 50 bits) for QR, tracking, pay and verify links. Never sequential, never PII |
| Tenancy | Every business table has `tenant_id uuid NOT NULL` + `UNIQUE (tenant_id, id)`. **All FKs between tenant tables are composite** `(tenant_id, x_id)`, so cross-tenant references are impossible |
| Row-level security | Every tenant table: `ENABLE` + `FORCE ROW LEVEL SECURITY`, policy `tenant_id = app.current_tenant()` for the runtime role. See §13 |
| Money | `bigint` **minor units** (paise, cents) + `currency char(3)` on the document. Never floating point |
| Weight | `numeric(12,3)` kilograms (exact decimal). **Only groups have weight**. Components never do |
| Tax rates | `integer` basis points (`1800` = 18.00 %) |
| Enumerations | `text` + `CHECK (… IN …)` (easier to evolve than PG enums). Shared value sets use **domains** |
| Timestamps | `timestamptz`, stored in UTC and displayed in the tenant time zone (default `Asia/Kolkata`) |
| Concurrency | Mutable aggregates carry `version integer`. Updates use `WHERE id = $1 AND version = $2` and return **409** on 0 rows |
| Deletion | Business documents are never deleted, only cancelled with a reason. Masters are archived (`archived_at`). The runtime role has no `DELETE` on document tables |
| History | Status changes → `job_event`. Sensitive actions → `audit_log` (append-only, hash-chained) |
| JSON | Used only for snapshots, provider payloads, settings and untrusted drafts (listed in §15). Never for core relationships |
| Migrations | Drizzle ORM schema + drizzle-kit migrations. Domains, RLS, triggers, views and grants go in **custom SQL migrations** |

---

## 2. Bootstrap: extensions, roles, domains and helpers

```sql
CREATE EXTENSION IF NOT EXISTS citext;     -- case-insensitive email
CREATE EXTENSION IF NOT EXISTS pgcrypto;   -- digest() for hashes (audit chain, token lookup)
CREATE EXTENSION IF NOT EXISTS pg_trgm;    -- fuzzy search on customer / part names

CREATE SCHEMA IF NOT EXISTS app;

-- Roles are created by the installer. Passwords come from secrets, never from Git.
--   aster_owner : NOLOGIN, BYPASSRLS. Owns every object and runs migrations.
--                 SECURITY DEFINER functions run as this role.
--   aster_auth  : LOGIN, BYPASSRLS. Used ONLY by the identity module. Grants limited to identity tables (§14).
--   aster_app   : LOGIN, NOBYPASSRLS. Runtime role for all business modules. RLS always applies.

-- Tenant / user context, set per transaction:
--   SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true);
CREATE OR REPLACE FUNCTION app.current_tenant() RETURNS uuid
  LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('app.tenant_id', true), '')::uuid $$;

CREATE OR REPLACE FUNCTION app.current_user_id() RETURNS uuid
  LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('app.user_id', true), '')::uuid $$;

-- Shared value domains
CREATE DOMAIN d_phone      AS text          CHECK (VALUE ~ '^\+[1-9][0-9]{7,14}$');               -- E.164
CREATE DOMAIN d_gstin      AS text          CHECK (VALUE ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$');
CREATE DOMAIN d_state_code AS char(2)       CHECK (VALUE ~ '^[0-9]{2}$');                          -- GST state code
CREATE DOMAIN d_currency   AS char(3)       CHECK (VALUE ~ '^[A-Z]{3}$');                          -- ISO 4217
CREATE DOMAIN d_weight_kg  AS numeric(12,3) CHECK (VALUE > 0);
CREATE DOMAIN d_channel    AS text          CHECK (VALUE IN ('PRIMARY','SECONDARY'));
CREATE DOMAIN d_public_code AS text         CHECK (VALUE ~ '^[0-9A-HJKMNP-TV-Z]{10,16}$');         -- Crockford base32
CREATE DOMAIN d_qc_parameter AS text CHECK (VALUE IN (
  'SURFACE_HARDNESS','CORE_HARDNESS','CASE_DEPTH','EFFECTIVE_CASE_DEPTH',
  'WHITE_LAYER','COMPOUND_LAYER','MICROSTRUCTURE','DISTORTION','OTHER'));
CREATE DOMAIN d_qc_unit AS text CHECK (VALUE IN ('HV','HRC','HRB','HRA','HB','MM','UM','PERCENT','TEXT'));
CREATE DOMAIN d_billing_basis AS text CHECK (VALUE IN ('PER_KG','PER_PIECE','PER_LOT'));
```

> [!NOTE]
> GSTIN checksum (15th character) and PAN structure are validated in application code. The regex only checks shape.

---

## 3. Platform and identity (global, not tenant-scoped)

Accessed by the **identity module only** (`aster_auth` role). The business runtime role (`aster_app`) cannot read credentials, sessions or OTPs at all.

```sql
CREATE TABLE tenant (
  id               uuid PRIMARY KEY DEFAULT uuidv7(),
  slug             text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9][a-z0-9-]{2,39}$'),   -- subdomain
  legal_name       text NOT NULL,
  trade_name       text,
  country_code     char(2) NOT NULL DEFAULT 'IN',
  gstin            d_gstin,
  pan              text,
  state_code       d_state_code,                 -- supplier state for GST place-of-supply logic
  address          jsonb NOT NULL DEFAULT '{}'::jsonb,
  base_currency    d_currency NOT NULL DEFAULT 'INR',
  timezone         text NOT NULL DEFAULT 'Asia/Kolkata',
  locale           text NOT NULL DEFAULT 'en-IN',
  fy_start_month   smallint NOT NULL DEFAULT 4 CHECK (fy_start_month BETWEEN 1 AND 12),   -- April
  deployment_mode  text NOT NULL DEFAULT 'SAAS' CHECK (deployment_mode IN ('SAAS','ONPREM')),
  plan             text NOT NULL DEFAULT 'STANDARD',
  status           text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('TRIAL','ACTIVE','SUSPENDED','CLOSED')),
  settings         jsonb NOT NULL DEFAULT '{}'::jsonb,     -- see §18
  created_at       timestamptz NOT NULL DEFAULT now(),
  version          integer NOT NULL DEFAULT 1
);

CREATE TABLE app_user (
  id                 uuid PRIMARY KEY DEFAULT uuidv7(),
  kind               text NOT NULL DEFAULT 'STANDARD' CHECK (kind IN ('STANDARD','FLOOR_ONLY')),
  display_name       text NOT NULL,
  email              citext UNIQUE,
  phone              d_phone UNIQUE,
  email_verified_at  timestamptz,
  phone_verified_at  timestamptz,
  status             text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','DISABLED')),
  preferred_locale   text NOT NULL DEFAULT 'en-IN',
  created_at         timestamptz NOT NULL DEFAULT now(),
  last_login_at      timestamptz,
  -- FLOOR_ONLY users sign in only with a PIN on an enrolled device. They need no email or phone.
  CHECK (kind = 'FLOOR_ONLY' OR email IS NOT NULL OR phone IS NOT NULL)
);

CREATE TABLE user_credential (
  user_id              uuid PRIMARY KEY REFERENCES app_user(id) ON DELETE CASCADE,
  password_hash        text NOT NULL,                        -- argon2id encoded string
  password_changed_at  timestamptz NOT NULL DEFAULT now(),
  failed_attempts      smallint NOT NULL DEFAULT 0,
  locked_until         timestamptz
);

CREATE TABLE user_mfa_totp (
  user_id         uuid PRIMARY KEY REFERENCES app_user(id) ON DELETE CASCADE,
  secret_enc      bytea NOT NULL,                            -- AES-256-GCM envelope
  secret_key_id   text NOT NULL,                             -- master-key version, for rotation
  confirmed_at    timestamptz,
  last_used_step  bigint                                     -- rejects TOTP replay inside one 30 s step
);

CREATE TABLE user_recovery_code (
  id         uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id    uuid NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  code_hash  text NOT NULL,                                  -- argon2id
  used_at    timestamptz
);

CREATE TABLE user_passkey (
  id             uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id        uuid NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  credential_id  bytea NOT NULL UNIQUE,
  public_key     bytea NOT NULL,
  sign_count     bigint NOT NULL DEFAULT 0,
  transports     text[] NOT NULL DEFAULT '{}',
  name           text NOT NULL,                              -- "Ravi's Pixel 8"
  created_at     timestamptz NOT NULL DEFAULT now(),
  last_used_at   timestamptz
);

CREATE TABLE platform_admin (                                -- SaaS vendor staff only
  user_id     uuid PRIMARY KEY REFERENCES app_user(id),
  granted_at  timestamptz NOT NULL DEFAULT now(),
  granted_by  uuid REFERENCES app_user(id)
);
```

---

## 4. Tenancy, devices, sessions and integrations

```sql
CREATE TABLE membership (
  id                   uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id            uuid NOT NULL REFERENCES tenant(id),
  user_id              uuid NOT NULL REFERENCES app_user(id),
  roles                text[] NOT NULL CHECK (
                         cardinality(roles) > 0 AND
                         roles <@ ARRAY['OWNER','ADMIN','ACCOUNTS','SUPERVISOR','INWARD_CLERK',
                                        'COUNTER_CASHIER','OPERATOR','QC_INSPECTOR','DISPATCH','VIEWER']::text[]),
  employee_code        text,
  status               text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('INVITED','ACTIVE','SUSPENDED')),
  pin_hash             text,                                 -- argon2id. Valid ONLY on an enrolled device
  pin_failed_attempts  smallint NOT NULL DEFAULT 0,
  pin_locked_until     timestamptz,
  created_at           timestamptz NOT NULL DEFAULT now(),
  created_by           uuid REFERENCES app_user(id),
  version              integer NOT NULL DEFAULT 1,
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
  token_hash   bytea NOT NULL UNIQUE,                        -- SHA-256 of the emailed / WhatsApp'd token
  invited_by   uuid NOT NULL REFERENCES app_user(id),
  expires_at   timestamptz NOT NULL,
  accepted_at  timestamptz,
  revoked_at   timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  CHECK (email IS NOT NULL OR phone IS NOT NULL)
);

CREATE TABLE device (
  id                 uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id          uuid NOT NULL REFERENCES tenant(id),
  name               text NOT NULL,                          -- "Furnace bay tablet 1"
  kind               text NOT NULL CHECK (kind IN ('FLOOR_TABLET','GATE_PHONE','COUNTER_PC','OFFICE_PC','CUSTOMER_DISPLAY')),
  secret_hash        bytea NOT NULL UNIQUE,                  -- SHA-256 of the 256-bit secret in the __Host-aster_dev cookie
  allowed_roles      text[] NOT NULL DEFAULT '{}',           -- roles allowed to PIN-login here
  pin_login_enabled  boolean NOT NULL DEFAULT true,
  failed_pin_window  smallint NOT NULL DEFAULT 0,            -- rolling counter, device lock at 20/hour
  locked_until       timestamptz,
  enrolled_by        uuid NOT NULL REFERENCES app_user(id),
  enrolled_at        timestamptz NOT NULL DEFAULT now(),
  last_seen_at       timestamptz,
  last_ip            inet,
  revoked_at         timestamptz,
  UNIQUE (tenant_id, id)
);

CREATE TABLE session (
  id                   uuid PRIMARY KEY DEFAULT uuidv7(),
  token_hash           bytea NOT NULL UNIQUE,                -- SHA-256 of the 256-bit __Host-aster_sid token
  actor_type           text NOT NULL CHECK (actor_type IN ('STAFF','CUSTOMER','PLATFORM')),
  user_id              uuid REFERENCES app_user(id),
  customer_contact_id  uuid,                                 -- FK added in §5 (customer portal)
  tenant_id            uuid REFERENCES tenant(id),           -- active tenant, chosen by the server
  device_id            uuid REFERENCES device(id),
  auth_method          text NOT NULL CHECK (auth_method IN
                         ('PASSWORD','PASSWORD_TOTP','PASSKEY','DEVICE_PIN','PHONE_OTP','EMAIL_OTP')),
  strong_auth_at       timestamptz,                          -- last passkey/TOTP, for step-up checks
  ip                   inet,
  user_agent           text,
  created_at           timestamptz NOT NULL DEFAULT now(),
  last_seen_at         timestamptz NOT NULL DEFAULT now(),
  idle_expires_at      timestamptz NOT NULL,
  absolute_expires_at  timestamptz NOT NULL,
  revoked_at           timestamptz,
  revoke_reason        text,
  CHECK ((actor_type = 'CUSTOMER') = (customer_contact_id IS NOT NULL)),
  CHECK (actor_type = 'CUSTOMER' OR user_id IS NOT NULL),
  CHECK (auth_method <> 'DEVICE_PIN' OR device_id IS NOT NULL)
);
CREATE INDEX session_user_live ON session (user_id) WHERE revoked_at IS NULL;
CREATE INDEX session_device_live ON session (device_id) WHERE revoked_at IS NULL;

CREATE TABLE verification_code (                             -- OTPs: portal login, phone verify, pickup, reset
  id           uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id    uuid REFERENCES tenant(id),
  purpose      text NOT NULL CHECK (purpose IN
                 ('PORTAL_LOGIN','PHONE_VERIFY','EMAIL_VERIFY','PASSWORD_RESET','PICKUP','STEP_UP')),
  destination  text NOT NULL,                                -- E.164 phone or email
  code_hash    text NOT NULL,
  attempts     smallint NOT NULL DEFAULT 0 CHECK (attempts <= 5),
  related_id   uuid,                                         -- e.g. job id for PICKUP
  expires_at   timestamptz NOT NULL,
  consumed_at  timestamptz,
  ip           inet,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX verification_open ON verification_code (destination, purpose) WHERE consumed_at IS NULL;

CREATE TABLE support_access_grant (                          -- break-glass vendor access, approved by tenant OWNER
  id                uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id         uuid NOT NULL REFERENCES tenant(id),
  platform_user_id  uuid NOT NULL REFERENCES app_user(id),
  approved_by       uuid NOT NULL REFERENCES app_user(id),
  access_level      text NOT NULL CHECK (access_level IN ('READ_ONLY','READ_WRITE')),
  reason            text NOT NULL,
  starts_at         timestamptz NOT NULL DEFAULT now(),
  expires_at        timestamptz NOT NULL,
  revoked_at        timestamptz,
  UNIQUE (tenant_id, id),
  CHECK (expires_at > starts_at AND expires_at <= starts_at + interval '72 hours')
);

CREATE TABLE tenant_integration (                            -- payment / messaging / storage / accounting plugins
  id               uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id        uuid NOT NULL REFERENCES tenant(id),
  kind             text NOT NULL CHECK (kind IN ('PAYMENT','MESSAGING','STORAGE','ACCOUNTING','EINVOICE')),
  provider         text NOT NULL,     -- UPI_DIRECT, RAZORPAY, CASHFREE, PHONEPE, STRIPE, META_WHATSAPP, GUPSHUP, MSG91_SMS, SMTP, TALLY_XML …
  display_name     text NOT NULL,
  config           jsonb NOT NULL DEFAULT '{}'::jsonb,       -- non-secret: VPA, payee name, phone-number id, currency …
  secret_enc       bytea,                                    -- envelope-encrypted JSON: API keys, webhook secret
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
  payload       jsonb NOT NULL,                              -- tenant, modules, max users, validity
  signature     bytea NOT NULL,                              -- Ed25519, vendor key, verified offline
  valid_from    date NOT NULL,
  valid_to      date NOT NULL,
  installed_at  timestamptz NOT NULL DEFAULT now(),
  installed_by  uuid REFERENCES app_user(id),
  UNIQUE (tenant_id, id)
);
```

### 4.1 Platform plumbing: audit, outbox, idempotency

```sql
CREATE TABLE audit_log (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id      uuid REFERENCES tenant(id),                 -- NULL = platform-level event
  occurred_at    timestamptz NOT NULL DEFAULT now(),
  actor_type     text NOT NULL CHECK (actor_type IN ('STAFF','DEVICE_PIN','CUSTOMER','SYSTEM','PLATFORM','WEBHOOK')),
  actor_user_id  uuid,
  session_id     uuid,
  device_id      uuid,
  action         text NOT NULL,                              -- 'dispatch.create', 'payment.refund', 'membership.roles.update'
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

CREATE TABLE domain_event (                                  -- transactional outbox → pg-boss relay
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id       uuid NOT NULL REFERENCES tenant(id),
  aggregate_type  text NOT NULL,
  aggregate_id    uuid NOT NULL,
  event_type      text NOT NULL,                             -- 'job.received', 'job.ready', 'dispatch.completed' …
  payload         jsonb NOT NULL,
  occurred_at     timestamptz NOT NULL DEFAULT now(),
  published_at    timestamptz
);
CREATE INDEX domain_event_pending ON domain_event (id) WHERE published_at IS NULL;

CREATE TABLE request_idempotency (                           -- safe retries from flaky shop-floor Wi-Fi
  tenant_id     uuid NOT NULL REFERENCES tenant(id),
  key           text NOT NULL,                               -- Idempotency-Key header (UUID from the client)
  user_id       uuid,
  method        text NOT NULL,
  path          text NOT NULL,
  request_hash  bytea NOT NULL,                              -- same key + different body → 422
  status_code   smallint,
  response      jsonb,
  created_at    timestamptz NOT NULL DEFAULT now(),          -- purged after 48 h
  PRIMARY KEY (tenant_id, key)
);
```

---

## 5. Masters

```sql
CREATE TABLE tax_rate (
  id          uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id   uuid NOT NULL REFERENCES tenant(id),
  name        text NOT NULL,                                 -- "GST 18%" (configured, never hard-coded)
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
  code                         text NOT NULL CHECK (code ~ '^[A-Z0-9-]{2,12}$'),   -- printed on labels
  ledger_name                  text NOT NULL,                -- legal / Tally ledger name
  short_name                   text,
  group_name                   text NOT NULL DEFAULT 'Sundry Debtors',            -- Tally group
  customer_type                text NOT NULL DEFAULT 'ACCOUNT' CHECK (customer_type IN ('ACCOUNT','WALK_IN')),
  gst_treatment                text NOT NULL DEFAULT 'REGISTERED' CHECK (gst_treatment IN
                                 ('REGISTERED','UNREGISTERED','COMPOSITION','SEZ','OVERSEAS','CONSUMER')),
  gstin                        d_gstin,
  pan                          text,
  state_code                   d_state_code,                 -- default place of supply
  credit_limit_minor           bigint CHECK (credit_limit_minor >= 0),
  credit_days                  smallint CHECK (credit_days >= 0),
  credit_control               text NOT NULL DEFAULT 'WARN' CHECK (credit_control IN ('NONE','WARN','BLOCK_DISPATCH')),
  opening_balance_minor        bigint NOT NULL DEFAULT 0,    -- + receivable (Dr), − advance (Cr)
  default_weight_tolerance_kg  numeric(10,3) CHECK (default_weight_tolerance_kg >= 0),
  certificate_required         boolean NOT NULL DEFAULT true,
  notify_policy                text NOT NULL DEFAULT 'KEY_EVENTS' CHECK (notify_policy IN ('ALL','KEY_EVENTS','DAILY_DIGEST','NONE')),
  preferred_language           text NOT NULL DEFAULT 'en',
  accounting_ref               text,                         -- external ledger id / alias
  rep_name                     text,
  area_name                    text,
  bank_details                 jsonb,                        -- {bank, account_no, ifsc, branch} for refunds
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
CREATE INDEX customer_gstin ON customer (tenant_id, gstin) WHERE gstin IS NOT NULL;   -- app warns on duplicates
CREATE INDEX customer_name_trgm ON customer USING gin (ledger_name gin_trgm_ops);

CREATE TABLE customer_address (
  id            uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id     uuid NOT NULL REFERENCES tenant(id),
  customer_id   uuid NOT NULL,
  kind          text NOT NULL DEFAULT 'BOTH' CHECK (kind IN ('BILLING','SHIPPING','BOTH')),
  label         text,
  line1         text NOT NULL,
  line2         text,
  city          text NOT NULL,
  district      text,
  state_code    d_state_code,
  postal_code   text,
  country_code  char(2) NOT NULL DEFAULT 'IN',
  gstin         d_gstin,                                     -- branch GSTIN if different
  is_default    boolean NOT NULL DEFAULT false,
  archived_at   timestamptz,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customer (tenant_id, id),
  CHECK (country_code <> 'IN' OR (state_code IS NOT NULL AND postal_code ~ '^[1-9][0-9]{5}$'))
);
CREATE UNIQUE INDEX customer_address_one_default
  ON customer_address (customer_id, kind) WHERE is_default AND archived_at IS NULL;

CREATE TABLE customer_contact (
  id             uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id      uuid NOT NULL REFERENCES tenant(id),
  customer_id    uuid NOT NULL,
  name           text NOT NULL,
  phone          d_phone,
  email          citext,
  designation    text,
  notify_events  text[] NOT NULL DEFAULT
                   '{JOB_RECEIVED,JOB_READY,JOB_DISPATCHED,INVOICE_ISSUED,PAYMENT_RECEIVED}',
  is_primary     boolean NOT NULL DEFAULT false,
  portal_access  boolean NOT NULL DEFAULT false,             -- may sign in to the portal with OTP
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

CREATE TABLE contact_consent (                               -- WhatsApp / SMS / email opt-in ledger (DPDP + WhatsApp policy)
  id           uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id    uuid NOT NULL REFERENCES tenant(id),
  address      text NOT NULL,                                -- E.164 phone or email
  channel      text NOT NULL CHECK (channel IN ('WHATSAPP','SMS','EMAIL')),
  purpose      text NOT NULL DEFAULT 'JOB_UPDATES' CHECK (purpose IN ('JOB_UPDATES','PAYMENT_REMINDERS','MARKETING')),
  status       text NOT NULL CHECK (status IN ('OPTED_IN','OPTED_OUT')),
  source       text NOT NULL CHECK (source IN
                 ('PRE_INWARD_FORM','COUNTER','STAFF_RECORDED','PORTAL','INBOUND_STOP','INBOUND_START')),
  evidence     text,                                         -- e.g. "verbal at counter, cashier R. Kumar"
  recorded_by  uuid REFERENCES app_user(id),
  recorded_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, address, channel, purpose)              -- current state. History lives in audit_log
);

CREATE TABLE process (                                       -- process master (Nitriding, Carburising, H&T …)
  id                     uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id              uuid NOT NULL REFERENCES tenant(id),
  code                   text NOT NULL,
  name                   text NOT NULL,
  category               text NOT NULL CHECK (category IN ('CASE_HARDENING','THROUGH_HARDENING','SURFACE_HARDENING',
                           'NITRIDING','ANNEALING_NORMALIZING','STRESS_RELIEVING','TEMPERING','OTHER')),
  sac_code               text NOT NULL,                      -- configured with the client's CA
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

CREATE TABLE process_parameter (                             -- default QC spec template per process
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

CREATE TABLE material_grade (
  id          uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id   uuid NOT NULL REFERENCES tenant(id),
  code        text NOT NULL,                                 -- EN8, EN19 / 42CrMo4, 20MnCr5, D2, H13, SS420
  name        text NOT NULL,
  standard    text,                                          -- IS / EN / AISI / DIN
  notes       text,
  active      boolean NOT NULL DEFAULT true,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, code)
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
  name        text NOT NULL,                                 -- Tray, Box, Gunny Bag, Pallet, Bin, Loose Pieces, Other
  active      boolean NOT NULL DEFAULT true,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, name)
);

CREATE TABLE rate_card (
  id                 uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id          uuid NOT NULL REFERENCES tenant(id),
  customer_id        uuid,                                   -- NULL = standard / counter price list
  process_id         uuid NOT NULL,
  material_grade_id  uuid,                                   -- NULL = any grade
  channel            d_channel,                              -- NULL = both. SECONDARY = counter price list
  billing_basis      d_billing_basis NOT NULL,
  rate_minor         bigint NOT NULL CHECK (rate_minor >= 0),
  min_charge_minor   bigint NOT NULL DEFAULT 0 CHECK (min_charge_minor >= 0),
  currency           d_currency NOT NULL DEFAULT 'INR',
  valid_from         date NOT NULL,
  valid_to           date,
  created_at         timestamptz NOT NULL DEFAULT now(),
  created_by         uuid REFERENCES app_user(id),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customer (tenant_id, id),
  FOREIGN KEY (tenant_id, process_id) REFERENCES process (tenant_id, id),
  FOREIGN KEY (tenant_id, material_grade_id) REFERENCES material_grade (tenant_id, id),
  CHECK (valid_to IS NULL OR valid_to >= valid_from)
);
CREATE INDEX rate_card_lookup ON rate_card (tenant_id, process_id, customer_id, valid_from DESC);
-- Resolution (billing service): customer+process+grade > customer+process > channel list+process > standard+process.
-- Overlapping validity for the same key is rejected by the service.

CREATE TABLE number_series (                                 -- gapless numbering per financial year
  id          uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id   uuid NOT NULL REFERENCES tenant(id),
  doc_type    text NOT NULL CHECK (doc_type IN ('PRE_INWARD','INWARD','JOB_PRIMARY','JOB_SECONDARY','BATCH','NCR',
                'CERTIFICATE','DISPATCH','TAX_INVOICE','BILL_OF_SUPPLY','CREDIT_NOTE','DEBIT_NOTE','RECEIPT')),
  fy_label    text NOT NULL CHECK (fy_label ~ '^[0-9]{4}-[0-9]{2}$'),   -- '2026-27'
  prefix      text NOT NULL,                                 -- 'P/26-27/', 'S/26-27/', 'INV/26-27/'
  next_value  bigint NOT NULL DEFAULT 1 CHECK (next_value > 0),
  pad_width   smallint NOT NULL DEFAULT 5,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, doc_type, fy_label),
  CHECK (char_length(prefix) + pad_width <= 16)              -- GST invoice number limit
);
-- Allocation inside the business transaction (row lock → gapless, rollback-safe):
--   UPDATE number_series SET next_value = next_value + 1
--    WHERE tenant_id = app.current_tenant() AND doc_type = $1 AND fy_label = $2
--   RETURNING prefix || lpad((next_value - 1)::text, pad_width, '0');
```

---

## 6. Inward: QR pre-registration, inward, jobs (groups)

An **inward** is one arrival (usually one customer challan). It contains one or more **jobs**. A job is one group of customer-owned components that receives one process and one spec, and has **one combined weight**.

```sql
CREATE TABLE inward_qr (                                     -- posters at the gate / per-customer QR cards
  id           uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id    uuid NOT NULL REFERENCES tenant(id),
  kind         text NOT NULL CHECK (kind IN ('GATE','CUSTOMER')),
  customer_id  uuid,
  token_hash   bytea NOT NULL UNIQUE,                        -- SHA-256 of the 128-bit token in https://host/i/<token>
  label        text NOT NULL,
  active       boolean NOT NULL DEFAULT true,
  expires_at   timestamptz,
  created_by   uuid NOT NULL REFERENCES app_user(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customer (tenant_id, id),
  CHECK ((kind = 'CUSTOMER') = (customer_id IS NOT NULL))
);

CREATE TABLE pre_inward (                                    -- untrusted draft submitted from a phone
  id                    uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id             uuid NOT NULL REFERENCES tenant(id),
  pre_inward_no         text NOT NULL,
  inward_qr_id          uuid NOT NULL,
  customer_id           uuid,                                -- known via customer QR, or matched by staff
  short_code            text NOT NULL CHECK (short_code ~ '^[0-9A-HJKMNP-TV-Z]{6}$'),
  submitter_name        text NOT NULL,
  submitter_phone       d_phone NOT NULL,
  company_name_entered  text,
  dc_number             text,
  dc_date               date,
  po_number             text,
  requested_channel     d_channel NOT NULL DEFAULT 'PRIMARY',
  lines                 jsonb NOT NULL,                      -- [{description, part_number, qty, process_code, packaging, containers}]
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
  dc_number                text,                             -- customer's delivery challan
  dc_date                  date,
  po_number                text,
  po_date                  date,
  eway_bill_no             text,
  vehicle_no               text,
  delivered_by_name        text,
  delivered_by_phone       d_phone,
  challan_total_weight_kg  d_weight_kg,                      -- as stated on the DC (optional)
  received_at              timestamptz NOT NULL DEFAULT now(),
  received_by              uuid NOT NULL REFERENCES app_user(id),
  device_id                uuid,
  status                   text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','ACCEPTED','CANCELLED')),
  cancel_reason            text,
  remarks                  text,
  created_at               timestamptz NOT NULL DEFAULT now(),
  version                  integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, id, channel, customer_id),              -- target for job's consistency FK
  UNIQUE (tenant_id, inward_no),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customer (tenant_id, id),
  FOREIGN KEY (tenant_id, pre_inward_id) REFERENCES pre_inward (tenant_id, id),
  FOREIGN KEY (tenant_id, device_id) REFERENCES device (tenant_id, id),
  CHECK (status <> 'CANCELLED' OR cancel_reason IS NOT NULL)
);
-- The same customer challan cannot be received twice
CREATE UNIQUE INDEX inward_dc_once ON inward (tenant_id, customer_id, dc_number, dc_date)
  NULLS NOT DISTINCT WHERE dc_number IS NOT NULL AND status <> 'CANCELLED';
CREATE UNIQUE INDEX inward_pre_inward_once ON inward (pre_inward_id) WHERE pre_inward_id IS NOT NULL;

CREATE TABLE job (                                           -- one group of customer-owned components
  id                   uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id            uuid NOT NULL REFERENCES tenant(id),
  job_no               text NOT NULL,                        -- P/26-27/00001 or S/26-27/00001
  inward_id            uuid NOT NULL,
  channel              d_channel NOT NULL,
  customer_id          uuid NOT NULL,
  public_code          d_public_code NOT NULL UNIQUE,        -- QR job tag + tracking link
  process_id           uuid NOT NULL,
  material_grade_id    uuid,
  material_text        text,
  customer_ref         text,                                 -- customer's lot / part reference
  priority             text NOT NULL DEFAULT 'NORMAL' CHECK (priority IN ('NORMAL','URGENT','EXPRESS')),
  promised_at          timestamptz,
  challan_weight_kg    d_weight_kg,                          -- group weight stated on the DC
  net_weight_kg        d_weight_kg NOT NULL,                 -- combined measured weight of the WHOLE group, stored once
  weight_tolerance_kg  numeric(10,3) NOT NULL CHECK (weight_tolerance_kg >= 0),   -- permitted dispatch variance
  billing_basis        d_billing_basis NOT NULL,
  rate_minor           bigint NOT NULL CHECK (rate_minor >= 0),                    -- snapshot at inward
  min_charge_minor     bigint NOT NULL DEFAULT 0 CHECK (min_charge_minor >= 0),
  currency             d_currency NOT NULL DEFAULT 'INR',
  rate_card_id         uuid,
  status               text NOT NULL DEFAULT 'RECEIVED' CHECK (status IN ('RECEIVED','QUEUED','IN_PROCESS',
                         'QC_PENDING','ON_HOLD','REWORK','READY','DISPATCHED','RETURNED_NC','CANCELLED')),
  qc_status            text NOT NULL DEFAULT 'PENDING' CHECK (qc_status IN ('PENDING','PASSED','FAILED')),
  billing_status       text NOT NULL DEFAULT 'UNBILLED' CHECK (billing_status IN ('UNBILLED','BILLED','NO_CHARGE')),
  hold_reason          text,
  cancel_reason        text,
  notes                text,
  closed_at            timestamptz,                          -- dispatched / returned / cancelled
  created_at           timestamptz NOT NULL DEFAULT now(),
  created_by           uuid REFERENCES app_user(id),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  version              integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, id, customer_id),                       -- target for dispatch / billing / payment FKs
  UNIQUE (tenant_id, job_no),
  FOREIGN KEY (tenant_id, inward_id, channel, customer_id) REFERENCES inward (tenant_id, id, channel, customer_id),
  FOREIGN KEY (tenant_id, process_id) REFERENCES process (tenant_id, id),
  FOREIGN KEY (tenant_id, material_grade_id) REFERENCES material_grade (tenant_id, id),
  FOREIGN KEY (tenant_id, rate_card_id) REFERENCES rate_card (tenant_id, id),
  CHECK (status <> 'DISPATCHED' OR qc_status = 'PASSED'),    -- RULE: quality must pass before dispatch
  CHECK (status <> 'ON_HOLD' OR hold_reason IS NOT NULL),
  CHECK (status <> 'CANCELLED' OR cancel_reason IS NOT NULL)
);
CREATE INDEX job_open ON job (tenant_id, channel, status, promised_at)
  WHERE status NOT IN ('DISPATCHED','RETURNED_NC','CANCELLED');
CREATE INDEX job_customer ON job (tenant_id, customer_id, created_at DESC);

CREATE TABLE job_component (                                 -- component identities + piece counts. NO weight column
  id                  uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id           uuid NOT NULL REFERENCES tenant(id),
  job_id              uuid NOT NULL,
  line_no             smallint NOT NULL CHECK (line_no > 0),
  description         text NOT NULL,                         -- "Core pin Ø66 × 274"
  part_number         text,
  drawing_number      text,
  material_grade_id   uuid,
  material_text       text,
  material_condition  text,                                  -- annealed, pre-hardened …
  challan_qty         integer CHECK (challan_qty >= 0),      -- quantity stated on the DC
  received_qty        integer NOT NULL CHECK (received_qty > 0),   -- counted at inward
  uom                 text NOT NULL DEFAULT 'PCS',
  remarks             text,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, job_id, id),                            -- target so children prove the component belongs to the job
  UNIQUE (job_id, line_no),
  FOREIGN KEY (tenant_id, job_id) REFERENCES job (tenant_id, id),
  FOREIGN KEY (tenant_id, material_grade_id) REFERENCES material_grade (tenant_id, id)
);
CREATE INDEX job_component_part_trgm ON job_component USING gin (description gin_trgm_ops);

CREATE TABLE job_package (                                   -- containers, separate from component quantity
  id                 uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id          uuid NOT NULL REFERENCES tenant(id),
  job_id             uuid NOT NULL,
  packaging_type_id  uuid NOT NULL,
  container_count    integer NOT NULL CHECK (container_count > 0),
  remarks            text,
  UNIQUE (tenant_id, id),
  UNIQUE (job_id, packaging_type_id),
  FOREIGN KEY (tenant_id, job_id) REFERENCES job (tenant_id, id),
  FOREIGN KEY (tenant_id, packaging_type_id) REFERENCES packaging_type (tenant_id, id)
);

CREATE TABLE job_spec (                                      -- acceptance limits per parameter for THIS job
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

CREATE TABLE job_event (                                     -- business timeline: tracking page, WhatsApp, reports
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id       uuid NOT NULL REFERENCES tenant(id),
  job_id          uuid NOT NULL,
  event_type      text NOT NULL CHECK (event_type IN ('RECEIVED','LABEL_PRINTED','QUEUED','LOADED','UNLOADED',
                    'QC_PASSED','QC_FAILED','ON_HOLD','RELEASED_FROM_HOLD','REWORK','READY','DISPATCHED',
                    'RETURNED_NC','INVOICED','PAYMENT_RECEIVED','CANCELLED','NOTE')),
  from_status     text,
  to_status       text,
  actor_type      text NOT NULL CHECK (actor_type IN ('STAFF','DEVICE_PIN','CUSTOMER','SYSTEM','WEBHOOK')),
  actor_user_id   uuid REFERENCES app_user(id),
  device_id       uuid,
  occurred_at     timestamptz NOT NULL DEFAULT now(),
  data            jsonb NOT NULL DEFAULT '{}'::jsonb,        -- {batch_id, inspection_id, dispatch_id, note …}
  customer_visible boolean NOT NULL DEFAULT true,
  FOREIGN KEY (tenant_id, job_id) REFERENCES job (tenant_id, id)
);
CREATE INDEX job_event_job ON job_event (tenant_id, job_id, occurred_at);

CREATE TABLE file_object (                                   -- metadata. Bytes live in FS / S3 under storage_key
  id               uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id        uuid NOT NULL REFERENCES tenant(id),
  storage_backend  text NOT NULL CHECK (storage_backend IN ('FS','S3')),
  storage_key      text NOT NULL UNIQUE,                     -- t/<tenant>/<yyyy>/<mm>/<file id>. Never a user filename
  content_type     text NOT NULL CHECK (content_type IN ('image/jpeg','image/png','image/webp','application/pdf')),
  byte_size        bigint NOT NULL CHECK (byte_size BETWEEN 1 AND 15728640),   -- ≤ 15 MB
  sha256           bytea NOT NULL,
  entity_type      text NOT NULL CHECK (entity_type IN ('PRE_INWARD','INWARD','JOB','BATCH','INSPECTION','NCR',
                     'DISPATCH','INVOICE','CERTIFICATE','PAYMENT')),
  entity_id        uuid NOT NULL,                            -- polymorphic. Owner check done by the files service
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
  cycle_code       text,                                     -- recipe / program number on the controller
  status           text NOT NULL DEFAULT 'PLANNED' CHECK (status IN ('PLANNED','LOADING','RUNNING','COMPLETED','ABORTED')),
  planned_start_at timestamptz,
  started_at       timestamptz,
  ended_at         timestamptz,
  set_params       jsonb NOT NULL DEFAULT '{}'::jsonb,       -- {temp_c, soak_min, atmosphere, carbon_potential, quench, temper_c}
  actual_params    jsonb NOT NULL DEFAULT '{}'::jsonb,
  load_weight_kg   d_weight_kg,                              -- total load, ONLY if the load was weighed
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

CREATE TABLE batch_allocation (                              -- one row per job group in a load (mixed customers allowed)
  id                  uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id           uuid NOT NULL REFERENCES tenant(id),
  batch_id            uuid NOT NULL,
  job_id              uuid NOT NULL,
  purpose             text NOT NULL DEFAULT 'PROCESS' CHECK (purpose IN ('PROCESS','REWORK')),
  pieces_loaded       integer CHECK (pieces_loaded > 0),     -- counted, when only part of the group is loaded. NULL = whole group
  measured_weight_kg  d_weight_kg,                           -- ONLY if this portion was actually weighed. Never derived
  position            text,                                  -- basket / tier / fixture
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
-- Service rule: a job may not be allocated to two batches that are LOADING/RUNNING at the same time.
```

---

## 8. Quality: inspections, NCR, certificates

```sql
CREATE TABLE inspection (
  id                        uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id                 uuid NOT NULL REFERENCES tenant(id),
  job_id                    uuid NOT NULL,
  batch_id                  uuid,
  stage                     text NOT NULL CHECK (stage IN ('INCOMING','FINAL')),
  result                    text NOT NULL CHECK (result IN ('PASS','FAIL','HOLD')),   -- computed by the server
  inspector_id              uuid NOT NULL REFERENCES app_user(id),
  inspected_at              timestamptz NOT NULL DEFAULT now(),
  instrument                text,                            -- tester id / calibration reference
  supersedes_inspection_id  uuid,                            -- re-inspection after rework
  remarks                   text,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, job_id, id),                            -- target: certificate / NCR must match the job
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
  location       text,                                       -- "flank", "root", "core"
  value_numeric  numeric(10,3),
  value_text     text,
  within_spec    boolean NOT NULL,                           -- computed by the server against job_spec
  UNIQUE (tenant_id, id),
  UNIQUE (inspection_id, parameter, sample_no),
  FOREIGN KEY (tenant_id, inspection_id) REFERENCES inspection (tenant_id, id),
  CHECK (value_numeric IS NOT NULL OR value_text IS NOT NULL)
);

CREATE TABLE ncr (                                           -- non-conformance report
  id                    uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id             uuid NOT NULL REFERENCES tenant(id),
  ncr_no                text NOT NULL,
  job_id                uuid NOT NULL,
  inspection_id         uuid NOT NULL,
  defect                text NOT NULL CHECK (defect IN ('LOW_HARDNESS','HIGH_HARDNESS','SOFT_SPOTS','CASE_DEPTH_LOW',
                          'CASE_DEPTH_HIGH','WHITE_LAYER','DISTORTION','CRACK','SCALING_DECARB','OTHER')),
  description           text,
  disposition           text NOT NULL DEFAULT 'PENDING' CHECK (disposition IN ('PENDING','REWORK','RETURN_NONCONFORMING')),
  customer_ack_name     text,
  customer_ack_at       timestamptz,
  customer_ack_file_id  uuid,
  approved_by           uuid REFERENCES app_user(id),
  approved_at           timestamptz,
  status                text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','CLOSED')),
  closed_at             timestamptz,
  created_by            uuid NOT NULL REFERENCES app_user(id),
  created_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, job_id, id),
  UNIQUE (tenant_id, ncr_no),
  FOREIGN KEY (tenant_id, job_id, inspection_id) REFERENCES inspection (tenant_id, job_id, id),
  FOREIGN KEY (tenant_id, customer_ack_file_id) REFERENCES file_object (tenant_id, id),
  CHECK (disposition <> 'RETURN_NONCONFORMING' OR (customer_ack_at IS NOT NULL AND approved_by IS NOT NULL))
);

CREATE TABLE test_certificate (
  id              uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id       uuid NOT NULL REFERENCES tenant(id),
  certificate_no  text NOT NULL,
  job_id          uuid NOT NULL,
  inspection_id   uuid NOT NULL,                             -- must be this job's FINAL PASS inspection (service-checked)
  public_code     d_public_code NOT NULL UNIQUE,             -- verification QR: https://host/v/<code>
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

CREATE TABLE certificate_component (                         -- RULE: certificate lists every component of its group
  tenant_id         uuid NOT NULL REFERENCES tenant(id),
  certificate_id    uuid NOT NULL,
  job_id            uuid NOT NULL,
  job_component_id  uuid NOT NULL,
  qty               integer NOT NULL CHECK (qty > 0),
  PRIMARY KEY (certificate_id, job_component_id),
  FOREIGN KEY (tenant_id, certificate_id, job_id) REFERENCES test_certificate (tenant_id, id, job_id),
  FOREIGN KEY (tenant_id, job_id, job_component_id) REFERENCES job_component (tenant_id, job_id, id)
);
-- Service check at issue: set of job_component ids == set of certificate_component ids, qty == received_qty.
```

---

## 9. Dispatch

```sql
CREATE TABLE dispatch (                                      -- outward job-work delivery challan / pickup
  id                   uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id            uuid NOT NULL REFERENCES tenant(id),
  dispatch_no          text NOT NULL,
  customer_id          uuid NOT NULL,
  channel              d_channel NOT NULL,
  kind                 text NOT NULL DEFAULT 'CONFORMING' CHECK (kind IN ('CONFORMING','RETURN_NONCONFORMING')),
  mode                 text NOT NULL CHECK (mode IN ('CUSTOMER_PICKUP','OWN_VEHICLE','TRANSPORTER','COURIER')),
  vehicle_no           text,
  transporter_name     text,
  lr_number            text,
  eway_bill_no         text,
  collected_by_name    text,
  collected_by_phone   d_phone,
  pickup_verification  text NOT NULL DEFAULT 'NONE' CHECK (pickup_verification IN ('NONE','OTP','TOKEN_SCAN','ID_CHECKED')),
  status               text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','DISPATCHED','CANCELLED')),
  dispatched_at        timestamptz,
  dispatched_by        uuid REFERENCES app_user(id),
  cancelled_at         timestamptz,
  cancel_reason        text,
  file_id              uuid,                                 -- DC PDF
  created_at           timestamptz NOT NULL DEFAULT now(),
  version              integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, id, customer_id, kind),
  UNIQUE (tenant_id, dispatch_no),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customer (tenant_id, id),
  FOREIGN KEY (tenant_id, file_id) REFERENCES file_object (tenant_id, id),
  CHECK (status <> 'DISPATCHED' OR dispatched_at IS NOT NULL),
  CHECK (status <> 'CANCELLED' OR cancel_reason IS NOT NULL),
  CHECK (channel = 'PRIMARY' OR mode <> 'CUSTOMER_PICKUP' OR pickup_verification <> 'NONE')
);

CREATE TABLE dispatch_job (                                  -- full-group dispatch of one job
  id                  uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id           uuid NOT NULL REFERENCES tenant(id),
  dispatch_id         uuid NOT NULL,
  customer_id         uuid NOT NULL,
  kind                text NOT NULL,
  job_id              uuid NOT NULL,
  ncr_id              uuid,                                  -- required for RETURN_NONCONFORMING
  dispatch_weight_kg  d_weight_kg NOT NULL,                  -- whole group, weighed at dispatch
  received_weight_kg  d_weight_kg NOT NULL,                  -- snapshot of job.net_weight_kg
  tolerance_kg        numeric(10,3) NOT NULL CHECK (tolerance_kg >= 0),   -- snapshot of job.weight_tolerance_kg
  variance_kg         numeric(12,3) GENERATED ALWAYS AS (dispatch_weight_kg - received_weight_kg) STORED,
  active              boolean NOT NULL DEFAULT true,         -- false once the dispatch is cancelled
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, job_id, id),
  FOREIGN KEY (tenant_id, dispatch_id, customer_id, kind) REFERENCES dispatch (tenant_id, id, customer_id, kind),
  FOREIGN KEY (tenant_id, job_id, customer_id) REFERENCES job (tenant_id, id, customer_id),
  FOREIGN KEY (tenant_id, job_id, ncr_id) REFERENCES ncr (tenant_id, job_id, id),
  CHECK (abs(dispatch_weight_kg - received_weight_kg) <= tolerance_kg),   -- RULE: permitted weight variance
  CHECK (kind = 'CONFORMING' OR ncr_id IS NOT NULL)
);
CREATE UNIQUE INDEX dispatch_job_once ON dispatch_job (tenant_id, job_id) WHERE active;   -- no duplicate dispatch

CREATE TABLE dispatch_component (                            -- component identities + counts returned
  tenant_id         uuid NOT NULL REFERENCES tenant(id),
  dispatch_job_id   uuid NOT NULL,
  job_id            uuid NOT NULL,
  job_component_id  uuid NOT NULL,
  qty               integer NOT NULL CHECK (qty > 0),
  PRIMARY KEY (dispatch_job_id, job_component_id),
  FOREIGN KEY (tenant_id, job_id, dispatch_job_id) REFERENCES dispatch_job (tenant_id, job_id, id),
  FOREIGN KEY (tenant_id, job_id, job_component_id) REFERENCES job_component (tenant_id, job_id, id)
);
-- v1 service rule (full-group dispatch): every job_component appears once with qty = received_qty.
-- Partial dispatch later = relax this rule + replace dispatch_job_once with a quantity balance check.
```

---

## 10. Billing

```sql
CREATE TABLE invoice (
  id                   uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id            uuid NOT NULL REFERENCES tenant(id),
  invoice_no           text CHECK (char_length(invoice_no) <= 16),   -- assigned on ISSUE (gapless)
  doc_type             text NOT NULL CHECK (doc_type IN ('TAX_INVOICE','BILL_OF_SUPPLY','CREDIT_NOTE','DEBIT_NOTE')),
  channel              d_channel NOT NULL,
  customer_id          uuid NOT NULL,
  invoice_date         date NOT NULL,
  fy_label             text NOT NULL,
  due_date             date,
  currency             d_currency NOT NULL DEFAULT 'INR',
  supplier_gstin       d_gstin,                              -- snapshots ↓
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
  other_tax_minor      bigint NOT NULL DEFAULT 0 CHECK (other_tax_minor >= 0),   -- non-GST tax systems
  tax_breakdown        jsonb,                                -- generic tax engine output (international)
  round_off_minor      bigint NOT NULL DEFAULT 0 CHECK (abs(round_off_minor) <= 100),
  total_minor          bigint NOT NULL CHECK (total_minor >= 0),
  status               text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','ISSUED','CANCELLED')),
  original_invoice_id  uuid,                                 -- for credit / debit notes
  einvoice_irn         text,
  einvoice_ack_no      text,
  einvoice_ack_at      timestamptz,
  einvoice_signed_qr   text,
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
  UNIQUE (tenant_id, fy_label, invoice_no),                  -- GST: unique per financial year
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customer (tenant_id, id),
  FOREIGN KEY (tenant_id, original_invoice_id) REFERENCES invoice (tenant_id, id),
  FOREIGN KEY (tenant_id, file_id) REFERENCES file_object (tenant_id, id),
  CHECK (status = 'DRAFT' OR invoice_no IS NOT NULL),
  CHECK (status <> 'CANCELLED' OR cancel_reason IS NOT NULL),
  CHECK (taxable_minor = subtotal_minor - discount_minor),
  CHECK (total_minor = taxable_minor + cgst_minor + sgst_minor + igst_minor + other_tax_minor + round_off_minor),
  CHECK (igst_minor = 0 OR (cgst_minor = 0 AND sgst_minor = 0)),
  CHECK (doc_type NOT IN ('CREDIT_NOTE','DEBIT_NOTE') OR original_invoice_id IS NOT NULL)
);
CREATE INDEX invoice_customer ON invoice (tenant_id, customer_id, invoice_date DESC);

CREATE TABLE invoice_line (
  id              uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id       uuid NOT NULL REFERENCES tenant(id),
  invoice_id      uuid NOT NULL,
  customer_id     uuid NOT NULL,
  line_no         smallint NOT NULL CHECK (line_no > 0),
  job_id          uuid,                                      -- NULL for credit-note and misc lines
  description     text NOT NULL,
  sac_code        text NOT NULL,
  charge_type     text NOT NULL CHECK (charge_type IN ('PROCESS','EXTRA')),   -- EXTRA: straightening, shot blast, transport
  billing_basis   text NOT NULL CHECK (billing_basis IN ('PER_KG','PER_PIECE','PER_LOT')),
  quantity        numeric(12,3) NOT NULL CHECK (quantity > 0),   -- PER_KG uses the GROUP weight, never a per-part weight
  uom             text NOT NULL,
  rate_minor      bigint NOT NULL CHECK (rate_minor >= 0),
  amount_minor    bigint NOT NULL CHECK (amount_minor >= 0),     -- min charge already applied
  discount_minor  bigint NOT NULL DEFAULT 0 CHECK (discount_minor >= 0),
  taxable_minor   bigint NOT NULL CHECK (taxable_minor >= 0),
  tax_rate_bp     integer NOT NULL CHECK (tax_rate_bp BETWEEN 0 AND 10000),
  cgst_minor      bigint NOT NULL DEFAULT 0,
  sgst_minor      bigint NOT NULL DEFAULT 0,
  igst_minor      bigint NOT NULL DEFAULT 0,
  active          boolean NOT NULL DEFAULT true,             -- false once the invoice is cancelled
  UNIQUE (tenant_id, id),
  UNIQUE (invoice_id, line_no),
  FOREIGN KEY (tenant_id, invoice_id, customer_id) REFERENCES invoice (tenant_id, id, customer_id),
  FOREIGN KEY (tenant_id, job_id, customer_id) REFERENCES job (tenant_id, id, customer_id),
  CHECK (taxable_minor = amount_minor - discount_minor)
);
-- A job's process charge can be billed only once
CREATE UNIQUE INDEX invoice_line_job_once ON invoice_line (tenant_id, job_id)
  WHERE job_id IS NOT NULL AND active AND charge_type = 'PROCESS';
```

---

## 11. Payments

```sql
CREATE TABLE cash_session (                                  -- cash drawer per counter device
  id                    uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id             uuid NOT NULL REFERENCES tenant(id),
  device_id             uuid NOT NULL,
  opened_by             uuid NOT NULL REFERENCES app_user(id),
  opened_at             timestamptz NOT NULL DEFAULT now(),
  opening_float_minor   bigint NOT NULL CHECK (opening_float_minor >= 0),
  closed_by             uuid REFERENCES app_user(id),
  closed_at             timestamptz,
  counted_cash_minor    bigint CHECK (counted_cash_minor >= 0),
  expected_cash_minor   bigint,                              -- from v_cash_session_expected at close
  variance_minor        bigint GENERATED ALWAYS AS (counted_cash_minor - expected_cash_minor) STORED,
  variance_approved_by  uuid REFERENCES app_user(id),        -- required above the tenant threshold (service rule)
  status                text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','CLOSED')),
  remarks               text,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, device_id) REFERENCES device (tenant_id, id),
  CHECK (status = 'OPEN' OR (closed_at IS NOT NULL AND counted_cash_minor IS NOT NULL AND expected_cash_minor IS NOT NULL))
);
CREATE UNIQUE INDEX cash_session_one_open ON cash_session (tenant_id, device_id) WHERE status = 'OPEN';

CREATE TABLE payment_intent (                                -- a request to be paid (QR / link / checkout)
  id               uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id        uuid NOT NULL REFERENCES tenant(id),
  integration_id   uuid NOT NULL,
  provider         text NOT NULL,
  purpose          text NOT NULL CHECK (purpose IN ('JOB_ADVANCE','JOB_SETTLEMENT','INVOICE','ON_ACCOUNT')),
  customer_id      uuid NOT NULL,
  job_id           uuid,
  invoice_id       uuid,
  amount_minor     bigint NOT NULL CHECK (amount_minor > 0),   -- computed by the server
  currency         d_currency NOT NULL,
  status           text NOT NULL DEFAULT 'CREATED' CHECK (status IN
                     ('CREATED','PENDING','SUCCEEDED','FAILED','EXPIRED','CANCELLED')),
  provider_ref     text,                                     -- gateway order / QR / PaymentIntent id
  upi_uri          text,                                     -- upi://pay?pa=…&am=…&tn=…&tr=<id>
  hosted_url       text,
  public_code      d_public_code NOT NULL UNIQUE,            -- https://host/pay/<code>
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

CREATE TABLE payment (                                       -- money actually received
  id                uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id         uuid NOT NULL REFERENCES tenant(id),
  receipt_no        text NOT NULL,
  customer_id       uuid NOT NULL,
  channel           d_channel,
  method            text NOT NULL CHECK (method IN ('UPI','CASH','CARD','NETBANKING','BANK_TRANSFER','CHEQUE','WALLET','OTHER')),
  integration_id    uuid,
  provider          text,
  intent_id         uuid,
  amount_minor      bigint NOT NULL CHECK (amount_minor > 0),
  currency          d_currency NOT NULL,
  fee_minor         bigint NOT NULL DEFAULT 0 CHECK (fee_minor >= 0),
  reference         text,                                    -- UPI UTR/RRN, NEFT UTR, cheque no
  provider_txn_id   text,
  payer_vpa         text,
  status            text NOT NULL CHECK (status IN ('PENDING_VERIFICATION','CLEARED','BOUNCED','REVERSED')),
  received_at       timestamptz NOT NULL,
  recorded_by       uuid REFERENCES app_user(id),
  verified_by       uuid REFERENCES app_user(id),            -- maker-checker for manual UPI above a threshold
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
  CHECK (method <> 'CASH' OR cash_session_id IS NOT NULL),   -- RULE: cash only into an open drawer session
  CHECK (method = 'CASH' OR cash_session_id IS NULL),
  CHECK (method <> 'UPI' OR reference IS NOT NULL OR provider_txn_id IS NOT NULL)
);
-- The same UTR can never be used twice (stops re-used payment screenshots)
CREATE UNIQUE INDEX payment_utr_once ON payment (tenant_id, reference)
  WHERE method IN ('UPI','BANK_TRANSFER') AND reference IS NOT NULL AND status <> 'REVERSED';
CREATE UNIQUE INDEX payment_provider_txn_once ON payment (integration_id, provider_txn_id) WHERE provider_txn_id IS NOT NULL;
CREATE UNIQUE INDEX payment_one_per_intent ON payment (intent_id) WHERE intent_id IS NOT NULL;

CREATE TABLE payment_allocation (                            -- many-to-many: payments ↔ invoices / job advances
  id            uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id     uuid NOT NULL REFERENCES tenant(id),
  payment_id    uuid NOT NULL,
  customer_id   uuid NOT NULL,
  invoice_id    uuid,
  job_id        uuid,                                        -- Secondary advance before the invoice exists
  amount_minor  bigint NOT NULL CHECK (amount_minor > 0),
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
-- Service rules (row locks on payment + invoice): Σ allocations ≤ payment amount. Σ per invoice ≤ invoice total.

CREATE TABLE refund (
  id                  uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id           uuid NOT NULL REFERENCES tenant(id),
  payment_id          uuid NOT NULL,
  amount_minor        bigint NOT NULL CHECK (amount_minor > 0),
  method              text NOT NULL CHECK (method IN ('ORIGINAL','CASH','BANK_TRANSFER')),
  reason              text NOT NULL,
  provider_refund_id  text,
  cash_session_id     uuid,
  status              text NOT NULL DEFAULT 'REQUESTED' CHECK (status IN ('REQUESTED','PROCESSING','SUCCEEDED','FAILED')),
  requested_by        uuid NOT NULL REFERENCES app_user(id),
  approved_by         uuid REFERENCES app_user(id),
  created_at          timestamptz NOT NULL DEFAULT now(),
  completed_at        timestamptz,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, payment_id) REFERENCES payment (tenant_id, id),
  FOREIGN KEY (tenant_id, cash_session_id) REFERENCES cash_session (tenant_id, id),
  CHECK (method <> 'CASH' OR cash_session_id IS NOT NULL)
);

CREATE TABLE payment_webhook_event (                         -- raw, verified, de-duplicated provider events
  id                 uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id          uuid NOT NULL REFERENCES tenant(id),
  integration_id     uuid NOT NULL,
  provider           text NOT NULL,
  provider_event_id  text NOT NULL,                          -- or SHA-256 of the body if the provider has no id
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
  tenant_id               uuid REFERENCES tenant(id),       -- NULL = product default (read-only to tenants)
  event_type              text NOT NULL CHECK (event_type IN ('PRE_INWARD_ACK','JOB_RECEIVED','JOB_IN_PROCESS',
                            'JOB_QC_FAILED','JOB_READY','JOB_DISPATCHED','JOB_COLLECTED','INVOICE_ISSUED',
                            'PAYMENT_REQUEST','PAYMENT_RECEIVED','PAYMENT_REMINDER','DAILY_DIGEST','OTP')),
  channel                 text NOT NULL CHECK (channel IN ('WHATSAPP','SMS','EMAIL')),
  language                text NOT NULL,                     -- en, hi, ta, mr, gu …
  provider                text NOT NULL,
  provider_template_name  text,                              -- approved WhatsApp template name / DLT template id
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
  related_type         text,                                 -- JOB, INVOICE, PAYMENT, PRE_INWARD
  related_id           uuid,
  params               jsonb NOT NULL,                       -- template variables, rendered at send time
  dedupe_key           text NOT NULL,                        -- 'JOB_READY:<job>:<contact>'
  status               text NOT NULL DEFAULT 'PENDING' CHECK (status IN
                         ('PENDING','SENDING','SENT','DELIVERED','READ','RETRY','FAILED','SKIPPED')),
  skip_reason          text CHECK (skip_reason IN ('NO_CONSENT','PREFERENCE','DIGESTED','NO_TEMPLATE','INVALID_ADDRESS')),
  attempts             smallint NOT NULL DEFAULT 0,
  next_attempt_at      timestamptz NOT NULL DEFAULT now(),   -- quiet hours push this forward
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
CREATE INDEX message_outbox_provider_id ON message_outbox (provider_message_id) WHERE provider_message_id IS NOT NULL;

CREATE TABLE message_status_event (                          -- delivery receipts
  id                   bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id            uuid NOT NULL REFERENCES tenant(id),
  outbox_id            uuid,
  provider_message_id  text NOT NULL,
  status               text NOT NULL,                        -- sent / delivered / read / failed
  occurred_at          timestamptz NOT NULL,
  raw                  jsonb NOT NULL,
  FOREIGN KEY (tenant_id, outbox_id) REFERENCES message_outbox (tenant_id, id)
);

CREATE TABLE inbound_message (                               -- "STATUS", job numbers, STOP / START
  id                   uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id            uuid NOT NULL REFERENCES tenant(id),
  channel              text NOT NULL CHECK (channel IN ('WHATSAPP','SMS')),
  from_address         d_phone NOT NULL,
  provider_message_id  text NOT NULL,
  body                 text,
  received_at          timestamptz NOT NULL DEFAULT now(),
  handled_as           text CHECK (handled_as IN ('STATUS_QUERY','OPT_OUT','OPT_IN','FORWARDED_TO_STAFF','IGNORED')),
  linked_job_id        uuid,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, provider_message_id),
  FOREIGN KEY (tenant_id, linked_job_id) REFERENCES job (tenant_id, id)
);
```

---

## 13. Row-level security

```sql
-- 13.1 Standard policy for every tenant-scoped table
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'membership','invitation','device','support_access_grant','tenant_integration','license',
    'domain_event','request_idempotency',
    'tax_rate','customer','customer_address','customer_contact','contact_consent','process','process_parameter',
    'material_grade','furnace','packaging_type','rate_card','number_series',
    'inward_qr','pre_inward','inward','job','job_component','job_package','job_spec','job_event','file_object',
    'furnace_batch','batch_allocation',
    'inspection','inspection_reading','ncr','test_certificate','certificate_component',
    'dispatch','dispatch_job','dispatch_component',
    'invoice','invoice_line',
    'cash_session','payment_intent','payment','payment_allocation','refund','payment_webhook_event',
    'message_outbox','message_status_event','inbound_message'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I TO aster_app
         USING (tenant_id = app.current_tenant())
         WITH CHECK (tenant_id = app.current_tenant())', t);
  END LOOP;
END $$;

-- 13.2 Tenant row: a tenant sees only itself
ALTER TABLE tenant ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_self ON tenant TO aster_app
  USING (id = app.current_tenant()) WITH CHECK (id = app.current_tenant());

-- 13.3 Users: visible to aster_app only if they are members of the current tenant (column grants in §14)
ALTER TABLE app_user ENABLE ROW LEVEL SECURITY;
CREATE POLICY app_user_same_tenant ON app_user FOR SELECT TO aster_app
  USING (id = app.current_user_id()
         OR EXISTS (SELECT 1 FROM membership m WHERE m.user_id = app_user.id));   -- membership is itself RLS-filtered

-- 13.4 Templates: product defaults readable by all, writable by none. Tenant templates fully private
ALTER TABLE notification_template ENABLE ROW LEVEL SECURITY;
ALTER TABLE notification_template FORCE ROW LEVEL SECURITY;
CREATE POLICY template_read   ON notification_template FOR SELECT TO aster_app
  USING (tenant_id IS NULL OR tenant_id = app.current_tenant());
CREATE POLICY template_insert ON notification_template FOR INSERT TO aster_app
  WITH CHECK (tenant_id = app.current_tenant());
CREATE POLICY template_update ON notification_template FOR UPDATE TO aster_app
  USING (tenant_id = app.current_tenant()) WITH CHECK (tenant_id = app.current_tenant());

-- 13.5 Audit log: insert and read own tenant only (no UPDATE/DELETE grants at all)
ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;
CREATE POLICY audit_read   ON audit_log FOR SELECT TO aster_app USING (tenant_id = app.current_tenant());
CREATE POLICY audit_insert ON audit_log FOR INSERT TO aster_app WITH CHECK (tenant_id = app.current_tenant());

-- 13.6 Narrow resolvers for public entry points (QR form, tracking, pay page, certificate verify, webhooks).
--      They run as aster_owner (BYPASSRLS), return only (tenant_id, id), and the caller then sets app.tenant_id.
CREATE OR REPLACE FUNCTION app.resolve_public_code(p_kind text, p_code text)
RETURNS TABLE (tenant_id uuid, entity_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT j.tenant_id, j.id FROM job j
   WHERE p_kind = 'JOB' AND j.public_code = p_code
  UNION ALL
  SELECT i.tenant_id, i.id FROM payment_intent i
   WHERE p_kind = 'PAY' AND i.public_code = p_code
  UNION ALL
  SELECT c.tenant_id, c.id FROM test_certificate c
   WHERE p_kind = 'CERT' AND c.public_code = p_code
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

REVOKE ALL ON FUNCTION app.resolve_public_code(text, text), app.resolve_integration(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.resolve_public_code(text, text), app.resolve_integration(uuid) TO aster_app;

-- 13.7 Background workers run as aster_app too. This resolver lists due work across tenants
--      (identifiers only). The worker then processes each item in its own transaction with
--      app.tenant_id set, re-reading the row with SELECT ... FOR UPDATE SKIP LOCKED.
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
REVOKE ALL ON FUNCTION app.due_work(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.due_work(integer) TO aster_app;
-- pg-boss keeps its own schema. Job payloads carry only (tenant_id, id), never business data.
```

> [!IMPORTANT]
> `app.current_tenant()` returns `NULL` when the context is not set, so every policy evaluates to false and **no rows are visible**. A forgotten `set_config` fails closed. An automated test asserts this for every table.

---

## 14. Grants (least privilege)

```sql
GRANT USAGE ON SCHEMA public, app TO aster_app, aster_auth;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO aster_app, aster_auth;

-- Runtime role: DML on business tables, no DELETE on documents
GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA public TO aster_app;
REVOKE ALL ON user_credential, user_mfa_totp, user_recovery_code, user_passkey,
              session, verification_code, platform_admin FROM aster_app;
REVOKE ALL ON app_user FROM aster_app;
GRANT SELECT (id, kind, display_name, status, preferred_locale) ON app_user TO aster_app;
REVOKE UPDATE ON audit_log, job_event, payment_webhook_event, message_status_event, domain_event FROM aster_app;
GRANT UPDATE (published_at) ON domain_event TO aster_app;
GRANT UPDATE (processed_at, error) ON payment_webhook_event TO aster_app;
-- Deletes only where editing drafts or purging short-lived rows makes sense
GRANT DELETE ON job_component, job_package, job_spec, batch_allocation, request_idempotency TO aster_app;

-- Identity role: identity tables + the minimum it needs to resolve memberships and devices
GRANT SELECT, INSERT, UPDATE, DELETE ON app_user, user_credential, user_mfa_totp, user_recovery_code,
      user_passkey, session, verification_code TO aster_auth;
GRANT SELECT ON tenant, platform_admin, support_access_grant, customer_contact TO aster_auth;
GRANT SELECT, INSERT, UPDATE ON membership, invitation, device TO aster_auth;
GRANT INSERT ON audit_log TO aster_auth;
```

`DELETE` is granted on `job_component`, `job_package` and `job_spec` **only** so that an inward can be corrected before it is accepted. The service refuses deletes once the job has left `RECEIVED`.

---

## 15. Audit hash chain (reference trigger)

```sql
CREATE OR REPLACE FUNCTION app.audit_chain() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE prev bytea;
BEGIN
  -- serialise inserts per tenant so the chain is linear
  PERFORM pg_advisory_xact_lock(hashtextextended(coalesce(NEW.tenant_id::text, 'platform'), 0));
  SELECT row_hash INTO prev
    FROM audit_log
   WHERE tenant_id IS NOT DISTINCT FROM NEW.tenant_id
   ORDER BY id DESC LIMIT 1;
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

To verify the chain, walk the `prev_hash` links and recompute each `row_hash`. At this volume (~5k audit rows/day per tenant) the per-tenant advisory lock costs nothing measurable.

---

## 16. Reporting views

All views use `security_invoker = true`, so RLS of the **calling** role applies to the underlying tables.

```sql
-- Customer outstanding (receivable). Positive = customer owes us.
CREATE VIEW v_customer_outstanding WITH (security_invoker = true) AS
SELECT c.tenant_id, c.id AS customer_id, c.code, c.ledger_name, c.credit_limit_minor,
       c.opening_balance_minor
     + coalesce(inv.billed_minor, 0)
     - coalesce(pay.received_minor, 0)
     + coalesce(ref.refunded_minor, 0)                          AS outstanding_minor
FROM customer c
LEFT JOIN (SELECT customer_id,
                  sum(CASE WHEN doc_type = 'CREDIT_NOTE' THEN -total_minor ELSE total_minor END) AS billed_minor
             FROM invoice WHERE status = 'ISSUED' GROUP BY customer_id) inv ON inv.customer_id = c.id
LEFT JOIN (SELECT customer_id, sum(amount_minor) AS received_minor
             FROM payment WHERE status = 'CLEARED' GROUP BY customer_id) pay ON pay.customer_id = c.id
LEFT JOIN (SELECT p.customer_id, sum(r.amount_minor) AS refunded_minor
             FROM refund r JOIN payment p ON p.id = r.payment_id
            WHERE r.status = 'SUCCEEDED' GROUP BY p.customer_id) ref ON ref.customer_id = c.id;

-- Paid so far against each job (Secondary pickup check: balance must be 0)
CREATE VIEW v_job_paid WITH (security_invoker = true) AS
SELECT j.tenant_id, j.id AS job_id, j.job_no, j.channel,
       coalesce(sum(pa.amount_minor) FILTER (WHERE p.status = 'CLEARED'), 0) AS paid_minor
FROM job j
LEFT JOIN payment_allocation pa ON pa.job_id = j.id
LEFT JOIN payment p ON p.id = pa.payment_id
GROUP BY j.tenant_id, j.id, j.job_no, j.channel;

-- Expected cash in a drawer session
CREATE VIEW v_cash_session_expected WITH (security_invoker = true) AS
SELECT s.tenant_id, s.id AS cash_session_id, s.device_id, s.status,
       s.opening_float_minor
     + coalesce((SELECT sum(p.amount_minor) FROM payment p
                  WHERE p.cash_session_id = s.id AND p.status <> 'REVERSED'), 0)
     - coalesce((SELECT sum(r.amount_minor) FROM refund r
                  WHERE r.cash_session_id = s.id AND r.status = 'SUCCEEDED'), 0) AS expected_cash_minor
FROM cash_session s;

-- Live job board (WIP). Pieces are summed from counted component quantities.
CREATE VIEW v_job_board WITH (security_invoker = true) AS
SELECT j.tenant_id, j.id AS job_id, j.job_no, j.channel, j.status, j.qc_status, j.priority, j.promised_at,
       c.code AS customer_code, pr.code AS process_code, j.net_weight_kg,
       (SELECT sum(jc.received_qty) FROM job_component jc WHERE jc.job_id = j.id) AS pieces,
       (SELECT sum(jp.container_count) FROM job_package jp WHERE jp.job_id = j.id) AS containers,
       now() - j.created_at AS age
FROM job j
JOIN customer c ON c.id = j.customer_id
JOIN process pr ON pr.id = j.process_id
WHERE j.status NOT IN ('DISPATCHED','RETURNED_NC','CANCELLED');
```

---

## 17. Product rules: where each one is enforced

| Rule | Service (first line) | Database (backstop) |
|---|---|---|
| Group weight stored once | Inward command takes one `net_weight_kg` per job | `job.net_weight_kg NOT NULL`. **No weight column on `job_component`** |
| Never infer part weights | Billing per kg uses the group weight. Split loads record counted pieces | No per-part weight anywhere. `batch_allocation.measured_weight_kg` only when actually weighed |
| Component identity and counts preserved | Full-group dispatch requires every component with `qty = received_qty` | `dispatch_component` → `job_component` composite FK proves the component belongs to the job |
| Packaging separate from quantity | Separate inputs and labels per container | `job_package.container_count` separate from `job_component.received_qty` |
| Multi-customer furnace loads | Load-mode scanning, process compatibility check | `batch_allocation (batch, job)`. Every allocation is a row |
| Quality before dispatch | Service checks the final PASS inspection | `CHECK (status <> 'DISPATCHED' OR qc_status = 'PASSED')` |
| Server computes pass/fail | Client cannot send `result`. Server evaluates readings against `job_spec` | `inspection_reading.within_spec NOT NULL` |
| Weight variance | Service rejects with a clear message | `CHECK (abs(dispatch − received) <= tolerance)` on `dispatch_job` |
| No duplicate dispatch | Service checks job status | Unique `dispatch_job_once (job_id) WHERE active` |
| Certificate covers every component | Issue command builds the full list | `certificate_component` composite FK + one live certificate per job |
| No duplicate challan | Inward screen warns | Unique `inward_dc_once` |
| Bill a job once | Billing picks only `UNBILLED` jobs | Unique `invoice_line_job_once` |
| UTR used once | Payment service checks first | Unique `payment_utr_once` |
| Cash only into an open drawer | Counter UI forces a session | `CHECK (method <> 'CASH' OR cash_session_id IS NOT NULL)` + one open session per device |
| Same customer across documents | Service | Composite FKs including `customer_id` (job ↔ inward ↔ dispatch ↔ invoice ↔ payment) |
| Tenant isolation | Scoped repositories | RLS + composite FKs `(tenant_id, …)` |
| Lost updates | `version` compare-and-swap → 409 | — |

---

## 18. JSON columns (logical records, not physical tables)

| Column | Contents | Why JSON |
|---|---|---|
| `tenant.settings` | `require_mfa_all`, `dc_required_primary`, `secondary_payment_policy` (`PREPAY`/`AT_PICKUP`), `manual_upi_verify_threshold_minor`, `cash_variance_threshold_minor`, `quiet_hours`, `digest_time`, `photo_retention_months`, `default_weight_tolerance_kg`, `default_payment_integration` per channel/currency | Low-volume configuration, validated by Zod |
| `tenant.address`, `invoice.billing_address` | Address snapshot | Snapshots must not change when masters change |
| `tenant_integration.config` | Non-secret provider settings (VPA, payee name, phone-number id) | Differs per provider |
| `customer.bank_details` | Bank, account, IFSC, branch | Rarely used, display only |
| `pre_inward.lines` | Untrusted submitted lines | Draft. Converted into `job` + `job_component` rows by staff |
| `furnace_batch.set_params` / `actual_params` | Temperatures, soak, atmosphere, carbon potential, quench | Varies by furnace type |
| `invoice.tax_breakdown` | Generic tax engine output (non-GST) | International tenants |
| `job_event.data`, `audit_log.before_data/after_data`, `domain_event.payload` | Event details | Append-only history |
| `payment_webhook_event.payload`, `message_status_event.raw` | Raw provider payloads | Evidence for disputes |
| `message_outbox.params`, `request_idempotency.response` | Template variables, cached response | Transient |

---

## 19. Volume estimate (one tenant, ~6,000 jobs/month)

| Table | Rows / year | Notes |
|---|---|---|
| `job` | ~72 k | |
| `inward` | ~45–55 k | Some challans carry several groups |
| `job_component` | ~200 k | ~3 lines per job |
| `job_spec` | ~150–200 k | 2–3 parameters per job |
| `job_event` | ~600 k | ~8 events per job |
| `furnace_batch` / `batch_allocation` | ~5 k / ~80 k | |
| `inspection` / `inspection_reading` | ~80 k / ~600 k | |
| `dispatch` / `dispatch_job` / `dispatch_component` | ~40 k / ~72 k / ~200 k | |
| `invoice` / `invoice_line` | ~30–40 k / ~80 k | Primary consolidated, Secondary per job |
| `payment` / `payment_allocation` | ~30 k / ~45 k | |
| `message_outbox` + `message_status_event` | ~250 k + ~600 k | |
| `audit_log` | ~1.5 M | Largest table. Partition by year if it exceeds ~50 M |
| `file_object` | ~200 k rows, **~30–45 GB** of bytes | Retention policy for photos |

Total database size is **≈ 3–5 GB/year including indexes**, which a single small Postgres instance handles easily.

---

## 20. Mapping to Better Auth

The identity tables above use Aster naming. Better Auth can be pointed at them through its `modelName` / `fields` mapping:

| Better Auth model | Aster table |
|---|---|
| `user` | `app_user` |
| `account` (credential provider) | `user_credential` |
| `session` | `session` (Aster adds `tenant_id`, `device_id`, `actor_type`, `strong_auth_at`) |
| `verification` | `verification_code` |
| `twoFactor` | `user_mfa_totp` + `user_recovery_code` |
| `passkey` | `user_passkey` |
| `organization` / `member` / `invitation` | `tenant` / `membership` / `invitation` |

If the mapping becomes awkward for a future Better Auth version, keep Better Auth's default tables and keep `membership`, `device` and the device-PIN plugin as Aster-owned tables. **The tenancy, RLS and business tables do not change either way.**
