import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import type { SettleResponse } from "@x402/core/types";
import {
  createPublicClient,
  createWalletClient,
  decodeEventLog,
  defineChain,
  encodeAbiParameters,
  encodeEventTopics,
  http,
  keccak256,
  type Abi,
  type Address,
  type Hex,
  type Log,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  hashFeeQuote,
  hashPolicy,
  hashResourceUrl,
  makeAuthorizationNonce,
  randomQuoteSalt,
  RECEIVE_WITH_AUTHORIZATION_TYPES,
  signFeeQuote,
  USDC_EIP712_VERSION,
  type FeeQuote,
} from "@netthouse/sdk/x402-v2";
import {
  createViemFeeSplitChainClient,
  NETTHOUSE_FEE_SPLITTER_ABI,
  type FeeSplitChainClient,
  type FeeSplitTransactionPlan,
  type SplitterReceipt,
} from "../src/x402/v2/contract-adapter.js";
import { reconcileFeeSplitSettlements } from "../src/x402/v2/reconciliation.js";
import {
  createFeeSplitReconciliationLeaseStore,
  type FeeSplitReconciliationLeaseStore,
} from "../src/x402/v2/reconciliation-lease-store.js";
import { createKeyringSignedTransactionCipher } from "../src/x402/v2/signed-transaction-keyring.js";
import {
  createFeeSplitSettlementDbStore,
  type FeeSplitSettlementSqlClient,
} from "../src/x402/v2/settlement-db-store.js";
import { assertProductionX402V2SchemaReady } from "../src/x402/v2/production-config.js";
import type { FeeSplitCall } from "../src/x402/v2/fee-split-facilitator.js";
import type { FeeSplitSettlementRecord, FeeSplitSettlementStore } from "../src/x402/v2/settlement-store.js";
import {
  BUYER_ACCOUNT,
  FEE_RECIPIENT_ACCOUNT,
  NETWORK,
  NOW,
  QUOTE_ACCOUNT,
  RELAYER_ACCOUNT,
  SELLER_ACCOUNT,
  SPLITTER,
  makeFeeQuoteEnvelope,
} from "./fixtures/x402-v2.js";
import { requireLocalPostgresTestUrl } from "./postgres/x402-postgres-test-config.js";

const DATABASE_URL = requireLocalPostgresTestUrl();
const API_ROOT = fileURLToPath(new URL("..", import.meta.url));
const REPO_ROOT = resolve(fileURLToPath(new URL("../../../", import.meta.url)));
const CRASH_WRITER = fileURLToPath(new URL("./postgres/x402-postgres-crash-writer.ts", import.meta.url));
const ANVIL_CRASH_WRITER = fileURLToPath(new URL("./postgres/x402-postgres-anvil-crash-writer.ts", import.meta.url));
const MIGRATIONS = [
  fileURLToPath(new URL("../../../packages/db/drizzle/0015_x402_fee_split_settlement_ledger.sql", import.meta.url)),
  fileURLToPath(new URL("../../../packages/db/drizzle/0016_x402_fee_split_signed_outbox.sql", import.meta.url)),
  fileURLToPath(new URL("../../../packages/db/drizzle/0017_x402_fee_split_reconciliation_lease.sql", import.meta.url)),
  fileURLToPath(new URL("../../../packages/db/drizzle/0018_x402_fee_split_budget_columns.sql", import.meta.url)),
  fileURLToPath(new URL("../../../packages/db/drizzle/0019_x402_fee_split_actual_fee_accounting.sql", import.meta.url)),
];
const RUN_POSTGRES_ANVIL_CRASH_TEST = process.env.X402_POSTGRES_ANVIL_E2E === "1";
const ANVIL_DEVELOPMENT_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80" as const;
const ANVIL_RELAYER_ACCOUNT = privateKeyToAccount(ANVIL_DEVELOPMENT_KEY);
const TEST_GROSS = 50_000n;
const BUYER_MINT = 1_000_000n;
const LOCAL_RESOURCE_URL = "http://localhost/x402/v2/local/market-data";
const SERIALIZED_A = "0x1234567890abcdef" as Hex;
const SERIALIZED_B = "0xfedcba0987654321" as Hex;
const HASH_A = keccak256(SERIALIZED_A);
const HASH_B = keccak256(SERIALIZED_B);
const BLOCK_HASH = `0x${"e".repeat(64)}` as Hex;
const FINALITY_READER = {
  getCurrentBlockNumber: async () => 1_000n,
  getBlockHash: async (_blockNumber: bigint) => BLOCK_HASH,
};
const TEST_CIPHER = createKeyringSignedTransactionCipher({
  activeKeyId: "postgres-test",
  keys: { "postgres-test": `0x${"4".repeat(64)}` as Hex },
});
const LEGACY_FINGERPRINT = "a".repeat(64);
const LEGACY_REQUEST_HASH = "b".repeat(64);

type PostgresClient = ReturnType<typeof postgres>;
let sql: PostgresClient | undefined;
let store: FeeSplitSettlementStore | undefined;
let leaseStore: FeeSplitReconciliationLeaseStore | undefined;

function openSql(): PostgresClient {
  return postgres(DATABASE_URL, {
    max: 32,
    connect_timeout: 5,
    idle_timeout: 5,
    prepare: false,
  });
}

function getStore(): FeeSplitSettlementStore {
  if (!store) throw new Error("PostgreSQL store is not initialized");
  return store;
}

function getLeaseStore(): FeeSplitReconciliationLeaseStore {
  if (!leaseStore) throw new Error("PostgreSQL reconciliation lease store is not initialized");
  return leaseStore;
}

async function closeSql(): Promise<void> {
  if (!sql) return;
  const client = sql;
  sql = undefined;
  store = undefined;
  leaseStore = undefined;
  await client.end({ timeout: 5 });
}

async function reopenSql(): Promise<void> {
  sql = openSql();
  store = createFeeSplitSettlementDbStore(sql as unknown as FeeSplitSettlementSqlClient);
  leaseStore = createFeeSplitReconciliationLeaseStore(sql as unknown as FeeSplitSettlementSqlClient);
}

async function makeCall(): Promise<FeeSplitCall> {
  const envelope = await makeFeeQuoteEnvelope();
  const quoteId = hashFeeQuote(envelope.quote);
  return {
    network: NETWORK,
    quote: envelope.quote,
    quoteId,
    quoteSignature: envelope.quoteSignature as Hex,
    authorization: {
      from: BUYER_ACCOUNT.address,
      to: SPLITTER,
      value: envelope.quote.gross,
      validAfter: "100",
      validBefore: String(Number(envelope.quote.expiry) - 1),
      nonce: makeAuthorizationNonce(quoteId),
    },
    buyerSignature: `0x${"b".repeat(130)}` as Hex,
  };
}

async function makeLocalAnvilCall(token: Address, splitter: Address): Promise<FeeSplitCall> {
  const template = (await makeFeeQuoteEnvelope()).quote;
  const quote: FeeQuote = {
    ...template,
    seller: SELLER_ACCOUNT.address,
    feeRecipient: FEE_RECIPIENT_ACCOUNT.address,
    feeBps: 500,
    gross: TEST_GROSS.toString(),
    token,
    chainId: "31337",
    splitter,
    resourceHash: hashResourceUrl(LOCAL_RESOURCE_URL),
    policyHash: hashPolicy("local-postgres-anvil-crash", 1),
    expiry: String(NOW + 300),
    salt: randomQuoteSalt(),
  };
  const envelope = await signFeeQuote(quote, QUOTE_ACCOUNT);
  const quoteId = hashFeeQuote(envelope.quote);
  const authorization = {
    from: BUYER_ACCOUNT.address,
    to: splitter,
    value: quote.gross,
    validAfter: String(NOW - 1),
    validBefore: String(NOW + 299),
    nonce: makeAuthorizationNonce(quoteId),
  };
  const buyerSignature = await BUYER_ACCOUNT.signTypedData({
    domain: {
      name: "USD Coin",
      version: USDC_EIP712_VERSION,
      chainId: 31337,
      verifyingContract: token,
    },
    types: RECEIVE_WITH_AUTHORIZATION_TYPES,
    primaryType: "ReceiveWithAuthorization",
    message: {
      from: authorization.from,
      to: authorization.to,
      value: BigInt(authorization.value),
      validAfter: BigInt(authorization.validAfter),
      validBefore: BigInt(authorization.validBefore),
      nonce: authorization.nonce,
    },
  });
  return {
    network: NETWORK,
    quote: envelope.quote,
    quoteId,
    quoteSignature: envelope.quoteSignature as Hex,
    authorization,
    buyerSignature,
  };
}

