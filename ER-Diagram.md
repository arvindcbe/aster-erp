# Aster ERP prototype data structure

This diagram describes the current prototype. An inward entry is called a **job** in the code and represents one group of customer-owned components.

```mermaid
%%{init: {"theme":"base","themeVariables":{"background":"#ffffff","primaryColor":"#e8f1fc","primaryTextColor":"#10243a","primaryBorderColor":"#25496e","secondaryColor":"#f5f8fc","tertiaryColor":"#e8f1fc","lineColor":"#25496e","textColor":"#10243a","mainBkg":"#e8f1fc","nodeBorder":"#25496e","edgeLabelBackground":"#ffffff","entityBkg":"#e8f1fc","entityBorder":"#25496e","attributeBackgroundColorOdd":"#ffffff","attributeBackgroundColorEven":"#eef4fb"}}}%%
erDiagram
    WORKSPACE ||--o{ CUSTOMER : contains
    WORKSPACE ||--o| SECONDARY_ACCESS : permits
    JOB ||--o| SECONDARY_INWARD : registers
    PROCESS_MASTER ||--o{ JOB : specifies
    JOB ||--o{ PAYMENT : records
    JOB ||--o| JOB_TRACKING : tracks
    JOB ||--o| JOB_CONTACT : registers
    JOB_CONTACT ||--o{ MESSAGE_OUTBOX : queues
    WORKSPACE ||--o{ JOB : contains
    WORKSPACE ||--o{ BATCH : contains
    WORKSPACE ||--o{ ACTIVITY : contains
    CUSTOMER ||--o{ JOB : sends
    JOB ||--|{ COMPONENT : contains
    JOB ||--|{ PACKAGE : arrives_in
    JOB ||--o{ HARDNESS_READING : records
    BATCH o|--o{ JOB : processes
    JOB ||--o{ PHOTO : has

    WORKSPACE {
        text owner PK
        integer version
        text data "JSON containing customers, jobs, batches and activity"
    }
    CUSTOMER {
        string id
        string ledger_name
        string short_name
        string group_name
        string contact_person
        string mobile_phone_email
        string address_place_pincode
        string rep_name_area_name
        string tin_cst_ecc
        string commercial_and_bank_details
    }
    JOB {
        string id
        string customerId "Customer link"
        string customer "Name snapshot"
        string reference
        string dcDate
        string poNumber
        number receivedWeight "Challan group kg"
        number whiteLayerMax "Micrometres"
        number coreHardness "HV specification"
        string received_due_priority
        number weight "Actual combined net kg"
        number tolerance "Approved weight variance kg"
        string process_status_batch
        number hardnessMin_hardnessMax
        number depthMin_depthMax_depth
        number rate_dispatchedWeight
        string notes
    }
    COMPONENT {
        string name "Includes drawing or dimensions"
        string material
        string partNumber
        string drawingNumber
        string materialCondition
        integer receivedQty "Challan quantity"
        integer qty "Actual quantity"
    }
    PACKAGE {
        string type
        integer count "Number of containers"
    }
    HARDNESS_READING {
        number value "HV"
    }
    BATCH {
        string id
        string furnace
        string process
        string status
        string job_ids "Array of job IDs"
    }
    ACTIVITY {
        string text
        string time
    }
    PHOTO {
        text id PK
        text owner
        text job_id
        text content_type
    }
```

The diagram uses grouped attribute names to make it easier to read. Actual field names and types are defined in `lib/model.ts` and `lib/customers.ts`. Customer details include cheque print name, opening balance and debit or credit, maintain type, due days, credit limit, bank name, account number, IFSC, branch, remarks, website and alter name.

## How data is stored

### What Workspace means

**Workspace is a technical entity and a physical database table.** The prototype keeps one row per signed-in user. The row's `owner` is the account ID, `data` holds that user's demo records, and `version` lets the app detect when another tab or device has saved a newer copy.

The table gives each user a private place to save their ERP data across sessions. A **Customer** is a business entity inside that workspace. For example, your workspace can contain customer records for several companies, along with their inward jobs. Each signed-in account has its own workspace in the current prototype. A shared company workspace would require a company membership model.

- D1 stores workspace data, photos, secondary access grants, secondary inward registrations, process master entries, messaging contacts and the asynchronous message outbox. Pickup and drop-off payments are embedded on each job. Inbound status requests can also enter the outbox before a job has been identified. Customers, jobs, components, packaging, readings, batches and activity are nested in the `workspace.data` JSON. They are shown separately above to explain their logical relationships.
- Older jobs receive a customer link when the workspace is read, based on their customer name.
- A job stores the actual combined weight and can also store the weight stated on the challan. Neither weight is allocated across component lines. Packaging counts describe containers and are separate from component quantities.
- A batch stores job IDs and each assigned job stores its batch ID. A batch can contain jobs from different customers. A job can be unassigned or assigned to one batch in the current workflow.
- Photo metadata is in D1. Image bytes are stored separately in R2 under the photo ID. The application checks the workspace owner and job when handling photos.
- Inspection results and dispatch details currently live on the job. Delivery challan, invoice and certificate previews are generated from job data. They are not separate stored entities.

For example, one job may contain four component lines, each with quantity 1, and a combined weight of 13.2 kg. A test certificate preview for that job covers those four lines.
