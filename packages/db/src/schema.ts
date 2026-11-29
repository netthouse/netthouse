import {
  pgTable,
  uuid,
  varchar,
  numeric,
  timestamp,
  integer,
  index,
  uniqueIndex,
  jsonb,
  boolean,
  unique,
  foreignKey,
} from "drizzle-orm/pg-core";

export const organizations = pgTable("organizations", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: varchar("name", { length: 200 }).notNull(),
  slug: varchar("slug", { length: 100 }).notNull().unique(),
  clerkUserId: varchar("clerk_user_id", { length: 255 }),
  isSuspended: boolean("is_suspended").default(false),
  suspendedAt: timestamp("suspended_at", { withTimezone: true }),
  suspensionReason: varchar("suspension_reason", { length: 500 }),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const agents = pgTable(
  "agents",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 200 }).notNull(),
    status: varchar("status", { length: 20 }).notNull().default("active"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [index("agents_org_idx").on(t.orgId)],
);

export const accounts = pgTable(
  "accounts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    agentId: uuid("agent_id").references(() => agents.id, {
      onDelete: "set null",
    }),
    name: varchar("name", { length: 200 }),
    currency: varchar("currency", { length: 10 }).notNull().default("USD"),
    balance: numeric("balance", { precision: 20, scale: 6 })
      .notNull()
      .default("0"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [index("accounts_org_idx").on(t.orgId)],
);
export const ledgerTransactions = pgTable(
  "ledger_transactions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    description: varchar("description", { length: 500 }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [index("ledger_tx_org_idx").on(t.orgId)],
);

export const ledgerEntries = pgTable(
  "ledger_entries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    transactionId: uuid("transaction_id")
      .notNull()
      .references(() => ledgerTransactions.id, { onDelete: "cascade" }),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "restrict" }),
    direction: varchar("direction", { length: 6 }).notNull(),
    amount: numeric("amount", { precision: 20, scale: 6 }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [index("ledger_entries_tx_idx").on(t.transactionId)],
);

