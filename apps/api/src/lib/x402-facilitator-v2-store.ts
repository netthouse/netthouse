import { client } from "@netthouse/db";
import type {
  FacilitatorCredential,
  FacilitatorScope,
  MerchantResourcePolicy,
  SettlementRecord,
  SettlementReservationResult,
  SettlementStatus,
  X402SettleResult,
  X402V2FacilitatorStore,
} from "../routes/x402-facilitator-v2-contract.js";

/**
 * Durable Postgres adapter for the isolated x402 v2 facilitator contract.
 * This module is intentionally not imported by the production API entrypoint.
 * All gas caps and wallet controls must be explicitly configured before a
 * reservation can be created. No provider or RPC calls are made here.
 */

interface SqlRow {
  [key: string]: unknown;
}

interface SqlExecutor {
  unsafe(query: string, parameters?: unknown[]): Promise<unknown[]>;
}

interface SqlClient extends SqlExecutor {
  begin<T>(callback: (transaction: SqlExecutor) => Promise<T>): Promise<T>;
}

interface ReservationInput {
  credentialId: string;
  orgId: string;
  resourceId: string;
  network: string;
  fingerprint: string;
  requestHash: string;
  estimatedGasRaw: string;
}

interface GasScope {
  type: "global" | "organization" | "credential" | "network";
  key: string;
  cap: bigint;
  blockedReason: "global_limit" | "per_org_limit" | "per_key_limit" | "network_limit";
}

const defaultClient = client as unknown as SqlClient;
const validRawAmount = /^(0|[1-9][0-9]{0,77})$/;
const validHash = /^[a-f0-9]{64}$/i;
const validAddress = /^0x[a-fA-F0-9]{40}$/;
const validEvmTransactionHash = /^0x[a-fA-F0-9]{64}$/;
const scopeValues = new Set<FacilitatorScope>([
  "facilitator:verify",
  "facilitator:settle",
  "facilitator:status",
]);
const quotaCleanupAdvisoryLock = 942011;

async function rows<T extends SqlRow>(
  executor: SqlExecutor,
  query: string,
  parameters: unknown[] = [],
): Promise<T[]> {
  return (await executor.unsafe(query, parameters)) as T[];
}

function asString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function asBoolean(value: unknown): boolean {
  return value === true || value === "t" || value === "true";
}

