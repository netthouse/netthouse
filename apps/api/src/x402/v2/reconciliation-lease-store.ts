import type { FeeSplitSettlementSqlClient } from "./settlement-db-store.js";

const LEASE_KEY = "global";
const OWNER_TOKEN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MIN_LEASE_DURATION_MS = 250;
const MAX_LEASE_DURATION_MS = 120_000;

export interface FeeSplitReconciliationLeaseStore {
  tryAcquire(input: { ownerToken: string; leaseDurationMs: number }): Promise<boolean>;
  renew(input: { ownerToken: string; leaseDurationMs: number }): Promise<boolean>;
  release(ownerToken: string): Promise<boolean>;
}

function validateLeaseInput(ownerToken: string, leaseDurationMs: number): void {
  if (!OWNER_TOKEN.test(ownerToken)) throw new TypeError("Invalid reconciliation lease owner token");
  if (!Number.isSafeInteger(leaseDurationMs) || leaseDurationMs < MIN_LEASE_DURATION_MS ||
    leaseDurationMs > MAX_LEASE_DURATION_MS) {
    throw new TypeError("Invalid reconciliation lease duration");
  }
}

export function createFeeSplitReconciliationLeaseStore(
  sqlClient: FeeSplitSettlementSqlClient,
): FeeSplitReconciliationLeaseStore {
  return {
    async tryAcquire({ ownerToken, leaseDurationMs }) {
      validateLeaseInput(ownerToken, leaseDurationMs);
      const result = await sqlClient.unsafe(
        `INSERT INTO x402_fee_split_reconciliation_leases (lease_key, owner_token, lease_expires_at, updated_at)
         VALUES ($1, $2::uuid, now() + ($3::integer * interval '1 millisecond'), now())
         ON CONFLICT (lease_key) DO UPDATE
           SET owner_token = EXCLUDED.owner_token,
               lease_expires_at = EXCLUDED.lease_expires_at,
               updated_at = now()
         WHERE x402_fee_split_reconciliation_leases.lease_expires_at <= now()
         RETURNING owner_token`,
        [LEASE_KEY, ownerToken, leaseDurationMs],
      );
      return result.length === 1;
    },

    async renew({ ownerToken, leaseDurationMs }) {
      validateLeaseInput(ownerToken, leaseDurationMs);
      const result = await sqlClient.unsafe(
        `UPDATE x402_fee_split_reconciliation_leases
            SET lease_expires_at = now() + ($2::integer * interval '1 millisecond'), updated_at = now()
          WHERE lease_key = $1 AND owner_token = $3::uuid AND lease_expires_at > now()
          RETURNING owner_token`,
        [LEASE_KEY, leaseDurationMs, ownerToken],
      );
      return result.length === 1;
    },

    async release(ownerToken) {
      if (!OWNER_TOKEN.test(ownerToken)) throw new TypeError("Invalid reconciliation lease owner token");
      const result = await sqlClient.unsafe(
        `UPDATE x402_fee_split_reconciliation_leases
            SET lease_expires_at = now(), updated_at = now()
          WHERE lease_key = $1 AND owner_token = $2::uuid
          RETURNING owner_token`,
        [LEASE_KEY, ownerToken],
      );
      return result.length === 1;
    },
  };
}

interface InMemoryLease {
  ownerToken: string;
  expiresAt: number;
}

export class InMemoryFeeSplitReconciliationLeaseStore implements FeeSplitReconciliationLeaseStore {
  private lease: InMemoryLease | undefined;

  async tryAcquire({ ownerToken, leaseDurationMs }: { ownerToken: string; leaseDurationMs: number }): Promise<boolean> {
    validateLeaseInput(ownerToken, leaseDurationMs);
    const now = Date.now();
    if (this.lease && this.lease.expiresAt > now) return false;
    this.lease = { ownerToken, expiresAt: now + leaseDurationMs };
    return true;
  }

  async renew({ ownerToken, leaseDurationMs }: { ownerToken: string; leaseDurationMs: number }): Promise<boolean> {
    validateLeaseInput(ownerToken, leaseDurationMs);
    if (!this.lease || this.lease.ownerToken !== ownerToken || this.lease.expiresAt <= Date.now()) return false;
    this.lease.expiresAt = Date.now() + leaseDurationMs;
    return true;
  }

  async release(ownerToken: string): Promise<boolean> {
    if (!OWNER_TOKEN.test(ownerToken)) throw new TypeError("Invalid reconciliation lease owner token");
    if (!this.lease || this.lease.ownerToken !== ownerToken) return false;
    this.lease.expiresAt = 0;
    return true;
  }
}
