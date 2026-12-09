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
  check,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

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

export const x402FacilitatorCredentials = pgTable(
  "x402_facilitator_credentials",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 100 }).notNull(),
    // Only SHA-256 of a one-time shown secret is persisted.
    keyHash: varchar("key_hash", { length: 64 }).notNull(),
    environment: varchar("environment", { length: 8 }).notNull(),
    scopes: jsonb("scopes").$type<string[]>().notNull().default([]),
    dailyGasLimitRaw: numeric("daily_gas_limit_raw", {
      precision: 78,
      scale: 0,
    }),
    requestLimitPerMinute: integer("request_limit_per_minute"),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex("x402_facilitator_credentials_key_hash_unique").on(t.keyHash),
    index("x402_facilitator_credentials_org_active_idx").on(t.orgId, t.isActive),
    check(
      "x402_facilitator_credentials_environment_check",
      sql`${t.environment} in ('test', 'live')`,
    ),
    check(
      "x402_facilitator_credentials_scopes_array_check",
      sql`jsonb_typeof(${t.scopes}) = 'array'`,
    ),
    check(
      "x402_facilitator_credentials_gas_limit_check",
      sql`${t.dailyGasLimitRaw} is null or ${t.dailyGasLimitRaw} > 0`,
    ),
    check(
      "x402_facilitator_credentials_request_limit_check",
      sql`${t.requestLimitPerMinute} is null or ${t.requestLimitPerMinute} > 0`,
    ),
  ],
);

export const x402FacilitatorResources = pgTable(
  "x402_facilitator_resources",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    method: varchar("method", { length: 10 }).notNull().default("GET"),
    url: varchar("url", { length: 2048 }).notNull(),
    scheme: varchar("scheme", { length: 32 }).notNull().default("exact"),
    network: varchar("network", { length: 80 }).notNull(),
    asset: varchar("asset", { length: 42 }).notNull(),
    amountRaw: numeric("amount_raw", { precision: 78, scale: 0 }).notNull(),
    payTo: varchar("pay_to", { length: 42 }).notNull(),
    maxTimeoutSeconds: integer("max_timeout_seconds").notNull(),
    extra: jsonb("extra")
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    // Avoid indexing full URLs: long or multibyte values can exceed PostgreSQL's btree key limit.
    index("x402_facilitator_resources_org_method_idx").on(t.orgId, t.method),
    index("x402_facilitator_resources_org_active_idx").on(t.orgId, t.isActive),
    check("x402_facilitator_resources_method_check", sql`${t.method} = 'GET'`),
    check("x402_facilitator_resources_scheme_check", sql`${t.scheme} = 'exact'`),
    check("x402_facilitator_resources_amount_check", sql`${t.amountRaw} > 0`),
    check(
      "x402_facilitator_resources_timeout_check",
      sql`${t.maxTimeoutSeconds} between 1 and 300`,
    ),
    check(
      "x402_facilitator_resources_extra_object_check",
      sql`jsonb_typeof(${t.extra}) = 'object'`,
    ),
  ],
);

/** Empty limits intentionally fail closed until an operator configures them. */
export const x402FacilitatorGlobalControls = pgTable(
  "x402_facilitator_global_controls",
  {
    id: integer("id").primaryKey().default(1),
    dailyGasLimitRaw: numeric("daily_gas_limit_raw", {
      precision: 78,
      scale: 0,
    }),
    isEnabled: boolean("is_enabled").notNull().default(false),
    emergencyStop: boolean("emergency_stop").notNull().default(true),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    check("x402_facilitator_global_controls_singleton_check", sql`${t.id} = 1`),
    check(
      "x402_facilitator_global_controls_gas_limit_check",
      sql`${t.dailyGasLimitRaw} is null or ${t.dailyGasLimitRaw} > 0`,
    ),
  ],
);

/** One explicitly configured Netthouse gas wallet per environment and network. */
export const x402FacilitatorNetworkControls = pgTable(
  "x402_facilitator_network_controls",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    environment: varchar("environment", { length: 8 }).notNull(),
    network: varchar("network", { length: 80 }).notNull(),
    walletAddress: varchar("wallet_address", { length: 42 }).notNull(),
    dailyGasLimitRaw: numeric("daily_gas_limit_raw", {
      precision: 78,
      scale: 0,
    }),
    gasReservationBufferBps: integer("gas_reservation_buffer_bps"),
    isEnabled: boolean("is_enabled").notNull().default(false),
    emergencyStop: boolean("emergency_stop").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex("x402_facilitator_network_controls_environment_network_unique").on(
      t.environment,
      t.network,
    ),
    check(
      "x402_facilitator_network_controls_environment_check",
      sql`${t.environment} in ('test', 'live')`,
    ),
    check(
      "x402_facilitator_network_controls_wallet_address_check",
      sql`${t.walletAddress} ~ '^0x[a-fA-F0-9]{40}$'`,
    ),
    check(
      "x402_facilitator_network_controls_gas_limit_check",
      sql`${t.dailyGasLimitRaw} is null or ${t.dailyGasLimitRaw} > 0`,
    ),
    check(
      "x402_facilitator_network_controls_gas_buffer_check",
      sql`${t.gasReservationBufferBps} is null or ${t.gasReservationBufferBps} >= 0`,
    ),
  ],
);

