import { sql } from 'drizzle-orm';
import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';

export const users = sqliteTable(
  'users',
  {
    id: text('id').primaryKey(),
    telegramUserId: text('telegram_user_id'),
    displayName: text('display_name').notNull(),
    username: text('username'),
    locale: text('locale').notNull().default('zh-CN'),
    status: text('status').notNull().default('active'),
    creditBalance: integer('credit_balance').notNull().default(0),
    welcomeCreditGrantedAt: integer('welcome_credit_granted_at'),
    lastCreditRequestId: text('last_credit_request_id'),
    createdAt: integer('created_at')
      .notNull()
      .default(sql`(unixepoch())`),
    updatedAt: integer('updated_at')
      .notNull()
      .default(sql`(unixepoch())`),
    adminVersion: integer('admin_version').notNull().default(0),
    lastAdminRequestId: text('last_admin_request_id'),
  },
  (table) => [
    uniqueIndex('users_telegram_user_id_unique').on(table.telegramUserId),
  ],
);

// Separate login identities preserve the existing tg:<id> business accounts.
export const emailIdentities = sqliteTable('email_identities', {
  email: text('email').primaryKey(),
  userId: text('user_id').notNull().unique(),
  verifiedAt: integer('verified_at').notNull(),
});

export const emailChallenges = sqliteTable('email_challenges', {
  id: text('id').primaryKey(),
  email: text('email').notNull(),
  codeHash: text('code_hash').notNull(),
  createdAt: integer('created_at').notNull(),
  expiresAt: integer('expires_at').notNull(),
  sentAt: integer('sent_at'),
  attempts: integer('attempts').notNull().default(0),
  consumedBy: text('consumed_by'),
}, (table) => [
  index('email_challenges_email_created_idx').on(table.email, table.createdAt),
  index('email_challenges_expiry_idx').on(table.expiresAt),
]);

export const webSessions = sqliteTable('web_sessions', {
  tokenHash: text('token_hash').primaryKey(),
  userId: text('user_id').notNull(),
  createdAt: integer('created_at').notNull(),
  expiresAt: integer('expires_at').notNull(),
}, (table) => [index('web_sessions_expiry_idx').on(table.expiresAt)]);

export const authLimits = sqliteTable('auth_limits', {
  bucketKey: text('bucket_key').primaryKey(),
  count: integer('count').notNull(),
  expiresAt: integer('expires_at').notNull(),
}, (table) => [index('auth_limits_expiry_idx').on(table.expiresAt)]);

export const characters = sqliteTable(
  'characters',
  {
    id: text('id').primaryKey(),
    slug: text('slug').notNull(),
    name: text('name').notNull(),
    subtitle: text('subtitle').notNull(),
    description: text('description').notNull(),
    systemPrompt: text('system_prompt').notNull(),
    firstMessage: text('first_message').notNull(),
    tagsJson: text('tags_json').notNull().default('[]'),
    accent: text('accent').notNull(),
    monogram: text('monogram').notNull(),
    status: text('status').notNull().default('published'),
    chatCount: integer('chat_count').notNull().default(0),
    createdAt: integer('created_at')
      .notNull()
      .default(sql`(unixepoch())`),
    updatedAt: integer('updated_at')
      .notNull()
      .default(sql`(unixepoch())`),
    adminVersion: integer('admin_version').notNull().default(0),
    lastAdminRequestId: text('last_admin_request_id'),
  },
  (table) => [uniqueIndex('characters_slug_unique').on(table.slug)],
);

