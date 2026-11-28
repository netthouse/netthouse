import "dotenv/config";
import Fastify from "fastify";
import cors from "@fastify/cors";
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
  ],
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

const port = Number(process.env.API_PORT ?? process.env.PORT ?? 3001);
const host = process.env.API_HOST ?? "0.0.0.0";

try {
  await server.listen({ port, host });
  console.log(`🚀 Netthouse API running on http://${host}:${port}`);
} catch (err) {
  server.log.error(err);
  process.exit(1);
}
