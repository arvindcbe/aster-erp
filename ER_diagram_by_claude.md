# Aster v2 — MVP Entity-Relationship Diagrams

| | |
|---|---|
| **Status** | Finalized MVP design (ready for development) |
| **Date** | 2026-12-09 |
| **Author** | Claude |
| **Companion documents** | [aster_architecture_by_claude.md](aster_architecture_by_claude.md) · [aster_schema_by_claude.md](aster_schema_by_claude.md) (authoritative DDL) |

These diagrams describe the **finalized MVP data model**. The current prototype's model is still documented in [ER-Diagram.md](ER-Diagram.md).

**How to read them**

| Symbol | Meaning |
|---|---|
| `\|\|--o{` | exactly one ↔ zero or many |
| `\|\|--\|{` | exactly one ↔ one or many |
| `\|o--o{` | zero or one ↔ zero or many (optional parent) |
| `\|o--o\|` | zero or one ↔ zero or one |
| dotted line (`..`) | logical link without a foreign key (matched by value, or polymorphic) |
| `PK` / `FK` / `UK` | primary key / foreign key / unique key |

Every tenant table also has `tenant_id` and `UNIQUE (tenant_id, id)`, and every FK between tenant tables is **composite** `(tenant_id, x_id)`.

---

## 1. Overview: core job-work flow

```mermaid
erDiagram
    TENANT ||--o{ CUSTOMER : "serves"
    CUSTOMER ||--o{ PRE_INWARD : "pre-registers via QR"
    PRE_INWARD |o--o| INWARD : "converted into"
    CUSTOMER ||--o{ INWARD : "sends goods"
    INWARD ||--|{ JOB : "contains groups"
    JOB ||--|{ JOB_COMPONENT : "lists components"
    JOB ||--|{ JOB_PACKAGE : "arrives in containers"
    JOB ||--o{ JOB_SPEC : "accepts against"
    FURNACE_BATCH ||--|{ BATCH_ALLOCATION : "loads"
    JOB ||--o{ BATCH_ALLOCATION : "is loaded as"
    JOB ||--o{ INSPECTION : "is inspected"
    JOB ||--o{ TEST_CERTIFICATE : "is certified by"
    DISPATCH ||--|{ DISPATCH_JOB : "returns"
    JOB ||--o{ DISPATCH_JOB : "dispatched once"
    INVOICE ||--|{ INVOICE_LINE : "bills"
    JOB |o--o{ INVOICE_LINE : "billed once"
    PAYMENT ||--o{ PAYMENT_ALLOCATION : "settles (incl. TDS)"
    INVOICE |o--o{ PAYMENT_ALLOCATION : "paid by"
    JOB |o--o{ PAYMENT_ALLOCATION : "advance for"
    JOB ||--|{ JOB_EVENT : "timeline"
    JOB_EVENT ||--o{ MESSAGE_OUTBOX : "triggers WhatsApp/Email"
```

---

## 2. Identity, tenancy and security

