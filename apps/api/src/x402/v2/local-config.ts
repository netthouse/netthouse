import { privateKeyToAccount } from "viem/accounts";
import type { Address, Hex } from "viem";
import type { LocalAccount } from "viem/accounts";
import { LOCAL_X402_V2_NETWORK } from "./fastify.js";
import { parseSignedTransactionEncryptionKey } from "./signed-transaction-cipher.js";

const ADDRESS_PATTERN = /^0x[a-f0-9]{40}$/i;
const PRIVATE_KEY_PATTERN = /^0x[a-f0-9]{64}$/i;
const SECP256K1_ORDER = BigInt("0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141");
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);

export interface LocalX402V2Config {
  network: typeof LOCAL_X402_V2_NETWORK;
  rpcUrl: string;
  databaseUrl: string;
  asset: Address;
  splitter: Address;
  seller: Address;
  feeRecipient: Address;
  assetDomainName: string;
  signedTransactionEncryptionKey: Hex;
  confirmationsRequired: number;
  finalityTimeoutMs: number;
  quoteSigner: LocalAccount;
  relayer: LocalAccount;
}

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name]?.trim();
  if (!value) throw new Error(`${name} is required when local x402 v2 is enabled`);
  return value;
}

function parseAddress(value: string, name: string): Address {
  if (!ADDRESS_PATTERN.test(value)) throw new Error(`${name} must be a 20-byte EVM address`);
  return value as Address;
}

function parsePrivateKey(value: string, name: string): Hex {
  if (!PRIVATE_KEY_PATTERN.test(value)) throw new Error(`${name} must be a 32-byte hex private key`);
  const scalar = BigInt(value);
  if (scalar <= 0n || scalar >= SECP256K1_ORDER) throw new Error(`${name} is outside the secp256k1 scalar range`);
  return value as Hex;
}

function parseBoundedPositiveInteger(
  env: NodeJS.ProcessEnv,
  name: string,
  fallback: number,
  maximum: number,
): number {
  const raw = env[name]?.trim();
  if (raw === undefined || raw === "") return fallback;
  if (!/^[1-9][0-9]*$/.test(raw)) throw new Error(`${name} must be a positive integer`);
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value > maximum) throw new Error(`${name} is outside the allowed range`);
  return value;
}

function assertLoopbackRpc(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("X402_V2_LOCAL_RPC_URL must be a loopback HTTP URL");
  }
  if (
    url.protocol !== "http:" ||
    !LOOPBACK_HOSTS.has(url.hostname) ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  ) {
    throw new Error("X402_V2_LOCAL_RPC_URL must point directly to loopback over HTTP");
  }
  return url.toString();
}

function assertLoopbackDatabaseUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("DATABASE_URL must be a loopback PostgreSQL URL when local x402 v2 is enabled");
  }
  if (
    (url.protocol !== "postgres:" && url.protocol !== "postgresql:") ||
    !LOOPBACK_HOSTS.has(url.hostname) ||
    !url.pathname || url.pathname === "/" ||
    url.search || url.hash
  ) {
    throw new Error("DATABASE_URL must point directly to a loopback PostgreSQL database for local x402 v2");
  }
  return value;
}

