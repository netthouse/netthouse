import { createHash } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";

/**
 * Mock-only contract prototype. This plugin is intentionally NOT registered in
 * apps/api/src/index.ts. It has no database adapter and no live chain provider.
 * Production registration must wait for durable persistence, hard-cap storage,
 * reconciliation and an audited x402 v2 provider adapter.
 */

const BASE_SEPOLIA = "eip155:84532" as const;
const BASE_MAINNET = "eip155:8453" as const;
const addressSchema = z.string().regex(/^0x[a-fA-F0-9]{40}$/);
const atomicAmountSchema = z.string().regex(/^(0|[1-9][0-9]{0,77})$/);
const safeExtraSchema = z.record(z.string(), z.unknown()).optional();

export const x402V2RequirementsSchema = z
  .object({
    scheme: z.literal("exact"),
    network: z.enum([BASE_SEPOLIA, BASE_MAINNET]),
    asset: addressSchema,
    amount: atomicAmountSchema,
    payTo: addressSchema,
    maxTimeoutSeconds: z.number().int().min(1).max(300),
    extra: safeExtraSchema,
  })
  .strict();

const resourceInfoSchema = z
  .object({
    url: z.string().url().max(2048),
    description: z.string().max(500).optional(),
    mimeType: z.string().max(255).optional(),
  })
  .strict();

const paymentPayloadSchema = z
  .object({
    x402Version: z.literal(2),
    accepted: x402V2RequirementsSchema,
    payload: z.record(z.string(), z.unknown()),
    resource: resourceInfoSchema,
  })
  .strict();

const requestSchema = z
  .object({
    resourceId: z.string().uuid(),
    method: z.literal("GET"),
    x402Version: z.literal(2),
    paymentPayload: paymentPayloadSchema,
    paymentRequirements: x402V2RequirementsSchema,
  })
  .strict();

const settlementIdSchema = z.string().uuid();

export type X402V2Requirements = z.infer<typeof x402V2RequirementsSchema>;
export type X402V2PaymentPayload = z.infer<typeof paymentPayloadSchema>;
export type X402V2FacilitatorRequest = z.infer<typeof requestSchema>;
export type FacilitatorScope =
  | "facilitator:verify"
  | "facilitator:settle"
  | "facilitator:status";
export type FacilitatorEnvironment = "test" | "live";
export type SettlementStatus =
  | "pending"
  | "submitted"
  | "confirmed"
  | "failed"
  | "unknown";

export interface FacilitatorCredential {
  id: string;
  orgId: string;
  environment: FacilitatorEnvironment;
  scopes: FacilitatorScope[];
  isActive: boolean;
}

export interface MerchantResourcePolicy {
  id: string;
  orgId: string;
  method: "GET";
  url: string;
  scheme: "exact";
  network: typeof BASE_SEPOLIA | typeof BASE_MAINNET;
  asset: string;
  amount: string;
  payTo: string;
  maxTimeoutSeconds: number;
  extra?: Record<string, unknown>;
  isActive: boolean;
}

export interface X402VerifyResult {
  isValid: boolean;
  payer?: string;
  invalidReason?: string;
  invalidMessage?: string;
  extra?: Record<string, unknown>;
}

export interface X402SettleResult {
  success: boolean;
  payer?: string;
  transaction?: string;
  network?: string;
  amount?: string;
  errorReason?: string;
  errorMessage?: string;
  extra?: Record<string, unknown>;
}

export interface SettlementRecord {
  id: string;
  orgId: string;
  resourceId: string;
  fingerprint: string;
  requestHash: string;
  status: SettlementStatus;
  result?: X402SettleResult;
}

export type SettlementReservationResult =
  | { kind: "reserved"; settlementId: string }
  | { kind: "duplicate"; record: SettlementRecord }
  | { kind: "conflict" }
  | {
      kind: "blocked";
      reason:
        | "emergency_stop"
        | "limits_unconfigured"
        | "per_key_limit"
        | "per_org_limit"
        | "network_limit"
        | "global_limit"
        | "wallet_balance_low";
    }
  | { kind: "unavailable" };

/**
 * The persistence adapter must atomically check the circuit breaker and the
 * per-key, per-organization and global daily gas caps, reserve the estimated
 * network-native gas amount, and claim the fingerprint before returning
 * "reserved". Missing limit configuration must fail closed.
 */