```mermaid
erDiagram
    TENANT ||--o{ MEMBERSHIP : "has staff"
    APP_USER ||--o{ MEMBERSHIP : "belongs to"
    TENANT ||--o{ INVITATION : "invites"
    APP_USER ||--o| USER_CREDENTIAL : "password"
    APP_USER ||--o| USER_MFA_TOTP : "totp"
    APP_USER ||--o{ USER_RECOVERY_CODE : "recovery"
    APP_USER |o--o{ SESSION : "staff session"
    CUSTOMER_CONTACT |o--o{ SESSION : "portal session"
    TENANT |o--o{ SESSION : "active tenant"
    TENANT ||--o{ TENANT_INTEGRATION : "configures"
    TENANT ||--o{ LICENSE : "on-prem licence"
    TENANT |o--o{ AUDIT_LOG : "audited"
    TENANT ||--o{ DOMAIN_EVENT : "outbox"

    TENANT {
        uuid id PK
        text slug UK
        text legal_name
        text gstin
        char state_code
        char base_currency "INR"
        text deployment_mode "SAAS or ONPREM"
        jsonb settings
    }
    APP_USER {
        uuid id PK
        text display_name
        text email UK
        text phone UK "E.164"
        text status
    }
    MEMBERSHIP {
        uuid id PK
        uuid tenant_id FK
        uuid user_id FK
        text_arr roles "OWNER ADMIN ACCOUNTS SUPERVISOR ..."
        text employee_code UK
        int version
    }
    SESSION {
        uuid id PK
        bytea token_hash UK
        text actor_type "STAFF or CUSTOMER"
        uuid user_id FK
        uuid customer_contact_id FK
        uuid tenant_id FK
        text auth_method "PASSWORD PASSWORD_TOTP PHONE_OTP EMAIL_OTP"
        timestamptz strong_auth_at
        timestamptz idle_expires_at
        timestamptz absolute_expires_at
    }
    TENANT_INTEGRATION {
        uuid id PK
        uuid tenant_id FK
        text kind "PAYMENT MESSAGING STORAGE ACCOUNTING"
        text provider "UPI_DIRECT RAZORPAY STRIPE META_WHATSAPP TALLY_XML ..."
        jsonb config
        bytea secret_enc
        bool is_default
    }
    AUDIT_LOG {
        bigint id PK
        uuid tenant_id FK
        text actor_type
        text action
        text entity_type
        uuid entity_id
        bytea prev_hash
        bytea row_hash "hash chain"
    }
```

Supporting tables: `verification_code` (OTPs for portal login, pickup, and step-up) and `request_idempotency` (`(tenant_id, key)` cache).

---

## 3. Masters

```mermaid
erDiagram
    TENANT ||--o{ CUSTOMER : "has"
    CUSTOMER ||--o{ CUSTOMER_CONTACT : "people"
    CUSTOMER_CONTACT }o..o{ CONTACT_CONSENT : "matched by phone or email"
    TAX_RATE ||--o{ PROCESS : "taxes"
    PROCESS ||--o{ PROCESS_PARAMETER : "default spec"
    TENANT ||--o{ FURNACE : "owns"
    TENANT ||--o{ PACKAGING_TYPE : "defines"
    TENANT ||--o{ NUMBER_SERIES : "numbers documents"

    CUSTOMER {
        uuid id PK
        text code UK
        text ledger_name "Tally ledger"
        text group_name "Sundry Debtors"
        text customer_type "ACCOUNT or WALK_IN"
        text gst_treatment
        text gstin
        char state_code
        jsonb billing_address
        jsonb shipping_address
        bigint credit_limit_minor
        int credit_days
        text credit_control "NONE WARN BLOCK_DISPATCH"
        text notify_policy "ALL KEY_EVENTS DAILY_DIGEST NONE"
        int version
    }
    CUSTOMER_CONTACT {
        uuid id PK
        uuid customer_id FK
        text name
        text phone "E.164"
        text email
        text_arr notify_events
        bool portal_access
    }
    CONTACT_CONSENT {
        uuid id PK
        text address UK
        text channel "WHATSAPP SMS EMAIL"
        text purpose
        text status "OPTED_IN or OPTED_OUT"
        text source
    }
    PROCESS {
        uuid id PK
        text code UK
        text name
        text category
        text sac_code
        uuid tax_rate_id FK
        text default_billing_basis "PER_KG PER_PIECE PER_LOT"
        bigint default_rate_minor
        bigint min_charge_minor
        int default_tat_hours
    }
    PROCESS_PARAMETER {
        uuid id PK
        uuid process_id FK
        text parameter
        text unit
        numeric default_min
        numeric default_max
        int readings_required
    }
    TAX_RATE {
        uuid id PK
        text name
        text tax_system "IN_GST VAT ..."
        int rate_bp "1800 = 18 pct"
    }
    FURNACE {
        uuid id PK
        text code UK
        text type
        numeric capacity_kg
    }
    PACKAGING_TYPE {
        uuid id PK
        text name UK "Tray Box Gunny Bag ..."
    }
    NUMBER_SERIES {
        uuid id PK
        text doc_type UK
        text fy_label "2026-27"
        text prefix "P/26-27/"
        bigint next_value
    }
```

---

## 4. Inward: QR pre-registration, inward and job groups

