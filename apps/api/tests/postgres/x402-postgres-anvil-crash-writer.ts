import { writeSync } from "node:fs";
import postgres from "postgres";
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  http,
  keccak256,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { createViemFeeSplitChainClient, ViemFeeSplitSettlementAdapter } from "../../src/x402/v2/contract-adapter.js";
import type { FeeSplitCall } from "../../src/x402/v2/fee-split-facilitator.js";
import {
  createFeeSplitSettlementDbStore,
  type FeeSplitSettlementSqlClient,
} from "../../src/x402/v2/settlement-db-store.js";
import { createKeyringSignedTransactionCipher } from "../../src/x402/v2/signed-transaction-keyring.js";
import { feeSplitFingerprint, feeSplitRequestHash } from "../../src/x402/v2/settlement-store.js";
import { requireLocalPostgresTestUrl } from "./x402-postgres-test-config.js";

const TEST_CIPHER = createKeyringSignedTransactionCipher({
  activeKeyId: "postgres-test",
  keys: { "postgres-test": `0x${"4".repeat(64)}` as Hex },
});
const ANVIL_DEVELOPMENT_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80" as const;
const RELAYER_ACCOUNT = privateKeyToAccount(ANVIL_DEVELOPMENT_KEY);

function requiredEnvironment(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required for the local PostgreSQL/Anvil crash test`);
  return value;
}

async function main(): Promise<never> {
  const databaseUrl = requireLocalPostgresTestUrl();
  const rpcUrl = new URL(requiredEnvironment("X402_TEST_ANVIL_RPC_URL"));
  if (rpcUrl.protocol !== "http:" || rpcUrl.hostname !== "127.0.0.1" || !rpcUrl.port) {
    throw new Error("The Anvil crash test accepts only an explicit loopback HTTP RPC URL");
  }
  const call = JSON.parse(requiredEnvironment("X402_TEST_FEE_SPLIT_CALL")) as FeeSplitCall;
  if (call.network !== "eip155:31337" || call.quote.chainId !== "31337") {
    throw new Error("The Anvil crash test is restricted to chain ID 31337");
  }

  const sql = postgres(databaseUrl, {
    max: 4,
    connect_timeout: 5,
    idle_timeout: 5,
    prepare: false,
  });
  const verifierSql = postgres(databaseUrl, {
    max: 1,
    connect_timeout: 5,
    idle_timeout: 5,
    prepare: false,
  });
  const store = createFeeSplitSettlementDbStore(sql as unknown as FeeSplitSettlementSqlClient);
  const verifierStore = createFeeSplitSettlementDbStore(verifierSql as unknown as FeeSplitSettlementSqlClient);
  const chain = defineChain({
    id: 31337,
    name: "Netthouse Local Anvil",
    nativeCurrency: { name: "Anvil ETH", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [rpcUrl.toString()] } },
    testnet: true,
  });
  const publicClient = createPublicClient({ chain, transport: http(rpcUrl.toString(), { timeout: 5_000 }) });
  const walletClient = createWalletClient({
    account: RELAYER_ACCOUNT,
    chain,
    transport: http(rpcUrl.toString(), { timeout: 5_000 }),
  });
  if (await publicClient.getChainId() !== 31337) throw new Error("Refusing a non-Anvil chain ID");

  const chainClient = createViemFeeSplitChainClient({
    publicClient,
    walletClient: {
      prepareTransactionRequest: (request: unknown) => walletClient.prepareTransactionRequest(request as never),
      signTransaction: (request: unknown) => walletClient.signTransaction(request as never) as Promise<Hex>,
      sendRawTransaction: async ({ serializedTransaction }: { serializedTransaction: Hex }) => {
        const fingerprint = feeSplitFingerprint(call);
        const record = await verifierStore.get(fingerprint);
        if (
          !record || record.status !== "prepared" || record.requestHash !== feeSplitRequestHash(call) ||
          !record.transaction || !record.encryptedSignedTransaction
        ) {
          throw new Error("A separately connected PostgreSQL reader did not observe the committed prepared outbox row");
        }
        const persistedBytes = TEST_CIPHER.decrypt(record.encryptedSignedTransaction);
        const localHash = keccak256(serializedTransaction);
        if (persistedBytes !== serializedTransaction || record.transaction.toLowerCase() !== localHash.toLowerCase()) {
          throw new Error("Outbox bytes/hash do not match the transaction about to be broadcast");
        }
        await verifierSql.end({ timeout: 2 });

        const rpcHash = await walletClient.sendRawTransaction({ serializedTransaction });
        if (rpcHash.toLowerCase() !== localHash.toLowerCase()) {
          throw new Error("Anvil returned a hash different from the committed signed bytes");
        }

        // Exit synchronously after Anvil accepts the transaction; adapter markSubmitted is unreachable.
        writeSync(1, `${JSON.stringify({
          fingerprint,
          requestHash: record.requestHash,
          statusBeforeBroadcast: record.status,
          transaction: record.transaction,
          outboxRawHash: keccak256(persistedBytes),
          rpcHash,
        })}\n`);
        process.exit(0);
      },
    },
    relayerAddress: RELAYER_ACCOUNT.address,
    splitterAddress: call.quote.splitter as `0x${string}`,
  });
  const adapter = new ViemFeeSplitSettlementAdapter(
    chainClient,
    call.quote.splitter as `0x${string}`,
    TEST_CIPHER,
    store,
    5_000,
  );

  await adapter.settle(call);
  throw new Error("Expected process exit immediately after Anvil accepted the persisted transaction");
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.stack ?? error.message : String(error);
  writeSync(2, `${message}\n`);
  process.exit(1);
});
