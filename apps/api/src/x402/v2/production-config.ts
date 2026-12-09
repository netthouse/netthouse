import { isAddress, keccak256, parseUnits, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import type { LocalAccount } from "viem/accounts";
import { isLoopbackOrLegacyIpv4Host } from "./network-host.js";
import { createKeyringSignedTransactionCipherFromEnv } from "./signed-transaction-keyring.js";
import type { SignedTransactionCipher } from "./signed-transaction-cipher.js";

export const BASE_MAINNET_X402_V2_NETWORK = "eip155:8453" as const;
export const BASE_MAINNET_USDC_ADDRESS: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";

const ADDRESS_PATTERN = /^0x[a-f0-9]{40}$/i;
const PRIVATE_KEY_PATTERN = /^0x[a-f0-9]{64}$/i;
const HASH_PATTERN = /^0x[a-f0-9]{64}$/i;
const SECP256K1_ORDER = BigInt("0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141");

const TOKEN_ABI = [
  { type: "function", name: "name", stateMutability: "view", inputs: [], outputs: [{ type: "string" }] },
  { type: "function", name: "symbol", stateMutability: "view", inputs: [], outputs: [{ type: "string" }] },
  { type: "function", name: "decimals", stateMutability: "view", inputs: [], outputs: [{ type: "uint8" }] },
] as const;

const SPLITTER_CONFIG_ABI = [
  { type: "function", name: "usdc", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "quoteSigner", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "feeRecipient", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "pauseGuardian", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "paused", stateMutability: "view", inputs: [], outputs: [{ type: "bool" }] },
] as const;

export interface ProductionX402V2Config {
  network: typeof BASE_MAINNET_X402_V2_NETWORK;
  chainId: 8453;
  rpcUrl: string;
  databaseUrl: string;
  asset: typeof BASE_MAINNET_USDC_ADDRESS;
  splitter: Address;
  splitterCodeHash: Hex;
  seller: Address;
  treasury: Address;
  quoteSignerAddress: Address;
  relayerAddress: Address;
  pauseGuardian: Address;
  quoteSigner: LocalAccount;
  relayer: LocalAccount;
  signedTransactionCipher: SignedTransactionCipher;
  assetDomainName: "USD Coin";
  price: string;
  feeBps: number;
  confirmationsRequired: number;
  finalityTimeoutMs: number;
  maxDailySettlements: number;
  maxDailyGasWei: bigint;
  maxGasPerSettlementWei: bigint;
  maxDailyTotalFeeWei: bigint;
  maxTotalFeePerSettlementWei: bigint;
}

export interface ProductionX402V2ChainReader {
  getChainId(): Promise<number>;
  getBlock(args: { blockTag: "finalized" }): Promise<{ number: bigint | null; hash: Hex | null } | null>;
  getBytecode(args: { address: Address }): Promise<Hex | undefined>;
  readContract(args: {
    address: Address;
    abi: readonly unknown[];
    functionName: string;
  }): Promise<unknown>;
}

type RequiredSchemaColumn = readonly [
  tableName: string,
  columnName: string,
  dataType: string,
  udtName: string,
  isNullable: boolean,
  characterMaximumLength: number | null,
  numericPrecision: number | null,
  numericScale: number | null,
  columnDefault: string | null,
];

const requiredSchemaColumn = (
  tableName: string,
  columnName: string,
  dataType: string,
  udtName: string,
  isNullable: boolean,
  characterMaximumLength: number | null = null,
  numericPrecision: number | null = null,
  numericScale: number | null = null,
  columnDefault: string | null = null,
): RequiredSchemaColumn => [
  tableName,
  columnName,
  dataType,
  udtName,
  isNullable,
  characterMaximumLength,
  numericPrecision,
  numericScale,
  columnDefault,
];

const REQUIRED_PRODUCTION_X402_V2_SCHEMA_COLUMNS: readonly RequiredSchemaColumn[] = [
  requiredSchemaColumn("x402_fee_split_settlements", "id", "uuid", "uuid", false, null, null, null, "gen_random_uuid()"),
  requiredSchemaColumn("x402_fee_split_settlements", "fingerprint", "character varying", "varchar", false, 64),
  requiredSchemaColumn("x402_fee_split_settlements", "request_hash", "character varying", "varchar", false, 64),
  requiredSchemaColumn("x402_fee_split_settlements", "reservation_token", "uuid", "uuid", false),
  requiredSchemaColumn("x402_fee_split_settlements", "status", "character varying", "varchar", false, 16, null, null, "'reserved'::character varying"),
  requiredSchemaColumn("x402_fee_split_settlements", "network", "character varying", "varchar", false, 80),
  requiredSchemaColumn("x402_fee_split_settlements", "quote_id", "character varying", "varchar", false, 66),
  requiredSchemaColumn("x402_fee_split_settlements", "payer_address", "character varying", "varchar", false, 42),
  requiredSchemaColumn("x402_fee_split_settlements", "seller_address", "character varying", "varchar", false, 42),
  requiredSchemaColumn("x402_fee_split_settlements", "fee_recipient_address", "character varying", "varchar", false, 42),
  requiredSchemaColumn("x402_fee_split_settlements", "token_address", "character varying", "varchar", false, 42),
  requiredSchemaColumn("x402_fee_split_settlements", "splitter_address", "character varying", "varchar", false, 42),
  requiredSchemaColumn("x402_fee_split_settlements", "gross_raw", "numeric", "numeric", false, null, 78, 0),
  requiredSchemaColumn("x402_fee_split_settlements", "fee_bps", "integer", "int4", false, null, 32, 0),
  requiredSchemaColumn("x402_fee_split_settlements", "resource_hash", "character varying", "varchar", false, 66),
  requiredSchemaColumn("x402_fee_split_settlements", "policy_hash", "character varying", "varchar", false, 66),
  requiredSchemaColumn("x402_fee_split_settlements", "transaction_hash", "character varying", "varchar", true, 66),
  requiredSchemaColumn("x402_fee_split_settlements", "receipt_block_number", "numeric", "numeric", true, null, 78, 0),
  requiredSchemaColumn("x402_fee_split_settlements", "receipt_block_hash", "character varying", "varchar", true, 66),
  requiredSchemaColumn("x402_fee_split_settlements", "result", "jsonb", "jsonb", true),
  requiredSchemaColumn("x402_fee_split_settlements", "safe_error_code", "character varying", "varchar", true, 100),
  requiredSchemaColumn("x402_fee_split_settlements", "created_at", "timestamp with time zone", "timestamptz", false, null, null, null, "now()"),
  requiredSchemaColumn("x402_fee_split_settlements", "updated_at", "timestamp with time zone", "timestamptz", false, null, null, null, "now()"),
  requiredSchemaColumn("x402_fee_split_settlements", "submitted_at", "timestamp with time zone", "timestamptz", true),
  requiredSchemaColumn("x402_fee_split_settlements", "completed_at", "timestamp with time zone", "timestamptz", true),
  requiredSchemaColumn("x402_fee_split_settlements", "outbox_version", "integer", "int4", true, null, 32, 0),
  requiredSchemaColumn("x402_fee_split_settlements", "transaction_chain_id", "numeric", "numeric", true, null, 78, 0),
  requiredSchemaColumn("x402_fee_split_settlements", "relayer_address", "character varying", "varchar", true, 42),
  requiredSchemaColumn("x402_fee_split_settlements", "relayer_nonce", "numeric", "numeric", true, null, 78, 0),
  requiredSchemaColumn("x402_fee_split_settlements", "transaction_plan", "jsonb", "jsonb", true),
  requiredSchemaColumn("x402_fee_split_settlements", "encrypted_signed_transaction", "character varying", "varchar", true, 16384),
  requiredSchemaColumn("x402_fee_split_settlements", "prepared_at", "timestamp with time zone", "timestamptz", true),
  requiredSchemaColumn("x402_fee_split_settlements", "gas_cost_raw", "numeric", "numeric", true, null, 78, 0),
  requiredSchemaColumn("x402_fee_split_settlements", "total_fee_reserve_raw", "numeric", "numeric", true, null, 78, 0),
  requiredSchemaColumn("x402_fee_split_settlements", "actual_l2_fee_raw", "numeric", "numeric", true, null, 78, 0),
  requiredSchemaColumn("x402_fee_split_settlements", "actual_l1_fee_raw", "numeric", "numeric", true, null, 78, 0),
  requiredSchemaColumn("x402_fee_split_settlements", "actual_operator_fee_raw", "numeric", "numeric", true, null, 78, 0),
  requiredSchemaColumn("x402_fee_split_settlements", "actual_total_fee_raw", "numeric", "numeric", true, null, 78, 0),
  requiredSchemaColumn("x402_fee_split_reconciliation_leases", "lease_key", "character varying", "varchar", false, 32),
  requiredSchemaColumn("x402_fee_split_reconciliation_leases", "owner_token", "uuid", "uuid", false),
  requiredSchemaColumn("x402_fee_split_reconciliation_leases", "lease_expires_at", "timestamp with time zone", "timestamptz", false),
  requiredSchemaColumn("x402_fee_split_reconciliation_leases", "updated_at", "timestamp with time zone", "timestamptz", false, null, null, null, "now()"),
];

const REQUIRED_PRODUCTION_X402_V2_SCHEMA_UNIQUE_INDEXES = [
  ["x402_fee_split_settlements", "x402_fee_split_settlements_fingerprint_unique", ["fingerprint"], null],
  ["x402_fee_split_settlements", "x402_fee_split_settlements_tx_hash_unique", ["transaction_hash"], "transaction_hash IS NOT NULL"],
  ["x402_fee_split_settlements", "x402_fee_split_settlements_relayer_nonce_unique", ["transaction_chain_id", "relayer_address", "relayer_nonce"], "relayer_nonce IS NOT NULL"],
] as const;

const REQUIRED_PRODUCTION_X402_V2_SCHEMA_CONSTRAINTS = [
  ["x402_fee_split_settlements", "x402_fee_split_settlements_pkey", "p", "PRIMARY KEY (id)"],
  ["x402_fee_split_settlements", "x402_fee_split_settlements_status_check", "c", "CHECK (status::text = ANY (ARRAY['reserved'::character varying, 'prepared'::character varying, 'submitted'::character varying, 'confirmed'::character varying, 'failed'::character varying, 'unknown'::character varying]::text[]))"],
  ["x402_fee_split_settlements", "x402_fee_split_settlements_fingerprint_check", "c", "CHECK (fingerprint::text ~ '^[a-fA-F0-9]{64}$'::text AND request_hash::text ~ '^[a-fA-F0-9]{64}$'::text)"],
  ["x402_fee_split_settlements", "x402_fee_split_settlements_address_check", "c", "CHECK (payer_address::text ~ '^0x[a-fA-F0-9]{40}$'::text AND seller_address::text ~ '^0x[a-fA-F0-9]{40}$'::text AND fee_recipient_address::text ~ '^0x[a-fA-F0-9]{40}$'::text AND token_address::text ~ '^0x[a-fA-F0-9]{40}$'::text AND splitter_address::text ~ '^0x[a-fA-F0-9]{40}$'::text)"],
  ["x402_fee_split_settlements", "x402_fee_split_settlements_hash_check", "c", "CHECK (quote_id::text ~ '^0x[a-fA-F0-9]{64}$'::text AND resource_hash::text ~ '^0x[a-fA-F0-9]{64}$'::text AND policy_hash::text ~ '^0x[a-fA-F0-9]{64}$'::text AND (transaction_hash IS NULL OR transaction_hash::text ~ '^0x[a-fA-F0-9]{64}$'::text))"],
  ["x402_fee_split_settlements", "x402_fee_split_settlements_amount_check", "c", "CHECK (gross_raw > 0::numeric AND fee_bps >= 0 AND fee_bps <= 10000)"],
  ["x402_fee_split_settlements", "x402_fee_split_settlements_receipt_check", "c", "CHECK ((receipt_block_number IS NULL OR receipt_block_number >= 0::numeric) AND (receipt_block_hash IS NULL OR receipt_block_hash::text ~ '^0x[a-fA-F0-9]{64}$'::text))"],
  ["x402_fee_split_settlements", "x402_fee_split_settlements_outbox_version_check", "c", "CHECK (outbox_version IS NULL OR outbox_version = 1)"],
  ["x402_fee_split_settlements", "x402_fee_split_settlements_relayer_plan_check", "c", "CHECK ((transaction_chain_id IS NULL OR transaction_chain_id > 0::numeric) AND (relayer_address IS NULL OR relayer_address::text ~ '^0x[a-fA-F0-9]{40}$'::text) AND (relayer_nonce IS NULL OR relayer_nonce >= 0::numeric) AND (outbox_version <> 1 OR transaction_hash IS NULL OR transaction_chain_id IS NOT NULL AND relayer_address IS NOT NULL AND relayer_nonce IS NOT NULL AND transaction_plan IS NOT NULL))"],
  ["x402_fee_split_settlements", "x402_fee_split_settlements_prepared_outbox_check", "c", "CHECK (status::text <> 'prepared'::text OR outbox_version = 1 AND transaction_hash IS NOT NULL AND encrypted_signed_transaction IS NOT NULL AND prepared_at IS NOT NULL)"],
  ["x402_fee_split_settlements", "x402_fee_split_settlements_gas_cost_check", "c", "CHECK (gas_cost_raw IS NULL OR gas_cost_raw >= 0::numeric)"],
  ["x402_fee_split_settlements", "x402_fee_split_settlements_total_fee_reserve_check", "c", "CHECK (total_fee_reserve_raw IS NULL OR total_fee_reserve_raw > 0::numeric)"],
  ["x402_fee_split_settlements", "x402_fee_split_settlements_actual_fee_components_check", "c", "CHECK (actual_l2_fee_raw IS NULL AND actual_l1_fee_raw IS NULL AND actual_operator_fee_raw IS NULL AND actual_total_fee_raw IS NULL OR actual_l2_fee_raw IS NOT NULL AND actual_l1_fee_raw IS NOT NULL AND actual_operator_fee_raw IS NOT NULL AND actual_total_fee_raw IS NOT NULL AND actual_l2_fee_raw > 0::numeric AND actual_l1_fee_raw >= 0::numeric AND actual_operator_fee_raw >= 0::numeric AND actual_total_fee_raw > 0::numeric AND actual_total_fee_raw = (actual_l2_fee_raw + actual_l1_fee_raw + actual_operator_fee_raw))"],
  ["x402_fee_split_reconciliation_leases", "x402_fee_split_reconciliation_leases_pkey", "p", "PRIMARY KEY (lease_key)"],
  ["x402_fee_split_reconciliation_leases", "x402_fee_split_reconciliation_leases_singleton_key_check", "c", "CHECK (lease_key::text = 'global'::text)"],
] as const;

const sqlTextLiteral = (value: string): string => `'${value.replaceAll("'", "''")}'`;

const REQUIRED_PRODUCTION_X402_V2_SCHEMA_VALUES = REQUIRED_PRODUCTION_X402_V2_SCHEMA_COLUMNS
  .map(([tableName, columnName]) => `(${sqlTextLiteral(tableName)}, ${sqlTextLiteral(columnName)})`)
  .join(",\n    ");

const REQUIRED_PRODUCTION_X402_V2_SCHEMA_DEFINITION_VALUES = REQUIRED_PRODUCTION_X402_V2_SCHEMA_COLUMNS
  .map(([tableName, columnName, dataType, udtName, isNullable, characterMaximumLength, numericPrecision, numericScale, columnDefault]) =>
    `(${sqlTextLiteral(tableName)}, ${sqlTextLiteral(columnName)}, ${sqlTextLiteral(dataType)}, ${sqlTextLiteral(udtName)}, ` +
    `${isNullable ? "TRUE" : "FALSE"}, ${characterMaximumLength ?? "NULL::integer"}, ` +
    `${numericPrecision ?? "NULL::integer"}, ${numericScale ?? "NULL::integer"}, ` +
    `${columnDefault === null ? "NULL::text" : sqlTextLiteral(columnDefault)})`)
  .join(",\n    ");

const REQUIRED_PRODUCTION_X402_V2_SCHEMA_INDEX_VALUES = REQUIRED_PRODUCTION_X402_V2_SCHEMA_UNIQUE_INDEXES
  .map(([tableName, indexName, keyColumns, predicate]) =>
    `(${sqlTextLiteral(tableName)}, ${sqlTextLiteral(indexName)}, ARRAY[${keyColumns.map(sqlTextLiteral).join(", ")}]::text[], ${predicate === null ? "NULL" : sqlTextLiteral(predicate)})`
  )
  .join(",\n    ");

const REQUIRED_PRODUCTION_X402_V2_SCHEMA_CONSTRAINT_VALUES = REQUIRED_PRODUCTION_X402_V2_SCHEMA_CONSTRAINTS
  .map(([tableName, constraintName, constraintType, definition]) =>
    `(${sqlTextLiteral(tableName)}, ${sqlTextLiteral(constraintName)}, ${sqlTextLiteral(constraintType)}, ${sqlTextLiteral(definition)})`)
  .join(",\n    ");

const PRODUCTION_X402_V2_SCHEMA_READINESS_QUERY = `
  WITH required_columns (table_name, column_name) AS (
    VALUES ${REQUIRED_PRODUCTION_X402_V2_SCHEMA_VALUES}
  ), required_column_definitions (
    table_name, column_name, data_type, udt_name, is_nullable,
    character_maximum_length, numeric_precision, numeric_scale, column_default
  ) AS (
    VALUES ${REQUIRED_PRODUCTION_X402_V2_SCHEMA_DEFINITION_VALUES}
  ), required_unique_indexes (table_name, index_name, key_columns, predicate) AS (
    VALUES ${REQUIRED_PRODUCTION_X402_V2_SCHEMA_INDEX_VALUES}
  ), required_constraints (table_name, constraint_name, constraint_type, constraint_definition) AS (
    VALUES ${REQUIRED_PRODUCTION_X402_V2_SCHEMA_CONSTRAINT_VALUES}
  )
  SELECT required.table_name, required.column_name
    FROM required_columns AS required
   WHERE NOT EXISTS (
     SELECT 1
       FROM information_schema.columns AS installed
      WHERE installed.table_schema = current_schema()
        AND installed.table_name = required.table_name
        AND installed.column_name = required.column_name
   )
  UNION ALL
  SELECT required.table_name, required.column_name
    FROM required_column_definitions AS required
    LEFT JOIN information_schema.columns AS installed
      ON installed.table_schema = current_schema()
     AND installed.table_name = required.table_name
     AND installed.column_name = required.column_name
   WHERE installed.column_name IS NULL
      OR installed.data_type IS DISTINCT FROM required.data_type
      OR installed.udt_name IS DISTINCT FROM required.udt_name
      OR (installed.is_nullable = 'YES') IS DISTINCT FROM required.is_nullable
      OR installed.character_maximum_length IS DISTINCT FROM required.character_maximum_length
      OR installed.numeric_precision IS DISTINCT FROM required.numeric_precision
      OR installed.numeric_scale IS DISTINCT FROM required.numeric_scale
      OR installed.column_default IS DISTINCT FROM required.column_default
  UNION ALL
  SELECT required.table_name, required.index_name
    FROM required_unique_indexes AS required
   WHERE NOT EXISTS (
     SELECT 1
       FROM pg_catalog.pg_class AS table_rel
       JOIN pg_catalog.pg_namespace AS table_ns ON table_ns.oid = table_rel.relnamespace
       JOIN pg_catalog.pg_index AS installed ON installed.indrelid = table_rel.oid
       JOIN pg_catalog.pg_class AS index_rel ON index_rel.oid = installed.indexrelid
       JOIN pg_catalog.pg_am AS index_am ON index_am.oid = index_rel.relam
      WHERE table_ns.nspname = current_schema()
        AND table_rel.relname = required.table_name
        AND index_rel.relname = required.index_name
        AND index_am.amname = 'btree'
        AND installed.indisunique
        AND installed.indisvalid
        AND installed.indisready
        AND installed.indimmediate
        AND installed.indnkeyatts = cardinality(required.key_columns)
        AND installed.indnatts = cardinality(required.key_columns)
        AND ARRAY(
          SELECT attribute.attname::text
            FROM unnest(installed.indkey) WITH ORDINALITY AS key_column(attnum, ordinal)
            JOIN pg_catalog.pg_attribute AS attribute
              ON attribute.attrelid = installed.indrelid
             AND attribute.attnum = key_column.attnum
           WHERE key_column.ordinal <= installed.indnkeyatts
           ORDER BY key_column.ordinal
        ) = required.key_columns
        AND pg_catalog.pg_get_expr(installed.indpred, installed.indrelid, true)
          IS NOT DISTINCT FROM required.predicate
   )
  UNION ALL
  SELECT required.table_name, required.constraint_name
    FROM required_constraints AS required
   WHERE NOT EXISTS (
     SELECT 1
       FROM pg_catalog.pg_constraint AS installed
       JOIN pg_catalog.pg_class AS table_rel ON table_rel.oid = installed.conrelid
       JOIN pg_catalog.pg_namespace AS table_ns ON table_ns.oid = table_rel.relnamespace
      WHERE table_ns.nspname = current_schema()
        AND table_rel.relname = required.table_name
        AND installed.conname = required.constraint_name
        AND installed.contype = required.constraint_type
        AND installed.convalidated
        AND pg_catalog.pg_get_constraintdef(installed.oid, true) = required.constraint_definition
   )
`;

export type ProductionX402V2SchemaQuery = (statement: string) => Promise<unknown[]>;

/** Uses only read-only catalog metadata and never exposes the underlying DB error. */
export async function assertProductionX402V2SchemaReady(query: ProductionX402V2SchemaQuery): Promise<void> {
  try {
    const missingColumns = await query(PRODUCTION_X402_V2_SCHEMA_READINESS_QUERY);
    if (Array.isArray(missingColumns) && missingColumns.length === 0) return;
  } catch {
    // Do not surface driver errors, which may include connection details or credentials.
  }
  throw new Error("Production x402 v2 database schema is not ready");
}

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name]?.trim();
  if (!value) throw new Error(`${name} is required when Production x402 v2 is enabled`);
  return value;
}