export interface X402V2FacilitatorStore {
  resolveCredential(keyHash: string): Promise<FacilitatorCredential | null>;
  consumeRequestQuota(input: {
    credentialId: string;
    orgId: string;
    operation: "verify" | "settle" | "status";
  }): Promise<"allowed" | "limited" | "unavailable">;
  getResource(orgId: string, resourceId: string): Promise<MerchantResourcePolicy | null>;
  reserveSettlement(input: {
    credentialId: string;
    orgId: string;
    resourceId: string;
    network: string;
    fingerprint: string;
    requestHash: string;
    estimatedGasRaw: string;
  }): Promise<SettlementReservationResult>;
  completeSettlement(settlementId: string, result: X402SettleResult): Promise<void>;
  markSettlementUnknown(settlementId: string, safeErrorCode: string): Promise<void>;
  getSettlement(orgId: string, settlementId: string): Promise<SettlementRecord | null>;
}

/** This port is always mocked in this phase. No RPC implementation is shipped. */
export interface X402V2Provider {
  verify(
    payload: X402V2PaymentPayload,
    requirements: X402V2Requirements,
  ): Promise<X402VerifyResult>;
  estimateGasRaw(
    payload: X402V2PaymentPayload,
    requirements: X402V2Requirements,
    environment: FacilitatorEnvironment,
  ): Promise<string>;
  settle(
    payload: X402V2PaymentPayload,
    requirements: X402V2Requirements,
    environment: FacilitatorEnvironment,
  ): Promise<X402SettleResult>;
}

export interface X402V2FacilitatorDependencies {
  store: X402V2FacilitatorStore;
  provider: X402V2Provider;
  /** Explicitly false in this contract-only phase; mainnet must remain off. */
  liveSettlementEnabled?: boolean;
}

class RequestError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function hashFacilitatorKey(rawKey: string): string {
  return sha256(rawKey);
}

function stableJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  const record = value as Record<string, unknown>;
  const entries = Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`);
  return `{${entries.join(",")}}`;
}

/**
 * Global replay fingerprint: intentionally excludes resourceId and resource URL.
 * The signed scheme payload plus network and asset identify the same payment
 * even if a caller attempts to present it against a different merchant route.
 */
export function fingerprintX402V2Payment(
  payload: X402V2PaymentPayload,
  requirements: X402V2Requirements,
): string {
  return sha256(
    stableJson({
      x402Version: 2,
      network: requirements.network,
      asset: requirements.asset.toLowerCase(),
      schemePayload: payload.payload,
    }),
  );
}

export function hashX402V2Request(request: X402V2FacilitatorRequest): string {
  return sha256(stableJson(request));
}

function normalizeUrl(value: string): string {
  const parsed = new URL(value);
  if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.hash) {
    throw new RequestError(400, "INVALID_RESOURCE_URL", "Invalid resource URL");
  }
  return parsed.toString();
}

function requirementsMatch(
  left: X402V2Requirements,
  right: X402V2Requirements,
): boolean {
  return (
    left.scheme === right.scheme &&
    left.network === right.network &&
    left.asset.toLowerCase() === right.asset.toLowerCase() &&
    left.amount === right.amount &&
    left.payTo.toLowerCase() === right.payTo.toLowerCase() &&
    left.maxTimeoutSeconds === right.maxTimeoutSeconds &&
    stableJson(left.extra ?? {}) === stableJson(right.extra ?? {})
  );
}

function assertRequestMatchesResource(
  request: X402V2FacilitatorRequest,
  credential: FacilitatorCredential,
  resource: MerchantResourcePolicy | null,
): MerchantResourcePolicy {
  if (!resource || resource.orgId !== credential.orgId) {
    throw new RequestError(404, "RESOURCE_NOT_FOUND", "Resource not found");
  }
  if (!resource.isActive) {
    throw new RequestError(403, "RESOURCE_DISABLED", "Resource is disabled");
  }
  if (request.method !== resource.method) {
    throw new RequestError(400, "RESOURCE_MISMATCH", "Payment requirements do not match resource");
  }

  let requestedUrl: string;
  let registeredUrl: string;
  try {
    requestedUrl = normalizeUrl(request.paymentPayload.resource.url);
    registeredUrl = normalizeUrl(resource.url);
  } catch (error) {
    if (error instanceof RequestError) throw error;
    throw new RequestError(400, "INVALID_RESOURCE_URL", "Invalid resource URL");
  }

  const requirements = request.paymentRequirements;
  if (
    requestedUrl !== registeredUrl ||
    resource.scheme !== requirements.scheme ||
    resource.network !== requirements.network ||
    resource.asset.toLowerCase() !== requirements.asset.toLowerCase() ||
    resource.amount !== requirements.amount ||
    resource.payTo.toLowerCase() !== requirements.payTo.toLowerCase() ||
    resource.maxTimeoutSeconds !== requirements.maxTimeoutSeconds ||
    stableJson(resource.extra ?? {}) !== stableJson(requirements.extra ?? {}) ||
    !requirementsMatch(request.paymentPayload.accepted, requirements)
  ) {
    throw new RequestError(400, "REQUIREMENTS_MISMATCH", "Payment requirements do not match registered resource");
  }

  const expectedNetwork = credential.environment === "test" ? BASE_SEPOLIA : BASE_MAINNET;
  if (requirements.network !== expectedNetwork) {
    throw new RequestError(403, "NETWORK_ENVIRONMENT_MISMATCH", "Credential is not enabled for this network");
  }

  return resource;
}

function parseBearer(request: FastifyRequest): { rawKey: string; environment: FacilitatorEnvironment } {
  const authorization = request.headers.authorization;
  if (typeof authorization !== "string" || !authorization.startsWith("Bearer ")) {
    throw new RequestError(401, "FACILITATOR_KEY_REQUIRED", "Facilitator key required");
  }

  const rawKey = authorization.slice("Bearer ".length).trim();
  const match = /^ntf_(test|live)_([a-f0-9]{64})$/i.exec(rawKey);
  if (!match) {
    throw new RequestError(401, "FACILITATOR_KEY_INVALID", "Invalid facilitator key");
  }
  return { rawKey, environment: match[1] as FacilitatorEnvironment };
}

async function authenticate(
  request: FastifyRequest,
  deps: X402V2FacilitatorDependencies,
  scope: FacilitatorScope,
  operation: "verify" | "settle" | "status",
): Promise<FacilitatorCredential> {
  const { rawKey, environment } = parseBearer(request);
  let credential: FacilitatorCredential | null;
  try {
    credential = await deps.store.resolveCredential(hashFacilitatorKey(rawKey));
  } catch {
    throw new RequestError(503, "FACILITATOR_AUTH_UNAVAILABLE", "Facilitator authentication unavailable");
  }

  if (!credential || !credential.isActive || credential.environment !== environment) {
    throw new RequestError(401, "FACILITATOR_KEY_INVALID", "Invalid facilitator key");
  }
  if (!credential.scopes.includes(scope)) {
    throw new RequestError(403, "FACILITATOR_SCOPE_REQUIRED", "Required facilitator scope is missing");
  }

  let quota: "allowed" | "limited" | "unavailable";
  try {
    quota = await deps.store.consumeRequestQuota({
      credentialId: credential.id,
      orgId: credential.orgId,
      operation,
    });
  } catch {
    throw new RequestError(503, "FACILITATOR_QUOTA_UNAVAILABLE", "Facilitator quota unavailable");
  }
  if (quota === "limited") {
    throw new RequestError(429, "FACILITATOR_RATE_LIMITED", "Facilitator request limit reached");
  }
  if (quota !== "allowed") {
    throw new RequestError(503, "FACILITATOR_QUOTA_UNAVAILABLE", "Facilitator quota unavailable");
  }
  return credential;
}

function safeVerifyResponse(result: X402VerifyResult): X402VerifyResult {
  const safe: X402VerifyResult = { isValid: result.isValid };
  if (result.payer && addressSchema.safeParse(result.payer).success) safe.payer = result.payer;
  if (result.invalidReason && /^[a-z0-9_]{1,100}$/i.test(result.invalidReason)) {
    safe.invalidReason = result.invalidReason;
  }
  if (result.invalidMessage) safe.invalidMessage = "Payment is invalid";
  if (result.extra && typeof result.extra === "object" && !Array.isArray(result.extra)) {
    safe.extra = {};
  }
  return safe;
}

function safeSettleResponse(result: X402SettleResult): X402SettleResult {
  const safe: X402SettleResult = { success: result.success };
  if (result.payer && addressSchema.safeParse(result.payer).success) safe.payer = result.payer;
  if (result.transaction && /^(0x[a-fA-F0-9]{64}|[1-9A-HJ-NP-Za-km-z]{87,88})$/.test(result.transaction)) {
    safe.transaction = result.transaction;
  }
  if (result.network && /^[a-z0-9:-]{1,80}$/i.test(result.network)) safe.network = result.network;
  if (result.amount && atomicAmountSchema.safeParse(result.amount).success) safe.amount = result.amount;
  if (result.errorReason && /^[a-z0-9_]{1,100}$/i.test(result.errorReason)) safe.errorReason = result.errorReason;
  if (result.errorMessage) safe.errorMessage = "Settlement failed";
  if (result.extra && typeof result.extra === "object" && !Array.isArray(result.extra)) safe.extra = {};
  return safe;
}

function sendError(reply: { status: (code: number) => { send: (body: unknown) => unknown } }, error: unknown) {
  if (error instanceof RequestError) {
    return reply.status(error.statusCode).send({ error: error.message, code: error.code });
  }
  return reply.status(503).send({ error: "Facilitator temporarily unavailable", code: "FACILITATOR_UNAVAILABLE" });
}

async function parseBody(request: FastifyRequest): Promise<X402V2FacilitatorRequest> {
  const parsed = requestSchema.safeParse(request.body);
  if (!parsed.success) {
    throw new RequestError(400, "INVALID_FACILITATOR_REQUEST", "Invalid facilitator request");
  }
  return parsed.data;
}

/**
 * Injected route contract for mock tests and later persistence/provider adapters.
 * Do not register this plugin in production until its store enforces all caps
 * atomically and its provider has explicit test/live wallet isolation.
 */
export function x402V2FacilitatorContractRoutes(deps: X402V2FacilitatorDependencies) {
  return async function register(fastify: FastifyInstance): Promise<void> {
    fastify.get("/v1/facilitator/supported", async () => ({
      x402Versions: [2],
      schemes: ["exact"],
      networks: [BASE_SEPOLIA],
      mode: "mock-contract-only",
    }));

    fastify.post(
      "/v1/facilitator/verify",
      { bodyLimit: 64 * 1024 },
      async (request, reply) => {
        try {
          const credential = await authenticate(request, deps, "facilitator:verify", "verify");
          const body = await parseBody(request);
          const resource = await deps.store.getResource(credential.orgId, body.resourceId);
          assertRequestMatchesResource(body, credential, resource);
          const result = await deps.provider.verify(body.paymentPayload, body.paymentRequirements);
          return reply.status(200).send(safeVerifyResponse(result));
        } catch (error) {
          return sendError(reply, error);
        }
      },
    );

    fastify.post(
      "/v1/facilitator/settle",
      { bodyLimit: 64 * 1024 },
      async (request, reply) => {
        try {
          const credential = await authenticate(request, deps, "facilitator:settle", "settle");
          if (credential.environment === "live" && deps.liveSettlementEnabled !== true) {
            throw new RequestError(503, "LIVE_SETTLEMENT_DISABLED", "Mainnet settlement is disabled");
          }

          const body = await parseBody(request);
          const resource = assertRequestMatchesResource(
            body,
            credential,
            await deps.store.getResource(credential.orgId, body.resourceId),
          );

          const verification = await deps.provider.verify(body.paymentPayload, body.paymentRequirements);
          if (!verification.isValid) {
            return reply.status(402).send({
              success: false,
              errorReason: "PAYMENT_NOT_VALID",
              errorMessage: "Payment is not valid",
            });
          }

          const estimatedGasRaw = await deps.provider.estimateGasRaw(
            body.paymentPayload,
            body.paymentRequirements,
            credential.environment,
          );
          if (!atomicAmountSchema.safeParse(estimatedGasRaw).success || estimatedGasRaw === "0") {
            throw new RequestError(503, "GAS_ESTIMATE_INVALID", "Gas estimate unavailable");
          }

          const fingerprint = fingerprintX402V2Payment(body.paymentPayload, body.paymentRequirements);
          const requestHash = hashX402V2Request(body);
          const reservation = await deps.store.reserveSettlement({
            credentialId: credential.id,
            orgId: credential.orgId,
            resourceId: resource.id,
            network: body.paymentRequirements.network,
            fingerprint,
            requestHash,
            estimatedGasRaw,
          });

          if (reservation.kind === "conflict") {
            return reply.status(409).send({ error: "Payment payload was already used with different requirements", code: "PAYMENT_PAYLOAD_CONFLICT" });
          }
          if (reservation.kind === "unavailable") {
            throw new RequestError(503, "SETTLEMENT_CLAIM_UNAVAILABLE", "Settlement claim unavailable");
          }
          if (reservation.kind === "blocked") {
            const status = reservation.reason === "per_key_limit" || reservation.reason === "per_org_limit" || reservation.reason === "network_limit" || reservation.reason === "global_limit" ? 429 : 503;
            return reply.status(status).send({ error: "Settlement blocked by gas safety policy", code: `GAS_POLICY_${reservation.reason.toUpperCase()}` });
          }
          if (reservation.kind === "duplicate") {
            if (
              reservation.record.orgId !== credential.orgId ||
              reservation.record.resourceId !== resource.id ||
              reservation.record.requestHash !== requestHash
            ) {
              return reply.status(409).send({ error: "Payment payload was already used with different requirements", code: "PAYMENT_PAYLOAD_CONFLICT" });
            }
            if (reservation.record.status === "confirmed" && reservation.record.result) {
              return reply.status(200).send(safeSettleResponse(reservation.record.result));
            }
            if (reservation.record.status === "failed" && reservation.record.result) {
              return reply.status(200).send(safeSettleResponse(reservation.record.result));
            }
            return reply.status(202).send({
              success: false,
              status: reservation.record.status,
              settlementId: reservation.record.id,
              errorReason: "SETTLEMENT_STATUS_UNKNOWN",
            });
          }

          let result: X402SettleResult;
          try {
            result = await deps.provider.settle(
              body.paymentPayload,
              body.paymentRequirements,
              credential.environment,
            );
          } catch {
            await deps.store.markSettlementUnknown(reservation.settlementId, "SETTLEMENT_STATUS_UNKNOWN").catch(() => undefined);
            return reply.status(202).send({
              success: false,
              status: "unknown",
              settlementId: reservation.settlementId,
              errorReason: "SETTLEMENT_STATUS_UNKNOWN",
            });
          }

          const safeResult = safeSettleResponse(result);
          if (
            safeResult.success &&
            (safeResult.transaction === undefined ||
              safeResult.network !== body.paymentRequirements.network ||
              safeResult.amount !== body.paymentRequirements.amount)
          ) {
            await deps.store.markSettlementUnknown(reservation.settlementId, "SETTLEMENT_RESULT_INCOMPLETE").catch(() => undefined);
            return reply.status(202).send({
              success: false,
              status: "unknown",
              settlementId: reservation.settlementId,
              errorReason: "SETTLEMENT_STATUS_UNKNOWN",
            });
          }
          try {
            await deps.store.completeSettlement(reservation.settlementId, safeResult);
          } catch {
            await deps.store.markSettlementUnknown(reservation.settlementId, "SETTLEMENT_RESULT_PERSIST_FAILED").catch(() => undefined);
            return reply.status(202).send({
              success: false,
              status: "unknown",
              settlementId: reservation.settlementId,
              errorReason: "SETTLEMENT_STATUS_UNKNOWN",
            });
          }
          return reply.status(200).send(safeResult);
        } catch (error) {
          return sendError(reply, error);
        }
      },
    );

    fastify.get<{ Params: { id: string } }>("/v1/facilitator/settlements/:id", async (request, reply) => {
      try {
        const credential = await authenticate(request, deps, "facilitator:status", "status");
        const idResult = settlementIdSchema.safeParse(request.params.id);
        if (!idResult.success) throw new RequestError(404, "SETTLEMENT_NOT_FOUND", "Settlement not found");
        const record = await deps.store.getSettlement(credential.orgId, idResult.data);
        if (!record || record.orgId !== credential.orgId) {
          throw new RequestError(404, "SETTLEMENT_NOT_FOUND", "Settlement not found");
        }
        return reply.status(200).send({
          settlementId: record.id,
          status: record.status,
          ...(record.result ? { result: safeSettleResponse(record.result) } : {}),
        });
      } catch (error) {
        return sendError(reply, error);
      }
    });
  };
}
