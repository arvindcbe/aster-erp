CREATE TABLE secondary_access(owner TEXT PRIMARY KEY);
--> statement-breakpoint
CREATE TABLE secondary_inward(job_id TEXT PRIMARY KEY, owner TEXT NOT NULL, received_by TEXT NOT NULL, received_at TEXT NOT NULL);
--> statement-breakpoint
CREATE TABLE process_master(name TEXT PRIMARY KEY);
--> statement-breakpoint
CREATE TABLE message_outbox(id TEXT PRIMARY KEY, owner TEXT NOT NULL, job_id TEXT NOT NULL, phone TEXT NOT NULL, event TEXT NOT NULL, provider_id TEXT, state TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0, available INTEGER NOT NULL DEFAULT 0);
--> statement-breakpoint
CREATE INDEX message_due ON message_outbox(state,available);
--> statement-breakpoint
CREATE TABLE job_contact(owner TEXT NOT NULL,job_id TEXT NOT NULL,phone TEXT NOT NULL,status TEXT NOT NULL,consent INTEGER NOT NULL,PRIMARY KEY(owner,job_id));
--> statement-breakpoint
CREATE INDEX contact_mobile ON job_contact(phone,consent);
