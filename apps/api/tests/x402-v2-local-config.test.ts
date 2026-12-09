import { describe, expect, it } from "vitest";
import { privateKeyToAccount } from "viem/accounts";
import { loadLocalX402V2Config } from "../src/x402/v2/local-config.js";

const QUOTE_KEY = `0x${"0".repeat(63)}6`;
const RELAYER_KEY = `0x${"0".repeat(63)}7`;
const quoteAddress = privateKeyToAccount(QUOTE_KEY).address;
const baseEnv = {
  NODE_ENV: "development",
  API_HOST: "127.0.0.1",
  X402_V2_LOCAL_ENABLED: "true",
  X402_V2_LOCAL_RPC_URL: "http://127.0.0.1:8545",
  DATABASE_URL: "postgresql://netthouse:netthouse_local@127.0.0.1:5432/netthouse",
  X402_V2_LOCAL_NETWORK: "eip155:31337",
  X402_V2_LOCAL_ASSET_ADDRESS: "0x00000000000000000000000000000000000000a1",
  X402_V2_LOCAL_SPLITTER_ADDRESS: "0x00000000000000000000000000000000000000b1",
  X402_V2_LOCAL_SELLER_ADDRESS: "0x00000000000000000000000000000000000000c1",
  X402_V2_LOCAL_FEE_RECIPIENT_ADDRESS: "0x00000000000000000000000000000000000000d1",
  X402_V2_LOCAL_QUOTE_SIGNER_ADDRESS: quoteAddress,
  X402_V2_LOCAL_QUOTE_SIGNER_PRIVATE_KEY: QUOTE_KEY,
  X402_V2_LOCAL_RELAYER_PRIVATE_KEY: RELAYER_KEY,
  X402_V2_LOCAL_SIGNED_TX_ENCRYPTION_KEY: `0x${"1".repeat(64)}`,
  X402_V2_LOCAL_ASSET_DOMAIN_NAME: "USD Coin",
} satisfies NodeJS.ProcessEnv;