function asJsonObject(value: unknown): Record<string, unknown> {
  let parsed = value;
  if (typeof parsed === "string") {
    try {
      parsed = JSON.parse(parsed) as unknown;
    } catch {
      return {};
    }
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return {};
  return parsed as Record<string, unknown>;
}

function parseScopeArray(value: unknown): FacilitatorScope[] {
  let parsed = value;
  if (typeof parsed === "string") {
    try {
      parsed = JSON.parse(parsed) as unknown;
    } catch {
      return [];
    }
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.filter((scope): scope is FacilitatorScope =>
    typeof scope === "string" && scopeValues.has(scope as FacilitatorScope),
  );
}

function mapCredential(row: SqlRow): FacilitatorCredential | null {
  const environment = asString(row.environment);
  const id = asString(row.id);
  const orgId = asString(row.org_id);
  if (!id || !orgId || (environment !== "test" && environment !== "live")) return null;
  return {
    id,
    orgId,
    environment,
    scopes: parseScopeArray(row.scopes),
    isActive: asBoolean(row.is_active),
  };
}

function mapResource(row: SqlRow): MerchantResourcePolicy | null {
  const id = asString(row.id);
  const orgId = asString(row.org_id);
  const method = asString(row.method);
  const scheme = asString(row.scheme);
  const network = asString(row.network);
  const url = asString(row.url);
  const asset = asString(row.asset);
  const amount = asString(row.amount_raw);
  const payTo = asString(row.pay_to);
  const maxTimeoutSeconds = Number(row.max_timeout_seconds);
  if (
    !id ||
    !orgId ||
    method !== "GET" ||
    scheme !== "exact" ||
    (network !== "eip155:84532" && network !== "eip155:8453") ||
    !url ||
    !asset ||
    !amount ||
    !validRawAmount.test(amount) ||
    !payTo ||
    !Number.isInteger(maxTimeoutSeconds)
  ) {
    return null;
  }
  return {
    id,
    orgId,
    method,
    url,
    scheme,
    network,
    asset,
    amount,
    payTo,
    maxTimeoutSeconds,
    extra: asJsonObject(row.extra),
    isActive: asBoolean(row.is_active),
  };
}

function mapSafeResult(value: unknown): X402SettleResult | undefined {
  const raw = asJsonObject(value);
  if (typeof raw.success !== "boolean") return undefined;
  const safe: X402SettleResult = { success: raw.success };
  if (typeof raw.payer === "string" && validAddress.test(raw.payer)) safe.payer = raw.payer;
  if (typeof raw.transaction === "string" && validEvmTransactionHash.test(raw.transaction)) {
    safe.transaction = raw.transaction.toLowerCase();
  }
  if (typeof raw.network === "string" && /^[a-z0-9:-]{1,80}$/i.test(raw.network)) {
    safe.network = raw.network;
  }
  if (typeof raw.amount === "string" && validRawAmount.test(raw.amount)) safe.amount = raw.amount;
  if (typeof raw.errorReason === "string" && /^[a-z0-9_]{1,100}$/i.test(raw.errorReason)) {
    safe.errorReason = raw.errorReason;
  }
  if (typeof raw.errorMessage === "string" && raw.errorMessage.length > 0) {
    safe.errorMessage = safe.success ? undefined : "Settlement failed";
  }
  return safe;
}

function mapSettlement(row: SqlRow): SettlementRecord | null {
  const id = asString(row.id);
  const orgId = asString(row.org_id);
  const resourceId = asString(row.resource_id);
  const fingerprint = asString(row.fingerprint);
  const requestHash = asString(row.request_hash);
  const status = asString(row.status);
  if (!id || !orgId || !resourceId || !fingerprint || !requestHash || !status) return null;
  const validStatuses = new Set<SettlementStatus>([
    "pending",
    "submitted",
    "confirmed",
    "failed",
    "unknown",
  ]);
  if (!validStatuses.has(status as SettlementStatus)) return null;
  const result = mapSafeResult(row.result);
  return {
    id,
    orgId,
    resourceId,
    fingerprint,
    requestHash,
    status: status as SettlementStatus,
    ...(result ? { result } : {}),
  };
}

function scopeKeyForNetwork(environment: string, network: string): string {
  return `${environment}:${network}`;
}

function currentUtcDay(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

function minuteWindowStart(now = new Date()): Date {
  return new Date(Math.floor(now.getTime() / 60_000) * 60_000);
}

function parsePositiveBigInt(value: unknown): bigint | null {
  const raw = typeof value === "string" || typeof value === "number" || typeof value === "bigint"
    ? String(value)
    : "";
  if (!validRawAmount.test(raw) || raw === "0") return null;
  try {
    return BigInt(raw);
  } catch {
    return null;
  }
}

function parseNonnegativeBigInt(value: unknown): bigint | null {
  const raw = typeof value === "string" || typeof value === "number" || typeof value === "bigint"
    ? String(value)
    : "";
  if (!validRawAmount.test(raw)) return null;
  try {
    return BigInt(raw);
  } catch {
    return null;
  }
}

function finitePositiveInteger(value: unknown): number | null {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
}

function duplicateOrConflict(row: SqlRow, input: ReservationInput): SettlementReservationResult {
  const record = mapSettlement(row);
  if (!record) return { kind: "unavailable" };
  if (
    record.orgId.toLowerCase() !== input.orgId.toLowerCase() ||
    record.resourceId.toLowerCase() !== input.resourceId.toLowerCase() ||
    record.requestHash.toLowerCase() !== input.requestHash.toLowerCase()
  ) {
    return { kind: "conflict" };
  }
  return { kind: "duplicate", record };
}

function persistenceSafeResult(result: X402SettleResult): X402SettleResult {
  const safe: X402SettleResult = { success: result.success === true };
  if (typeof result.payer === "string" && validAddress.test(result.payer)) safe.payer = result.payer;
  if (typeof result.transaction === "string" && validEvmTransactionHash.test(result.transaction)) {
    safe.transaction = result.transaction.toLowerCase();
  }
  if (typeof result.network === "string" && /^[a-z0-9:-]{1,80}$/i.test(result.network)) {
    safe.network = result.network;
  }
  if (typeof result.amount === "string" && validRawAmount.test(result.amount)) safe.amount = result.amount;
  if (typeof result.errorReason === "string" && /^[a-z0-9_]{1,100}$/i.test(result.errorReason)) {
    safe.errorReason = result.errorReason;
  }
  if (result.errorMessage && !safe.success) safe.errorMessage = "Settlement failed";
  return safe;
}

async function updateUsageCounters(
  transaction: SqlExecutor,
  input: {
    orgId: string;
    credentialId: string;
    environment: string;
    network: string;
    usageDay: string;
    amountRaw: string;
    mode: "commit" | "release";
  },
): Promise<void> {
  const scopes = [
    { type: "global", key: "global" },
    { type: "organization", key: input.orgId },
    { type: "credential", key: input.credentialId },
    { type: "network", key: scopeKeyForNetwork(input.environment, input.network) },
  ] as const;
  for (const scope of scopes) {
    const update = input.mode === "commit"
      ? `UPDATE x402_facilitator_gas_usage
           SET reserved_gas_raw = reserved_gas_raw - $4::numeric,
               committed_gas_raw = committed_gas_raw + $4::numeric,
               updated_at = now()
         WHERE scope_type = $1 AND scope_key = $2 AND usage_day = $3
           AND reserved_gas_raw >= $4::numeric
         RETURNING id`
      : `UPDATE x402_facilitator_gas_usage
           SET reserved_gas_raw = reserved_gas_raw - $4::numeric,
               updated_at = now()
         WHERE scope_type = $1 AND scope_key = $2 AND usage_day = $3
           AND reserved_gas_raw >= $4::numeric
         RETURNING id`;
    const updated = await rows(transaction, update, [
      scope.type,
      scope.key,
      input.usageDay,
      input.amountRaw,
    ]);
    if (updated.length !== 1) throw new Error("Gas usage reservation row missing or underfunded");
  }
}

export function createX402V2FacilitatorDbStore(
  sqlClient: SqlClient = defaultClient,
): X402V2FacilitatorStore {
  return {
    async resolveCredential(keyHash) {
      if (!validHash.test(keyHash)) return null;
      const found = await rows(sqlClient,
        `SELECT id, org_id, environment, scopes, is_active
           FROM x402_facilitator_credentials
          WHERE key_hash = $1
          LIMIT 1`,
        [keyHash.toLowerCase()],
      );
      const first = found[0];
      return first ? mapCredential(first) : null;
    },

    async consumeRequestQuota(input) {
      try {
        return await sqlClient.begin(async (transaction) => {
          const credentialRows = await rows(transaction,
            `SELECT is_active, request_limit_per_minute
               FROM x402_facilitator_credentials
              WHERE id = $1 AND org_id = $2
              LIMIT 1`,
            [input.credentialId, input.orgId],
          );
          const credential = credentialRows[0];
          if (!credential || !asBoolean(credential.is_active)) return "unavailable";
          const limit = finitePositiveInteger(credential.request_limit_per_minute);
          if (!limit) return "unavailable";

          const now = new Date();
          const windowStart = minuteWindowStart(now);
          const retentionCutoff = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
          const [cleanupLock] = await rows(transaction,
            `SELECT pg_try_advisory_xact_lock($1::bigint) AS acquired`,
            [quotaCleanupAdvisoryLock],
          );
          if (cleanupLock && asBoolean(cleanupLock.acquired)) {
            await transaction.unsafe(
              `DELETE FROM x402_facilitator_request_quotas WHERE window_start < $1`,
              [retentionCutoff],
            );
          }

          const counted = await rows(transaction,
            `INSERT INTO x402_facilitator_request_quotas AS quota
                    (credential_id, operation, window_start, request_count)
             VALUES ($1, $2, $3, 1)
             ON CONFLICT (credential_id, operation, window_start)
             DO UPDATE SET request_count = quota.request_count + 1
               WHERE quota.request_count < $4
             RETURNING request_count`,
            [input.credentialId, input.operation, windowStart, limit],
          );
          return counted.length > 0 ? "allowed" : "limited";
        });
      } catch {
        return "unavailable";
      }
    },

    async getResource(orgId, resourceId) {
      const found = await rows(sqlClient,
        `SELECT id, org_id, method, url, scheme, network, asset, amount_raw,
                pay_to, max_timeout_seconds, extra, is_active
           FROM x402_facilitator_resources
          WHERE org_id = $1 AND id = $2
          LIMIT 1`,
        [orgId, resourceId],
      );
      const first = found[0];
      return first ? mapResource(first) : null;
    },

    async reserveSettlement(input) {
      if (
        !validHash.test(input.fingerprint) ||
        !validHash.test(input.requestHash) ||
        !parsePositiveBigInt(input.estimatedGasRaw)
      ) {
        return { kind: "unavailable" };
      }

      try {
        return await sqlClient.begin(async (transaction) => {
          // The singleton lock serializes all reservations, so global cap checks
          // cannot race across organizations, networks, or API processes.
          const globalRows = await rows(transaction,
            `SELECT id, daily_gas_limit_raw, is_enabled, emergency_stop
               FROM x402_facilitator_global_controls
              WHERE id = 1
              FOR UPDATE`,
          );
          const global = globalRows[0];
          if (!global) return { kind: "blocked", reason: "limits_unconfigured" };

          const existingRows = await rows(transaction,
            `SELECT id, org_id, resource_id, fingerprint, request_hash, status, result
               FROM x402_facilitator_settlements
              WHERE fingerprint = $1
              LIMIT 1`,
            [input.fingerprint.toLowerCase()],
          );
          if (existingRows[0]) return duplicateOrConflict(existingRows[0], input);

          if (asBoolean(global.emergency_stop)) {
            return { kind: "blocked", reason: "emergency_stop" };
          }
          if (!asBoolean(global.is_enabled)) {
            return { kind: "blocked", reason: "limits_unconfigured" };
          }
          const globalCap = parsePositiveBigInt(global.daily_gas_limit_raw);
          if (!globalCap) return { kind: "blocked", reason: "limits_unconfigured" };

          const credentialRows = await rows(transaction,
            `SELECT environment, daily_gas_limit_raw, is_active
               FROM x402_facilitator_credentials
              WHERE id = $1 AND org_id = $2
              FOR UPDATE`,
            [input.credentialId, input.orgId],
          );
          const credential = credentialRows[0];
          const environment = asString(credential?.environment);
          if (
            !credential ||
            !asBoolean(credential.is_active) ||
            (environment !== "test" && environment !== "live")
          ) {
            return { kind: "unavailable" };
          }
          const credentialCap = parsePositiveBigInt(credential.daily_gas_limit_raw);
          if (!credentialCap) return { kind: "blocked", reason: "limits_unconfigured" };

          const resourceRows = await rows(transaction,
            `SELECT amount_raw, network, is_active
               FROM x402_facilitator_resources
              WHERE id = $1 AND org_id = $2
              FOR UPDATE`,
            [input.resourceId, input.orgId],
          );
          const resource = resourceRows[0];
          const amountRaw = asString(resource?.amount_raw);
          if (
            !resource ||
            !asBoolean(resource.is_active) ||
            asString(resource.network) !== input.network ||
            !amountRaw ||
            !validRawAmount.test(amountRaw)
          ) {
            return { kind: "unavailable" };
          }

          const networkRows = await rows(transaction,
            `SELECT wallet_address, daily_gas_limit_raw, gas_reservation_buffer_bps,
                    is_enabled, emergency_stop
               FROM x402_facilitator_network_controls
              WHERE environment = $1 AND network = $2
              FOR UPDATE`,
            [environment, input.network],
          );
          const networkControl = networkRows[0];
          if (!networkControl) return { kind: "blocked", reason: "limits_unconfigured" };
          if (asBoolean(networkControl.emergency_stop)) {
            return { kind: "blocked", reason: "emergency_stop" };
          }
          if (!asBoolean(networkControl.is_enabled)) {
            return { kind: "blocked", reason: "limits_unconfigured" };
          }
          const networkCap = parsePositiveBigInt(networkControl.daily_gas_limit_raw);
          const rawBufferBps = networkControl.gas_reservation_buffer_bps;
          const bufferBps = rawBufferBps === null || rawBufferBps === undefined
            ? null
            : Number(rawBufferBps);
          if (
            !networkCap ||
            bufferBps === null ||
            !Number.isSafeInteger(bufferBps) ||
            bufferBps < 0
          ) {
            return { kind: "blocked", reason: "limits_unconfigured" };
          }
          const orgRows = await rows(transaction,
            `SELECT daily_gas_limit_raw, is_enabled
               FROM x402_facilitator_org_limits
              WHERE org_id = $1
              FOR UPDATE`,
            [input.orgId],
          );
          const orgLimit = orgRows[0];
          if (!orgLimit || !asBoolean(orgLimit.is_enabled)) {
            return { kind: "blocked", reason: "limits_unconfigured" };
          }
          const orgCap = parsePositiveBigInt(orgLimit.daily_gas_limit_raw);
          if (!orgCap) return { kind: "blocked", reason: "limits_unconfigured" };

          const estimate = parsePositiveBigInt(input.estimatedGasRaw);
          if (!estimate) return { kind: "unavailable" };
          const reservation = (estimate * BigInt(10_000 + bufferBps) + 9_999n) / 10_000n;
          if (reservation <= 0n || reservation.toString().length > 78) {
            return { kind: "blocked", reason: "limits_unconfigured" };
          }
          const reservationRaw = reservation.toString();
          const usageDay = currentUtcDay();
          const scopes: GasScope[] = [
            {
              type: "global",
              key: "global",
              cap: globalCap,
              blockedReason: "global_limit",
            },
            {
              type: "organization",
              key: input.orgId,
              cap: orgCap,
              blockedReason: "per_org_limit",
            },
            {
              type: "credential",
              key: input.credentialId,
              cap: credentialCap,
              blockedReason: "per_key_limit",
            },
            {
              type: "network",
              key: scopeKeyForNetwork(environment, input.network),
              cap: networkCap,
              blockedReason: "network_limit",
            },
          ];

          for (const scope of scopes) {
            await transaction.unsafe(
              `INSERT INTO x402_facilitator_gas_usage (scope_type, scope_key, usage_day)
               VALUES ($1, $2, $3)
               ON CONFLICT (scope_type, scope_key, usage_day) DO NOTHING`,
              [scope.type, scope.key, usageDay],
            );
          }

          for (const scope of scopes) {
            const usageRows = await rows(transaction,
              `SELECT reserved_gas_raw, committed_gas_raw
                 FROM x402_facilitator_gas_usage
                WHERE scope_type = $1 AND scope_key = $2 AND usage_day = $3
                FOR UPDATE`,
              [scope.type, scope.key, usageDay],
            );
            const usage = usageRows[0];
            const reserved = parseNonnegativeBigInt(usage?.reserved_gas_raw);
            const committed = parseNonnegativeBigInt(usage?.committed_gas_raw);
            if (reserved === null || committed === null) {
              return { kind: "unavailable" };
            }
            if (reserved + committed + reservation > scope.cap) {
              return { kind: "blocked", reason: scope.blockedReason };
            }
          }

          for (const scope of scopes) {
            const updated = await rows(transaction,
              `UPDATE x402_facilitator_gas_usage
                  SET reserved_gas_raw = reserved_gas_raw + $4::numeric,
                      updated_at = now()
                WHERE scope_type = $1 AND scope_key = $2 AND usage_day = $3
                RETURNING id`,
              [scope.type, scope.key, usageDay, reservationRaw],
            );
            if (updated.length !== 1) throw new Error("Gas usage counter update failed");
          }

          const insertedRows = await rows(transaction,
            `INSERT INTO x402_facilitator_settlements
                    (org_id, credential_id, resource_id, environment, network,
                     fingerprint, request_hash, status, amount_raw, estimated_gas_raw,
                     budget_reservation_raw, gas_budget_day, gas_budget_state)
             VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending', $8::numeric, $9::numeric,
                     $10::numeric, $11, 'reserved')
             ON CONFLICT (fingerprint) DO NOTHING
             RETURNING id`,
            [
              input.orgId,
              input.credentialId,
              input.resourceId,
              environment,
              input.network,
              input.fingerprint.toLowerCase(),
              input.requestHash.toLowerCase(),
              amountRaw,
              input.estimatedGasRaw,
              reservationRaw,
              usageDay,
            ],
          );
          const inserted = insertedRows[0];
          if (inserted && typeof inserted.id === "string") {
            return { kind: "reserved", settlementId: inserted.id };
          }

          // A concurrent writer outside this adapter may win the unique claim.
          // Undo this transaction's reservation before returning the owner-safe outcome.
          for (const scope of scopes) {
            await transaction.unsafe(
              `UPDATE x402_facilitator_gas_usage
                  SET reserved_gas_raw = GREATEST(reserved_gas_raw - $4::numeric, 0),
                      updated_at = now()
                WHERE scope_type = $1 AND scope_key = $2 AND usage_day = $3`,
              [scope.type, scope.key, usageDay, reservationRaw],
            );
          }
          const collision = await rows(transaction,
            `SELECT id, org_id, resource_id, fingerprint, request_hash, status, result
               FROM x402_facilitator_settlements
              WHERE fingerprint = $1
              LIMIT 1`,
            [input.fingerprint.toLowerCase()],
          );
          return collision[0] ? duplicateOrConflict(collision[0], input) : { kind: "conflict" };
        });
      } catch {
        return { kind: "unavailable" };
      }
    },

    async completeSettlement(settlementId, result) {
      const safeResult = persistenceSafeResult(result);
      await sqlClient.begin(async (transaction) => {
        const controls = await rows(transaction,
          `SELECT id FROM x402_facilitator_global_controls WHERE id = 1 FOR UPDATE`,
        );
        if (!controls[0]) throw new Error("Facilitator global control row missing");
        const settlementRows = await rows(transaction,
          `SELECT id, org_id, credential_id, environment, network, amount_raw, gas_budget_day,
                  budget_reservation_raw, gas_budget_state, status
             FROM x402_facilitator_settlements
            WHERE id = $1
            FOR UPDATE`,
          [settlementId],
        );
        const settlement = settlementRows[0];
        if (!settlement) throw new Error("Settlement reservation not found");
        if (asString(settlement.gas_budget_state) !== "reserved") return;

        const orgId = asString(settlement.org_id);
        const credentialId = asString(settlement.credential_id);
        const environment = asString(settlement.environment);
        const network = asString(settlement.network);
        const usageDay = asString(settlement.gas_budget_day);
        const budgetRaw = parsePositiveBigInt(settlement.budget_reservation_raw);
        if (!orgId || !credentialId || !environment || !network || !usageDay || !budgetRaw) {
          throw new Error("Settlement reservation metadata invalid");
        }
        if (
          safeResult.success &&
          (safeResult.transaction === undefined ||
            safeResult.network !== network ||
            safeResult.amount !== asString(settlement.amount_raw))
        ) {
          throw new Error("Settlement success result does not match reservation");
        }

        // Until receipt reconciliation is implemented, commit the buffered estimate
        // regardless of provider success: even a failed response may have paid gas.
        await updateUsageCounters(transaction, {
          orgId,
          credentialId,
          environment,
          network,
          usageDay,
          amountRaw: budgetRaw.toString(),
          mode: "commit",
        });
        await transaction.unsafe(
          `UPDATE x402_facilitator_settlements
              SET status = $2,
                  gas_budget_state = 'consumed',
                  result = $3::jsonb,
                  transaction_hash = $4,
                  payer_address = $5,
                  safe_error_code = $6,
                  updated_at = now(),
                  completed_at = now()
            WHERE id = $1 AND gas_budget_state = 'reserved'`,
          [
            settlementId,
            safeResult.success ? "confirmed" : "failed",
            JSON.stringify(safeResult),
            safeResult.transaction ?? null,
            safeResult.payer ?? null,
            safeResult.errorReason ?? null,
          ],
        );
      });
    },

    async markSettlementUnknown(settlementId, safeErrorCode) {
      const errorCode = /^[a-z0-9_]{1,100}$/i.test(safeErrorCode)
        ? safeErrorCode
        : "SETTLEMENT_STATUS_UNKNOWN";
      await sqlClient.begin(async (transaction) => {
        await transaction.unsafe(
          `SELECT id FROM x402_facilitator_global_controls WHERE id = 1 FOR UPDATE`,
        );
        await transaction.unsafe(
          `UPDATE x402_facilitator_settlements
              SET status = 'unknown', safe_error_code = $2, updated_at = now()
            WHERE id = $1 AND gas_budget_state = 'reserved'
              AND status IN ('pending', 'submitted', 'unknown')`,
          [settlementId, errorCode],
        );
      });
    },

    async getSettlement(orgId, settlementId) {
      const found = await rows(sqlClient,
        `SELECT id, org_id, resource_id, fingerprint, request_hash, status, result
           FROM x402_facilitator_settlements
          WHERE org_id = $1 AND id = $2
          LIMIT 1`,
        [orgId, settlementId],
      );
      const first = found[0];
      return first ? mapSettlement(first) : null;
    },
  };
}