export const x402FacilitatorOrgLimits = pgTable(
  "x402_facilitator_org_limits",
  {
    orgId: uuid("org_id")
      .primaryKey()
      .references(() => organizations.id, { onDelete: "cascade" }),
    dailyGasLimitRaw: numeric("daily_gas_limit_raw", {
      precision: 78,
      scale: 0,
    }),
    isEnabled: boolean("is_enabled").notNull().default(false),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    check(
      "x402_facilitator_org_limits_gas_limit_check",
      sql`${t.dailyGasLimitRaw} is null or ${t.dailyGasLimitRaw} > 0`,
    ),
  ],
);

export const x402FacilitatorGasUsage = pgTable(
  "x402_facilitator_gas_usage",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    scopeType: varchar("scope_type", { length: 20 }).notNull(),
    scopeKey: varchar("scope_key", { length: 128 }).notNull(),
    usageDay: varchar("usage_day", { length: 10 }).notNull(),
    reservedGasRaw: numeric("reserved_gas_raw", { precision: 78, scale: 0 })
      .notNull()
      .default("0"),
    committedGasRaw: numeric("committed_gas_raw", { precision: 78, scale: 0 })
      .notNull()
      .default("0"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex("x402_facilitator_gas_usage_scope_day_unique").on(
      t.scopeType,
      t.scopeKey,
      t.usageDay,
    ),
    index("x402_facilitator_gas_usage_day_idx").on(t.usageDay),
    check(
      "x402_facilitator_gas_usage_scope_type_check",
      sql`${t.scopeType} in ('credential', 'organization', 'global', 'network')`,
    ),
    check(
      "x402_facilitator_gas_usage_nonnegative_check",
      sql`${t.reservedGasRaw} >= 0 and ${t.committedGasRaw} >= 0`,
    ),
  ],
);

export const x402FacilitatorRequestQuotas = pgTable(
  "x402_facilitator_request_quotas",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    credentialId: uuid("credential_id").notNull(),
    operation: varchar("operation", { length: 10 }).notNull(),
    windowStart: timestamp("window_start", { withTimezone: true }).notNull(),
    requestCount: integer("request_count").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    foreignKey({
      columns: [t.credentialId],
      foreignColumns: [x402FacilitatorCredentials.id],
      name: "x402_facilitator_request_quotas_credential_fk",
    }).onDelete("cascade"),
    uniqueIndex("x402_facilitator_request_quotas_window_unique").on(
      t.credentialId,
      t.operation,
      t.windowStart,
    ),
    index("x402_facilitator_request_quotas_window_start_idx").on(t.windowStart),
    check(
      "x402_facilitator_request_quotas_operation_check",
      sql`${t.operation} in ('verify', 'settle', 'status')`,
    ),
    check("x402_facilitator_request_quotas_count_check", sql`${t.requestCount} >= 0`),
  ],
);

// Snapshot owner IDs without foreign keys so settlement history survives key/resource deletion.
export const x402FacilitatorSettlements = pgTable(
  "x402_facilitator_settlements",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id").notNull(),
    credentialId: uuid("credential_id").notNull(),
    resourceId: uuid("resource_id").notNull(),
    environment: varchar("environment", { length: 8 }).notNull(),
    network: varchar("network", { length: 80 }).notNull(),
    fingerprint: varchar("fingerprint", { length: 64 }).notNull(),
    requestHash: varchar("request_hash", { length: 64 }).notNull(),
    status: varchar("status", { length: 16 }).notNull().default("pending"),
    amountRaw: numeric("amount_raw", { precision: 78, scale: 0 }).notNull(),
    estimatedGasRaw: numeric("estimated_gas_raw", {
      precision: 78,
      scale: 0,
    }).notNull(),
    budgetReservationRaw: numeric("budget_reservation_raw", {
      precision: 78,
      scale: 0,
    }).notNull(),
    gasBudgetDay: varchar("gas_budget_day", { length: 10 }).notNull(),
    actualGasRaw: numeric("actual_gas_raw", { precision: 78, scale: 0 }),
    gasBudgetState: varchar("gas_budget_state", { length: 12 })
      .notNull()
      .default("reserved"),
    transactionHash: varchar("transaction_hash", { length: 132 }),
    payerAddress: varchar("payer_address", { length: 128 }),
    result: jsonb("result").$type<Record<string, unknown>>(),
    safeErrorCode: varchar("safe_error_code", { length: 100 }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("x402_facilitator_settlements_fingerprint_unique").on(t.fingerprint),
    uniqueIndex("x402_facilitator_settlements_tx_hash_unique")
      .on(t.transactionHash)
      .where(sql`${t.transactionHash} is not null`),
    index("x402_facilitator_settlements_org_created_idx").on(t.orgId, t.createdAt),
    index("x402_facilitator_settlements_status_updated_idx").on(t.status, t.updatedAt),
    check(
      "x402_facilitator_settlements_environment_check",
      sql`${t.environment} in ('test', 'live')`,
    ),
    check(
      "x402_facilitator_settlements_status_check",
      sql`${t.status} in ('pending', 'submitted', 'confirmed', 'failed', 'unknown')`,
    ),
    check(
      "x402_facilitator_settlements_gas_state_check",
      sql`${t.gasBudgetState} in ('reserved', 'consumed', 'released')`,
    ),
    check(
      "x402_facilitator_settlements_nonnegative_amounts_check",
      sql`${t.amountRaw} > 0 and ${t.estimatedGasRaw} > 0 and (${t.actualGasRaw} is null or ${t.actualGasRaw} >= 0)`,
    ),
  ],
);