export const apiKeys = pgTable(
  "api_keys",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 200 }).notNull(),
    key: varchar("key", { length: 512 }).notNull().unique(),
    scopes: jsonb("scopes").notNull().$type<string[]>().default(["read"]),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  },
  (t) => [index("api_keys_org_idx").on(t.orgId)],
);
export const x402Payments = pgTable(
  "x402_payments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id").references(() => organizations.id, {
      onDelete: "set null",
    }),
    txHash: varchar("tx_hash", { length: 66 }).notNull().unique(),
    fromAddress: varchar("from_address", { length: 42 }).notNull(),
    toAddress: varchar("to_address", { length: 42 }).notNull(),
    amount: numeric("amount", { precision: 20, scale: 6 }).notNull(),
    feeAmount: numeric("fee_amount", { precision: 20, scale: 6 }),
    feeAddress: varchar("fee_address", { length: 42 }),
    sellerAmount: numeric("seller_amount", { precision: 20, scale: 6 }),
    network: varchar("network", { length: 50 })
      .notNull()
      .default("base-sepolia"),
    resource: varchar("resource", { length: 500 }).notNull(),
    description: varchar("description", { length: 500 }),
    commissionPaid: boolean("commission_paid").default(false),
    commissionPaidAt: timestamp("commission_paid_at", { withTimezone: true }),
    commissionPaidTxHash: varchar("commission_paid_tx_hash", { length: 66 }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [index("x402_payments_org_idx").on(t.orgId)],
);
export const x402CommissionSettlements = pgTable(
  "x402_commission_settlements",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    txHash: varchar("tx_hash", { length: 66 }).notNull(),
    // Preserve the historical tenant ID and tx-hash uniqueness after organization deletion.
    orgId: uuid("org_id").notNull(),
    sellerAddress: varchar("seller_address", { length: 42 }).notNull(),
    feeAddress: varchar("fee_address", { length: 42 }).notNull(),
    amountRaw: numeric("amount_raw", { precision: 78, scale: 0 }).notNull(),
    paymentIds: jsonb("payment_ids").$type<string[]>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex("x402_commission_settlements_tx_hash_unique").on(t.txHash),
    index("x402_commission_settlements_org_created_idx").on(
      t.orgId,
      t.createdAt,
    ),
  ],
);
export const x402PaymentEvents = pgTable(
  "x402_payment_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id").references(() => organizations.id, {
      onDelete: "set null",
    }),
    paymentId: uuid("payment_id").references(() => x402Payments.id, {
      onDelete: "set null",
    }),
    attemptId: uuid("attempt_id").notNull(),
    paymentFingerprint: varchar("payment_fingerprint", { length: 64 }),
    requestId: varchar("request_id", { length: 100 }),
    eventType: varchar("event_type", { length: 100 }).notNull(),
    severity: varchar("severity", { length: 20 }).notNull().default("info"),
    network: varchar("network", { length: 50 })
      .notNull()
      .default("base-sepolia"),
    resource: varchar("resource", { length: 500 }).notNull(),
    httpMethod: varchar("http_method", { length: 10 }).notNull().default("GET"),
    amountRaw: numeric("amount_raw", { precision: 78, scale: 0 }),
    payerAddress: varchar("payer_address", { length: 42 }),
    payToAddress: varchar("pay_to_address", { length: 42 }),
    txHash: varchar("tx_hash", { length: 66 }),
    httpStatus: integer("http_status"),
    safeErrorCode: varchar("safe_error_code", { length: 100 }),
    metadata: jsonb("metadata")
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index("x402_events_org_created_idx").on(t.orgId, t.createdAt),
    index("x402_events_attempt_created_idx").on(t.attemptId, t.createdAt),
    index("x402_events_network_hash_idx").on(t.network, t.txHash),
    uniqueIndex("x402_events_payment_fingerprint_unique").on(
      t.paymentFingerprint,
    ),
  ],
);
// Keep payment attempt history even if its organization is later removed.
export const subscriptionPaymentAttempts = pgTable(
  "subscription_payment_attempts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id").notNull(),
    provider: varchar("provider", { length: 50 }).notNull(),
    tier: varchar("tier", { length: 50 }).notNull(),
    providerOrderId: varchar("provider_order_id", { length: 255 }).notNull(),
    providerInvoiceId: varchar("provider_invoice_id", { length: 255 }),
    providerPaymentId: varchar("provider_payment_id", { length: 255 }),
    // Nullable so legacy rows with unknown financial details fail closed rather than guess.
    currency: varchar("currency", { length: 10 }),
    payCurrency: varchar("pay_currency", { length: 30 }),
    amount: numeric("amount", { precision: 18, scale: 6 }),
    status: varchar("status", { length: 50 }).notNull().default("pending"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex("subscription_payment_attempts_provider_order_unique").on(
      t.provider,
      t.providerOrderId,
    ),
    uniqueIndex("subscription_payment_attempts_provider_invoice_unique").on(
      t.provider,
      t.providerInvoiceId,
    ),
    uniqueIndex("subscription_payment_attempts_provider_payment_unique").on(
      t.provider,
      t.providerPaymentId,
    ),
    uniqueIndex("subscription_payment_attempts_org_id_id_unique").on(
      t.orgId,
      t.id,
    ),
    index("subscription_payment_attempts_org_created_idx").on(
      t.orgId,
      t.createdAt,
    ),
  ],
);
export const subscriptionPaymentAttemptPayments = pgTable(
  "subscription_payment_attempt_payments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    attemptId: uuid("attempt_id")
      .notNull()
      .references(() => subscriptionPaymentAttempts.id, {
        onDelete: "cascade",
      }),
    provider: varchar("provider", { length: 50 }).notNull(),
    providerPaymentId: varchar("provider_payment_id", {
      length: 255,
    }).notNull(),
    parentPaymentId: varchar("parent_payment_id", { length: 255 }),
    status: varchar("status", { length: 50 }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex(
      "subscription_payment_attempt_payments_provider_payment_unique",
    ).on(t.provider, t.providerPaymentId),
    index("subscription_payment_attempt_payments_attempt_created_idx").on(
      t.attemptId,
      t.createdAt,
    ),
  ],
);
export const subscriptions = pgTable(
  "subscriptions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    tier: varchar("tier", { length: 50 }).notNull().default("free"),
    stripeCustomerId: varchar("stripe_customer_id", { length: 255 }),
    stripeSubscriptionId: varchar("stripe_subscription_id", { length: 255 }),
    provider: varchar("provider", { length: 50 }),
    providerCustomerId: varchar("provider_customer_id", { length: 255 }),
    providerSubscriptionId: varchar("provider_subscription_id", {
      length: 255,
    }),
    providerPaymentId: varchar("provider_payment_id", { length: 255 }),
    providerOrderId: varchar("provider_order_id", { length: 255 }),
    currency: varchar("currency", { length: 10 }),
    amount: numeric("amount", { precision: 18, scale: 6 }),
    status: varchar("status", { length: 50 }).notNull().default("active"),
    currentPeriodEnd: timestamp("current_period_end", { withTimezone: true }),
    periodSourceAttemptId: uuid("period_source_attempt_id"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    unique("subscriptions_org_id_unique").on(t.orgId),
    foreignKey({
      columns: [t.orgId, t.periodSourceAttemptId],
      foreignColumns: [
        subscriptionPaymentAttempts.orgId,
        subscriptionPaymentAttempts.id,
      ],
      name: "subscriptions_period_source_attempt_org_fk",
    }).onDelete("restrict"),
  ],
);