function makePlan(call: FeeSplitCall, nonce = 0, relayer = RELAYER_ACCOUNT.address, chainId = 31337): FeeSplitTransactionPlan {
  return {
    chainId,
    relayerAddress: relayer.toLowerCase(),
    nonce,
    to: SPLITTER.toLowerCase(),
    value: "0",
    dataHash: keccak256("0xabcd"),
    gas: "500000",
    type: "eip1559",
    maxFeePerGas: "1000000000",
    maxPriorityFeePerGas: "100000000",
    l1FeeReserveWei: "100000000000000",
    operatorFeeReserveWei: "100000000000000",
    totalFeeReserveWei: "700000000000000",
  };
}

type FoundryArtifact = { abi: Abi; bytecode: { object: string } };

interface StartedLocalAnvil {
  child: ChildProcess;
  rpcUrl: string;
  chain: ReturnType<typeof defineChain>;
  publicClient: ReturnType<typeof createPublicClient>;
  stderr: () => string;
}

function readFoundryArtifact(path: string): { abi: Abi; bytecode: Hex } {
  const artifactPath = resolve(REPO_ROOT, path);
  if (!existsSync(artifactPath)) throw new Error(`Missing Foundry artifact ${artifactPath}; run forge build in contracts/ first`);
  const artifact = JSON.parse(readFileSync(artifactPath, "utf8")) as FoundryArtifact;
  const object = artifact.bytecode.object;
  if (!object || object === "0x") throw new Error(`Artifact has no deployable bytecode: ${artifactPath}`);
  return { abi: artifact.abi, bytecode: (object.startsWith("0x") ? object : `0x${object}`) as Hex };
}

async function pickLoopbackPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolveListen);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Could not allocate a loopback port");
  const port = address.port;
  await new Promise<void>((resolveClose, reject) => {
    server.close((error) => error ? reject(error) : resolveClose());
  });
  return port;
}

function resolveAnvilBinary(): string {
  if (process.env.ANVIL_BIN) return process.env.ANVIL_BIN;
  const foundryBin = process.env.FOUNDRY_BIN ?? join(homedir(), ".foundry", "bin");
  const binary = join(foundryBin, process.platform === "win32" ? "anvil.exe" : "anvil");
  return existsSync(binary) ? binary : "anvil";
}

async function stopLocalAnvil(child: ChildProcess): Promise<void> {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise<void>((resolveExit) => child.once("exit", () => resolveExit()));
  child.kill("SIGTERM");
  const stopped = await Promise.race([
    exited.then(() => true),
    new Promise<boolean>((resolveTimeout) => setTimeout(() => resolveTimeout(false), 2_000)),
  ]);
  if (!stopped && child.exitCode === null && child.signalCode === null) {
    child.kill("SIGKILL");
    await Promise.race([exited, new Promise<void>((resolveTimeout) => setTimeout(resolveTimeout, 1_000))]);
  }
}

async function startLocalAnvil(): Promise<StartedLocalAnvil> {
  const port = await pickLoopbackPort();
  const rpcUrl = `http://127.0.0.1:${port}`;
  const child = spawn(resolveAnvilBinary(), [
    "--host", "127.0.0.1", "--port", String(port), "--chain-id", "31337", "--timestamp", String(NOW), "--silent",
  ], { stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
  let stderrText = "";
  let startupError: Error | undefined;
  child.stderr?.on("data", (chunk: Buffer) => { stderrText = `${stderrText}${chunk.toString("utf8")}`.slice(-4_000); });
  child.once("error", (error) => { startupError = error; });
  const chain = defineChain({
    id: 31337,
    name: "Netthouse Local Anvil",
    nativeCurrency: { name: "Anvil ETH", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [rpcUrl] } },
    testnet: true,
  });
  const publicClient = createPublicClient({ chain, transport: http(rpcUrl, { timeout: 2_000 }) });

  try {
    for (let attempt = 0; attempt < 60; attempt += 1) {
      if (startupError) throw startupError;
      if (child.exitCode !== null) throw new Error(`Anvil exited with code ${child.exitCode}`);
      try {
        if (await publicClient.getChainId() !== 31337) throw new Error("Unexpected chain ID from local Anvil");
        return { child, rpcUrl, chain, publicClient, stderr: () => stderrText };
      } catch (error) {
        if (error instanceof Error && error.message === "Unexpected chain ID from local Anvil") throw error;
        await new Promise((resolveDelay) => setTimeout(resolveDelay, 100));
      }
    }
    throw new Error(`Anvil did not become ready at ${rpcUrl}`);
  } catch (error) {
    await stopLocalAnvil(child);
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`${message}${stderrText ? `\n${stderrText}` : ""}`);
  }
}

function makeReceipt(record: FeeSplitSettlementRecord): SplitterReceipt {
  const { snapshot } = record;
  const fee = (BigInt(snapshot.gross) * BigInt(snapshot.feeBps)) / 10_000n;
  const gross = BigInt(snapshot.gross);
  const topics = encodeEventTopics({
    abi: NETTHOUSE_FEE_SPLITTER_ABI,
    eventName: "PaymentSplit",
    args: {
      payer: snapshot.payer as Address,
      seller: snapshot.seller as Address,
      feeRecipient: snapshot.feeRecipient as Address,
    },
  });
  const data = encodeAbiParameters(
    [
      { type: "address" },
      { type: "uint256" },
      { type: "uint256" },
      { type: "uint256" },
      { type: "bytes32" },
      { type: "bytes32" },
      { type: "bytes32" },
    ],
    [
      snapshot.token as Address,
      gross,
      fee,
      gross - fee,
      snapshot.quoteId as Hex,
      snapshot.resourceHash as Hex,
      snapshot.policyHash as Hex,
    ],
  );
  const log = { address: snapshot.splitter as Address, data, topics } as unknown as Log;
  return { status: "success", logs: [log], blockNumber: 123n, blockHash: BLOCK_HASH };
}

async function reserve(call: FeeSplitCall) {
  const result = await getStore().reserve(call);
  if (result.kind !== "reserved") throw new Error(`Expected a new reservation, got ${result.kind}`);
  return result;
}

async function runCrashWriter(mode: "before-prepared" | "after-prepared") {
  await closeSql();
  const child = spawnSync(process.execPath, ["--import", "tsx", CRASH_WRITER, mode], {
    cwd: API_ROOT,
    env: {
      ...process.env,
      X402_POSTGRES_INTEGRATION: "1",
      X402_TEST_POSTGRES_URL: DATABASE_URL,
    },
    encoding: "utf8",
    timeout: 20_000,
  });
  expect(child.error).toBeUndefined();
  expect(child.status, child.stderr || child.stdout).toBe(0);
  const output = child.stdout.trim().split(/\r?\n/).at(-1);
  if (!output) throw new Error(`Crash writer returned no metadata: ${child.stderr}`);
  const metadata = JSON.parse(output) as { fingerprint: string; requestHash: string; transaction?: Hex };
  await reopenSql();
  return metadata;
}

function runAnvilCrashWriter(call: FeeSplitCall, rpcUrl: string) {
  const child = spawnSync(process.execPath, ["--import", "tsx", ANVIL_CRASH_WRITER], {
    cwd: API_ROOT,
    env: {
      ...process.env,
      X402_POSTGRES_INTEGRATION: "1",
      X402_TEST_POSTGRES_URL: DATABASE_URL,
      X402_TEST_ANVIL_RPC_URL: rpcUrl,
      X402_TEST_FEE_SPLIT_CALL: JSON.stringify(call),
    },
    encoding: "utf8",
    timeout: 30_000,
    maxBuffer: 1_000_000,
  });
  expect(child.error).toBeUndefined();
  expect(child.status, child.stderr || child.stdout).toBe(0);
  const output = child.stdout.trim().split(/\r?\n/).at(-1);
  if (!output) throw new Error(`Anvil crash writer returned no metadata: ${child.stderr}`);
  return JSON.parse(output) as {
    fingerprint: string;
    requestHash: string;
    statusBeforeBroadcast: "prepared";
    transaction: Hex;
    outboxRawHash: Hex;
    rpcHash: Hex;
  };
}

