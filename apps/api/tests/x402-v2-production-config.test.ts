import { describe, expect, it, vi } from "vitest";
import { getAddress, keccak256, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  assertProductionX402V2OnchainReady,
  assertProductionX402V2SchemaReady,
  BASE_MAINNET_USDC_ADDRESS,
  loadProductionX402V2Config,
  type ProductionX402V2ChainReader,
} from "../src/x402/v2/production-config.js";

const QUOTE_KEY = `0x${"0".repeat(63)}1` as Hex;
const RELAYER_KEY = `0x${"0".repeat(63)}2` as Hex;
const QUOTE_ADDRESS = privateKeyToAccount(QUOTE_KEY).address;
const RELAYER_ADDRESS = privateKeyToAccount(RELAYER_KEY).address;
const SPLITTER_CODE = "0x60026000" as Hex;

function baseEnv(): NodeJS.ProcessEnv {
  return {
    NODE_ENV: "production",
    X402_V2_PRODUCTION_ENABLED: "true",
    X402_V2_PRODUCTION_NETWORK: "eip155:8453",
    X402_V2_PRODUCTION_RPC_URL: "https://rpc.example.invalid/v1/not-a-real-secret",
    DATABASE_URL: "postgresql://operator:placeholder@db.example.invalid:5432/netthouse?sslmode=verify-full",
    X402_V2_PRODUCTION_SPLITTER_ADDRESS: getAddress("0x00000000000000000000000000000000000000a1"),
    X402_V2_PRODUCTION_SPLITTER_CODE_HASH: keccak256(SPLITTER_CODE),
    X402_V2_PRODUCTION_SELLER_ADDRESS: getAddress("0x00000000000000000000000000000000000000a2"),
    X402_V2_PRODUCTION_TREASURY_ADDRESS: getAddress("0x00000000000000000000000000000000000000a3"),
    X402_V2_PRODUCTION_QUOTE_SIGNER_ADDRESS: QUOTE_ADDRESS,
    X402_V2_PRODUCTION_QUOTE_SIGNER_PRIVATE_KEY: QUOTE_KEY,
    X402_V2_PRODUCTION_RELAYER_ADDRESS: RELAYER_ADDRESS,
    X402_V2_PRODUCTION_RELAYER_PRIVATE_KEY: RELAYER_KEY,
    X402_V2_PRODUCTION_PAUSE_GUARDIAN_ADDRESS: getAddress("0x00000000000000000000000000000000000000a4"),
    X402_V2_PRODUCTION_FEE_BPS: "1000",
    X402_V2_PRODUCTION_PRICE_USDC: "0.05",
    X402_V2_PRODUCTION_CONFIRMATIONS_REQUIRED: "12",
    X402_V2_PRODUCTION_FINALITY_TIMEOUT_MS: "30000",
    X402_V2_PRODUCTION_MAX_DAILY_SETTLEMENTS: "10",
    X402_V2_PRODUCTION_MAX_DAILY_GAS_ETH: "0.00005",
    X402_V2_PRODUCTION_MAX_GAS_PER_SETTLEMENT_ETH: "0.000005",
    X402_V2_PRODUCTION_MAX_DAILY_TOTAL_FEE_ETH: "0.0001",
    X402_V2_PRODUCTION_MAX_TOTAL_FEE_PER_SETTLEMENT_ETH: "0.00001",
    X402_V2_SIGNED_TX_ACTIVE_KEY_ID: "prod-test-key",
    "X402_V2_SIGNED_TX_KEY_prod-test-key": `0x${"3".repeat(64)}`,
  };
}

function makeReader(overrides: Partial<ProductionX402V2ChainReader> = {}): ProductionX402V2ChainReader {
  const values: Record<string, unknown> = {
    name: "USD Coin",
    symbol: "USDC",
    decimals: 6,
    usdc: BASE_MAINNET_USDC_ADDRESS,
    quoteSigner: QUOTE_ADDRESS,
    feeRecipient: getAddress("0x00000000000000000000000000000000000000a3"),
    pauseGuardian: getAddress("0x00000000000000000000000000000000000000a4"),
    paused: false,
  };
  return {
    getChainId: vi.fn(async () => 8453),
    getBlock: vi.fn(async () => ({ number: 123n, hash: `0x${"f".repeat(64)}` as Hex })),
    getBytecode: vi.fn(async ({ address }) =>
      address.toLowerCase() === BASE_MAINNET_USDC_ADDRESS.toLowerCase() ? "0x60016000" as Hex : SPLITTER_CODE,
    ),
    readContract: vi.fn(async ({ functionName }) => values[functionName]),
    ...overrides,
  };
}

