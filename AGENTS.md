# ForgeFlow maintainer instructions

## Product rules
- Customer-owned inventory is grouped. Store the combined group weight once.
- Preserve component identities and piece counts through processing and return.
- Packaging type and container count are separate from component quantity.
- A furnace load may contain multiple customers. Preserve every group allocation.
- Quality must pass before dispatch. Enforce permitted weight variance on the server.
- A certificate covers every component explicitly listed in its group.
- Never infer individual part weights from a combined measurement.

## Architecture
This prototype uses Vinext/React, Cloudflare D1 and R2 on Sites.
Each authenticated user has a private demo workspace.
The workspace JSON uses an optimistic version check to prevent lost updates.
For a production pilot, migrate to normalized relational records and company membership authorization.
Keep all mutations and access checks in server routes.
Files must be checked against their owner before they are served.
Keep secrets and customer reference documents out of source control.

## Change workflow
Whenever a change affects the data model, update [ER-Diagram.md](ER-Diagram.md) in the same change. Keep its entities, fields, relationships, cardinalities, and storage notes aligned with the code. Distinguish physical tables from logical records stored in JSON.

1. Read the requested change and relevant implementation.
2. State acceptance criteria and identify impacted workflows.
3. Make a bounded change in an isolated branch.
4. Run TypeScript checks, build and regression checks for affected business rules.
5. Inspect desktop and phone layouts for UI changes.
6. Present the diff, validation and remaining limits.
7. Publish through the Sites skill within the user's authorization and preserve the audience.

## Checks
- node node_modules/typescript/bin/tsc --noEmit
- node scripts/run-framework.mjs build
- Test receiving, shared batches, failed inspection, successful release, invalid dispatch weight, duplicate dispatch and concurrent update handling.
- Verify unauthenticated requests and another user's photo requests fail.

## Current prototype limits
Full-group dispatch, HV hardness and case-depth checks, per-kg billing, illustrative taxes,
preview documents and per-user demo isolation. Barcode input supports keyboard scanners.
Do not describe these as partial dispatch, camera barcode scanning, signed certificates,
multi-tenant production authorization or full accounting.