```mermaid
erDiagram
    CUSTOMER |o--o{ INWARD_QR : "customer QR card"
    INWARD_QR ||--o{ PRE_INWARD : "submitted through"
    CUSTOMER |o--o{ PRE_INWARD : "matched to"
    PRE_INWARD |o--o| INWARD : "converted into"
    CUSTOMER ||--o{ INWARD : "delivers"
    INWARD ||--|{ JOB : "contains"
    PROCESS ||--o{ JOB : "specifies"
    JOB ||--|{ JOB_COMPONENT : "components"
    JOB ||--|{ JOB_PACKAGE : "containers"
    PACKAGING_TYPE ||--o{ JOB_PACKAGE : "type"
    JOB ||--o{ JOB_SPEC : "acceptance limits"
    JOB ||--|{ JOB_EVENT : "timeline"
    JOB ||..o{ FILE_OBJECT : "photos, polymorphic"
    INWARD ||..o{ FILE_OBJECT : "DC scan, polymorphic"

    INWARD {
        uuid id PK
        text inward_no UK
        text channel "PRIMARY or SECONDARY"
        uuid customer_id FK
        uuid pre_inward_id FK
        uuid sales_order_id "Phase 2 hook"
        text inward_kind "REGULAR FREE_TRIAL REWORK DELAYED_CHALLAN"
        text dc_number
        date dc_date
        text po_number
        numeric challan_total_weight_kg
        text status
    }
    JOB {
        uuid id PK
        text job_no UK
        uuid inward_id FK
        text channel
        uuid customer_id FK
        uuid sales_order_line_id "Phase 2 hook"
        text public_code UK
        uuid process_id FK
        text material_text
        numeric net_weight_kg "group, measured once"
        numeric weight_tolerance_kg
        bigint rate_minor "snapshot"
        text status
        text qc_status
        text billing_status "UNBILLED BILLED NO_CHARGE"
        text hold_reason
        text hold_disposition
    }
    JOB_COMPONENT {
        uuid id PK
        uuid job_id FK
        int line_no
        text description
        text part_number
        text drawing_number
        int challan_qty
        int received_qty "counted, NO weight column"
    }
    JOB_PACKAGE {
        uuid id PK
        uuid job_id FK
        uuid packaging_type_id FK
        int container_count
        int returned_count
    }
    FILE_OBJECT {
        uuid id PK
        text storage_key UK
        text entity_type
        uuid entity_id
        text purpose
    }
```

---

## 5. Production and quality

```mermaid
erDiagram
    FURNACE ||--o{ FURNACE_BATCH : "runs"
    PROCESS ||--o{ FURNACE_BATCH : "cycle for"
    FURNACE_BATCH ||--|{ BATCH_ALLOCATION : "holds"
    JOB ||--o{ BATCH_ALLOCATION : "loaded in"
    JOB ||--o{ INSPECTION : "inspected in"
    FURNACE_BATCH |o--o{ INSPECTION : "from load"
    INSPECTION |o--o| INSPECTION : "supersedes"
    INSPECTION ||--|{ INSPECTION_READING : "readings"
    INSPECTION ||--o{ TEST_CERTIFICATE : "final PASS basis"
    JOB ||--o{ TEST_CERTIFICATE : "one live at a time"
    TEST_CERTIFICATE ||--|{ CERTIFICATE_COMPONENT : "lists"
    JOB_COMPONENT ||--o{ CERTIFICATE_COMPONENT : "covered by"

    TEST_CERTIFICATE {
        uuid id PK
        text certificate_no UK
        uuid job_id FK
        uuid inspection_id FK
        text template_format "ERPMET_STD"
        text public_code UK
        text remarks "manual part serial nos"
        text status "ISSUED or REVOKED"
    }
```

---

## 6. Dispatch, billing and payments