// One private, editable card per account; never part of the public catalogue.
export const customCharacters = sqliteTable('custom_characters', {
  userId: text('user_id').primaryKey(),
  id: text('id').notNull().unique(),
  name: text('name').notNull(),
  systemPrompt: text('system_prompt').notNull(),
  version: integer('version').notNull().default(0),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

export const conversations = sqliteTable(
  'conversations',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull(),
    characterId: text('character_id').notNull(),
    title: text('title').notNull(),
    summary: text('summary').notNull().default(''),
    activeBranchId: text('active_branch_id').notNull().default(''),
    lastMessageAt: integer('last_message_at')
      .notNull()
      .default(sql`(unixepoch())`),
    createdAt: integer('created_at')
      .notNull()
      .default(sql`(unixepoch())`),
    adminVersion: integer('admin_version').notNull().default(0),
    lastAdminRequestId: text('last_admin_request_id'),
  },
  (table) => [
    index('conversations_user_recent_idx').on(
      table.userId,
      table.lastMessageAt,
    ),
    index('conversations_user_character_idx').on(
      table.userId,
      table.characterId,
    ),
  ],
);

// Survives resets so requests from old pages cannot recreate a cleared session.
export const conversationStates = sqliteTable(
  'conversation_states',
  {
    userId: text('user_id').notNull(),
    characterId: text('character_id').notNull(),
    revision: integer('revision').notNull().default(0),
    lastMutationId: text('last_mutation_id'),
  },
  (table) => [primaryKey({ columns: [table.userId, table.characterId] })],
);

export const messages = sqliteTable(
  'messages',
  {
    id: text('id').primaryKey(),
    conversationId: text('conversation_id').notNull(),
    role: text('role').notNull(),
    content: text('content').notNull(),
    reasoning: text('reasoning'),
    model: text('model'),
    promptTokens: integer('prompt_tokens').notNull().default(0),
    completionTokens: integer('completion_tokens').notNull().default(0),
    status: text('status').notNull().default('complete'),
    processingUpdatedAt: integer('processing_updated_at'),
    kind: text('kind').notNull().default('chat'),
    branchId: text('branch_id').notNull().default(''),
    createdAt: integer('created_at')
      .notNull()
      .default(sql`(unixepoch())`),
    adminVersion: integer('admin_version').notNull().default(0),
    lastAdminRequestId: text('last_admin_request_id'),
  },
  (table) => [
    index('messages_conversation_created_idx').on(
      table.conversationId,
      table.createdAt,
    ),
  ],
);

// Root messages use ''. Forks reference immutable prefix rows without copying text.
export const chatBranches = sqliteTable('chat_branches', {
  id: text('id').primaryKey(),
  conversationId: text('conversation_id').notNull().references(() => conversations.id, { onDelete: 'cascade' }),
  parentBranchId: text('parent_branch_id').notNull(),
  targetMessageId: text('target_message_id').notNull(),
  action: text('action').notNull(),
  createdAt: integer('created_at').notNull(),
}, table => [index('chat_branches_conversation_idx').on(table.conversationId, table.createdAt)]);

export const branchMessages = sqliteTable('branch_messages', {
  branchId: text('branch_id').notNull().references(() => chatBranches.id, { onDelete: 'cascade' }),
  messageId: text('message_id').notNull().references(() => messages.id, { onDelete: 'cascade' }),
}, table => [primaryKey({ columns: [table.branchId, table.messageId] }), index('branch_messages_message_idx').on(table.messageId)]);

export const usageLedger = sqliteTable(
  'usage_ledger',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull(),
    type: text('type').notNull(),
    amount: integer('amount').notNull(),
    referenceId: text('reference_id'),
    balanceAfter: integer('balance_after').notNull(),
    createdAt: integer('created_at')
      .notNull()
      .default(sql`(unixepoch())`),
  },
  (table) => [
    index('usage_ledger_user_created_idx').on(table.userId, table.createdAt),
    uniqueIndex('usage_ledger_reference_id_unique').on(table.referenceId),
  ],
);

export const payments = sqliteTable(
  'payments',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull(),
    telegramChargeId: text('telegram_charge_id'),
    stars: integer('stars').notNull(),
    status: text('status').notNull().default('pending'),
    createdAt: integer('created_at')
      .notNull()
      .default(sql`(unixepoch())`),
  },
  (table) => [
    uniqueIndex('payments_telegram_charge_unique').on(table.telegramChargeId),
  ],
);

export const reports = sqliteTable(
  'reports',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull(),
    characterId: text('character_id'),
    messageId: text('message_id'),
    reason: text('reason').notNull(),
    status: text('status').notNull().default('open'),
    createdAt: integer('created_at')
      .notNull()
      .default(sql`(unixepoch())`),
    adminVersion: integer('admin_version').notNull().default(0),
    lastAdminRequestId: text('last_admin_request_id'),
  },
  (table) => [
    index('reports_status_created_idx').on(table.status, table.createdAt),
  ],
);

export const adminAuditLogs = sqliteTable(
  'admin_audit_logs',
  {
    id: text('id').primaryKey(),
    requestId: text('request_id').notNull(),
    requestFingerprint: text('request_fingerprint').notNull(),
    adminTelegramUserId: text('admin_telegram_user_id').notNull(),
    action: text('action').notNull(),
    tableName: text('table_name').notNull(),
    recordId: text('record_id').notNull(),
    beforeJson: text('before_json').notNull(),
    afterJson: text('after_json').notNull(),
    createdAt: integer('created_at')
      .notNull()
      .default(sql`(unixepoch())`),
  },
  (table) => [
    uniqueIndex('admin_audit_logs_request_id_unique').on(table.requestId),
    index('admin_audit_logs_admin_created_idx').on(
      table.adminTelegramUserId,
      table.createdAt,
    ),
    index('admin_audit_logs_record_idx').on(table.tableName, table.recordId),
  ],
);