describe("Base Mainnet x402 v2 production gate", () => {
  it("stays disabled by default and returns no production credentials", () => {
    expect(loadProductionX402V2Config({ NODE_ENV: "production" })).toBeUndefined();
  });

  it("checks the complete 0015–0019 schema with a read-only injected query", async () => {
    const requiredColumns = [
      ["x402_fee_split_settlements", "id"],
      ["x402_fee_split_settlements", "transaction_plan"],
      ["x402_fee_split_settlements", "gas_cost_raw"],
      ["x402_fee_split_settlements", "total_fee_reserve_raw"],
      ["x402_fee_split_settlements", "actual_l2_fee_raw"],
      ["x402_fee_split_settlements", "actual_l1_fee_raw"],
      ["x402_fee_split_settlements", "actual_operator_fee_raw"],
      ["x402_fee_split_settlements", "actual_total_fee_raw"],
      ["x402_fee_split_reconciliation_leases", "lease_key"],
      ["x402_fee_split_reconciliation_leases", "owner_token"],
      ["x402_fee_split_reconciliation_leases", "lease_expires_at"],
      ["x402_fee_split_reconciliation_leases", "updated_at"],
    ];
    const query = vi.fn(async (statement: string) => {
      expect(statement).toContain("information_schema.columns");
      expect(statement).toContain("current_schema()");
      expect(statement).toContain("required_column_definitions");
      expect(statement).toContain("installed.data_type IS DISTINCT FROM required.data_type");
      expect(statement).toContain("installed.udt_name IS DISTINCT FROM required.udt_name");
      expect(statement).toContain("installed.is_nullable = 'YES'");
      expect(statement).toContain("installed.numeric_precision IS DISTINCT FROM required.numeric_precision");
      expect(statement).toContain("installed.column_default IS DISTINCT FROM required.column_default");
      expect(statement).toContain(
        "('x402_fee_split_settlements', 'gross_raw', 'numeric', 'numeric', FALSE, NULL::integer, 78, 0, NULL::text)",
      );
      expect(statement).toContain("pg_catalog.pg_index");
      expect(statement).toContain("pg_catalog.pg_constraint");
      expect(statement).toContain("installed.indisunique");
      expect(statement).toContain("installed.indnkeyatts");
      expect(statement).toContain("installed.indnatts");
      expect(statement).toContain("pg_catalog.pg_get_expr");
      expect(statement).toContain("pg_catalog.pg_get_constraintdef");
      expect(statement).toContain("installed.convalidated");
      for (const [tableName, columnName] of requiredColumns) {
        expect(statement).toContain(`('${tableName}', '${columnName}')`);
      }
      expect(statement).toContain("x402_fee_split_settlements_fingerprint_unique");
      expect(statement).toContain("x402_fee_split_settlements_relayer_nonce_unique");
      expect(statement).toContain("x402_fee_split_settlements_actual_fee_components_check");
      expect(statement).toContain("x402_fee_split_reconciliation_leases_singleton_key_check");
      return [];
    });

    await expect(assertProductionX402V2SchemaReady(query)).resolves.toBeUndefined();
    expect(query).toHaveBeenCalledOnce();
  });

  it("fails closed when a required concurrency index or database invariant is missing", async () => {
    const query = vi.fn(async (statement: string) => {
      expect(statement).toContain("x402_fee_split_settlements_relayer_nonce_unique");
      expect(statement).toContain("x402_fee_split_reconciliation_leases_pkey");
      expect(statement).toContain("x402_fee_split_reconciliation_leases_singleton_key_check");
      return [{
        table_name: "x402_fee_split_settlements",
        column_name: "x402_fee_split_settlements_relayer_nonce_unique",
      }];
    });

    await expect(assertProductionX402V2SchemaReady(query)).rejects.toThrow(
      "Production x402 v2 database schema is not ready",
    );
  });

  it("fails closed with a generic error when required schema is missing", async () => {
    const query = vi.fn(async () => [{
      table_name: "x402_fee_split_settlements",
      column_name: "actual_total_fee_raw",
    }]);

    await expect(assertProductionX402V2SchemaReady(query)).rejects.toThrow(
      "Production x402 v2 database schema is not ready",
    );
  });

  it("does not surface a database exception that might contain a credential-bearing URL", async () => {
    const query = vi.fn(async () => {
      throw new Error("postgresql://operator:secret-token@db.invalid/netthouse");
    });

    await expect(assertProductionX402V2SchemaReady(query)).rejects.toThrow(
      "Production x402 v2 database schema is not ready",
    );
    await expect(assertProductionX402V2SchemaReady(query)).rejects.not.toThrow("secret-token");
  });

  it("loads only explicit Base Mainnet settings and validates the dedicated keyring", () => {
    const env = baseEnv();
    const config = loadProductionX402V2Config(env);
    expect(config).toMatchObject({
      network: "eip155:8453",
      chainId: 8453,
      asset: BASE_MAINNET_USDC_ADDRESS,
      seller: env.X402_V2_PRODUCTION_SELLER_ADDRESS,
      treasury: env.X402_V2_PRODUCTION_TREASURY_ADDRESS,
      quoteSignerAddress: QUOTE_ADDRESS,
      relayerAddress: RELAYER_ADDRESS,
      pauseGuardian: env.X402_V2_PRODUCTION_PAUSE_GUARDIAN_ADDRESS,
      price: "$0.05 USDC",
      feeBps: 1000,
      confirmationsRequired: 12,
      finalityTimeoutMs: 30_000,
      maxDailySettlements: 10,
      maxDailyGasWei: 50_000_000_000_000n,
      maxGasPerSettlementWei: 5_000_000_000_000n,
      maxDailyTotalFeeWei: 100_000_000_000_000n,
      maxTotalFeePerSettlementWei: 10_000_000_000_000n,
    });
    expect(config?.signedTransactionCipher).toBeDefined();
  });

  it("requires Production mode, Base Mainnet, HTTPS RPC, and certificate-verified PostgreSQL TLS", () => {
    expect(() => loadProductionX402V2Config({ ...baseEnv(), NODE_ENV: "development" })).toThrow(
      "requires NODE_ENV=production",
    );
    expect(() => loadProductionX402V2Config({ ...baseEnv(), X402_V2_PRODUCTION_NETWORK: "eip155:31337" })).toThrow(
      "supports only eip155:8453",
    );
    expect(() => loadProductionX402V2Config({ ...baseEnv(), X402_V2_PRODUCTION_RPC_URL: "http://rpc.example.invalid" })).toThrow(
      "must be an HTTPS URL",
    );
    expect(() => loadProductionX402V2Config({
      ...baseEnv(),
      DATABASE_URL: "postgresql://operator:placeholder@db.example.invalid:5432/netthouse",
    })).toThrow("exactly one sslmode=verify-full parameter");
    expect(() => loadProductionX402V2Config({
      ...baseEnv(),
      DATABASE_URL: "postgresql://operator:placeholder@db.example.invalid:5432/netthouse?sslmode=require",
    })).toThrow("exactly one sslmode=verify-full parameter");
    expect(() => loadProductionX402V2Config({
      ...baseEnv(),
      DATABASE_URL: "postgresql://operator:placeholder@db.example.invalid:5432/netthouse?sslmode=verify-ca",
    })).toThrow("exactly one sslmode=verify-full parameter");
    expect(() => loadProductionX402V2Config({
      ...baseEnv(),
      DATABASE_URL: "postgresql://operator:placeholder@db.example.invalid:5432/netthouse?sslmode=verify-full&sslmode=require",
    })).toThrow("exactly one sslmode=verify-full parameter");
  });

  it("rejects IPv4, IPv6, localhost aliases, and legacy numeric loopback hosts in Production URLs", () => {
    const loopbackHosts = [
      "127.0.0.2",
      "127.255.255.255",
      "[::1]",
      "[0:0:0:0:0:0:0:1]",
      "[::ffff:127.0.0.1]",
      "localhost.",
      "api.localhost",
      "2130706433",
      "0x7f000001",
      "0177.0.0.1",
    ];

    for (const host of loopbackHosts) {
      expect(() => loadProductionX402V2Config({
        ...baseEnv(),
        DATABASE_URL: `postgresql://operator:placeholder@${host}:5432/netthouse?sslmode=verify-full`,
      })).toThrow("remote PostgreSQL");
      expect(() => loadProductionX402V2Config({
        ...baseEnv(),
        X402_V2_PRODUCTION_RPC_URL: `https://${host}/rpc`,
      })).toThrow("must be an HTTPS URL");
    }
  });

  it("rejects invalid asset, duplicate payout roles, and signer key/address mismatches", () => {
    expect(() => loadProductionX402V2Config({
      ...baseEnv(),
      X402_V2_PRODUCTION_USDC_ADDRESS: getAddress("0x00000000000000000000000000000000000000b1"),
    })).toThrow("pinned to the verified Base Mainnet USDC address");
    expect(() => loadProductionX402V2Config({
      ...baseEnv(),
      X402_V2_PRODUCTION_TREASURY_ADDRESS: getAddress("0x00000000000000000000000000000000000000a2"),
    })).toThrow("must be unique");
    expect(() => loadProductionX402V2Config({
      ...baseEnv(),
      X402_V2_PRODUCTION_QUOTE_SIGNER_ADDRESS: RELAYER_ADDRESS,
    })).toThrow("must be unique");
    expect(() => loadProductionX402V2Config({
      ...baseEnv(),
      X402_V2_PRODUCTION_QUOTE_SIGNER_ADDRESS: getAddress("0x00000000000000000000000000000000000000a5"),
    })).toThrow("quote signer private key does not match");
    expect(() => loadProductionX402V2Config({
      ...baseEnv(),
      X402_V2_PRODUCTION_RELAYER_ADDRESS: getAddress("0x00000000000000000000000000000000000000a5"),
    })).toThrow("relayer private key does not match");
    expect(() => loadProductionX402V2Config({
      ...baseEnv(),
      X402_V2_PRODUCTION_SELLER_ADDRESS: "0x0000000000000000000000000000000000000000",
    })).toThrow("must be a checksummed 20-byte EVM address");
  });

  it("requires the production keyring, exact price and bounded fee/finality configuration", () => {
    const missingKeyring = baseEnv();
    delete missingKeyring.X402_V2_SIGNED_TX_ACTIVE_KEY_ID;
    expect(() => loadProductionX402V2Config(missingKeyring)).toThrow("X402_V2_SIGNED_TX_ACTIVE_KEY_ID is required");
    expect(() => loadProductionX402V2Config({ ...baseEnv(), X402_V2_PRODUCTION_FEE_BPS: "1001" })).toThrow(
      "exceeds the contract's 10% cap",
    );
    expect(() => loadProductionX402V2Config({ ...baseEnv(), X402_V2_PRODUCTION_PRICE_USDC: "0" })).toThrow(
      "must be a positive USDC amount",
    );
    expect(() => loadProductionX402V2Config({ ...baseEnv(), X402_V2_PRODUCTION_CONFIRMATIONS_REQUIRED: "0" })).toThrow(
      "must be a positive integer",
    );
    expect(() => loadProductionX402V2Config({ ...baseEnv(), X402_V2_PRODUCTION_MAX_DAILY_SETTLEMENTS: "0" })).toThrow(
      "must be a positive integer",
    );
    expect(() => loadProductionX402V2Config({ ...baseEnv(), X402_V2_PRODUCTION_MAX_DAILY_GAS_ETH: "0" })).toThrow(
      "must be a positive ETH amount",
    );
    expect(() => loadProductionX402V2Config({ ...baseEnv(), X402_V2_PRODUCTION_MAX_GAS_PER_SETTLEMENT_ETH: "0.06" })).toThrow(
      "must not exceed the daily gas budget",
    );
    const missingCap = baseEnv();
    delete missingCap.X402_V2_PRODUCTION_MAX_GAS_PER_SETTLEMENT_ETH;
    expect(() => loadProductionX402V2Config(missingCap)).toThrow("X402_V2_PRODUCTION_MAX_GAS_PER_SETTLEMENT_ETH is required");
    const missingTotalCap = baseEnv();
    delete missingTotalCap.X402_V2_PRODUCTION_MAX_DAILY_TOTAL_FEE_ETH;
    expect(() => loadProductionX402V2Config(missingTotalCap)).toThrow("X402_V2_PRODUCTION_MAX_DAILY_TOTAL_FEE_ETH is required");
    expect(() => loadProductionX402V2Config({
      ...baseEnv(),
      X402_V2_PRODUCTION_MAX_TOTAL_FEE_PER_SETTLEMENT_ETH: "0.00011",
    })).toThrow("must not exceed the daily total fee budget");
  });

  it("checks live chain ID, token identity, pinned splitter code, immutables and pause state", async () => {
    const config = loadProductionX402V2Config(baseEnv());
    if (!config) throw new Error("test configuration unexpectedly disabled");
    const reader = makeReader();

    await expect(assertProductionX402V2OnchainReady(config, reader)).resolves.toBeUndefined();
    expect(reader.getChainId).toHaveBeenCalledOnce();
    expect(reader.getBlock).toHaveBeenCalledExactlyOnceWith({ blockTag: "finalized" });
    expect(reader.getBytecode).toHaveBeenCalledTimes(2);
    expect(reader.readContract).toHaveBeenCalledTimes(8);
  });

  it("fails startup when the Base finalized block tag is unavailable or invalid", async () => {
    const config = loadProductionX402V2Config(baseEnv());
    if (!config) throw new Error("test configuration unexpectedly disabled");

    await expect(assertProductionX402V2OnchainReady(config, makeReader({
      getBlock: vi.fn(async () => { throw new Error("provider does not support finalized block tag"); }),
    }))).rejects.toThrow("Base finalized block tag is unavailable");

    await expect(assertProductionX402V2OnchainReady(config, makeReader({
      getBlock: vi.fn(async () => ({ number: null, hash: `0x${"f".repeat(64)}` as Hex })),
    }))).rejects.toThrow("Base finalized block tag is invalid");

    await expect(assertProductionX402V2OnchainReady(config, makeReader({
      getBlock: vi.fn(async () => ({ number: 123n, hash: "0x" as Hex })),
    }))).rejects.toThrow("Base finalized block tag is invalid");
  });

  it("refuses wrong chain, missing/mismatched code, incorrect getters, and paused contract", async () => {
    const config = loadProductionX402V2Config(baseEnv());
    if (!config) throw new Error("test configuration unexpectedly disabled");

    await expect(assertProductionX402V2OnchainReady(config, makeReader({
      getChainId: vi.fn(async () => 31_337),
    }))).rejects.toThrow("requires Base Mainnet chain ID 8453");

    await expect(assertProductionX402V2OnchainReady(config, makeReader({
      getBytecode: vi.fn(async () => "0x6003" as Hex),
    }))).rejects.toThrow("runtime code hash does not match");

    await expect(assertProductionX402V2OnchainReady(config, makeReader({
      readContract: vi.fn(async ({ functionName }) => functionName === "paused" ? true :
        functionName === "name" ? "USD Coin" : functionName === "symbol" ? "USDC" : functionName === "decimals" ? 6 :
          functionName === "usdc" ? config.asset : functionName === "quoteSigner" ? config.quoteSignerAddress :
            functionName === "feeRecipient" ? config.treasury : config.pauseGuardian),
    }))).rejects.toThrow("must not be paused");

    await expect(assertProductionX402V2OnchainReady(config, makeReader({
      readContract: vi.fn(async ({ functionName }) => functionName === "quoteSigner" ? config.relayerAddress :
        functionName === "name" ? "USD Coin" : functionName === "symbol" ? "USDC" : functionName === "decimals" ? 6 :
          functionName === "usdc" ? config.asset : functionName === "feeRecipient" ? config.treasury :
            functionName === "pauseGuardian" ? config.pauseGuardian : false),
    }))).rejects.toThrow("quoteSigner getter does not match configuration");
  });

  it("does not surface an RPC exception that might contain a credential-bearing URL", async () => {
    const config = loadProductionX402V2Config(baseEnv());
    if (!config) throw new Error("test configuration unexpectedly disabled");
    const reader = makeReader({ getChainId: vi.fn(async () => { throw new Error("https://rpc.invalid/secret-token"); }) });

    await expect(assertProductionX402V2OnchainReady(config, reader)).rejects.toThrow(
      "Base Mainnet RPC chain ID is unavailable",
    );
    await expect(assertProductionX402V2OnchainReady(config, reader)).rejects.not.toThrow("secret-token");
  });
});
