import "dotenv/config";
import Fastify from "fastify";
import cors from "@fastify/cors";
import { client } from "@netthouse/db";
import { createPublicClient, createWalletClient, http } from "viem";
import { base, foundry } from "viem/chains";
import agentRoutes from "./routes/agents.js";
import accountRoutes from "./routes/accounts.js";
import paymentRoutes from "./routes/payments.js";
import transactionRoutes from "./routes/transactions.js";
import premiumRoutes from "./routes/premium.js";
import clearingRoutes from "./routes/clearing.js";
import apiKeyRoutes from "./routes/api-keys.js";
import { organizationRoutes } from "./routes/organizations.js";
import discoverRoutes from "./routes/discover.js";
import commissionRoutes from "./routes/commission.js";
import billingRoutes from "./routes/billing.js";
import { writeX402Event } from "./lib/x402-events.js";
import type { X402PaymentContext } from "./middleware/x402.js";
import { loadLocalX402V2Config } from "./x402/v2/local-config.js";
import { registerFeeSplitV2Routes, registerLocalFeeSplitV2Routes } from "./x402/v2/fastify.js";
import { createFeeSplitServerHandler } from "./x402/v2/fee-split-server.js";
import { createFeeSplitFacilitatorHandler } from "./x402/v2/fee-split-facilitator.js";
import { createViemFeeSplitChainClient, ViemFeeSplitSettlementAdapter } from "./x402/v2/contract-adapter.js";
import { createKeyringSignedTransactionCipher } from "./x402/v2/signed-transaction-keyring.js";
import {
  assertProductionX402V2OnchainReady,
  assertProductionX402V2SchemaReady,
  loadProductionX402V2Config,
} from "./x402/v2/production-config.js";
import type { ProductionX402V2ChainReader } from "./x402/v2/production-config.js";
import { createCoinbaseMarketDataProvider } from "./x402/v2/coinbase-market-data.js";
import { createCoinbaseMarketDataResourceRoute } from "./x402/v2/coinbase-market-data-route.js";

const server = Fastify({ logger: true });

await server.register(cors, {
  origin: [
    "http://localhost:3000",
    "https://localhost:3000",
    /^https:\/\/.*\.vercel\.app$/,
    /^https:\/\/.*\.onrender\.com$/,
    /^https:\/\/(www\.)?netthouse\.com$/,
    /^https:\/\/app\.netthouse\.com$/,
  ],
  methods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
  allowedHeaders: [
    "Content-Type",
    "Authorization",
    "X-Payment",
    "X-Netthouse-Attempt-Id",
    "PAYMENT-SIGNATURE",
  ],
  exposedHeaders: ["PAYMENT-REQUIRED", "PAYMENT-RESPONSE"],
  credentials: true,
});

server.get("/health", async () => {
  return {
    status: "ok",
    service: "netthouse-api",
    time: new Date().toISOString(),
  };
});

server.addHook("onResponse", async (request, reply) => {
  const payment = (request as typeof request & { x402Payment?: X402PaymentContext }).x402Payment;
  if (!payment) return;

  const delivered = reply.statusCode >= 200 && reply.statusCode < 300;
  await writeX402Event({
    orgId: payment.orgId,
    paymentId: payment.paymentId ?? null,
    attemptId: payment.attemptId,
    requestId: payment.requestId,
    eventType: delivered ? "x402.resource_delivered" : "x402.resource_failed_after_payment",
    severity: delivered ? "success" : "error",
    network: payment.network,
    resource: payment.resource,
    amountRaw: payment.amount,
    payerAddress: payment.fromAddress,
    payToAddress: payment.payToAddress,
    txHash: payment.txHash || null,
    httpStatus: reply.statusCode,
  });
});

server.get("/", async () => {
  return { name: "Netthouse API", version: "0.1.0" };
});

await server.register(organizationRoutes);
await server.register(agentRoutes);
await server.register(accountRoutes);
await server.register(transactionRoutes);
await server.register(premiumRoutes);
await server.register(clearingRoutes);
await server.register(apiKeyRoutes);
await server.register(paymentRoutes);
await server.register(discoverRoutes);
await server.register(commissionRoutes);
await server.register(billingRoutes);

