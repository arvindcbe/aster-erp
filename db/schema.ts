import { sqliteTable, text, integer } from 'drizzle-orm/sqlite-core';
export const workspace = sqliteTable('workspace', {
  owner: text('owner').primaryKey(),
  version: integer('version').notNull().default(0),
  data: text('data').notNull(),
});
export const photos = sqliteTable('photos', {
  id: text('id').primaryKey(),
  owner: text('owner').notNull(),
  jobId: text('job_id').notNull(),
  contentType: text('content_type').notNull(),
});