```mermaid
erDiagram
    CUSTOMER ||--o{ DISPATCH : "receives"
    DISPATCH |o--o| DISPATCH : "regeneration_of"
    DISPATCH ||--|{ DISPATCH_JOB : "carries"
    JOB ||--o{ DISPATCH_JOB : "one active row"
    DISPATCH_JOB ||--|{ DISPATCH_COMPONENT : "returns"
    JOB_COMPONENT ||--o{ DISPATCH_COMPONENT : "returned as"
    CUSTOMER ||--o{ INVOICE : "billed"
    INVOICE |o--o| INVOICE : "regeneration_of"
    INVOICE ||--|{ INVOICE_LINE : "lines"
    JOB |o--o{ INVOICE_LINE : "process charge once"
    TENANT_INTEGRATION ||--o{ PAYMENT_INTENT : "provider for"
    PAYMENT_INTENT |o--o| PAYMENT : "settled by"
    CUSTOMER ||--o{ PAYMENT : "pays"
    PAYMENT ||--o{ PAYMENT_ALLOCATION : "allocated"
    INVOICE |o--o{ PAYMENT_ALLOCATION : "settled by"
    JOB |o--o{ PAYMENT_ALLOCATION : "advance against"
    CASH_SESSION |o--o{ PAYMENT : "cash in"

    DISPATCH {
        uuid id PK
        text dispatch_no "live unique"
        date dispatch_date
        text kind "CONFORMING RETURN_NONCONFORMING RETURN_UNPROCESSED TRAY_RETURN"
        uuid regeneration_of_id FK "same-number regen"
        text status "DRAFT DISPATCHED CANCELLED"
    }
    INVOICE {
        uuid id PK
        text invoice_no "live unique per FY"
        date invoice_date
        uuid regeneration_of_id FK "same-number regen"
        bigint total_minor
        text status "DRAFT ISSUED CANCELLED"
    }
    PAYMENT {
        uuid id PK
        text receipt_no UK
        text method "UPI CASH BANK_TRANSFER CHEQUE ..."
        bigint amount_minor "net received"
        bigint tds_minor "TDS deducted"
        text reference UK "UTR used once"
        uuid cash_session_id FK
    }
    PAYMENT_ALLOCATION {
        uuid id PK
        uuid payment_id FK
        uuid invoice_id FK
        uuid job_id FK
        bigint amount_minor
        bigint tds_minor
    }
    CASH_SESSION {
        uuid id PK
        text counter_code
        bigint opening_float_minor
        bigint counted_cash_minor
        bigint expected_cash_minor
        text status "OPEN or CLOSED"
    }
```

---

## 7. Notifications (WhatsApp, SMS, email)

```mermaid
erDiagram
    TENANT |o--o{ NOTIFICATION_TEMPLATE : "custom or default"
    NOTIFICATION_TEMPLATE |o--o{ MESSAGE_OUTBOX : "rendered from"
    TENANT_INTEGRATION |o--o{ MESSAGE_OUTBOX : "sent via"
    CUSTOMER_CONTACT |o--o{ MESSAGE_OUTBOX : "addressed to"
    CONTACT_CONSENT }o..o{ MESSAGE_OUTBOX : "gates by address"
```

---

## 8. Prototype → MVP mapping & Phase 2 extension hooks

- **Trimmed from initial v2:** `USER_PASSKEY`, `PLATFORM_ADMIN`, `DEVICE`, `SUPPORT_ACCESS_GRANT`, `CUSTOMER_ADDRESS`, `MATERIAL_GRADE`, `RATE_CARD`, `NCR`, `REFUND`, `MESSAGE_STATUS_EVENT`, `INBOUND_MESSAGE` (11 tables removed to keep MVP lean).
- **Phase 2 extension hooks:**
  - **Sales Order Management:** `INWARD.sales_order_id` and `JOB.sales_order_line_id` are already present as nullable `uuid` columns; adding `SALES_ORDER` and `SALES_ORDER_LINE` later requires only `ALTER TABLE ... ADD FOREIGN KEY`.
  - **Purchase Management:** Isolated as a future `purchase` module (`SUPPLIER`, `PURCHASE_INDENT`, `PURCHASE_ORDER`, `GRN`, `PURCHASE_BILL`, `SUPPLIER_PAYMENT`) reusing `TAX_RATE`, `TENANT_INTEGRATION` (Tally XML), and `AUDIT_LOG`.