const localX402V2 = loadLocalX402V2Config();
const productionX402V2 = loadProductionX402V2Config();
if (productionX402V2) {
  await assertProductionX402V2SchemaReady((statement) => client.unsafe(statement));
}
if (localX402V2 && productionX402V2) {
  throw new Error("Local Anvil and Production Base Mainnet x402 runtimes cannot be enabled together");
}
if (localX402V2) {
  const { createFeeSplitSettlementDbStore } = await import("./x402/v2/settlement-db-store.js");
  const { createFeeSplitReconciliationLeaseStore } = await import("./x402/v2/reconciliation-lease-store.js");
  const settlementDbClient = client as unknown as Parameters<typeof createFeeSplitSettlementDbStore>[0];
  const settlementStore = createFeeSplitSettlementDbStore(settlementDbClient);
  const reconciliationLeaseStore = createFeeSplitReconciliationLeaseStore(settlementDbClient);
  const publicClient = createPublicClient({
    chain: foundry,
    transport: http(localX402V2.rpcUrl),
  });
  const walletClient = createWalletClient({
    account: localX402V2.relayer,
    chain: foundry,
    transport: http(localX402V2.rpcUrl),
  });
  const chainClient = createViemFeeSplitChainClient({
    publicClient,
    walletClient,
    relayerAddress: localX402V2.relayer.address,
    splitterAddress: localX402V2.splitter,
  });
  const transactionCipher = createKeyringSignedTransactionCipher({
    activeKeyId: "local-anvil",
    keys: { "local-anvil": localX402V2.signedTransactionEncryptionKey },
    legacyV1Key: localX402V2.signedTransactionEncryptionKey,
  });
  const settlementAdapter = new ViemFeeSplitSettlementAdapter(
    chainClient,
    localX402V2.splitter,
    transactionCipher,
    settlementStore,
    15_000,
    localX402V2.confirmationsRequired,
    localX402V2.finalityTimeoutMs,
  );
  const { startFeeSplitReconciliationWorker } = await import("./x402/v2/reconciliation-worker.js");
  const reconciliationWorker = startFeeSplitReconciliationWorker({
    store: settlementStore,
    leaseStore: reconciliationLeaseStore,
    chain: chainClient,
    transactionCipher,
    splitterAddress: localX402V2.splitter,
    confirmationsRequired: localX402V2.confirmationsRequired,
    finalityTimeoutMs: localX402V2.finalityTimeoutMs,
    onError: (error) => server.log.error({ error }, "Local x402 fee-split reconciliation failed"),
  });
  server.addHook("onClose", async () => {
    await reconciliationWorker.stop();
  });
  const serverHandler = createFeeSplitServerHandler({
    network: localX402V2.network,
    asset: localX402V2.asset,
    splitter: localX402V2.splitter,
    assetDomainName: localX402V2.assetDomainName,
    quoteSigner: localX402V2.quoteSigner,
    resolvePolicy: () => ({
      seller: localX402V2.seller,
      feeRecipient: localX402V2.feeRecipient,
      feeBps: 1_000,
      policyId: "local-anvil-demo",
      policyVersion: 1,
    }),
  });
  const facilitatorHandler = createFeeSplitFacilitatorHandler({
    network: localX402V2.network,
    asset: localX402V2.asset,
    splitter: localX402V2.splitter,
    feeRecipient: localX402V2.feeRecipient,
    assetDomainName: localX402V2.assetDomainName,
    quoteSigner: localX402V2.quoteSigner.address,
    relayerAddress: localX402V2.relayer.address,
    adapter: settlementAdapter,
  });
  await registerLocalFeeSplitV2Routes(server, {
    network: localX402V2.network,
    asset: localX402V2.asset,
    splitter: localX402V2.splitter,
    serverHandler,
    facilitatorHandler,
  });
  server.log.warn("Local x402 v2 fee split is enabled only against loopback Anvil chain 31337");
}

