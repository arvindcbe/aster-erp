# WhatsApp messaging

## Architecture decision for the India rollout

Aster ERP will use a separately deployed Cloudflare Worker with the ERP’s shared D1 database and a direct connection to Meta’s WhatsApp Cloud API.

The ERP saves the receipt and queues consented notifications in D1 in the same batch. A one-minute cron trigger runs the Worker to send queued notifications and replies. Meta sends incoming `STATUS` messages and delivery receipts to the Worker’s HTTPS webhook.

## Deployment

Apply drizzle/0001_receiving.sql and drizzle/0002_tracking.sql to the same D1 database as the ERP before deploying either service. Existing jobs default to DC. Grant secondary access by inserting the authenticated user's exact workspace owner ID into secondary_access. Workspace data remains scoped per login.

Deploy worker.mjs as a separate Cloudflare Worker with a DB binding to that D1 database and a cron trigger every minute. Configure PHONE_NUMBER_ID, GRAPH_VERSION, TEMPLATE_NAME and TEMPLATE_LANGUAGE. Store WHATSAPP_TOKEN, APP_SECRET and VERIFY_TOKEN as Worker secrets. Configure the Worker HTTPS endpoint as the WhatsApp webhook for messages. The approved template needs two body variables in order, receipt reference and milestone. Configure the approved utility template with a dynamic HTTPS URL button named View job status. Its base URL must point to the public messaging Worker's /track/ route and its single suffix variable is the opaque tracking token. Subscribe the Meta app to the WABA and the messages webhook field. Use /webhook for verification and signed receipts. Inbound STATUS is a Day 2 feature gated by ENABLE_STATUS_REPLIES=true. Leave it unset for Day 1.

The ERP enqueues consented milestone messages atomically with its versioned save. Signed webhook requests enqueue inbound STATUS commands. Delivery happens on cron with bounded retries. A sent state means the provider accepted submission. The staff Site also serves a signed-in preview of the same read-only timeline. Only the public messaging Worker can serve customers without staff sign-in. Inspect message_outbox for failed rows. After correcting a provider issue an administrator may set a failed row to retry with attempts=0 and available=0. In a crash after provider acceptance but before acknowledgement, a retry can deliver a duplicate.

See public/receiving-help.txt for operator instructions.
