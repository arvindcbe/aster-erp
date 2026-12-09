# Aster v2 — Entity-Relationship Diagrams

| | |
|---|---|
| **Status** | Proposed design (not implemented) |
| **Date** | 2026-12-07 |
| **Author** | Claude |
| **Companion documents** | [aster_architecture_by_claude.md](aster_architecture_by_claude.md) · [aster_schema_by_claude.md](aster_schema_by_claude.md) (authoritative DDL) |

These diagrams describe the **proposed v2 data model**. The current prototype's model is still documented in [ER-Diagram.md](ER-Diagram.md). Field lists are trimmed for readability. Full columns, types and constraints are in the schema document.

**How to read them**

| Symbol | Meaning |
|---|---|
| `\|\|--o{` | exactly one ↔ zero or many |
| `\|\|--\|{` | exactly one ↔ one or many |
| `\|o--o{` | zero or one ↔ zero or many (optional parent) |
| `\|o--o\|` | zero or one ↔ zero or one |
| dotted line (`..`) | logical link without a foreign key (matched by value, or polymorphic) |
| `PK` / `FK` / `UK` | primary key / foreign key / unique key |

Every tenant table also has `tenant_id` and `UNIQUE (tenant_id, id)`, and every FK between tenant tables is **composite** `(tenant_id, x_id)`. To reduce noise, `tenant_id` is drawn only where it matters.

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
    PAYMENT ||--o{ PAYMENT_ALLOCATION : "settles"
    INVOICE |o--o{ PAYMENT_ALLOCATION : "paid by"
    JOB |o--o{ PAYMENT_ALLOCATION : "advance for"
    JOB ||--|{ JOB_EVENT : "timeline"
    JOB_EVENT ||--o{ MESSAGE_OUTBOX : "triggers WhatsApp"
```

> [!NOTE]
> `JOB_EVENT → MESSAGE_OUTBOX` is shown for clarity. In the schema, the link is made by the notifications worker through `message_outbox.related_type = 'JOB'` and `related_id`, driven by the transactional `domain_event` outbox.

---

## 2. Identity, tenancy and security

```mermaid
erDiagram
    TENANT ||--o{ MEMBERSHIP : "has staff"
    APP_USER ||--o{ MEMBERSHIP : "belongs to"
    TENANT ||--o{ INVITATION : "invites"
    TENANT ||--o{ DEVICE : "enrols"
    APP_USER ||--o| USER_CREDENTIAL : "password"
    APP_USER ||--o| USER_MFA_TOTP : "totp"
    APP_USER ||--o{ USER_RECOVERY_CODE : "recovery"
    APP_USER ||--o{ USER_PASSKEY : "passkeys"
    APP_USER |o--o{ SESSION : "staff session"
    CUSTOMER_CONTACT |o--o{ SESSION : "portal session"
    DEVICE |o--o{ SESSION : "pin session on"
    TENANT |o--o{ SESSION : "active tenant"
    APP_USER ||--o| PLATFORM_ADMIN : "vendor staff"
    TENANT ||--o{ SUPPORT_ACCESS_GRANT : "approves"
    APP_USER ||--o{ SUPPORT_ACCESS_GRANT : "receives"
    TENANT ||--o{ TENANT_INTEGRATION : "configures"
    TENANT ||--o{ LICENSE : "on-prem licence"
    TENANT |o--o{ AUDIT_LOG : "audited"
    TENANT ||--o{ DOMAIN_EVENT : "outbox"

    TENANT {
        uuid id PK
        text slug UK "subdomain"
        text legal_name
        text gstin
        char state_code "supplier state"
        char base_currency "INR"
        text timezone "Asia/Kolkata"
        text deployment_mode "SAAS or ONPREM"
        jsonb settings
    }
    APP_USER {
        uuid id PK
        text kind "STANDARD or FLOOR_ONLY"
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
        text pin_hash "argon2id, enrolled devices only"
        int version
    }
    DEVICE {
        uuid id PK
        uuid tenant_id FK
        text name
        text kind "FLOOR_TABLET COUNTER_PC ..."
        bytea secret_hash UK
        text_arr allowed_roles
        timestamptz revoked_at
    }
    SESSION {
        uuid id PK
        bytea token_hash UK "sha-256 of cookie token"
        text actor_type "STAFF CUSTOMER PLATFORM"
        uuid user_id FK
        uuid customer_contact_id FK
        uuid tenant_id FK
        uuid device_id FK
        text auth_method
        timestamptz strong_auth_at "step-up"
        timestamptz idle_expires_at
        timestamptz absolute_expires_at
        timestamptz revoked_at
    }
    USER_CREDENTIAL {
        uuid user_id PK
        text password_hash "argon2id"
        int failed_attempts
        timestamptz locked_until
    }
    USER_MFA_TOTP {
        uuid user_id PK
        bytea secret_enc
        bigint last_used_step "replay guard"
    }
    USER_PASSKEY {
        uuid id PK
        uuid user_id FK
        bytea credential_id UK
        bytea public_key
        bigint sign_count
    }
    TENANT_INTEGRATION {
        uuid id PK
        uuid tenant_id FK
        text kind "PAYMENT MESSAGING STORAGE ACCOUNTING EINVOICE"
        text provider "UPI_DIRECT RAZORPAY STRIPE META_WHATSAPP ..."
        jsonb config "non-secret"
        bytea secret_enc "envelope encrypted"
        bool is_default
    }
    SUPPORT_ACCESS_GRANT {
        uuid id PK
        uuid tenant_id FK
        uuid platform_user_id FK
        uuid approved_by FK "tenant owner"
        text access_level
        timestamptz expires_at "max 72 h"
    }
    AUDIT_LOG {
        bigint id PK
        uuid tenant_id FK
        text actor_type
        text action
        text entity_type
        uuid entity_id
        jsonb before_data
        jsonb after_data
        bytea prev_hash
        bytea row_hash "hash chain"
    }
```

Two tables that support identity but are not drawn: `verification_code` (OTPs for portal login, pickup and step-up, with optional `tenant_id`) and `request_idempotency` (`(tenant_id, key)` cache of responses).

---

## 3. Masters

```mermaid
erDiagram
    TENANT ||--o{ CUSTOMER : "has"
    CUSTOMER ||--o{ CUSTOMER_ADDRESS : "billing and shipping"
    CUSTOMER ||--o{ CUSTOMER_CONTACT : "people"
    CUSTOMER_CONTACT }o..o{ CONTACT_CONSENT : "matched by phone or email"
    TAX_RATE ||--o{ PROCESS : "taxes"
    PROCESS ||--o{ PROCESS_PARAMETER : "default spec"
    PROCESS ||--o{ RATE_CARD : "priced by"
    CUSTOMER |o--o{ RATE_CARD : "customer price"
    MATERIAL_GRADE |o--o{ RATE_CARD : "grade price"
    TENANT ||--o{ FURNACE : "owns"
    TENANT ||--o{ PACKAGING_TYPE : "defines"
    TENANT ||--o{ NUMBER_SERIES : "numbers documents"

    CUSTOMER {
        uuid id PK
        text code UK "label code"
        text ledger_name "Tally ledger"
        text group_name "Sundry Debtors"
        text customer_type "ACCOUNT or WALK_IN"
        text gst_treatment
        text gstin
        char state_code
        bigint credit_limit_minor
        int credit_days
        text credit_control "NONE WARN BLOCK_DISPATCH"
        numeric default_weight_tolerance_kg
        bool certificate_required
        text notify_policy "ALL KEY_EVENTS DAILY_DIGEST NONE"
        int version
    }
    CUSTOMER_ADDRESS {
        uuid id PK
        uuid customer_id FK
        text kind "BILLING SHIPPING BOTH"
        char state_code
        text postal_code
        text gstin "branch"
        bool is_default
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
        text address UK "phone or email, with channel and purpose"
        text channel "WHATSAPP SMS EMAIL"
        text purpose
        text status "OPTED_IN or OPTED_OUT"
        text source
        timestamptz recorded_at
    }
    PROCESS {
        uuid id PK
        text code UK
        text name "Nitriding, Carburising ..."
        text category
        text sac_code
        uuid tax_rate_id FK
        text default_billing_basis
        bigint min_charge_minor
        int default_tat_hours
    }
    PROCESS_PARAMETER {
        uuid id PK
        uuid process_id FK
        text parameter "SURFACE_HARDNESS CASE_DEPTH ..."
        text unit "HV HRC MM UM ..."
        numeric default_min
        numeric default_max
        int readings_required
    }
    TAX_RATE {
        uuid id PK
        text name
        text tax_system "IN_GST VAT ..."
        int rate_bp "1800 = 18 pct"
        date valid_from
        date valid_to
    }
    RATE_CARD {
        uuid id PK
        uuid customer_id FK "null = standard"
        uuid process_id FK
        uuid material_grade_id FK
        text channel "null, PRIMARY or SECONDARY"
        text billing_basis "PER_KG PER_PIECE PER_LOT"
        bigint rate_minor
        bigint min_charge_minor
        date valid_from
        date valid_to
    }
    MATERIAL_GRADE {
        uuid id PK
        text code UK "EN8, 20MnCr5, D2 ..."
        text standard
    }
    FURNACE {
        uuid id PK
        text code UK
        text type "SEALED_QUENCH PIT VACUUM ..."
        numeric capacity_kg
    }
    PACKAGING_TYPE {
        uuid id PK
        text name UK "Tray Box Gunny Bag Pallet Bin ..."
    }
    NUMBER_SERIES {
        uuid id PK
        text doc_type UK "with fy_label"
        text fy_label "2026-27"
        text prefix "P/26-27/"
        bigint next_value "gapless"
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
    DEVICE |o--o{ INWARD : "captured on"
    INWARD ||--|{ JOB : "contains"
    PROCESS ||--o{ JOB : "specifies"
    MATERIAL_GRADE |o--o{ JOB : "material"
    RATE_CARD |o--o{ JOB : "price snapshot from"
    JOB ||--|{ JOB_COMPONENT : "components"
    MATERIAL_GRADE |o--o{ JOB_COMPONENT : "material"
    JOB ||--|{ JOB_PACKAGE : "containers"
    PACKAGING_TYPE ||--o{ JOB_PACKAGE : "type"
    JOB ||--o{ JOB_SPEC : "acceptance limits"
    JOB ||--|{ JOB_EVENT : "timeline"
    JOB ||..o{ FILE_OBJECT : "photos, polymorphic"
    INWARD ||..o{ FILE_OBJECT : "DC scan, polymorphic"

    INWARD_QR {
        uuid id PK
        text kind "GATE or CUSTOMER"
        uuid customer_id FK
        bytea token_hash UK
        bool active
    }
    PRE_INWARD {
        uuid id PK
        text pre_inward_no UK
        uuid inward_qr_id FK
        uuid customer_id FK
        text short_code "6 chars, unique while open"
        text submitter_phone
        text dc_number
        date dc_date
        jsonb lines "untrusted draft"
        bool whatsapp_opt_in
        text status "SUBMITTED CONVERTED REJECTED EXPIRED"
    }
    INWARD {
        uuid id PK
        text inward_no UK
        text channel "PRIMARY or SECONDARY"
        uuid customer_id FK
        uuid pre_inward_id FK
        text dc_number "unique per customer and date"
        date dc_date
        text po_number
        numeric challan_total_weight_kg
        timestamptz received_at
        uuid received_by FK
        text status "OPEN ACCEPTED CANCELLED"
    }
    JOB {
        uuid id PK
        text job_no UK "P/26-27/00001 or S/26-27/00001"
        uuid inward_id FK "with channel and customer"
        text channel
        uuid customer_id FK
        text public_code UK "QR tag and tracking"
        uuid process_id FK
        text priority "NORMAL URGENT EXPRESS"
        timestamptz promised_at
        numeric challan_weight_kg "group, per DC"
        numeric net_weight_kg "group, measured once"
        numeric weight_tolerance_kg "permitted variance"
        text billing_basis
        bigint rate_minor "snapshot"
        text status "RECEIVED ... DISPATCHED"
        text qc_status "PENDING PASSED FAILED"
        text billing_status "UNBILLED BILLED NO_CHARGE"
        int version
    }
    JOB_COMPONENT {
        uuid id PK
        uuid job_id FK
        int line_no
        text description "name with size or drawing"
        text part_number
        text drawing_number
        text material_condition
        int challan_qty
        int received_qty "counted"
    }
    JOB_PACKAGE {
        uuid id PK
        uuid job_id FK
        uuid packaging_type_id FK
        int container_count "separate from piece count"
    }
    JOB_SPEC {
        uuid id PK
        uuid job_id FK
        text parameter UK "one per job"
        text unit
        numeric min_value
        numeric max_value
        int readings_required
        text source "PROCESS_DEFAULT CUSTOMER_DRAWING MANUAL"
    }
    JOB_EVENT {
        bigint id PK
        uuid job_id FK
        text event_type
        text from_status
        text to_status
        text actor_type
        timestamptz occurred_at
        jsonb data
        bool customer_visible
    }
    FILE_OBJECT {
        uuid id PK
        text storage_key UK "never a user filename"
        text content_type
        bigint byte_size
        bytea sha256
        text entity_type
        uuid entity_id "owner checked by files service"
        text purpose
    }
```

> [!IMPORTANT]
> `JOB_COMPONENT` deliberately has **no weight column**. The only measured weights are the group's `net_weight_kg` (at inward), `dispatch_job.dispatch_weight_kg` (at dispatch) and, optionally, a weighed portion of a split furnace load. Nothing is ever allocated or inferred per part.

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
    INSPECTION ||--o{ NCR : "raises"
    JOB ||--o{ NCR : "non-conformance"
    INSPECTION ||--o{ TEST_CERTIFICATE : "final PASS basis"
    JOB ||--o{ TEST_CERTIFICATE : "one live at a time"
    TEST_CERTIFICATE ||--|{ CERTIFICATE_COMPONENT : "lists"
    JOB_COMPONENT ||--o{ CERTIFICATE_COMPONENT : "covered by"

    FURNACE_BATCH {
        uuid id PK
        text batch_no UK
        uuid furnace_id FK "one RUNNING per furnace"
        uuid process_id FK
        text cycle_code
        text status "PLANNED LOADING RUNNING COMPLETED ABORTED"
        timestamptz started_at
        timestamptz ended_at
        jsonb set_params
        jsonb actual_params
        numeric load_weight_kg "only if weighed"
    }
    BATCH_ALLOCATION {
        uuid id PK
        uuid batch_id FK
        uuid job_id FK
        text purpose "PROCESS or REWORK"
        int pieces_loaded "counted, null = whole group"
        numeric measured_weight_kg "only if weighed"
        text position
        timestamptz loaded_at
        timestamptz unloaded_at
    }
    INSPECTION {
        uuid id PK
        uuid job_id FK
        uuid batch_id FK
        text stage "INCOMING or FINAL"
        text result "PASS FAIL HOLD, server computed"
        uuid inspector_id FK
        uuid supersedes_inspection_id FK
        text instrument
    }
    INSPECTION_READING {
        uuid id PK
        uuid inspection_id FK
        text parameter
        text unit
        int sample_no
        numeric value_numeric
        bool within_spec "server computed"
    }
    NCR {
        uuid id PK
        text ncr_no UK
        uuid job_id FK
        uuid inspection_id FK
        text defect
        text disposition "PENDING REWORK RETURN_NONCONFORMING"
        timestamptz customer_ack_at
        uuid approved_by FK
        text status
    }
    TEST_CERTIFICATE {
        uuid id PK
        text certificate_no UK
        uuid job_id FK
        uuid inspection_id FK "same job"
        text public_code UK "verification QR"
        text status "ISSUED or REVOKED"
        uuid issued_by FK
    }
    CERTIFICATE_COMPONENT {
        uuid certificate_id PK, FK
        uuid job_component_id PK, FK "same job"
        int qty
    }
```

---

## 6. Dispatch and billing

```mermaid
erDiagram
    CUSTOMER ||--o{ DISPATCH : "receives"
    DISPATCH ||--|{ DISPATCH_JOB : "carries"
    JOB ||--o{ DISPATCH_JOB : "one active row"
    NCR |o--o{ DISPATCH_JOB : "authorises NC return"
    DISPATCH_JOB ||--|{ DISPATCH_COMPONENT : "returns"
    JOB_COMPONENT ||--o{ DISPATCH_COMPONENT : "returned as"
    CUSTOMER ||--o{ INVOICE : "billed"
    INVOICE ||--|{ INVOICE_LINE : "lines"
    JOB |o--o{ INVOICE_LINE : "process charge once"
    INVOICE |o--o{ INVOICE : "credit or debit note of"

    DISPATCH {
        uuid id PK
        text dispatch_no UK "outward DC"
        uuid customer_id FK
        text channel
        text kind "CONFORMING or RETURN_NONCONFORMING"
        text mode "CUSTOMER_PICKUP OWN_VEHICLE TRANSPORTER COURIER"
        text vehicle_no
        text eway_bill_no
        text pickup_verification "OTP TOKEN_SCAN ID_CHECKED NONE"
        text status "DRAFT DISPATCHED CANCELLED"
        timestamptz dispatched_at
    }
    DISPATCH_JOB {
        uuid id PK
        uuid dispatch_id FK "with customer and kind"
        uuid job_id FK "with customer"
        uuid ncr_id FK "required for NC return"
        numeric dispatch_weight_kg "whole group"
        numeric received_weight_kg "snapshot"
        numeric tolerance_kg "snapshot"
        numeric variance_kg "generated"
        bool active "unique per job while true"
    }
    DISPATCH_COMPONENT {
        uuid dispatch_job_id PK, FK
        uuid job_component_id PK, FK "same job"
        int qty "equals received_qty in v1"
    }
    INVOICE {
        uuid id PK
        text invoice_no UK "per FY, max 16 chars, set on issue"
        text doc_type "TAX_INVOICE BILL_OF_SUPPLY CREDIT_NOTE DEBIT_NOTE"
        text channel
        uuid customer_id FK
        date invoice_date
        text fy_label
        text customer_gstin "snapshot"
        char place_of_supply
        bigint taxable_minor
        bigint cgst_minor
        bigint sgst_minor
        bigint igst_minor
        bigint total_minor
        text status "DRAFT ISSUED CANCELLED"
        text einvoice_irn
        uuid original_invoice_id FK
    }
    INVOICE_LINE {
        uuid id PK
        uuid invoice_id FK "with customer"
        uuid job_id FK "with customer"
        text charge_type "PROCESS or EXTRA"
        text sac_code
        text billing_basis
        numeric quantity "kg uses group weight"
        bigint rate_minor
        bigint taxable_minor
        int tax_rate_bp
        bool active
    }
```

---

## 7. Payments and cash control

```mermaid
erDiagram
    TENANT_INTEGRATION ||--o{ PAYMENT_INTENT : "provider for"
    CUSTOMER ||--o{ PAYMENT_INTENT : "asked to pay"
    JOB |o--o{ PAYMENT_INTENT : "advance or settlement"
    INVOICE |o--o{ PAYMENT_INTENT : "invoice payment"
    PAYMENT_INTENT |o--o| PAYMENT : "settled by"
    CUSTOMER ||--o{ PAYMENT : "pays"
    TENANT_INTEGRATION |o--o{ PAYMENT : "received via"
    PAYMENT ||--o{ PAYMENT_ALLOCATION : "allocated"
    INVOICE |o--o{ PAYMENT_ALLOCATION : "settled by"
    JOB |o--o{ PAYMENT_ALLOCATION : "advance against"
    PAYMENT ||--o{ REFUND : "refunded by"
    DEVICE ||--o{ CASH_SESSION : "drawer on"
    CASH_SESSION |o--o{ PAYMENT : "cash in"
    CASH_SESSION |o--o{ REFUND : "cash out"
    TENANT_INTEGRATION ||--o{ PAYMENT_WEBHOOK_EVENT : "receives"

    PAYMENT_INTENT {
        uuid id PK
        uuid integration_id FK
        text provider
        text purpose "JOB_ADVANCE JOB_SETTLEMENT INVOICE ON_ACCOUNT"
        uuid customer_id FK
        uuid job_id FK
        uuid invoice_id FK
        bigint amount_minor "server computed"
        char currency
        text status "CREATED PENDING SUCCEEDED FAILED EXPIRED CANCELLED"
        text provider_ref UK "per integration"
        text upi_uri
        text public_code UK "pay page"
        text idempotency_key UK
        timestamptz expires_at
    }
    PAYMENT {
        uuid id PK
        text receipt_no UK
        uuid customer_id FK
        text method "UPI CASH CARD BANK_TRANSFER CHEQUE ..."
        uuid intent_id FK "one payment per intent"
        bigint amount_minor
        char currency
        text reference UK "UTR used once"
        text provider_txn_id UK
        text status "PENDING_VERIFICATION CLEARED BOUNCED REVERSED"
        uuid cash_session_id FK "required for cash"
        uuid verified_by FK "maker-checker"
    }
    PAYMENT_ALLOCATION {
        uuid id PK
        uuid payment_id FK "with customer"
        uuid invoice_id FK "with customer"
        uuid job_id FK "with customer"
        bigint amount_minor
    }
    REFUND {
        uuid id PK
        uuid payment_id FK
        bigint amount_minor
        text method "ORIGINAL CASH BANK_TRANSFER"
        uuid cash_session_id FK
        text status
        uuid requested_by FK
        uuid approved_by FK
    }
    CASH_SESSION {
        uuid id PK
        uuid device_id FK "one OPEN per device"
        uuid opened_by FK
        bigint opening_float_minor
        bigint counted_cash_minor
        bigint expected_cash_minor
        bigint variance_minor "generated"
        uuid variance_approved_by FK
        text status "OPEN or CLOSED"
    }
    PAYMENT_WEBHOOK_EVENT {
        uuid id PK
        uuid integration_id FK
        text provider_event_id UK "per integration"
        bool signature_valid
        jsonb payload
        timestamptz processed_at
    }
```

---

## 8. Notifications (WhatsApp, SMS, email)

```mermaid
erDiagram
    TENANT |o--o{ NOTIFICATION_TEMPLATE : "custom or product default"
    NOTIFICATION_TEMPLATE |o--o{ MESSAGE_OUTBOX : "rendered from"
    TENANT_INTEGRATION |o--o{ MESSAGE_OUTBOX : "sent via"
    CUSTOMER_CONTACT |o--o{ MESSAGE_OUTBOX : "addressed to"
    CONTACT_CONSENT }o..o{ MESSAGE_OUTBOX : "gates by address"
    MESSAGE_OUTBOX ||--o{ MESSAGE_STATUS_EVENT : "delivery receipts"
    JOB |o--o{ INBOUND_MESSAGE : "status query about"

    NOTIFICATION_TEMPLATE {
        uuid id PK
        uuid tenant_id FK "null = product default"
        text event_type "JOB_RECEIVED JOB_READY ..."
        text channel "WHATSAPP SMS EMAIL"
        text language "en hi ta mr ..."
        text provider_template_name "Meta approved name"
        text category "UTILITY AUTHENTICATION MARKETING"
        text approval_status
    }
    MESSAGE_OUTBOX {
        uuid id PK
        text channel
        uuid template_id FK
        uuid contact_id FK
        text to_address
        text event_type
        text related_type "JOB INVOICE PAYMENT"
        uuid related_id
        jsonb params
        text dedupe_key UK "event, entity and contact"
        text status "PENDING SENDING SENT DELIVERED READ RETRY FAILED SKIPPED"
        text skip_reason "NO_CONSENT PREFERENCE DIGESTED ..."
        int attempts
        timestamptz next_attempt_at "quiet hours aware"
        text provider_message_id
    }
    MESSAGE_STATUS_EVENT {
        bigint id PK
        uuid outbox_id FK
        text provider_message_id
        text status
        timestamptz occurred_at
    }
    INBOUND_MESSAGE {
        uuid id PK
        text from_address "E.164"
        text provider_message_id UK
        text body
        text handled_as "STATUS_QUERY OPT_OUT OPT_IN ..."
        uuid linked_job_id FK
    }
```

---

## 9. Key cardinalities and the rules behind them

| Relationship | Cardinality | Business rule | Enforced by |
|---|---|---|---|
| Inward → Job | 1 : 1..n | One challan can carry several groups, each with its own process | FK `job → inward` (with `channel` and `customer_id`) |
| Job → Job component | 1 : 1..n | Component identities and piece counts are preserved | Composite FK. No weight column |
| Job → Job package | 1 : 1..n | Containers are counted separately from pieces | Separate table |
| Furnace batch ↔ Job | n : m via `batch_allocation` | A load may mix customers. A group may be split or reworked | `UNIQUE (batch, job, purpose)` |
| Job → Inspection | 1 : 0..n | Re-inspection after rework supersedes the earlier one | Self-referencing FK within the same job |
| Job → Test certificate | 1 : 0..1 live | One live certificate, based on this job's FINAL PASS inspection | Partial unique index + composite FK |
| Certificate → Component | 1 : 1..n | Every component of the group is listed | `certificate_component` + service completeness check |
| Job → Dispatch job | 1 : 0..1 active | Full-group dispatch, never twice | Partial unique index `WHERE active` |
| Dispatch job → Component | 1 : 1..n | Returned qty = received qty (v1) | Composite FK + service check |
| Job → Invoice line (process) | 1 : 0..1 active | A job's process charge is billed once | Partial unique index |
| Payment ↔ Invoice / Job | n : m via `payment_allocation` | Part payments, advances, one receipt for many invoices | Allocation sums checked under row locks |
| Payment intent → Payment | 1 : 0..1 | One confirmed payment per request | Unique `payment(intent_id)` |
| Device → Cash session | 1 : 0..1 open | One open drawer per counter device | Partial unique index |
| Tenant → everything | 1 : n | Data never crosses companies | RLS + composite `(tenant_id, …)` FKs |

---

## 10. Physical tables vs logical JSON records

**Physical tables** are every entity drawn above, plus `verification_code`, `request_idempotency`, `domain_event` and the pg-boss schema.

**Logical records stored as JSON** inside a physical row. None of them hold relationships:

| JSON column | Logical record |
|---|---|
| `tenant.settings` | Tenant policies (MFA, prepay, thresholds, quiet hours, retention, default integrations) |
| `pre_inward.lines` | Untrusted submitted lines. They become `job` + `job_component` rows only when staff accept them |
| `furnace_batch.set_params` / `actual_params` | Cycle parameters (temperature, soak, atmosphere, carbon potential, quench) |
| `invoice.billing_address`, `tenant.address` | Address snapshots |
| `invoice.tax_breakdown` | Non-GST tax lines for international tenants |
| `tenant_integration.config` | Non-secret provider settings |
| `job_event.data`, `audit_log.before_data` / `after_data`, `domain_event.payload` | Event details |
| `payment_webhook_event.payload`, `message_status_event.raw` | Raw provider payloads (evidence) |
| `message_outbox.params` | WhatsApp template variables |

**Bytes outside the database:** photos, DC scans and generated PDFs live in the filesystem (on-prem) or S3-compatible storage (SaaS) under `file_object.storage_key`. They are served only after the files service checks tenant and entity permissions.

---

## 11. Prototype → v2 mapping

| Prototype (`ER-Diagram.md`) | Aster v2 |
|---|---|
| `WORKSPACE` row per user with a JSON `data` blob and `version` | `TENANT` + normalized tables. `version` per aggregate row |
| `WORKSPACE.owner` (per-user demo isolation) | `TENANT` + `MEMBERSHIP` (roles) + RLS |
| `SECONDARY_ACCESS` | `COUNTER_CASHIER` role on `MEMBERSHIP` |
| `SECONDARY_INWARD` | `INWARD.channel = 'SECONDARY'` (+ `JOB.channel`) |
| `PROCESS_MASTER` (name only) | `PROCESS` + `PROCESS_PARAMETER` + `TAX_RATE` + `RATE_CARD` |
| `CUSTOMER` (Tally-style fields in JSON) | `CUSTOMER` + `CUSTOMER_ADDRESS` + `CUSTOMER_CONTACT` + `CONTACT_CONSENT` |
| `JOB` (inward entry = group) | `INWARD` (arrival / challan) + `JOB` (group) |
| `COMPONENT` | `JOB_COMPONENT` (still no weight) |
| `PACKAGE` | `JOB_PACKAGE` + `PACKAGING_TYPE` |
| `HARDNESS_READING` + depth fields on job | `JOB_SPEC` + `INSPECTION` + `INSPECTION_READING` |
| `BATCH` with `job_ids` array | `FURNACE_BATCH` + `BATCH_ALLOCATION` + `FURNACE` |
| `ACTIVITY` | `JOB_EVENT` (business timeline) + `AUDIT_LOG` (security) |
| `PAYMENT` embedded on job (Cash/UPI, drop-off/pickup) | `PAYMENT_INTENT` + `PAYMENT` + `PAYMENT_ALLOCATION` + `CASH_SESSION` + `REFUND` |
| `JOB_TRACKING` token | `JOB.public_code` + `JOB_EVENT` |
| `message_outbox`, `job_contact` | `MESSAGE_OUTBOX` + `NOTIFICATION_TEMPLATE` + `CONTACT_CONSENT` + `MESSAGE_STATUS_EVENT` + `INBOUND_MESSAGE` |
| `PHOTO` (D1 metadata + R2 bytes) | `FILE_OBJECT` + storage adapter (filesystem or S3) |
| Dispatch fields on job | `DISPATCH` + `DISPATCH_JOB` + `DISPATCH_COMPONENT` |
| Certificate / invoice previews | Issued `TEST_CERTIFICATE` (+ components) and `INVOICE` (+ lines), numbered per FY |