if (productionX402V2) {
  const { createFeeSplitSettlementDbStore } = await import("./x402/v2/settlement-db-store.js");
  const { createFeeSplitReconciliationLeaseStore } = await import("./x402/v2/reconciliation-lease-store.js");
  const settlementDbClient = client as unknown as Parameters<typeof createFeeSplitSettlementDbStore>[0];
  const settlementStore = createFeeSplitSettlementDbStore(settlementDbClient, {
    maxDailySettlements: productionX402V2.maxDailySettlements,
    maxDailyGasWei: productionX402V2.maxDailyGasWei,
    maxGasPerSettlementWei: productionX402V2.maxGasPerSettlementWei,
    maxDailyTotalFeeWei: productionX402V2.maxDailyTotalFeeWei,
    maxTotalFeePerSettlementWei: productionX402V2.maxTotalFeePerSettlementWei,
  });
  const reconciliationLeaseStore = createFeeSplitReconciliationLeaseStore(settlementDbClient);
  const publicClient = createPublicClient({
    chain: base,
    transport: http(productionX402V2.rpcUrl),
  });
  await assertProductionX402V2OnchainReady(
    productionX402V2,
    publicClient as unknown as ProductionX402V2ChainReader,
  );
  const walletClient = createWalletClient({
    account: productionX402V2.relayer,
    chain: base,
    transport: http(productionX402V2.rpcUrl),
  });
  const chainClient = createViemFeeSplitChainClient({
    publicClient,
    walletClient,
    relayerAddress: productionX402V2.relayer.address,
    splitterAddress: productionX402V2.splitter,
  });
  const transactionCipher = productionX402V2.signedTransactionCipher;
  const settlementAdapter = new ViemFeeSplitSettlementAdapter(
    chainClient,
    productionX402V2.splitter,
    transactionCipher,
    settlementStore,
    15_000,
    productionX402V2.confirmationsRequired,
    productionX402V2.finalityTimeoutMs,
    true,
    5_000,
  );
  const { startFeeSplitReconciliationWorker } = await import("./x402/v2/reconciliation-worker.js");
  const reconciliationWorker = startFeeSplitReconciliationWorker({
    store: settlementStore,
    leaseStore: reconciliationLeaseStore,
    chain: chainClient,
    transactionCipher,
    splitterAddress: productionX402V2.splitter,
    confirmationsRequired: productionX402V2.confirmationsRequired,
    requireBaseFinalizedBlock: true,
    finalityTimeoutMs: productionX402V2.finalityTimeoutMs,
    onError: () => server.log.error("Production x402 fee-split reconciliation failed"),
  });
  server.addHook("onClose", async () => {
    await reconciliationWorker.stop();
  });
  const serverHandler = createFeeSplitServerHandler({
    network: productionX402V2.network,
    asset: productionX402V2.asset,
    splitter: productionX402V2.splitter,
    assetDomainName: productionX402V2.assetDomainName,
    quoteSigner: productionX402V2.quoteSigner,
    resolvePolicy: () => ({
      seller: productionX402V2.seller,
      feeRecipient: productionX402V2.treasury,
      feeBps: productionX402V2.feeBps,
      policyId: "base-mainnet-market-data-pilot",
      policyVersion: 1,
    }),
  });
  const facilitatorHandler = createFeeSplitFacilitatorHandler({
    network: productionX402V2.network,
    asset: productionX402V2.asset,
    splitter: productionX402V2.splitter,
    feeRecipient: productionX402V2.treasury,
    assetDomainName: productionX402V2.assetDomainName,
    quoteSigner: productionX402V2.quoteSignerAddress,
    relayerAddress: productionX402V2.relayerAddress,
    adapter: settlementAdapter,
  });
  const marketDataProvider = createCoinbaseMarketDataProvider();
  await registerFeeSplitV2Routes(server, {
    network: productionX402V2.network,
    asset: productionX402V2.asset,
    splitter: productionX402V2.splitter,
    serverHandler,
    facilitatorHandler,
    resource: createCoinbaseMarketDataResourceRoute({
      price: productionX402V2.price,
      provider: marketDataProvider,
    }),
  });
  server.log.warn("Base Mainnet x402 fee split is enabled by explicit Production configuration");
}

const port = Number(process.env.API_PORT ?? process.env.PORT ?? 3001);
const host = process.env.API_HOST ?? "0.0.0.0";

try {
  await server.listen({ port, host });
  console.log(`🚀 Netthouse API running on http://${host}:${port}`);
} catch (err) {
  server.log.error(err);
  process.exit(1);
}
