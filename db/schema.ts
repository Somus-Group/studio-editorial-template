import { sqliteTable, text, integer } from 'drizzle-orm/sqlite-core';
export const integrationSecrets = sqliteTable('integration_secrets', {
  id: text('id').primaryKey(), encrypted: text('encrypted').notNull(),
  updatedAt: text('updated_at').notNull(),
});
export const records = sqliteTable('records', {
  id: text('id').primaryKey(), kind: text('kind').notNull(), data: text('data').notNull(),
  version: integer('version').notNull().default(1), updatedAt: text('updated_at').notNull(),
});
export const events = sqliteTable('events', {
  id: text('id').primaryKey(), entityId: text('entity_id').notNull(), action: text('action').notNull(),
  actor: text('actor').notNull(), details: text('details').notNull(), createdAt: text('created_at').notNull(),
});