// Immutable authorization snapshot plus durable replay barrier for atomic fee-split settlements.
export const x402FeeSplitSettlements = pgTable(
  "x402_fee_split_settlements",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    fingerprint: varchar("fingerprint", { length: 64 }).notNull(),
    requestHash: varchar("request_hash", { length: 64 }).notNull(),
    reservationToken: uuid("reservation_token").notNull(),
    status: varchar("status", { length: 16 }).notNull().default("reserved"),
    outboxVersion: integer("outbox_version"),
    network: varchar("network", { length: 80 }).notNull(),
    quoteId: varchar("quote_id", { length: 66 }).notNull(),
    payerAddress: varchar("payer_address", { length: 42 }).notNull(),
    sellerAddress: varchar("seller_address", { length: 42 }).notNull(),
    feeRecipientAddress: varchar("fee_recipient_address", { length: 42 }).notNull(),
    tokenAddress: varchar("token_address", { length: 42 }).notNull(),
    splitterAddress: varchar("splitter_address", { length: 42 }).notNull(),
    grossRaw: numeric("gross_raw", { precision: 78, scale: 0 }).notNull(),
    feeBps: integer("fee_bps").notNull(),
    resourceHash: varchar("resource_hash", { length: 66 }).notNull(),
    policyHash: varchar("policy_hash", { length: 66 }).notNull(),
    transactionHash: varchar("transaction_hash", { length: 66 }),
    transactionChainId: numeric("transaction_chain_id", { precision: 78, scale: 0 }),
    relayerAddress: varchar("relayer_address", { length: 42 }),
    relayerNonce: numeric("relayer_nonce", { precision: 78, scale: 0 }),
    transactionPlan: jsonb("transaction_plan").$type<Record<string, unknown>>(),
    gasCostRaw: numeric("gas_cost_raw", { precision: 78, scale: 0 }),
    totalFeeReserveRaw: numeric("total_fee_reserve_raw", { precision: 78, scale: 0 }),
    actualL2FeeRaw: numeric("actual_l2_fee_raw", { precision: 78, scale: 0 }),
    actualL1FeeRaw: numeric("actual_l1_fee_raw", { precision: 78, scale: 0 }),
    actualOperatorFeeRaw: numeric("actual_operator_fee_raw", { precision: 78, scale: 0 }),
    actualTotalFeeRaw: numeric("actual_total_fee_raw", { precision: 78, scale: 0 }),
    encryptedSignedTransaction: varchar("encrypted_signed_transaction", { length: 16384 }),
    receiptBlockNumber: numeric("receipt_block_number", { precision: 78, scale: 0 }),
    receiptBlockHash: varchar("receipt_block_hash", { length: 66 }),
    result: jsonb("result").$type<Record<string, unknown>>(),
    safeErrorCode: varchar("safe_error_code", { length: 100 }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    preparedAt: timestamp("prepared_at", { withTimezone: true }),
    submittedAt: timestamp("submitted_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("x402_fee_split_settlements_fingerprint_unique").on(t.fingerprint),
    uniqueIndex("x402_fee_split_settlements_tx_hash_unique")
      .on(t.transactionHash)
      .where(sql`${t.transactionHash} is not null`),
    uniqueIndex("x402_fee_split_settlements_relayer_nonce_unique")
      .on(t.transactionChainId, t.relayerAddress, t.relayerNonce)
      .where(sql`${t.relayerNonce} is not null`),
    index("x402_fee_split_settlements_relayer_active_idx")
      .on(t.transactionChainId, t.relayerAddress, t.status)
      .where(sql`${t.transactionHash} is not null`),
    index("x402_fee_split_settlements_status_updated_idx").on(t.status, t.updatedAt),
    index("x402_fee_split_settlements_network_created_idx").on(t.network, t.createdAt),
    check(
      "x402_fee_split_settlements_status_check",
      sql`${t.status} in ('reserved', 'prepared', 'submitted', 'confirmed', 'failed', 'unknown')`,
    ),
    check(
      "x402_fee_split_settlements_outbox_version_check",
      sql`${t.outboxVersion} is null or ${t.outboxVersion} = 1`,
    ),
    check(
      "x402_fee_split_settlements_fingerprint_check",
      sql`${t.fingerprint} ~ '^[a-fA-F0-9]{64}$' and ${t.requestHash} ~ '^[a-fA-F0-9]{64}$'`,
    ),
    check(
      "x402_fee_split_settlements_address_check",
      sql`${t.payerAddress} ~ '^0x[a-fA-F0-9]{40}$' and ${t.sellerAddress} ~ '^0x[a-fA-F0-9]{40}$' and ${t.feeRecipientAddress} ~ '^0x[a-fA-F0-9]{40}$' and ${t.tokenAddress} ~ '^0x[a-fA-F0-9]{40}$' and ${t.splitterAddress} ~ '^0x[a-fA-F0-9]{40}$'`,
    ),
    check(
      "x402_fee_split_settlements_hash_check",
      sql`${t.quoteId} ~ '^0x[a-fA-F0-9]{64}$' and ${t.resourceHash} ~ '^0x[a-fA-F0-9]{64}$' and ${t.policyHash} ~ '^0x[a-fA-F0-9]{64}$' and (${t.transactionHash} is null or ${t.transactionHash} ~ '^0x[a-fA-F0-9]{64}$')`,
    ),
    check(
      "x402_fee_split_settlements_amount_check",
      sql`${t.grossRaw} > 0 and ${t.feeBps} between 0 and 10000`,
    ),
    check(
      "x402_fee_split_settlements_gas_cost_check",
      sql`${t.gasCostRaw} is null or ${t.gasCostRaw} >= 0`,
    ),
    check(
      "x402_fee_split_settlements_total_fee_reserve_check",
      sql`${t.totalFeeReserveRaw} is null or ${t.totalFeeReserveRaw} > 0`,
    ),
    check(
      "x402_fee_split_settlements_actual_fee_components_check",
      sql`(${t.actualL2FeeRaw} is null and ${t.actualL1FeeRaw} is null and ${t.actualOperatorFeeRaw} is null and ${t.actualTotalFeeRaw} is null) or (${t.actualL2FeeRaw} is not null and ${t.actualL1FeeRaw} is not null and ${t.actualOperatorFeeRaw} is not null and ${t.actualTotalFeeRaw} is not null and ${t.actualL2FeeRaw} > 0 and ${t.actualL1FeeRaw} >= 0 and ${t.actualOperatorFeeRaw} >= 0 and ${t.actualTotalFeeRaw} > 0 and ${t.actualTotalFeeRaw} = ${t.actualL2FeeRaw} + ${t.actualL1FeeRaw} + ${t.actualOperatorFeeRaw})`,
    ),
    check(
      "x402_fee_split_settlements_receipt_check",
      sql`(${t.receiptBlockNumber} is null or ${t.receiptBlockNumber} >= 0) and (${t.receiptBlockHash} is null or ${t.receiptBlockHash} ~ '^0x[a-fA-F0-9]{64}$')`,
    ),
    check(
      "x402_fee_split_settlements_relayer_plan_check",
      sql`(${t.transactionChainId} is null or ${t.transactionChainId} > 0) and (${t.relayerAddress} is null or ${t.relayerAddress} ~ '^0x[a-fA-F0-9]{40}$') and (${t.relayerNonce} is null or ${t.relayerNonce} >= 0) and (${t.outboxVersion} <> 1 or ${t.transactionHash} is null or (${t.transactionChainId} is not null and ${t.relayerAddress} is not null and ${t.relayerNonce} is not null and ${t.transactionPlan} is not null))`,
    ),
    check(
      "x402_fee_split_settlements_prepared_outbox_check",
      sql`${t.status} <> 'prepared' or (${t.outboxVersion} = 1 and ${t.transactionHash} is not null and ${t.encryptedSignedTransaction} is not null and ${t.preparedAt} is not null)`,
    ),
  ],
);

export const x402FeeSplitReconciliationLeases = pgTable(
  "x402_fee_split_reconciliation_leases",
  {
    leaseKey: varchar("lease_key", { length: 32 }).primaryKey(),
    ownerToken: uuid("owner_token").notNull(),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check(
      "x402_fee_split_reconciliation_leases_singleton_key_check",
      sql`${t.leaseKey} = 'global'`,
    ),
  ],
);