function strictAddress(value: string, name: string): Address {
  if (!ADDRESS_PATTERN.test(value) || !isAddress(value, { strict: true }) || /^0x0{40}$/i.test(value)) {
    throw new Error(`${name} must be a checksummed 20-byte EVM address`);
  }
  return value as Address;
}

function privateKey(value: string, name: string): Hex {
  if (!PRIVATE_KEY_PATTERN.test(value)) throw new Error(`${name} must be a 32-byte hex private key`);
  const scalar = BigInt(value);
  if (scalar <= 0n || scalar >= SECP256K1_ORDER) throw new Error(`${name} is outside the secp256k1 scalar range`);
  return value as Hex;
}

function positiveInteger(env: NodeJS.ProcessEnv, name: string, maximum: number): number {
  const raw = required(env, name);
  if (!/^[1-9][0-9]*$/.test(raw)) throw new Error(`${name} must be a positive integer`);
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value > maximum) throw new Error(`${name} is outside the allowed range`);
  return value;
}

function positiveEtherWeiAmount(env: NodeJS.ProcessEnv, name: string): bigint {
  const raw = required(env, name);
  if (!/^(?:0|[1-9][0-9]*)(?:\.[0-9]{1,18})?$/.test(raw)) {
    throw new Error(`${name} must be a positive ETH amount with at most 18 decimals`);
  }
  const value = parseUnits(raw, 18);
  if (value <= 0n) throw new Error(`${name} must be a positive ETH amount`);
  if (value >= 10n ** 78n) {
    throw new Error(`${name} is outside the supported positive wei range`);
  }
  return value;
}

function httpsRpcUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("X402_V2_PRODUCTION_RPC_URL must be an HTTPS URL");
  }
  if (url.protocol !== "https:" || isLoopbackOrLegacyIpv4Host(url.hostname) || url.username || url.password) {
    throw new Error("X402_V2_PRODUCTION_RPC_URL must be an HTTPS URL and must not contain URL user-info");
  }
  return url.toString();
}

function tlsDatabaseUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("DATABASE_URL must be a TLS PostgreSQL URL for Production x402 v2");
  }
  const sslModes = url.searchParams.getAll("sslmode").map((mode) => mode.toLowerCase());
  if (
    (url.protocol !== "postgres:" && url.protocol !== "postgresql:") ||
    !url.hostname || isLoopbackOrLegacyIpv4Host(url.hostname) ||
    sslModes.length !== 1 || sslModes[0] !== "verify-full"
  ) {
    throw new Error("DATABASE_URL must use remote PostgreSQL with exactly one sslmode=verify-full parameter");
  }
  return value;
}

function sameAddress(left: string, right: string): boolean {
  return left.toLowerCase() === right.toLowerCase();
}

function assertDistinctRoles(addresses: readonly Address[]): void {
  const unique = new Set(addresses.map((address) => address.toLowerCase()));
  if (unique.size !== addresses.length) {
    throw new Error("Production x402 wallet and payout addresses must be unique");
  }
}