export function loadLocalX402V2Config(
  env: NodeJS.ProcessEnv = process.env,
): LocalX402V2Config | undefined {
  if (env.X402_V2_LOCAL_ENABLED !== "true") return undefined;
  if (env.NODE_ENV !== "development") {
    throw new Error("Local x402 v2 can only be enabled with NODE_ENV=development");
  }
  if (!LOOPBACK_HOSTS.has(env.API_HOST?.trim() ?? "0.0.0.0")) {
    throw new Error("Local x402 v2 requires API_HOST to be 127.0.0.1, localhost, or ::1");
  }
  if (env.X402_V2_LOCAL_NETWORK && env.X402_V2_LOCAL_NETWORK !== LOCAL_X402_V2_NETWORK) {
    throw new Error(`Local x402 v2 only supports ${LOCAL_X402_V2_NETWORK}`);
  }

  const rpcUrl = assertLoopbackRpc(required(env, "X402_V2_LOCAL_RPC_URL"));
  const databaseUrl = assertLoopbackDatabaseUrl(required(env, "DATABASE_URL"));
  const asset = parseAddress(required(env, "X402_V2_LOCAL_ASSET_ADDRESS"), "X402_V2_LOCAL_ASSET_ADDRESS");
  const splitter = parseAddress(required(env, "X402_V2_LOCAL_SPLITTER_ADDRESS"), "X402_V2_LOCAL_SPLITTER_ADDRESS");
  const seller = parseAddress(required(env, "X402_V2_LOCAL_SELLER_ADDRESS"), "X402_V2_LOCAL_SELLER_ADDRESS");
  const feeRecipient = parseAddress(required(env, "X402_V2_LOCAL_FEE_RECIPIENT_ADDRESS"), "X402_V2_LOCAL_FEE_RECIPIENT_ADDRESS");
  const expectedQuoteSigner = parseAddress(
    required(env, "X402_V2_LOCAL_QUOTE_SIGNER_ADDRESS"),
    "X402_V2_LOCAL_QUOTE_SIGNER_ADDRESS",
  );
  const quoteSignerKey = parsePrivateKey(
    required(env, "X402_V2_LOCAL_QUOTE_SIGNER_PRIVATE_KEY"),
    "X402_V2_LOCAL_QUOTE_SIGNER_PRIVATE_KEY",
  );
  const relayerKey = parsePrivateKey(
    required(env, "X402_V2_LOCAL_RELAYER_PRIVATE_KEY"),
    "X402_V2_LOCAL_RELAYER_PRIVATE_KEY",
  );
  const signedTransactionEncryptionKey = parseSignedTransactionEncryptionKey(
    required(env, "X402_V2_LOCAL_SIGNED_TX_ENCRYPTION_KEY"),
  );

  const knownNonLocalKeys = [
    env.X402_FACILITATOR_PRIVATE_KEY,
    env.X402_LIVE_FACILITATOR_PRIVATE_KEY,
    env.X402_TEST_FACILITATOR_PRIVATE_KEY,
  ].filter((value): value is string => Boolean(value));
  if (knownNonLocalKeys.some((key) => key.toLowerCase() === quoteSignerKey.toLowerCase() || key.toLowerCase() === relayerKey.toLowerCase())) {
    throw new Error("Local x402 v2 keys must not reuse any existing facilitator key");
  }
  const signingKeys = [quoteSignerKey, relayerKey, ...knownNonLocalKeys];
  if (signingKeys.some((key) => key.toLowerCase() === signedTransactionEncryptionKey.toLowerCase())) {
    throw new Error("Local signed transaction encryption key must be distinct from all signing keys");
  }
  if (/^0x0{64}$/i.test(signedTransactionEncryptionKey)) {
    throw new Error("Local signed transaction encryption key must not be all zero");
  }
  if (quoteSignerKey.toLowerCase() === relayerKey.toLowerCase()) {
    throw new Error("Local quote signer and relayer must use separate keys");
  }
  if (seller.toLowerCase() === feeRecipient.toLowerCase()) {
    throw new Error("Local seller and fee recipient must be different addresses");
  }

  const quoteSigner = privateKeyToAccount(quoteSignerKey);
  const relayer = privateKeyToAccount(relayerKey);
  if (quoteSigner.address.toLowerCase() !== expectedQuoteSigner.toLowerCase()) {
    throw new Error("Local quote signer private key does not match its configured address");
  }

  const assetDomainName = env.X402_V2_LOCAL_ASSET_DOMAIN_NAME?.trim() || "USD Coin";
  if (assetDomainName.length > 100) throw new Error("Local asset domain name is too long");
  const confirmationsRequired = parseBoundedPositiveInteger(
    env, "X402_V2_LOCAL_CONFIRMATIONS_REQUIRED", 1, 100_000,
  );
  const finalityTimeoutMs = parseBoundedPositiveInteger(
    env, "X402_V2_LOCAL_FINALITY_TIMEOUT_MS", 5_000, 120_000,
  );

  return {
    network: LOCAL_X402_V2_NETWORK,
    rpcUrl,
    databaseUrl,
    asset,
    splitter,
    seller,
    feeRecipient,
    assetDomainName,
    signedTransactionEncryptionKey,
    confirmationsRequired,
    finalityTimeoutMs,
    quoteSigner,
    relayer,
  };
}