describe("x402 fee-split outbox against isolated PostgreSQL 16", () => {
  beforeAll(async () => {
    sql = openSql();
    const existing = await sql.unsafe(
      "SELECT to_regclass('public.x402_fee_split_settlements') AS settlement_relation, to_regclass('public.x402_fee_split_reconciliation_leases') AS lease_relation",
    );
    const existingTables = existing[0] as { settlement_relation?: string | null; lease_relation?: string | null } | undefined;
    if (existingTables?.settlement_relation || existingTables?.lease_relation) {
      throw new Error("Refusing to overwrite an existing x402 settlement/lease table; use a fresh local test cluster");
    }

    for (const [index, migrationPath] of MIGRATIONS.entries()) {
      const migration = await readFile(migrationPath, "utf8");
      const statements = migration.split("--> statement-breakpoint").map((statement) => statement.trim()).filter(Boolean);
      for (const statement of statements) await sql.unsafe(statement);
      if (index === 0) {
        await sql.unsafe(
          `INSERT INTO x402_fee_split_settlements
             (fingerprint, request_hash, reservation_token, status, network, quote_id,
              payer_address, seller_address, fee_recipient_address, token_address, splitter_address,
              gross_raw, fee_bps, resource_hash, policy_hash, transaction_hash)
           VALUES ($1, $2, gen_random_uuid(), 'submitted', 'eip155:31337', $3,
                   $4, $5, $6, $7, $8, 50000, 1000, $9, $10, $11)`,
          [
            LEGACY_FINGERPRINT,
            LEGACY_REQUEST_HASH,
            `0x${"c".repeat(64)}`,
            BUYER_ACCOUNT.address,
            `0x${"1".repeat(40)}`,
            `0x${"2".repeat(40)}`,
            `0x${"3".repeat(40)}`,
            SPLITTER,
            `0x${"4".repeat(64)}`,
            `0x${"5".repeat(64)}`,
            `0x${"6".repeat(64)}`,
          ],
        );
      }
    }
    await assertProductionX402V2SchemaReady(async (statement) => {
      if (!sql) throw new Error("PostgreSQL client is not open");
      return sql.unsafe(statement);
    });
    const legacy = await sql.unsafe(
      "SELECT status, transaction_hash, outbox_version FROM x402_fee_split_settlements WHERE fingerprint = $1",
      [LEGACY_FINGERPRINT],
    );
    expect(legacy[0]).toMatchObject({ status: "submitted", transaction_hash: `0x${"6".repeat(64)}`, outbox_version: null });
    store = createFeeSplitSettlementDbStore(sql as unknown as FeeSplitSettlementSqlClient);
    leaseStore = createFeeSplitReconciliationLeaseStore(sql as unknown as FeeSplitSettlementSqlClient);
  }, 30_000);

  beforeEach(async () => {
    if (!sql) throw new Error("PostgreSQL client is not open");
    // This database is accepted only by requireLocalPostgresTestUrl and is created fresh by the runner.
    await sql.unsafe("TRUNCATE TABLE x402_fee_split_settlements, x402_fee_split_reconciliation_leases");
  });

  it("fails the startup schema gate when required indexes or constraints are missing or misdefined", async () => {
    if (!sql) throw new Error("PostgreSQL client is not open");
    const query = async (statement: string) => sql!.unsafe(statement);

    await expect(assertProductionX402V2SchemaReady(query)).resolves.toBeUndefined();
    await sql.unsafe("DROP INDEX x402_fee_split_settlements_relayer_nonce_unique");
    try {
      await expect(assertProductionX402V2SchemaReady(query)).rejects.toThrow(
        "Production x402 v2 database schema is not ready",
      );
    } finally {
      await sql.unsafe(`CREATE UNIQUE INDEX x402_fee_split_settlements_relayer_nonce_unique
        ON x402_fee_split_settlements USING btree (transaction_chain_id, relayer_address, relayer_nonce)
        WHERE relayer_nonce IS NOT NULL`);
    }

    await sql.unsafe("DROP INDEX x402_fee_split_settlements_relayer_nonce_unique");
    try {
      await sql.unsafe(`CREATE UNIQUE INDEX x402_fee_split_settlements_relayer_nonce_unique
        ON x402_fee_split_settlements USING btree (status)
        WHERE relayer_nonce IS NOT NULL`);
      await expect(assertProductionX402V2SchemaReady(query)).rejects.toThrow(
        "Production x402 v2 database schema is not ready",
      );
    } finally {
      await sql.unsafe("DROP INDEX IF EXISTS x402_fee_split_settlements_relayer_nonce_unique");
      await sql.unsafe(`CREATE UNIQUE INDEX x402_fee_split_settlements_relayer_nonce_unique
        ON x402_fee_split_settlements USING btree (transaction_chain_id, relayer_address, relayer_nonce)
        WHERE relayer_nonce IS NOT NULL`);
    }

    await sql.unsafe("DROP INDEX x402_fee_split_settlements_tx_hash_unique");
    try {
      await sql.unsafe(`CREATE UNIQUE INDEX x402_fee_split_settlements_tx_hash_unique
        ON x402_fee_split_settlements USING btree (transaction_hash)
        WHERE transaction_hash IS NULL`);
      await expect(assertProductionX402V2SchemaReady(query)).rejects.toThrow(
        "Production x402 v2 database schema is not ready",
      );
    } finally {
      await sql.unsafe("DROP INDEX IF EXISTS x402_fee_split_settlements_tx_hash_unique");
      await sql.unsafe(`CREATE UNIQUE INDEX x402_fee_split_settlements_tx_hash_unique
        ON x402_fee_split_settlements USING btree (transaction_hash)
        WHERE transaction_hash IS NOT NULL`);
    }

    await sql.unsafe("ALTER TABLE x402_fee_split_reconciliation_leases DROP CONSTRAINT x402_fee_split_reconciliation_leases_singleton_key_check");
    try {
      await expect(assertProductionX402V2SchemaReady(query)).rejects.toThrow(
        "Production x402 v2 database schema is not ready",
      );
    } finally {
      await sql.unsafe(`ALTER TABLE x402_fee_split_reconciliation_leases
        ADD CONSTRAINT x402_fee_split_reconciliation_leases_singleton_key_check CHECK (lease_key = 'global')`);
    }

    await sql.unsafe("ALTER TABLE x402_fee_split_reconciliation_leases DROP CONSTRAINT x402_fee_split_reconciliation_leases_singleton_key_check");
    try {
      await sql.unsafe(`ALTER TABLE x402_fee_split_reconciliation_leases
        ADD CONSTRAINT x402_fee_split_reconciliation_leases_singleton_key_check CHECK (true)`);
      await expect(assertProductionX402V2SchemaReady(query)).rejects.toThrow(
        "Production x402 v2 database schema is not ready",
      );
    } finally {
      await sql.unsafe("ALTER TABLE x402_fee_split_reconciliation_leases DROP CONSTRAINT IF EXISTS x402_fee_split_reconciliation_leases_singleton_key_check");
      await sql.unsafe(`ALTER TABLE x402_fee_split_reconciliation_leases
        ADD CONSTRAINT x402_fee_split_reconciliation_leases_singleton_key_check CHECK (lease_key = 'global')`);
    }
    await expect(assertProductionX402V2SchemaReady(query)).resolves.toBeUndefined();
  });

  it("fails the startup schema gate when a required column type, nullability, or default drifts", async () => {
    const db = sql;
    if (!db) throw new Error("PostgreSQL client is not open");
    const query = async (statement: string) => db.unsafe(statement);

    await expect(assertProductionX402V2SchemaReady(query)).resolves.toBeUndefined();
    await db.unsafe("ALTER TABLE x402_fee_split_settlements ALTER COLUMN request_hash DROP NOT NULL");
    try {
      await expect(assertProductionX402V2SchemaReady(query)).rejects.toThrow(
        "Production x402 v2 database schema is not ready",
      );
    } finally {
      await db.unsafe("ALTER TABLE x402_fee_split_settlements ALTER COLUMN request_hash SET NOT NULL");
    }

    await db.unsafe("ALTER TABLE x402_fee_split_settlements ALTER COLUMN safe_error_code TYPE varchar(101)");
    try {
      await expect(assertProductionX402V2SchemaReady(query)).rejects.toThrow(
        "Production x402 v2 database schema is not ready",
      );
    } finally {
      await db.unsafe("ALTER TABLE x402_fee_split_settlements ALTER COLUMN safe_error_code TYPE varchar(100)");
    }

    await db.unsafe("ALTER TABLE x402_fee_split_settlements ALTER COLUMN id DROP DEFAULT");
    try {
      await expect(assertProductionX402V2SchemaReady(query)).rejects.toThrow(
        "Production x402 v2 database schema is not ready",
      );
    } finally {
      await db.unsafe("ALTER TABLE x402_fee_split_settlements ALTER COLUMN id SET DEFAULT gen_random_uuid()");
    }
    await expect(assertProductionX402V2SchemaReady(query)).resolves.toBeUndefined();
  });

  afterAll(async () => {
    await closeSql();
  });

  it("rejects partial actual fee breakdowns while allowing all-null and complete values", async () => {
    const reservation = await reserve(await makeCall());
    const db = sql;
    if (!db) throw new Error("PostgreSQL connection is not open");

    const feeColumns = [
      "actual_l2_fee_raw",
      "actual_l1_fee_raw",
      "actual_operator_fee_raw",
      "actual_total_fee_raw",
    ] as const;
    const readFees = async () => {
      const rows = await db.unsafe(
        `SELECT actual_l2_fee_raw::text AS actual_l2_fee_raw,
                actual_l1_fee_raw::text AS actual_l1_fee_raw,
                actual_operator_fee_raw::text AS actual_operator_fee_raw,
                actual_total_fee_raw::text AS actual_total_fee_raw
           FROM x402_fee_split_settlements WHERE fingerprint = $1`,
        [reservation.record.fingerprint],
      );
      return rows[0];
    };

    expect(await readFees()).toEqual({
      actual_l2_fee_raw: null,
      actual_l1_fee_raw: null,
      actual_operator_fee_raw: null,
      actual_total_fee_raw: null,
    });

    await db.unsafe(
      `UPDATE x402_fee_split_settlements
          SET actual_l2_fee_raw = 100, actual_l1_fee_raw = 20,
              actual_operator_fee_raw = 10, actual_total_fee_raw = 130
        WHERE fingerprint = $1`,
      [reservation.record.fingerprint],
    );
    expect(await readFees()).toEqual({
      actual_l2_fee_raw: "100",
      actual_l1_fee_raw: "20",
      actual_operator_fee_raw: "10",
      actual_total_fee_raw: "130",
    });

    for (const column of feeColumns) {
      await expect(
        db.unsafe(
          `UPDATE x402_fee_split_settlements SET ${column} = NULL WHERE fingerprint = $1`,
          [reservation.record.fingerprint],
        ),
      ).rejects.toMatchObject({ code: "23514" });
    }
    expect(await readFees()).toEqual({
      actual_l2_fee_raw: "100",
      actual_l1_fee_raw: "20",
      actual_operator_fee_raw: "10",
      actual_total_fee_raw: "130",
    });
  });

  it("rejects stale-owner finalization after lease replacement while allowing the current owner to finalize", async () => {
    const call = await makeCall();
    const reservation = await reserve(call);
    const prepared = await getStore().markPrepared({
      fingerprint: reservation.record.fingerprint,
      requestHash: reservation.record.requestHash,
      transaction: HASH_A,
      transactionPlan: makePlan(call),
      encryptedSignedTransaction: TEST_CIPHER.encrypt(SERIALIZED_A),
    });
    if (prepared.kind !== "prepared") throw new Error("Expected a prepared settlement");
    expect(await getStore().markSubmitted({
      fingerprint: reservation.record.fingerprint,
      requestHash: reservation.record.requestHash,
      transaction: HASH_A,
    })).toBe(true);

    const db = sql;
    if (!db) throw new Error("PostgreSQL connection is not open");
    const leases = getLeaseStore();
    const ownerA = randomUUID();
    const ownerB = randomUUID();
    const readSettlementRow = async () => (await db.unsafe(
      "SELECT * FROM x402_fee_split_settlements WHERE fingerprint = $1",
      [reservation.record.fingerprint],
    ))[0];
    const finalization = {
      fingerprint: reservation.record.fingerprint,
      requestHash: reservation.record.requestHash,
      transaction: HASH_A,
      receiptBlockNumber: "123",
      receiptBlockHash: BLOCK_HASH,
      status: "confirmed" as const,
      result: {
        success: true,
        transaction: HASH_A,
        network: NETWORK,
        payer: BUYER_ACCOUNT.address,
        amount: "50000",
      },
    };

    try {
      expect(await leases.tryAcquire({ ownerToken: ownerA, leaseDurationMs: 5_000 })).toBe(true);
      expect(await leases.release(ownerA)).toBe(true);
      expect(await leases.tryAcquire({ ownerToken: ownerB, leaseDurationMs: 5_000 })).toBe(true);

      const beforeStaleAttempt = await readSettlementRow();
      expect(await getStore().finalize({
        ...finalization,
        reconciliationLeaseOwnerToken: ownerA,
      })).toBe(false);
      expect(await readSettlementRow()).toEqual(beforeStaleAttempt);

      expect(await getStore().finalize({
        ...finalization,
        reconciliationLeaseOwnerToken: ownerB,
      })).toBe(true);
      expect(await getStore().get(reservation.record.fingerprint)).toMatchObject({
        status: "confirmed",
        transaction: HASH_A,
        receiptBlockNumber: "123",
      });
    } finally {
      await leases.release(ownerA);
      await leases.release(ownerB);
    }
  });

  it("schedules stale terminal receipts after pending candidates and fences terminal audits", async () => {
    const db = sql;
    if (!db) throw new Error("PostgreSQL connection is not open");
    let nextNonce = 100;
    const makeTerminal = async (
      status: "confirmed" | "failed",
      transaction: Hex,
      receiptBlockNumber: string,
      receiptBlockHash: Hex,
    ) => {
      const call = await makeCall();
      const reservation = await reserve(call);
      const prepared = await getStore().markPrepared({
        fingerprint: reservation.record.fingerprint,
        requestHash: reservation.record.requestHash,
        transaction,
        transactionPlan: makePlan(call, nextNonce++),
        encryptedSignedTransaction: TEST_CIPHER.encrypt(SERIALIZED_A),
      });
      if (prepared.kind !== "prepared") throw new Error("Expected a prepared settlement");
      expect(await getStore().markSubmitted({
        fingerprint: reservation.record.fingerprint,
        requestHash: reservation.record.requestHash,
        transaction,
      })).toBe(true);
      expect(await getStore().finalize({
        fingerprint: reservation.record.fingerprint,
        requestHash: reservation.record.requestHash,
        transaction,
        receiptBlockNumber,
        receiptBlockHash,
        status,
        result: status === "confirmed" ? {
          success: true,
          transaction,
          network: NETWORK,
          payer: BUYER_ACCOUNT.address,
          amount: "50000",
        } : {
          success: false,
          transaction,
          network: NETWORK,
          errorReason: "splitter_receipt_failed",
          errorMessage: "Settlement could not be verified",
        },
      })).toBe(true);
      return {
        fingerprint: reservation.record.fingerprint,
        requestHash: reservation.record.requestHash,
        transaction,
        receiptBlockNumber,
        receiptBlockHash,
      };
    };

    const touchTarget = await makeTerminal("confirmed", HASH_A, "123", keccak256("0xa1"));
    const reviewTarget = await makeTerminal("failed", HASH_B, "124", keccak256("0xa2"));
    const staleTarget = await makeTerminal("confirmed", keccak256("0x03"), "125", keccak256("0xa3"));
    const recentTarget = await makeTerminal("failed", keccak256("0x04"), "126", keccak256("0xa4"));
    const pending = await reserve(await makeCall());
    for (let index = 0; index < 11; index += 1) await reserve(await makeCall());
    const ageTerminal = async (fingerprint: string) => {
      await db.unsafe(
        "UPDATE x402_fee_split_settlements SET updated_at = now() - interval '2 minutes' WHERE fingerprint = $1",
      [fingerprint],
      );
    };
    await Promise.all([ageTerminal(touchTarget.fingerprint), ageTerminal(reviewTarget.fingerprint), ageTerminal(staleTarget.fingerprint)]);

    const fairnessBatch = await getStore().listReconciliationCandidates(10);
    expect(fairnessBatch).toHaveLength(10);
    expect(fairnessBatch.some((record) =>
      (record.status === "confirmed" || record.status === "failed") && Boolean(record.receiptBlockHash),
    )).toBe(true);
    expect(fairnessBatch.filter((record) => record.status === "reserved" && !record.transaction)).toHaveLength(9);

    const scheduled = await getStore().listReconciliationCandidates(30);
    const pendingIndex = scheduled.findIndex((record) => record.fingerprint === pending.record.fingerprint);
    const terminalIndex = scheduled.findIndex((record) => record.fingerprint === touchTarget.fingerprint);
    expect(pendingIndex).toBeGreaterThanOrEqual(0);
    expect(terminalIndex).toBeGreaterThan(pendingIndex);
    expect(scheduled.map((record) => record.fingerprint)).toEqual(expect.arrayContaining([
      touchTarget.fingerprint,
      reviewTarget.fingerprint,
      staleTarget.fingerprint,
    ]));
    expect(scheduled.map((record) => record.fingerprint)).not.toContain(recentTarget.fingerprint);

    const leases = getLeaseStore();
    const owner = randomUUID();
    expect(await leases.tryAcquire({ ownerToken: owner, leaseDurationMs: 5_000 })).toBe(true);
    try {
      expect(await getStore().touchTerminalAudit({ ...touchTarget, receiptBlockHash: keccak256("0xff"), reconciliationLeaseOwnerToken: owner })).toBe(false);
      expect(await getStore().touchTerminalAudit({ ...touchTarget, reconciliationLeaseOwnerToken: owner })).toBe(true);
      expect((await getStore().get(touchTarget.fingerprint))?.updatedAt).not.toBe(
        scheduled.find((record) => record.fingerprint === touchTarget.fingerprint)?.updatedAt,
      );
      expect((await getStore().listReconciliationCandidates(20)).map((record) => record.fingerprint))
        .not.toContain(touchTarget.fingerprint);

      expect(await getStore().markTerminalReviewRequired({
        ...reviewTarget,
        receiptBlockNumber: "999",
        reconciliationLeaseOwnerToken: owner,
      })).toBe(false);
      expect(await getStore().markTerminalReviewRequired({ ...reviewTarget, reconciliationLeaseOwnerToken: owner })).toBe(true);
      expect(await getStore().get(reviewTarget.fingerprint)).toMatchObject({
        status: "unknown",
        transaction: reviewTarget.transaction,
        receiptBlockNumber: reviewTarget.receiptBlockNumber,
        receiptBlockHash: reviewTarget.receiptBlockHash,
        result: {
          success: false,
          transaction: reviewTarget.transaction,
          errorReason: "settlement_finality_violation",
          errorMessage: "Settlement could not be verified",
        },
      });
      const reviewRow = (await db.unsafe(
        "SELECT safe_error_code FROM x402_fee_split_settlements WHERE fingerprint = $1",
        [reviewTarget.fingerprint],
      ))[0] as { safe_error_code: string };
      expect(reviewRow.safe_error_code).toBe("settlement_finality_violation");

      await ageTerminal(staleTarget.fingerprint);
      const ownerA = randomUUID();
      const ownerB = randomUUID();
      expect(await leases.release(owner)).toBe(true);
      expect(await leases.tryAcquire({ ownerToken: ownerA, leaseDurationMs: 5_000 })).toBe(true);
      expect(await leases.release(ownerA)).toBe(true);
      expect(await leases.tryAcquire({ ownerToken: ownerB, leaseDurationMs: 5_000 })).toBe(true);
      const beforeStaleAudit = (await db.unsafe(
        "SELECT * FROM x402_fee_split_settlements WHERE fingerprint = $1",
        [staleTarget.fingerprint],
      ))[0];
      expect(await getStore().touchTerminalAudit({ ...staleTarget, reconciliationLeaseOwnerToken: ownerA })).toBe(false);
      expect(await getStore().markTerminalReviewRequired({ ...staleTarget, reconciliationLeaseOwnerToken: ownerA })).toBe(false);
      expect((await db.unsafe(
        "SELECT * FROM x402_fee_split_settlements WHERE fingerprint = $1",
        [staleTarget.fingerprint],
      ))[0]).toEqual(beforeStaleAudit);
      expect(await getStore().touchTerminalAudit({ ...staleTarget, reconciliationLeaseOwnerToken: ownerB })).toBe(true);
      await leases.release(ownerB);
    } finally {
      await leases.release(owner);
    }
  });

  it("coordinates one lease across PostgreSQL clients and recovers an orphaned lease after expiry", async () => {
    const competingSql = openSql();
    const competingLeaseStore = createFeeSplitReconciliationLeaseStore(
      competingSql as unknown as FeeSplitSettlementSqlClient,
    );
    const ownerA = randomUUID();
    const ownerB = randomUUID();
    const primaryLeaseStore = getLeaseStore();
    const primarySql = sql;
    if (!primarySql) throw new Error("Primary PostgreSQL connection is not open");
    try {
      await Promise.all([primarySql.unsafe("SELECT 1"), competingSql.unsafe("SELECT 1")]);
      const [acquiredA, acquiredB] = await Promise.all([
        primaryLeaseStore.tryAcquire({ ownerToken: ownerA, leaseDurationMs: 2_000 }),
        competingLeaseStore.tryAcquire({ ownerToken: ownerB, leaseDurationMs: 2_000 }),
      ]);
      expect([acquiredA, acquiredB].filter(Boolean)).toHaveLength(1);

      const activeStore = acquiredA ? primaryLeaseStore : competingLeaseStore;
      const activeOwner = acquiredA ? ownerA : ownerB;
      const blockedStore = acquiredA ? competingLeaseStore : primaryLeaseStore;
      const blockedOwner = acquiredA ? ownerB : ownerA;
      expect(await activeStore.renew({ ownerToken: activeOwner, leaseDurationMs: 2_000 })).toBe(true);
      expect(await blockedStore.renew({ ownerToken: blockedOwner, leaseDurationMs: 2_000 })).toBe(false);
      expect(await blockedStore.release(blockedOwner)).toBe(false);
      expect(await activeStore.release(activeOwner)).toBe(true);

      // Leave the next owner token behind as if its process crashed before release.
      const orphanToken = randomUUID();
      expect(await blockedStore.tryAcquire({ ownerToken: orphanToken, leaseDurationMs: 250 })).toBe(true);
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(await activeStore.tryAcquire({ ownerToken: activeOwner, leaseDurationMs: 2_000 })).toBe(true);
      expect(await blockedStore.renew({ ownerToken: orphanToken, leaseDurationMs: 2_000 })).toBe(false);
      expect(await blockedStore.release(orphanToken)).toBe(false);
      expect(await activeStore.renew({ ownerToken: activeOwner, leaseDurationMs: 2_000 })).toBe(true);
      expect(await activeStore.release(activeOwner)).toBe(true);
    } finally {
      await competingSql.end({ timeout: 5 });
    }
  });

  it("serializes concurrent reservations and persists only one prepared hash for a fingerprint", async () => {
    const call = await makeCall();
    const reservations = await Promise.all(Array.from({ length: 24 }, () => getStore().reserve(call)));
    const owners = reservations.filter((result) => result.kind === "reserved");
    const duplicates = reservations.filter((result) => result.kind === "existing");
    expect(owners).toHaveLength(1);
    expect(duplicates).toHaveLength(23);
    expect(reservations.filter((result) => result.kind === "unavailable" || result.kind === "conflict")).toHaveLength(0);

    const owner = owners[0];
    if (!owner || owner.kind !== "reserved") throw new Error("A single reservation owner is required");
    expect(duplicates.every((result) => !("reservationToken" in result))).toBe(true);

    const prepared = await Promise.all([HASH_A, HASH_B].map((transaction, index) => getStore().markPrepared({
      fingerprint: owner.record.fingerprint,
      requestHash: owner.record.requestHash,
      transaction,
      transactionPlan: makePlan(call, index),
      encryptedSignedTransaction: TEST_CIPHER.encrypt(index === 0 ? SERIALIZED_A : SERIALIZED_B),
    })));
    expect(prepared.filter((result) => result.kind === "prepared")).toHaveLength(1);
    expect(prepared.filter((result) => result.kind === "relayer_busy")).toHaveLength(1);
    const winner = prepared.find((result) => result.kind === "prepared");
    if (!winner || winner.kind !== "prepared" || !winner.record.transaction) throw new Error("Expected one durable prepared transaction");

    expect(await getStore().markSubmitted({
      fingerprint: owner.record.fingerprint,
      requestHash: owner.record.requestHash,
      transaction: winner.record.transaction,
    })).toBe(true);
    const persisted = await getStore().get(owner.record.fingerprint);
    expect(persisted).toMatchObject({ status: "submitted", transaction: winner.record.transaction });
  });

  it("enforces the daily unique-settlement cap atomically across independent clients and after reconnect", async () => {
    const primarySql = sql;
    if (!primarySql) throw new Error("Primary PostgreSQL connection is not open");
    const competingSql = openSql();
    const policy = {
      maxDailySettlements: 3,
      maxDailyGasWei: 1_000_000_000_000_000n,
      maxGasPerSettlementWei: 500_000_000_000_000n,
    };
    const storeA = createFeeSplitSettlementDbStore(primarySql as unknown as FeeSplitSettlementSqlClient, policy);
    const storeB = createFeeSplitSettlementDbStore(competingSql as unknown as FeeSplitSettlementSqlClient, policy);
    try {
      const calls = await Promise.all(Array.from({ length: 12 }, () => makeCall()));
      const outcomes = await Promise.all(calls.map((call, index) => (index % 2 === 0 ? storeA : storeB).reserve(call)));
      expect(outcomes.filter((result) => result.kind === "reserved")).toHaveLength(3);
      expect(outcomes.filter((result) => result.kind === "budget_exceeded")).toHaveLength(9);
      expect(outcomes.filter((result) => result.kind === "unavailable" || result.kind === "conflict")).toHaveLength(0);
      const count = await primarySql.unsafe(
        `SELECT COUNT(*)::text AS count FROM x402_fee_split_settlements
          WHERE network = $1 AND created_at >= (date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')`,
        [NETWORK],
      );
      expect((count[0] as { count: string }).count).toBe("3");
    } finally {
      await competingSql.end({ timeout: 5 });
    }

    const restartedSql = openSql();
    try {
      const restartedStore = createFeeSplitSettlementDbStore(restartedSql as unknown as FeeSplitSettlementSqlClient, policy);
      expect(await restartedStore.reserve(await makeCall())).toEqual({ kind: "budget_exceeded" });
    } finally {
      await restartedSql.end({ timeout: 5 });
    }
  });

  it("does not charge the daily settlement cap for failed pre-broadcast authorizations", async () => {
    const db = sql;
    if (!db) throw new Error("PostgreSQL connection is not open");
    const policy = {
      maxDailySettlements: 1,
      maxDailyGasWei: 1_000_000_000_000_000n,
      maxGasPerSettlementWei: 500_000_000_000_000n,
    };
    const boundedStore = createFeeSplitSettlementDbStore(db as unknown as FeeSplitSettlementSqlClient, policy);
    const failedCall = await makeCall();
    const reservation = await boundedStore.reserve(failedCall);
    if (reservation.kind !== "reserved") throw new Error("Expected a fresh reservation");

    const failure: SettleResponse = {
      success: false,
      transaction: "",
      network: failedCall.network,
      payer: failedCall.authorization.from,
      amount: failedCall.quote.gross,
      errorReason: "splitter_simulation_failed",
    };
    expect(await boundedStore.markSimulationFailed({
      fingerprint: reservation.record.fingerprint,
      requestHash: reservation.record.requestHash,
      reservationToken: reservation.reservationToken,
      result: failure,
    })).toBe(true);
    const failedRows = await db.unsafe(
      "SELECT status, transaction_hash FROM x402_fee_split_settlements WHERE fingerprint = $1",
      [reservation.record.fingerprint],
    );
    expect(failedRows[0]).toMatchObject({
      status: "failed",
      transaction_hash: null,
    });

    const next = await boundedStore.reserve(await makeCall());
    expect(next.kind).toBe("reserved");
  });

  it("serializes worst-case gas reservations across relayers and clients before prepared persistence", async () => {
    const primarySql = sql;
    if (!primarySql) throw new Error("Primary PostgreSQL connection is not open");
    const competingSql = openSql();
    const policy = {
      maxDailySettlements: 10,
      maxDailyGasWei: 700_000_000_000_000n,
      maxGasPerSettlementWei: 600_000_000_000_000n,
    };
    const storeA = createFeeSplitSettlementDbStore(primarySql as unknown as FeeSplitSettlementSqlClient, policy);
    const storeB = createFeeSplitSettlementDbStore(competingSql as unknown as FeeSplitSettlementSqlClient, policy);
    try {
      const [callA, callB] = await Promise.all([makeCall(), makeCall()]);
      const [reservationA, reservationB] = await Promise.all([storeA.reserve(callA), storeB.reserve(callB)]);
      if (reservationA.kind !== "reserved" || reservationB.kind !== "reserved") {
        throw new Error("Expected two independent reservations under the daily count cap");
      }
      const prepared = await Promise.all([
        storeA.markPrepared({
          fingerprint: reservationA.record.fingerprint,
          requestHash: reservationA.record.requestHash,
          transaction: HASH_A,
          transactionPlan: makePlan(callA, 1, RELAYER_ACCOUNT.address),
          encryptedSignedTransaction: TEST_CIPHER.encrypt(SERIALIZED_A),
        }),
        storeB.markPrepared({
          fingerprint: reservationB.record.fingerprint,
          requestHash: reservationB.record.requestHash,
          transaction: HASH_B,
          transactionPlan: makePlan(callB, 1, BUYER_ACCOUNT.address),
          encryptedSignedTransaction: TEST_CIPHER.encrypt(SERIALIZED_B),
        }),
      ]);
      expect(prepared.filter((result) => result.kind === "prepared")).toHaveLength(1);
      expect(prepared.filter((result) => result.kind === "budget_exceeded")).toHaveLength(1);
      const stored = await primarySql.unsafe(
        `SELECT status, gas_cost_raw::text AS gas_cost_raw FROM x402_fee_split_settlements
          WHERE fingerprint = ANY($1::text[])`,
        [[reservationA.record.fingerprint, reservationB.record.fingerprint]],
      );
      expect(stored.filter((row) => (row as { status: string }).status === "prepared")).toHaveLength(1);
      expect(stored.filter((row) => (row as { gas_cost_raw: string }).gas_cost_raw === "500000000000000")).toHaveLength(1);

      const restartedSql = openSql();
      try {
        const restartedStore = createFeeSplitSettlementDbStore(restartedSql as unknown as FeeSplitSettlementSqlClient, policy);
        const callC = await makeCall();
        const reservationC = await restartedStore.reserve(callC);
        if (reservationC.kind !== "reserved") throw new Error("Expected fresh reservation after store reconnect");
        const blocked = await restartedStore.markPrepared({
          fingerprint: reservationC.record.fingerprint,
          requestHash: reservationC.record.requestHash,
          transaction: `0x${"d".repeat(64)}` as Hex,
          transactionPlan: makePlan(callC, 2, SELLER_ACCOUNT.address),
          encryptedSignedTransaction: TEST_CIPHER.encrypt("0xabcdef" as Hex),
        });
        expect(blocked).toEqual({ kind: "budget_exceeded" });
        expect(await restartedStore.get(reservationC.record.fingerprint)).toMatchObject({ status: "reserved" });
      } finally {
        await restartedSql.end({ timeout: 5 });
      }
    } finally {
      await competingSql.end({ timeout: 5 });
    }
  });

  it("applies the atomic all-in daily cap and persists the signed total-fee reservation", async () => {
    const primarySql = sql;
    if (!primarySql) throw new Error("Primary PostgreSQL connection is not open");
    const competingSql = openSql();
    const policy = {
      maxDailySettlements: 10,
      maxDailyGasWei: 2_000_000_000_000_000n,
      maxGasPerSettlementWei: 800_000_000_000_000n,
      maxDailyTotalFeeWei: 1_300_000_000_000_000n,
      maxTotalFeePerSettlementWei: 800_000_000_000_000n,
    };
    const storeA = createFeeSplitSettlementDbStore(primarySql as unknown as FeeSplitSettlementSqlClient, policy);
    const storeB = createFeeSplitSettlementDbStore(competingSql as unknown as FeeSplitSettlementSqlClient, policy);
    try {
      const [callA, callB] = await Promise.all([makeCall(), makeCall()]);
      const [reservationA, reservationB] = await Promise.all([storeA.reserve(callA), storeB.reserve(callB)]);
      if (reservationA.kind !== "reserved" || reservationB.kind !== "reserved") {
        throw new Error("Expected two independent reservations under the settlement-count cap");
      }
      const results = await Promise.all([
        storeA.markPrepared({
          fingerprint: reservationA.record.fingerprint,
          requestHash: reservationA.record.requestHash,
          transaction: HASH_A,
          transactionPlan: makePlan(callA, 11, RELAYER_ACCOUNT.address),
          encryptedSignedTransaction: TEST_CIPHER.encrypt(SERIALIZED_A),
        }),
        storeB.markPrepared({
          fingerprint: reservationB.record.fingerprint,
          requestHash: reservationB.record.requestHash,
          transaction: HASH_B,
          transactionPlan: makePlan(callB, 11, BUYER_ACCOUNT.address),
          encryptedSignedTransaction: TEST_CIPHER.encrypt(SERIALIZED_B),
        }),
      ]);
      expect(results.filter((result) => result.kind === "prepared")).toHaveLength(1);
      expect(results.filter((result) => result.kind === "budget_exceeded")).toHaveLength(1);
      const stored = await primarySql.unsafe(
        `SELECT status, total_fee_reserve_raw::text AS total_fee_reserve_raw
           FROM x402_fee_split_settlements WHERE fingerprint = ANY($1::text[])`,
        [[reservationA.record.fingerprint, reservationB.record.fingerprint]],
      );
      expect(stored.filter((row) => (row as { status: string }).status === "prepared")).toHaveLength(1);
      expect(stored.filter((row) => (row as { total_fee_reserve_raw: string }).total_fee_reserve_raw === "700000000000000")).toHaveLength(1);
    } finally {
      await competingSql.end({ timeout: 5 });
    }
  });

  it("blocks new fee-split sends while an active legacy outbox row has no total-fee reserve", async () => {
    const callA = await makeCall();
    const legacy = await reserve(callA);
    if (!sql) throw new Error("PostgreSQL connection is not open");
    await sql.unsafe(
      "UPDATE x402_fee_split_settlements SET status = 'unknown', outbox_version = NULL, transaction_hash = $2 WHERE fingerprint = $1",
      [legacy.record.fingerprint, HASH_A],
    );

    const policy = {
      maxDailySettlements: 10,
      maxDailyGasWei: 1_000_000_000_000_000n,
      maxGasPerSettlementWei: 800_000_000_000_000n,
      maxDailyTotalFeeWei: 1_000_000_000_000_000n,
      maxTotalFeePerSettlementWei: 800_000_000_000_000n,
    };
    const protectedStore = createFeeSplitSettlementDbStore(sql as unknown as FeeSplitSettlementSqlClient, policy);
    const nextCall = await makeCall();
    const next = await protectedStore.reserve(nextCall);
    if (next.kind !== "reserved") throw new Error("Expected a fresh reservation beside a legacy row");
    const prepared = await protectedStore.markPrepared({
      fingerprint: next.record.fingerprint,
      requestHash: next.record.requestHash,
      transaction: HASH_B,
      transactionPlan: makePlan(nextCall, 22),
      encryptedSignedTransaction: TEST_CIPHER.encrypt(SERIALIZED_B),
    });
    expect(prepared).toEqual({ kind: "relayer_busy" });
    expect(await protectedStore.get(next.record.fingerprint)).toMatchObject({ status: "reserved" });
  });

  it("enforces unique transaction hash across independent relayers and chain plans", async () => {
    const [callA, callB] = await Promise.all([makeCall(), makeCall()]);
    const [reservationA, reservationB] = await Promise.all([reserve(callA), reserve(callB)]);
    const sharedHash = `0x${"9".repeat(64)}` as Hex;
    const raw = TEST_CIPHER.encrypt(SERIALIZED_A);
    const outcomes = await Promise.all([
      getStore().markPrepared({
        fingerprint: reservationA.record.fingerprint,
        requestHash: reservationA.record.requestHash,
        transaction: sharedHash,
        transactionPlan: makePlan(callA, 1, RELAYER_ACCOUNT.address, 31337),
        encryptedSignedTransaction: raw,
      }),
      getStore().markPrepared({
        fingerprint: reservationB.record.fingerprint,
        requestHash: reservationB.record.requestHash,
        transaction: sharedHash,
        transactionPlan: makePlan(callB, 1, BUYER_ACCOUNT.address, 31337),
        encryptedSignedTransaction: raw,
      }),
    ]);
    expect(outcomes.filter((result) => result.kind === "prepared")).toHaveLength(1);
    expect(outcomes.filter((result) => result.kind === "relayer_busy")).toHaveLength(1);

    const records = await Promise.all([
      getStore().get(reservationA.record.fingerprint),
      getStore().get(reservationB.record.fingerprint),
    ]);
    expect(records.filter((record) => record?.transaction === sharedHash)).toHaveLength(1);
    expect(records.filter((record) => record?.status === "reserved" && !record.transaction)).toHaveLength(1);
  });

  it("crashes before prepared persistence without producing a hash or any recovery broadcast", async () => {
    const metadata = await runCrashWriter("before-prepared");
    const recovered = await getStore().get(metadata.fingerprint);
    expect(recovered).toMatchObject({
      fingerprint: metadata.fingerprint,
      requestHash: metadata.requestHash,
      status: "reserved",
      outboxVersion: 1,
    });
    expect(recovered).not.toHaveProperty("transaction");
    expect(recovered).not.toHaveProperty("encryptedSignedTransaction");

    const chain: FeeSplitChainClient = {
      ...FINALITY_READER,
      simulate: vi.fn(), prepare: vi.fn(), broadcast: vi.fn(), waitForReceipt: vi.fn(),
      lookupBySenderAndNonce: vi.fn().mockResolvedValue({ status: "not_found" }),
    };
    const summary = await reconcileFeeSplitSettlements({
      store: getStore(), chain, transactionCipher: TEST_CIPHER, splitterAddress: SPLITTER,
    });
    expect(summary).toMatchObject({ scanned: 1, unknown: 1, confirmed: 0, failed: 0 });
    expect(chain.broadcast).not.toHaveBeenCalled();
    expect(chain.waitForReceipt).not.toHaveBeenCalled();
  });

  it("recovers a prepared outbox after child-process exit, rebroadcasts identical bytes, and finalizes once", async () => {
    const metadata = await runCrashWriter("after-prepared");
    const recovered = await getStore().get(metadata.fingerprint);
    expect(recovered).toMatchObject({
      fingerprint: metadata.fingerprint,
      requestHash: metadata.requestHash,
      status: "prepared",
      transaction: metadata.transaction,
    });
    if (!recovered?.encryptedSignedTransaction || !metadata.transaction) throw new Error("Prepared ciphertext/hash missing after child exit");
    expect(TEST_CIPHER.decrypt(recovered.encryptedSignedTransaction)).toBe(SERIALIZED_A);
    expect(keccak256(TEST_CIPHER.decrypt(recovered.encryptedSignedTransaction))).toBe(metadata.transaction);

    const receipt = makeReceipt(recovered);
    const broadcast = vi.fn(async (raw: Hex) => {
      expect(raw).toBe(SERIALIZED_A);
      return metadata.transaction as Hex;
    });
    const chain: FeeSplitChainClient = {
      ...FINALITY_READER,
      simulate: vi.fn(),
      prepare: vi.fn(),
      broadcast,
      waitForReceipt: vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce(receipt),
      lookupBySenderAndNonce: vi.fn().mockResolvedValue({ status: "not_found" }),
    };
    const firstRecovery = await reconcileFeeSplitSettlements({
      store: getStore(), chain, transactionCipher: TEST_CIPHER, splitterAddress: recovered.snapshot.splitter as Address,
    });
    expect(firstRecovery).toMatchObject({ pending: 1, confirmed: 0 });
    expect(broadcast).toHaveBeenCalledExactlyOnceWith(SERIALIZED_A);
    expect(await getStore().get(metadata.fingerprint)).toMatchObject({ status: "submitted", transaction: metadata.transaction });

    const finalRecovery = await reconcileFeeSplitSettlements({
      store: getStore(), chain, transactionCipher: TEST_CIPHER, splitterAddress: recovered.snapshot.splitter as Address,
    });
    expect(finalRecovery).toMatchObject({ confirmed: 1, failed: 0, pending: 0 });
    expect(broadcast).toHaveBeenCalledTimes(1);
    const finalized = await getStore().get(metadata.fingerprint);
    expect(finalized).toMatchObject({ status: "confirmed", transaction: metadata.transaction, receiptBlockNumber: "123" });
    expect(finalized?.encryptedSignedTransaction).toBeUndefined();
  });

  it("durably records a sender+nonce conflict without replacing or deleting the prepared outbox", async () => {
    const call = await makeCall();
    const reservation = await reserve(call);
    const plan = makePlan(call);
    const prepared = await getStore().markPrepared({
      fingerprint: reservation.record.fingerprint,
      requestHash: reservation.record.requestHash,
      transaction: HASH_A,
      transactionPlan: plan,
      encryptedSignedTransaction: TEST_CIPHER.encrypt(SERIALIZED_A),
    });
    if (prepared.kind !== "prepared") throw new Error("Expected a prepared outbox record");
    const conflict = await getStore().markNonceConflict({
      fingerprint: reservation.record.fingerprint,
      requestHash: reservation.record.requestHash,
      transaction: HASH_A,
      result: {
        success: false,
        transaction: HASH_A,
        network: NETWORK,
        payer: call.authorization.from,
        amount: call.quote.gross,
        errorReason: "settlement_nonce_conflict",
        errorMessage: "Manual review required",
        extra: {
          conflictingTransactionHash: HASH_B,
          relayerAddress: plan.relayerAddress,
          nonce: String(plan.nonce),
        },
      },
    });

    expect(conflict).toBe(true);
    const recovered = await getStore().get(reservation.record.fingerprint);
    expect(recovered).toMatchObject({
      status: "unknown",
      transaction: HASH_A,
      result: {
        errorReason: "settlement_nonce_conflict",
        extra: {
          conflictingTransactionHash: HASH_B,
          relayerAddress: plan.relayerAddress,
          nonce: String(plan.nonce),
        },
      },
      transactionPlan: plan,
    });
    expect(recovered?.encryptedSignedTransaction).toBeDefined();
    expect(TEST_CIPHER.decrypt(recovered!.encryptedSignedTransaction!)).toBe(SERIALIZED_A);
    expect((await getStore().listReconciliationCandidates(10)).map((row) => row.fingerprint))
      .toContain(reservation.record.fingerprint);
  });

  it("keeps migrated legacy rows without outbox data manual-review-only", async () => {
    const call = await makeCall();
    const reservation = await reserve(call);
    if (!sql) throw new Error("PostgreSQL client is not open");
    await sql.unsafe("UPDATE x402_fee_split_settlements SET outbox_version = NULL WHERE fingerprint = $1", [reservation.record.fingerprint]);

    const row = await getStore().get(reservation.record.fingerprint);
    expect(row).toMatchObject({ status: "reserved" });
    expect(row).not.toHaveProperty("outboxVersion");
    const attempt = await getStore().markPrepared({
      fingerprint: reservation.record.fingerprint,
      requestHash: reservation.record.requestHash,
      transaction: HASH_A,
      transactionPlan: makePlan(call),
      encryptedSignedTransaction: TEST_CIPHER.encrypt(SERIALIZED_A),
    });
    expect(attempt).toEqual({ kind: "legacy" });
    expect(await getStore().get(reservation.record.fingerprint)).toMatchObject({ status: "reserved" });

    const unrelated = await reserve(await makeCall());
    const blocked = await getStore().markPrepared({
      fingerprint: unrelated.record.fingerprint,
      requestHash: unrelated.record.requestHash,
      transaction: HASH_A,
      transactionPlan: makePlan(call, 10),
      encryptedSignedTransaction: TEST_CIPHER.encrypt(SERIALIZED_A),
    });
    expect(blocked).toEqual({ kind: "relayer_busy" });
    expect(await getStore().get(unrelated.record.fingerprint)).toMatchObject({ status: "reserved" });
  });

  if (RUN_POSTGRES_ANVIL_CRASH_TEST) {
    it("survives child-process exit after Anvil accepts the PostgreSQL-prepared transaction", async () => {
      let anvil: StartedLocalAnvil | undefined;
      try {
        anvil = await startLocalAnvil();
        const { publicClient, chain, rpcUrl } = anvil;
        if (new URL(rpcUrl).hostname !== "127.0.0.1") throw new Error("Anvil RPC must remain loopback-only");

        const walletClient = createWalletClient({
          account: ANVIL_RELAYER_ACCOUNT,
          chain,
          transport: http(rpcUrl),
        });
        const tokenArtifact = readFoundryArtifact("contracts/out/MockEip3009USDC.sol/MockEip3009USDC.json");
        const splitterArtifact = readFoundryArtifact("contracts/out/NetthouseFeeSplitter.sol/NetthouseFeeSplitter.json");

        const tokenDeployment = await walletClient.deployContract({
          account: ANVIL_RELAYER_ACCOUNT,
          chain,
          abi: tokenArtifact.abi,
          bytecode: tokenArtifact.bytecode,
          args: ["USD Coin"],
        } as never) as Hex;
        const tokenReceipt = await publicClient.waitForTransactionReceipt({ hash: tokenDeployment });
        if (!tokenReceipt.contractAddress) throw new Error("Local mock USDC deployment returned no contract address");
        const token = tokenReceipt.contractAddress;

        const splitterDeployment = await walletClient.deployContract({
          account: ANVIL_RELAYER_ACCOUNT,
          chain,
          abi: splitterArtifact.abi,
          bytecode: splitterArtifact.bytecode,
          args: [token, QUOTE_ACCOUNT.address, FEE_RECIPIENT_ACCOUNT.address, ANVIL_RELAYER_ACCOUNT.address],
        } as never) as Hex;
        const splitterReceipt = await publicClient.waitForTransactionReceipt({ hash: splitterDeployment });
        if (!splitterReceipt.contractAddress) throw new Error("Local splitter deployment returned no address");
        const splitter = splitterReceipt.contractAddress;

        const mintHash = await walletClient.writeContract({
          account: ANVIL_RELAYER_ACCOUNT,
          chain,
          address: token,
          abi: tokenArtifact.abi,
          functionName: "mint",
          args: [BUYER_ACCOUNT.address, BUYER_MINT],
        } as never) as Hex;
        await publicClient.waitForTransactionReceipt({ hash: mintHash });

        const call = await makeLocalAnvilCall(token, splitter);
        const metadata = runAnvilCrashWriter(call, rpcUrl);
        expect(metadata).toMatchObject({ statusBeforeBroadcast: "prepared" });
        expect(metadata.rpcHash.toLowerCase()).toBe(metadata.transaction.toLowerCase());
        expect(metadata.outboxRawHash.toLowerCase()).toBe(metadata.transaction.toLowerCase());

        const recovered = await getStore().get(metadata.fingerprint);
        expect(recovered).toMatchObject({
          fingerprint: metadata.fingerprint,
          requestHash: metadata.requestHash,
          status: "prepared",
          transaction: metadata.transaction,
        });
        if (!recovered?.encryptedSignedTransaction || !recovered.transaction) {
          throw new Error("PostgreSQL lost the encrypted prepared transaction after child-process exit");
        }
        const recoveredRaw = TEST_CIPHER.decrypt(recovered.encryptedSignedTransaction);
        expect(keccak256(recoveredRaw).toLowerCase()).toBe(metadata.transaction.toLowerCase());
        expect(keccak256(recoveredRaw).toLowerCase()).toBe(metadata.outboxRawHash.toLowerCase());

        let recoveryBroadcasts = 0;
        const recoveryChain = createViemFeeSplitChainClient({
          publicClient,
          walletClient: {
            prepareTransactionRequest: (request: unknown) => walletClient.prepareTransactionRequest(request as never),
            signTransaction: (request: unknown) => walletClient.signTransaction(request as never) as Promise<Hex>,
            sendRawTransaction: async (_input: { serializedTransaction: Hex }) => {
              recoveryBroadcasts += 1;
              throw new Error("A mined transaction must reconcile by receipt without rebroadcast");
            },
          },
          relayerAddress: ANVIL_RELAYER_ACCOUNT.address,
          splitterAddress: splitter,
        });
        const summary = await reconcileFeeSplitSettlements({
          store: getStore(),
          chain: recoveryChain,
          transactionCipher: TEST_CIPHER,
          splitterAddress: splitter,
          receiptTimeoutMs: 5_000,
        });
        expect(summary).toEqual({
          scanned: 1, confirmed: 1, failed: 0, pending: 0, unknown: 0, storageConflicts: 0,
          lookupFound: 0, lookupNotFound: 0, lookupUnsupported: 0, lookupErrors: 0, nonceConflicts: 0,
          awaitingConfirmations: 0, reorgs: 0, finalityErrors: 0, stateInconsistencies: 0, feeAccountingErrors: 0,
        });
        expect(recoveryBroadcasts).toBe(0);

        const finalized = await getStore().get(metadata.fingerprint);
        expect(finalized).toMatchObject({ status: "confirmed", transaction: metadata.transaction });
        expect(finalized?.encryptedSignedTransaction).toBeUndefined();

        const receipt = await publicClient.getTransactionReceipt({ hash: metadata.transaction });
        expect(receipt.status).toBe("success");
        const splits = receipt.logs.flatMap((log) => {
          if (log.address.toLowerCase() !== splitter.toLowerCase()) return [];
          try {
            const decoded = decodeEventLog({
              abi: NETTHOUSE_FEE_SPLITTER_ABI,
              data: log.data,
              topics: log.topics,
              strict: true,
            });
            return decoded.eventName === "PaymentSplit" ? [decoded.args] : [];
          } catch {
            return [];
          }
        });
        expect(splits).toHaveLength(1);
        expect(splits[0]?.token.toLowerCase()).toBe(token.toLowerCase());
        expect(splits[0]).toMatchObject({
          payer: BUYER_ACCOUNT.address,
          seller: SELLER_ACCOUNT.address,
          feeRecipient: FEE_RECIPIENT_ACCOUNT.address,
          gross: TEST_GROSS,
          fee: 2_500n,
          sellerNet: 47_500n,
          quoteId: call.quoteId,
        });

        const [buyerBalance, sellerBalance, feeBalance] = await Promise.all([
          publicClient.readContract({ address: token, abi: tokenArtifact.abi, functionName: "balanceOf", args: [BUYER_ACCOUNT.address] } as never) as Promise<bigint>,
          publicClient.readContract({ address: token, abi: tokenArtifact.abi, functionName: "balanceOf", args: [SELLER_ACCOUNT.address] } as never) as Promise<bigint>,
          publicClient.readContract({ address: token, abi: tokenArtifact.abi, functionName: "balanceOf", args: [FEE_RECIPIENT_ACCOUNT.address] } as never) as Promise<bigint>,
        ]);
        expect({ buyerBalance, sellerBalance, feeBalance }).toEqual({
          buyerBalance: BUYER_MINT - TEST_GROSS,
          sellerBalance: 47_500n,
          feeBalance: 2_500n,
        });
      } finally {
        if (anvil) await stopLocalAnvil(anvil.child);
      }
    }, 60_000);
  }
});
