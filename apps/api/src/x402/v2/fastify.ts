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
  /** Canonical absolute HTTPS URL advertised in payment challenges, independent of request headers. */
  resourceUrl?: string;
  maxTimeoutSeconds?: number;
  /** Runs in an onRequest hook registered before x402's challenge/settlement hook. */
  preflight?: (request: FastifyRequest) => Promise<unknown>;
  /** Receives the exact request-local value captured by preflight. */
  handle: (request: FastifyRequest, preflightData: unknown) => Promise<unknown> | unknown;
}

export interface FeeSplitSettleFailureRateLimit {
  maxFailures: number;
  windowMs: number;
}

interface SettleFailureBucket {
  expiresAt: number;
  failures: number;
  inFlight: number;
}

function createSettleFailureLimiter(options?: FeeSplitSettleFailureRateLimit) {
  const maxFailures = options?.maxFailures ?? 30;
  const windowMs = options?.windowMs ?? 60_000;
  if (!Number.isSafeInteger(maxFailures) || maxFailures < 1 || maxFailures > 10_000 ||
      !Number.isSafeInteger(windowMs) || windowMs < 1_000 || windowMs > 3_600_000) {
    throw new TypeError("Invalid x402 settle failure rate-limit policy");
  }

  const buckets = new Map<string, SettleFailureBucket>();
  return {
    windowMs,
    acquire(source: string) {
      const now = Date.now();
      const key = source.trim().slice(0, 255) || "unknown";
      let bucket = buckets.get(key);
      if (bucket && bucket.expiresAt <= now) {
        buckets.delete(key);
        bucket = undefined;
      }
      if (!bucket) {
        for (const [staleKey, staleBucket] of buckets) {
          if (staleBucket.expiresAt <= now) buckets.delete(staleKey);
        }
        if (buckets.size >= 10_000) return undefined;
        bucket = { expiresAt: now + windowMs, failures: 0, inFlight: 0 };
        buckets.set(key, bucket);
      }
      if (bucket.failures + bucket.inFlight >= maxFailures) return undefined;

      bucket.inFlight += 1;
      let completed = false;
      return {
        complete(success: boolean) {
          if (completed) return;
          completed = true;
          if (buckets.get(key) !== bucket) return;
          bucket!.inFlight -= 1;
          if (!success) bucket!.failures += 1;
          if (bucket!.inFlight === 0 && bucket!.failures === 0) buckets.delete(key);
        },
      };
    },
  };
}

export interface FeeSplitV2FastifyOptions {
  network: Network;
  asset: `0x${string}`;
  splitter: `0x${string}`;
  serverHandler: SchemeNetworkServer;
  facilitatorHandler: SchemeNetworkFacilitator;
  resource: FeeSplitV2ResourceRoute;
  facilitatorPrefix?: string;
  /** Per-process best-effort only; Production replicas need a shared edge or Redis limiter. */
  settleFailureRateLimit?: FeeSplitSettleFailureRateLimit;
}

function parseCanonicalResourceUrl(value: string, path: string): string {
  let resourceUrl: URL;
  try {
    resourceUrl = new URL(value);
  } catch {
    throw new TypeError("Fee-split resource resourceUrl must be a valid absolute HTTPS URL");
  }
  if (resourceUrl.protocol !== "https:" || resourceUrl.username || resourceUrl.password ||
      resourceUrl.pathname !== path || resourceUrl.search || resourceUrl.hash) {
    throw new TypeError("Fee-split resource resourceUrl must be an HTTPS URL for the configured path without credentials, query, or fragment");
  }
  return resourceUrl.href;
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

  const resourceUrl = options.resource.resourceUrl === undefined
    ? undefined
    : parseCanonicalResourceUrl(options.resource.resourceUrl, options.resource.path);
  const preflight = options.resource.preflight;
  const preparedDataByRequest = new WeakMap<FastifyRequest, unknown>();
  if (preflight) {
    app.addHook("onRequest", async (request, reply) => {
      const path = request.url.split("?", 1)[0];
      if (request.method !== "GET" || path !== options.resource.path) return;
      try {
        const preparedData = await preflight(request);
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
      ...(resourceUrl ? { resource: resourceUrl } : {}),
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
  const settleFailureLimiter = options.settleFailureRateLimit
    ? createSettleFailureLimiter(options.settleFailureRateLimit)
    : undefined;
  app.get(`${facilitatorPrefix}/supported`, async () => facilitator.getSupported());
  app.post(`${facilitatorPrefix}/verify`, async (request, reply) => {
    const input = parseFacilitatorRequest(request.body);
    if (!input) return reply.code(400).send({ error: "invalid_x402_v2_request" });
    return facilitator.verify(input.paymentPayload, input.paymentRequirements);
  });
  app.post(`${facilitatorPrefix}/settle`, async (request, reply) => {
    const attempt = settleFailureLimiter?.acquire(request.ip || request.socket.remoteAddress || "unknown");
    if (settleFailureLimiter && !attempt) {
      return reply
        .header("Retry-After", String(Math.ceil(settleFailureLimiter.windowMs / 1_000)))
        .code(429)
        .send({ error: "x402_settle_rate_limited" });
    }

    let succeeded = false;
    try {
      const input = parseFacilitatorRequest(request.body);
      if (!input) return reply.code(400).send({ error: "invalid_x402_v2_request" });
      const result = await facilitator.settle(input.paymentPayload, input.paymentRequirements);
      succeeded = result.success === true;
      return result;
    } finally {
      attempt?.complete(succeeded);
    }
  });

  return { facilitator, resourceServer };
}

export interface LocalFeeSplitFastifyOptions {
  network: typeof LOCAL_X402_V2_NETWORK;
  asset: `0x${string}`;
  splitter: `0x${string}`;
  serverHandler: SchemeNetworkServer;
  facilitatorHandler: SchemeNetworkFacilitator;
  settleFailureRateLimit?: FeeSplitSettleFailureRateLimit;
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
