# Aster ERP

Heat treatment ERP prototype for customer-owned metal components.

## Features

- Inward receiving with component groups, piece counts and combined net weight
- Packaging selection including trays, boxes, gunny bags, pallets and bins
- Group barcodes and private inventory photo uploads
- Shared furnace loads with customer group allocations
- Quality inspection with hardness and case-depth acceptance limits
- Full-group dispatch with weight reconciliation
- Delivery Challan, Invoice and Test Certificate previews
- Responsive desktop and mobile workspaces

The four-component sample shares one 13.2 kg measurement and one certificate.

## Technology

React and TypeScript on Vinext, deployed as a Cloudflare Worker through Sites.
Cloudflare D1 stores per-user demo workspace records. R2 stores photos.
Hosted authentication is supplied by Sites.

## Local development

Use Node.js 22.13 or newer and pnpm. The lockfile records dependencies.

1. Run the Sites plugin dependency installer, or pnpm install.
2. Run node node_modules/typescript/bin/tsc --noEmit.
3. Run node scripts/run-framework.mjs build.
4. Apply the initial local migration with the command below.
5. Run node scripts/run-framework.mjs dev.

Local database initialization after the first build:

    node --import ./scripts/sites-env.mjs ./node_modules/wrangler/bin/wrangler.js d1 execute DB --local --config dist/server/wrangler.json --persist-to .wrangler/state --file drizzle/0000_flowery_groot.sql

Use the preview URL printed by the dev server. Local development sign-in is available at /signin-with-chatgpt?return_to=/.

For the workflow regression checks, run a local built Worker on port 8787, then run:

    node scripts/check-workflow.mjs

The check creates isolated local test records and covers receiving, mixed-customer batches,
quality release, dispatch rules, concurrency, persistence and photo access isolation.

## Publication

The .openai/hosting.json manifest identifies the existing private Site.
Use the Codex Sites skill to build, synchronize source, package and publish.
This GitHub repository stores source. A push here alone does not deploy the Site.

## Prototype scope

The current implementation uses full-group dispatch, HV hardness, case-depth checks,
per-kg billing, illustrative taxes and printable preview documents.
Each signed-in account has an independent demo workspace.
Company-wide roles, partial dispatch, individual part serialization, formally issued
certificates and production accounting require further implementation.
Keyboard barcode scanners can enter a group ID. Camera barcode scanning is not implemented.

Use fictional data for demonstrations. Keep credentials, runtime files and customer
reference documents out of source control.

See AGENTS.md for maintainer rules and validation expectations.
