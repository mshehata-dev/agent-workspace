import type {
  HarnessId,
  MessageRole,
  PendingAgentQuestion,
  SandboxStatus,
  TurnStatus,
  TurnUsage,
} from '@agent-workspace/shared';
import { sql } from 'drizzle-orm';
import {
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

export const chats = pgTable(
  'chats',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    title: text('title').notNull().default('New chat'),
    defaultHarness: text('default_harness')
      .$type<HarnessId>()
      .notNull()
      .default('claude-code'),
    defaultModel: text('default_model').notNull().default('claude-sonnet-5-5'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('chats_updated_at_idx').on(table.updatedAt)],
);

export const sandboxes = pgTable('sandboxes', {
  id: uuid('id').defaultRandom().primaryKey(),
  chatId: uuid('chat_id')
    .notNull()
    .unique()
    .references(() => chats.id, { onDelete: 'cascade' }),
  containerId: text('container_id'),
  status: text('status').$type<SandboxStatus>().notNull().default('creating'),
  errorMessage: text('error_message'),
  agentSessionId: text('agent_session_id'),
  harnessResumeState: jsonb('harness_resume_state').$type<Record<string, unknown> | null>(),
  previewPort: integer('preview_port'),
  lastActiveAt: timestamp('last_active_at', { withTimezone: true }).defaultNow().notNull(),
  snapshotKey: text('snapshot_key'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const turns = pgTable(
  'turns',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    chatId: uuid('chat_id')
      .notNull()
      .references(() => chats.id, { onDelete: 'cascade' }),
    harness: text('harness').$type<HarnessId>().notNull(),
    model: text('model').notNull(),
    status: text('status').$type<TurnStatus>().notNull(),
    activeStreamId: text('active_stream_id'),
    pendingQuestionJson: jsonb('pending_question_json').$type<PendingAgentQuestion | null>(),
    errorMessage: text('error_message'),
    startedAt: timestamp('started_at', { withTimezone: true }).defaultNow().notNull(),
    pausedAt: timestamp('paused_at', { withTimezone: true }),
    endedAt: timestamp('ended_at', { withTimezone: true }),
    pausedDurationMs: integer('paused_duration_ms').notNull().default(0),
    usageJson: jsonb('usage_json').$type<TurnUsage | null>(),
  },
  (table) => [
    index('turns_chat_id_started_at_idx').on(table.chatId, table.startedAt),
    uniqueIndex('turns_one_active_per_chat_idx')
      .on(table.chatId)
      .where(sql`status IN ('STARTING_SANDBOX', 'RUNNING', 'WAITING_FOR_USER')`),
  ],
);

export const messages = pgTable(
  'messages',
  {
    id: text('id').primaryKey(),
    chatId: uuid('chat_id')
      .notNull()
      .references(() => chats.id, { onDelete: 'cascade' }),
    turnId: uuid('turn_id').references(() => turns.id, { onDelete: 'set null' }),
    role: text('role').$type<MessageRole>().notNull(),
    partsJson: jsonb('parts_json').$type<unknown[]>().notNull(),
    metadataJson: jsonb('metadata_json').$type<Record<string, unknown> | null>(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('messages_chat_id_created_at_idx').on(table.chatId, table.createdAt)],
);

export type ChatRow = typeof chats.$inferSelect;
export type NewChatRow = typeof chats.$inferInsert;
export type SandboxRow = typeof sandboxes.$inferSelect;
export type NewSandboxRow = typeof sandboxes.$inferInsert;
export type TurnRow = typeof turns.$inferSelect;
export type NewTurnRow = typeof turns.$inferInsert;
export type MessageRow = typeof messages.$inferSelect;
export type NewMessageRow = typeof messages.$inferInsert;
