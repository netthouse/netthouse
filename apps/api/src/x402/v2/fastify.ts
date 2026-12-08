import { x402Facilitator } from "@x402/core/facilitator";
import type { FacilitatorClient, RoutesConfig } from "@x402/core/http";
import { x402ResourceServer } from "@x402/core/server";
import type {
  Network,
  PaymentPayload,
  PaymentRequirements,
  Price,
  SchemeNetworkFacilitator,
  SchemeNetworkServer,
  SupportedResponse,
} from "@x402/core/types";
import { paymentMiddleware } from "@x402/fastify";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { validatePaymentPayload, validatePaymentRequirements } from "@x402/core/schemas";

export const LOCAL_X402_V2_NETWORK: Network = "eip155:31337";
export const LOCAL_FEE_SPLIT_RESOURCE_PATH = "/x402/v2/local/market-data";
export const FEE_SPLIT_FACILITATOR_PREFIX = "/x402/v2/facilitator";

const facilitatorRequestSchema = z.object({
  x402Version: z.literal(2),
  paymentPayload: z.unknown(),
  paymentRequirements: z.unknown(),
}).strict();

function parseFacilitatorRequest(value: unknown): {
  paymentPayload: PaymentPayload;
  paymentRequirements: PaymentRequirements;
} | undefined {
  const envelope = facilitatorRequestSchema.safeParse(value);
  if (!envelope.success) return undefined;
  try {
    const paymentPayload = validatePaymentPayload(envelope.data.paymentPayload) as PaymentPayload;
    const paymentRequirements = validatePaymentRequirements(envelope.data.paymentRequirements) as PaymentRequirements;
    if (paymentPayload.x402Version !== 2) return undefined;
    return { paymentPayload, paymentRequirements };
  } catch {
    return undefined;
  }
}

export interface FeeSplitV2ResourceRoute {
  path: string;
  price: Price;
  description: string;
  mimeType?: string;
  serviceName?: string;
  maxTimeoutSeconds?: number;
  /** Runs in an onRequest hook registered before x402's challenge/settlement hook. */
  preflight?: (request: FastifyRequest) => Promise<unknown>;
  /** Receives the exact request-local value captured by preflight. */
  handle: (request: FastifyRequest, preflightData: unknown) => Promise<unknown> | unknown;
}

export interface FeeSplitV2FastifyOptions {
  network: Network;
  asset: `0x${string}`;
  splitter: `0x${string}`;
  serverHandler: SchemeNetworkServer;
  facilitatorHandler: SchemeNetworkFacilitator;
  resource: FeeSplitV2ResourceRoute;
  facilitatorPrefix?: string;
}

export async function registerFeeSplitV2Routes(
  app: FastifyInstance,
  options: FeeSplitV2FastifyOptions,
): Promise<{ facilitator: x402Facilitator; resourceServer: x402ResourceServer }> {
  if (!options.resource.path.startsWith("/") || options.resource.path.includes("?")) {
    throw new TypeError("Fee-split resource path must be an absolute path without a query string");
  }
  if (options.resource.maxTimeoutSeconds !== undefined &&
      (!Number.isSafeInteger(options.resource.maxTimeoutSeconds) || options.resource.maxTimeoutSeconds < 1)) {
    throw new TypeError("Fee-split resource maxTimeoutSeconds must be a positive integer");
  }
  if (options.serverHandler.scheme !== "exact" || options.facilitatorHandler.scheme !== "exact") {
    throw new TypeError("Fee-split handlers must use the exact scheme");
  }

  const preparedDataByRequest = new WeakMap<FastifyRequest, unknown>();
  if (options.resource.preflight) {
    app.addHook("onRequest", async (request, reply) => {
      const path = request.url.split("?", 1)[0];
      if (request.method !== "GET" || path !== options.resource.path) return;
      try {
        const preparedData = await options.resource.preflight!(request);
        preparedDataByRequest.set(request, preparedData);
      } catch {
        request.log.warn({ routePath: options.resource.path }, "x402 resource preflight unavailable; refusing payment challenge");
        return reply.code(503).send({ error: "resource_unavailable" });
      }
    });
  }

  const facilitator = new x402Facilitator().register(options.network, options.facilitatorHandler);
  const localClient: FacilitatorClient = {
    verify: (payload, requirements) => facilitator.verify(payload, requirements),
    settle: (payload, requirements) => facilitator.settle(payload, requirements),
    async getSupported() {
      return facilitator.getSupported() as SupportedResponse;
    },
  };
  const resourceServer = new x402ResourceServer(localClient)
    .register(options.network, options.serverHandler);
  await resourceServer.initialize();

  const routes: RoutesConfig = {
    [`GET ${options.resource.path}`]: {
      accepts: {
        scheme: "exact",
        network: options.network,
        payTo: options.splitter,
        price: options.resource.price,
        maxTimeoutSeconds: options.resource.maxTimeoutSeconds ?? 60,
      },
      description: options.resource.description,
      mimeType: options.resource.mimeType ?? "application/json",
      ...(options.resource.serviceName ? { serviceName: options.resource.serviceName } : {}),
    },
  };

  // No HTTP facilitator sync is needed: resource verification/settlement is in-process.
  // This registers after the data preflight above, so upstream failure returns 503 before 402.
  paymentMiddleware(app, routes, resourceServer, undefined, undefined, false);

  app.get(options.resource.path, async (request) =>
    options.resource.handle(request, preparedDataByRequest.get(request)),
  );

  const facilitatorPrefix = options.facilitatorPrefix ?? FEE_SPLIT_FACILITATOR_PREFIX;
  app.get(`${facilitatorPrefix}/supported`, async () => facilitator.getSupported());
  app.post(`${facilitatorPrefix}/verify`, async (request, reply) => {
    const input = parseFacilitatorRequest(request.body);
    if (!input) return reply.code(400).send({ error: "invalid_x402_v2_request" });
    return facilitator.verify(input.paymentPayload, input.paymentRequirements);
  });
  app.post(`${facilitatorPrefix}/settle`, async (request, reply) => {
    const input = parseFacilitatorRequest(request.body);
    if (!input) return reply.code(400).send({ error: "invalid_x402_v2_request" });
    return facilitator.settle(input.paymentPayload, input.paymentRequirements);
  });

  return { facilitator, resourceServer };
}

export interface LocalFeeSplitFastifyOptions {
  network: typeof LOCAL_X402_V2_NETWORK;
  asset: `0x${string}`;
  splitter: `0x${string}`;
  serverHandler: SchemeNetworkServer;
  facilitatorHandler: SchemeNetworkFacilitator;
}

export async function registerLocalFeeSplitV2Routes(
  app: FastifyInstance,
  options: LocalFeeSplitFastifyOptions,
): Promise<{ facilitator: x402Facilitator; resourceServer: x402ResourceServer }> {
  if (options.network !== LOCAL_X402_V2_NETWORK) {
    throw new TypeError("Local fee-split routes are restricted to Anvil chain 31337");
  }

  return registerFeeSplitV2Routes(app, {
    ...options,
    resource: {
      path: LOCAL_FEE_SPLIT_RESOURCE_PATH,
      price: "$0.05 USDC",
      description: "Local-only x402 v2 fee-split integration test resource",
      mimeType: "application/json",
      serviceName: "Netthouse local x402 v2 test",
      maxTimeoutSeconds: 60,
      handle: async () => ({
        data: {
          type: "local-fee-split-test",
          network: options.network,
          generatedAt: new Date().toISOString(),
        },
      }),
    },
  });
}