function loadFeeRate(env: NodeJS.ProcessEnv): number {
  const raw = required(env, "X402_V2_PRODUCTION_FEE_BPS");
  if (!/^[1-9][0-9]{0,3}$/.test(raw)) {
    throw new Error("X402_V2_PRODUCTION_FEE_BPS must be an integer from 1 through 1000");
  }
  const feeBps = Number(raw);
  if (feeBps > 1_000) throw new Error("X402_V2_PRODUCTION_FEE_BPS exceeds the contract's 10% cap");
  return feeBps;
}

function loadPrice(env: NodeJS.ProcessEnv): string {
  const raw = required(env, "X402_V2_PRODUCTION_PRICE_USDC");
  if (!/^\d+(?:\.\d{1,6})?$/.test(raw) || parseUnits(raw, 6) <= 0n) {
    throw new Error("X402_V2_PRODUCTION_PRICE_USDC must be a positive USDC amount with at most six decimals");
  }
  return `$${raw} USDC`;
}

/** Disabled unless the explicit Production switch is true; never falls back to test or local settings. */
export function loadProductionX402V2Config(
  env: NodeJS.ProcessEnv = process.env,
): ProductionX402V2Config | undefined {
  if (env.X402_V2_PRODUCTION_ENABLED !== "true") return undefined;
  if (env.NODE_ENV !== "production") throw new Error("Production x402 v2 requires NODE_ENV=production");
  if (env.X402_V2_LOCAL_ENABLED === "true") {
    throw new Error("Local and Production x402 v2 cannot be enabled together");
  }
  if (env.X402_V2_PRODUCTION_NETWORK && env.X402_V2_PRODUCTION_NETWORK !== BASE_MAINNET_X402_V2_NETWORK) {
    throw new Error(`Production x402 v2 supports only ${BASE_MAINNET_X402_V2_NETWORK}`);
  }

  const rpcUrl = httpsRpcUrl(required(env, "X402_V2_PRODUCTION_RPC_URL"));
  const databaseUrl = tlsDatabaseUrl(required(env, "DATABASE_URL"));
  const configuredAsset = env.X402_V2_PRODUCTION_USDC_ADDRESS?.trim();
  if (configuredAsset && (!isAddress(configuredAsset, { strict: true }) ||
      !sameAddress(configuredAsset, BASE_MAINNET_USDC_ADDRESS))) {
    throw new Error("Production x402 v2 is pinned to the verified Base Mainnet USDC address");
  }
  const splitter = strictAddress(required(env, "X402_V2_PRODUCTION_SPLITTER_ADDRESS"), "X402_V2_PRODUCTION_SPLITTER_ADDRESS");
  const splitterCodeHashRaw = required(env, "X402_V2_PRODUCTION_SPLITTER_CODE_HASH");
  if (!HASH_PATTERN.test(splitterCodeHashRaw) || /^0x0{64}$/i.test(splitterCodeHashRaw)) {
    throw new Error("X402_V2_PRODUCTION_SPLITTER_CODE_HASH must be a non-zero 32-byte hash");
  }
  const splitterCodeHash = splitterCodeHashRaw as Hex;
  const seller = strictAddress(required(env, "X402_V2_PRODUCTION_SELLER_ADDRESS"), "X402_V2_PRODUCTION_SELLER_ADDRESS");
  const treasury = strictAddress(required(env, "X402_V2_PRODUCTION_TREASURY_ADDRESS"), "X402_V2_PRODUCTION_TREASURY_ADDRESS");
  const quoteSignerAddress = strictAddress(required(env, "X402_V2_PRODUCTION_QUOTE_SIGNER_ADDRESS"), "X402_V2_PRODUCTION_QUOTE_SIGNER_ADDRESS");
  const relayerAddress = strictAddress(required(env, "X402_V2_PRODUCTION_RELAYER_ADDRESS"), "X402_V2_PRODUCTION_RELAYER_ADDRESS");
  const pauseGuardian = strictAddress(required(env, "X402_V2_PRODUCTION_PAUSE_GUARDIAN_ADDRESS"), "X402_V2_PRODUCTION_PAUSE_GUARDIAN_ADDRESS");
  assertDistinctRoles([seller, treasury, quoteSignerAddress, relayerAddress, pauseGuardian]);

  const quoteSignerKey = privateKey(required(env, "X402_V2_PRODUCTION_QUOTE_SIGNER_PRIVATE_KEY"), "X402_V2_PRODUCTION_QUOTE_SIGNER_PRIVATE_KEY");
  const relayerKey = privateKey(required(env, "X402_V2_PRODUCTION_RELAYER_PRIVATE_KEY"), "X402_V2_PRODUCTION_RELAYER_PRIVATE_KEY");
  if (quoteSignerKey.toLowerCase() === relayerKey.toLowerCase()) {
    throw new Error("Production x402 quote signer and relayer must use separate keys");
  }
  const quoteSigner = privateKeyToAccount(quoteSignerKey);
  const relayer = privateKeyToAccount(relayerKey);
  if (!sameAddress(quoteSigner.address, quoteSignerAddress)) {
    throw new Error("Production x402 quote signer private key does not match its configured public address");
  }
  if (!sameAddress(relayer.address, relayerAddress)) {
    throw new Error("Production x402 relayer private key does not match its configured public address");
  }

  const legacyKeys = [
    env.X402_FACILITATOR_PRIVATE_KEY,
    env.X402_LIVE_FACILITATOR_PRIVATE_KEY,
    env.X402_TEST_FACILITATOR_PRIVATE_KEY,
  ].filter((value): value is string => Boolean(value));
  if (legacyKeys.some((key) => key.toLowerCase() === quoteSignerKey.toLowerCase() || key.toLowerCase() === relayerKey.toLowerCase())) {
    throw new Error("Production x402 signing keys must not reuse existing facilitator keys");
  }
  const encryptionKeys = Object.entries(env)
    .filter(([name]) => name.startsWith("X402_V2_SIGNED_TX_KEY_") || name === "X402_V2_SIGNED_TX_LEGACY_V1_KEY")
    .map(([, value]) => value?.trim().toLowerCase())
    .filter((value): value is string => Boolean(value));
  if (encryptionKeys.some((key) => key === quoteSignerKey.toLowerCase() || key === relayerKey.toLowerCase())) {
    throw new Error("Production x402 encryption keys must be distinct from all signing keys");
  }
  const signedTransactionCipher = createKeyringSignedTransactionCipherFromEnv(env);

  const feeBps = loadFeeRate(env);
  const price = loadPrice(env);
  const confirmationsRequired = positiveInteger(env, "X402_V2_PRODUCTION_CONFIRMATIONS_REQUIRED", 100_000);
  const finalityTimeoutMs = positiveInteger(env, "X402_V2_PRODUCTION_FINALITY_TIMEOUT_MS", 120_000);
  const maxDailySettlements = positiveInteger(env, "X402_V2_PRODUCTION_MAX_DAILY_SETTLEMENTS", 100_000);
  const maxDailyGasWei = positiveEtherWeiAmount(env, "X402_V2_PRODUCTION_MAX_DAILY_GAS_ETH");
  const maxGasPerSettlementWei = positiveEtherWeiAmount(env, "X402_V2_PRODUCTION_MAX_GAS_PER_SETTLEMENT_ETH");
  const maxDailyTotalFeeWei = positiveEtherWeiAmount(env, "X402_V2_PRODUCTION_MAX_DAILY_TOTAL_FEE_ETH");
  const maxTotalFeePerSettlementWei = positiveEtherWeiAmount(env, "X402_V2_PRODUCTION_MAX_TOTAL_FEE_PER_SETTLEMENT_ETH");
  if (maxGasPerSettlementWei > maxDailyGasWei) {
    throw new Error("X402_V2_PRODUCTION_MAX_GAS_PER_SETTLEMENT_ETH must not exceed the daily gas budget");
  }
  if (maxTotalFeePerSettlementWei > maxDailyTotalFeeWei) {
    throw new Error("X402_V2_PRODUCTION_MAX_TOTAL_FEE_PER_SETTLEMENT_ETH must not exceed the daily total fee budget");
  }

  return {
    network: BASE_MAINNET_X402_V2_NETWORK,
    chainId: 8453,
    rpcUrl,
    databaseUrl,
    asset: BASE_MAINNET_USDC_ADDRESS,
    splitter,
    splitterCodeHash,
    seller,
    treasury,
    quoteSignerAddress,
    relayerAddress,
    pauseGuardian,
    quoteSigner,
    relayer,
    signedTransactionCipher,
    assetDomainName: "USD Coin",
    price,
    feeBps,
    confirmationsRequired,
    finalityTimeoutMs,
    maxDailySettlements,
    maxDailyGasWei,
    maxGasPerSettlementWei,
    maxDailyTotalFeeWei,
    maxTotalFeePerSettlementWei,
  };
}