describe("local x402 v2 configuration gate", () => {
  it("is disabled by default without reading or requiring local credentials", () => {
    expect(loadLocalX402V2Config({ NODE_ENV: "production" })).toBeUndefined();
  });

  it("rejects Production even if the explicit local flag is set", () => {
    expect(() => loadLocalX402V2Config({ ...baseEnv, NODE_ENV: "production" })).toThrow(
      "only be enabled with NODE_ENV=development",
    );
  });

  it("requires the API listener to be loopback-bound", () => {
    expect(() => loadLocalX402V2Config({ ...baseEnv, API_HOST: "0.0.0.0" })).toThrow(
      "requires API_HOST",
    );
  });

  it("rejects a public RPC host and any non-Anvil network", () => {
    expect(() => loadLocalX402V2Config({ ...baseEnv, X402_V2_LOCAL_RPC_URL: "https://mainnet.base.org" })).toThrow(
      "must point directly to loopback",
    );
    expect(() => loadLocalX402V2Config({ ...baseEnv, X402_V2_LOCAL_NETWORK: "eip155:8453" })).toThrow(
      "only supports eip155:31337",
    );
  });

  it("rejects a remote database for the local fee-split ledger", () => {
    expect(() => loadLocalX402V2Config({
      ...baseEnv,
      DATABASE_URL: "postgresql://user:password@ep-example.neon.tech/neondb",
    })).toThrow("loopback PostgreSQL database");
  });

  it("recognizes the full IPv4 loopback range and IPv6 loopback spellings", () => {
    for (const endpoint of [
      { apiHost: "127.0.0.2", urlHost: "127.0.0.2" },
      { apiHost: "127.255.255.255", urlHost: "127.255.255.255" },
      { apiHost: "::1", urlHost: "[0:0:0:0:0:0:0:1]" },
      { apiHost: "::ffff:127.0.0.1", urlHost: "[::ffff:127.0.0.1]" },
      { apiHost: "localhost.", urlHost: "localhost." },
      { apiHost: "api.localhost", urlHost: "api.localhost" },
    ]) {
      expect(loadLocalX402V2Config({
        ...baseEnv,
        API_HOST: endpoint.apiHost,
        X402_V2_LOCAL_RPC_URL: `http://${endpoint.urlHost}:8545`,
        DATABASE_URL: `postgresql://netthouse:netthouse_local@${endpoint.urlHost}:5432/netthouse`,
      })).toBeDefined();
    }
  });

  it("rejects non-canonical numeric host aliases instead of trusting DNS interpretation", () => {
    for (const host of ["2130706433", "0x7f000001", "0177.0.0.1"]) {
      expect(() => loadLocalX402V2Config({
        ...baseEnv,
        DATABASE_URL: `postgresql://user:password@${host}:5432/netthouse`,
      })).toThrow("loopback PostgreSQL database");
    }
  });

  it("requires a dedicated 32-byte local encryption key", () => {
    expect(() => loadLocalX402V2Config({ ...baseEnv, X402_V2_LOCAL_SIGNED_TX_ENCRYPTION_KEY: "" })).toThrow(
      "X402_V2_LOCAL_SIGNED_TX_ENCRYPTION_KEY is required",
    );
    expect(() => loadLocalX402V2Config({ ...baseEnv, X402_V2_LOCAL_SIGNED_TX_ENCRYPTION_KEY: "0x1234" })).toThrow(
      "must be a 32-byte hex key",
    );
  });

  it("keeps the encryption key separate from signing keys and rejects an all-zero placeholder", () => {
    expect(() => loadLocalX402V2Config({ ...baseEnv, X402_V2_LOCAL_SIGNED_TX_ENCRYPTION_KEY: QUOTE_KEY })).toThrow(
      "must be distinct from all signing keys",
    );
    expect(() => loadLocalX402V2Config({ ...baseEnv, X402_V2_LOCAL_SIGNED_TX_ENCRYPTION_KEY: RELAYER_KEY })).toThrow(
      "must be distinct from all signing keys",
    );
    expect(() => loadLocalX402V2Config({
      ...baseEnv,
      X402_V2_LOCAL_SIGNED_TX_ENCRYPTION_KEY: `0x${"0".repeat(64)}`,
    })).toThrow("must not be all zero");
  });

  it("loads only local addresses and dedicated test keys for Anvil", () => {
    const config = loadLocalX402V2Config(baseEnv);
    expect(config).toMatchObject({
      network: "eip155:31337",
      rpcUrl: "http://127.0.0.1:8545/",
      databaseUrl: baseEnv.DATABASE_URL,
      asset: baseEnv.X402_V2_LOCAL_ASSET_ADDRESS,
      splitter: baseEnv.X402_V2_LOCAL_SPLITTER_ADDRESS,
      seller: baseEnv.X402_V2_LOCAL_SELLER_ADDRESS,
      feeRecipient: baseEnv.X402_V2_LOCAL_FEE_RECIPIENT_ADDRESS,
      assetDomainName: "USD Coin",
      confirmationsRequired: 1,
      finalityTimeoutMs: 5_000,
    });
    expect(config?.quoteSigner.address).toBe(quoteAddress);
  });

  it("loads bounded local confirmation and finality-timeout overrides", () => {
    const config = loadLocalX402V2Config({
      ...baseEnv,
      X402_V2_LOCAL_CONFIRMATIONS_REQUIRED: "12",
      X402_V2_LOCAL_FINALITY_TIMEOUT_MS: "7500",
    });

    expect(config).toMatchObject({ confirmationsRequired: 12, finalityTimeoutMs: 7_500 });
  });

  it("rejects zero, non-integer, and out-of-range finality settings", () => {
    expect(() => loadLocalX402V2Config({ ...baseEnv, X402_V2_LOCAL_CONFIRMATIONS_REQUIRED: "0" })).toThrow(
      "X402_V2_LOCAL_CONFIRMATIONS_REQUIRED must be a positive integer",
    );
    expect(() => loadLocalX402V2Config({ ...baseEnv, X402_V2_LOCAL_CONFIRMATIONS_REQUIRED: "100001" })).toThrow(
      "X402_V2_LOCAL_CONFIRMATIONS_REQUIRED is outside the allowed range",
    );
    expect(() => loadLocalX402V2Config({ ...baseEnv, X402_V2_LOCAL_FINALITY_TIMEOUT_MS: "5.5" })).toThrow(
      "X402_V2_LOCAL_FINALITY_TIMEOUT_MS must be a positive integer",
    );
    expect(() => loadLocalX402V2Config({ ...baseEnv, X402_V2_LOCAL_FINALITY_TIMEOUT_MS: "120001" })).toThrow(
      "X402_V2_LOCAL_FINALITY_TIMEOUT_MS is outside the allowed range",
    );
  });
});