function assertPresentCode(code: Hex | undefined, label: string): asserts code is Hex {
  if (!code || code === "0x") throw new Error(`Production x402 startup check failed: ${label} has no contract code`);
}

async function readContract(
  reader: ProductionX402V2ChainReader,
  address: Address,
  abi: readonly unknown[],
  functionName: string,
): Promise<unknown> {
  try {
    return await reader.readContract({ address, abi, functionName });
  } catch {
    throw new Error(`Production x402 startup check failed: could not read ${functionName}`);
  }
}

/** Read-only Base Mainnet startup gate; does not submit transactions or modify chain state. */
export async function assertProductionX402V2OnchainReady(
  config: ProductionX402V2Config,
  reader: ProductionX402V2ChainReader,
): Promise<void> {
  let chainId: number;
  try {
    chainId = await reader.getChainId();
  } catch {
    throw new Error("Production x402 startup check failed: Base Mainnet RPC chain ID is unavailable");
  }
  if (chainId !== config.chainId) {
    throw new Error(`Production x402 requires Base Mainnet chain ID ${config.chainId}`);
  }

  let finalizedBlock: { number: bigint | null; hash: Hex | null } | null;
  try {
    finalizedBlock = await reader.getBlock({ blockTag: "finalized" });
  } catch {
    throw new Error("Production x402 startup check failed: Base finalized block tag is unavailable");
  }
  if (!finalizedBlock || typeof finalizedBlock.number !== "bigint" || finalizedBlock.number < 0n ||
    typeof finalizedBlock.hash !== "string" || !HASH_PATTERN.test(finalizedBlock.hash)) {
    throw new Error("Production x402 startup check failed: Base finalized block tag is invalid");
  }

  let tokenCode: Hex | undefined;
  let splitterCode: Hex | undefined;
  try {
    [tokenCode, splitterCode] = await Promise.all([
      reader.getBytecode({ address: config.asset }),
      reader.getBytecode({ address: config.splitter }),
    ]);
  } catch {
    throw new Error("Production x402 startup check failed: contract bytecode could not be read");
  }
  assertPresentCode(tokenCode, "Base USDC");
  assertPresentCode(splitterCode, "fee splitter");
  if (keccak256(splitterCode).toLowerCase() !== config.splitterCodeHash.toLowerCase()) {
    throw new Error("Production x402 fee splitter runtime code hash does not match the pinned hash");
  }

  const [tokenName, tokenSymbol, tokenDecimals, splitterUsdc, quoteSigner, feeRecipient, pauseGuardian, paused] = await Promise.all([
    readContract(reader, config.asset, TOKEN_ABI, "name"),
    readContract(reader, config.asset, TOKEN_ABI, "symbol"),
    readContract(reader, config.asset, TOKEN_ABI, "decimals"),
    readContract(reader, config.splitter, SPLITTER_CONFIG_ABI, "usdc"),
    readContract(reader, config.splitter, SPLITTER_CONFIG_ABI, "quoteSigner"),
    readContract(reader, config.splitter, SPLITTER_CONFIG_ABI, "feeRecipient"),
    readContract(reader, config.splitter, SPLITTER_CONFIG_ABI, "pauseGuardian"),
    readContract(reader, config.splitter, SPLITTER_CONFIG_ABI, "paused"),
  ]);

  if (tokenName !== "USD Coin" || tokenSymbol !== "USDC" || Number(tokenDecimals) !== 6) {
    throw new Error("Production x402 Base USDC identity check failed");
  }
  if (!sameAddress(String(splitterUsdc), config.asset)) {
    throw new Error("Production x402 splitter USDC getter does not match the Base USDC asset");
  }
  if (!sameAddress(String(quoteSigner), config.quoteSignerAddress)) {
    throw new Error("Production x402 splitter quoteSigner getter does not match configuration");
  }
  if (!sameAddress(String(feeRecipient), config.treasury)) {
    throw new Error("Production x402 splitter feeRecipient getter does not match the Treasury address");
  }
  if (!sameAddress(String(pauseGuardian), config.pauseGuardian)) {
    throw new Error("Production x402 splitter pauseGuardian getter does not match configuration");
  }
  if (paused !== false) throw new Error("Production x402 fee splitter must not be paused");
}
