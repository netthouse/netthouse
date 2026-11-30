import { describe, expect, it, vi } from "vitest";
import { createX402V2FacilitatorDbStore } from "../src/lib/x402-facilitator-v2-store.js";

const ORG_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_ORG_ID = "22222222-2222-4222-8222-222222222222";
const RESOURCE_ID = "33333333-3333-4333-8333-333333333333";
const CREDENTIAL_ID = "66666666-6666-4666-8666-666666666666";
const SETTLEMENT_ID = "44444444-4444-4444-8444-444444444444";
const WALLET = "0x1111111111111111111111111111111111111111";
const NETWORK = "eip155:84532";

interface MockQuery {
  query: string;
  parameters: unknown[];
}

type SqlClientParameter = Parameters<typeof createX402V2FacilitatorDbStore>[0];
type QueryHandler = (query: string, parameters: unknown[]) => unknown[];

function makeSqlClient(handler: QueryHandler) {
  const calls: MockQuery[] = [];
  const unsafe = vi.fn(async (query: string, parameters: unknown[] = []) => {
    calls.push({ query: query.replace(/\s+/g, " ").trim(), parameters });
    return handler(query.replace(/\s+/g, " ").trim().toLowerCase(), parameters);
  });
  const session = { unsafe };
  const client = {
    unsafe,
    async begin<T>(callback: (transaction: typeof session) => Promise<T>): Promise<T> {
      return callback(session);
    },
  } as unknown as SqlClientParameter;
  return { client, calls, unsafe };
}

function reservationInput() {
  return {
    credentialId: CREDENTIAL_ID,
    orgId: ORG_ID,
    resourceId: RESOURCE_ID,
    network: NETWORK,
    fingerprint: "a".repeat(64),
    requestHash: "b".repeat(64),
    estimatedGasRaw: "100",
  };
}

function makeConfiguredSqlClient(options: {
  globalUsedRaw?: string;
  bufferBps?: number | null;
} = {}) {
  const calls: MockQuery[] = [];
  const usage = new Map<string, { reserved: bigint; committed: bigint }>();
  if (options.globalUsedRaw) {
    usage.set(`global|global|${new Date().toISOString().slice(0, 10)}`, {
      reserved: BigInt(options.globalUsedRaw),
      committed: 0n,
    });
  }

  const handler: QueryHandler = (query, parameters) => {
    const normalized = query.replace(/\s+/g, " ").trim().toLowerCase();
    if (normalized.includes("from x402_facilitator_global_controls")) {
      return [{ id: 1, daily_gas_limit_raw: "1000", is_enabled: true, emergency_stop: false }];
    }
    if (normalized.includes("from x402_facilitator_settlements") && normalized.includes("where fingerprint")) {
      return [];
    }
    if (normalized.includes("from x402_facilitator_credentials") && normalized.includes("daily_gas_limit_raw")) {
      return [{ environment: "test", daily_gas_limit_raw: "1000", is_active: true }];
    }
    if (normalized.includes("from x402_facilitator_resources")) {
      return [{ amount_raw: "5000", network: NETWORK, is_active: true }];
    }
    if (normalized.includes("from x402_facilitator_network_controls")) {
      return [{
        wallet_address: WALLET,
        daily_gas_limit_raw: "1000",
        gas_reservation_buffer_bps: options.bufferBps === undefined ? 1000 : options.bufferBps,
        is_enabled: true,
        emergency_stop: false,
      }];
    }
    if (normalized.includes("from x402_facilitator_org_limits")) {
      return [{ daily_gas_limit_raw: "1000", is_enabled: true }];
    }
    if (normalized.startsWith("insert into x402_facilitator_gas_usage")) {
      const [scope, scopeKey, day] = parameters.map(String);
      const key = `${scope}|${scopeKey}|${day}`;
      if (!usage.has(key)) usage.set(key, { reserved: 0n, committed: 0n });
      return [];
    }
    if (normalized.startsWith("select reserved_gas_raw, committed_gas_raw")) {
      const [scope, scopeKey, day] = parameters.map(String);
      const entry = usage.get(`${scope}|${scopeKey}|${day}`);
      return entry
        ? [{ reserved_gas_raw: entry.reserved.toString(), committed_gas_raw: entry.committed.toString() }]
        : [];
    }
    if (normalized.startsWith("update x402_facilitator_gas_usage") && normalized.includes("reserved_gas_raw = reserved_gas_raw +")) {
      const [scope, scopeKey, day, amount] = parameters.map(String);
      const entry = usage.get(`${scope}|${scopeKey}|${day}`);
      if (!entry) return [];
      entry.reserved += BigInt(amount);
      return [{ id: "usage-row" }];
    }
    if (normalized.startsWith("insert into x402_facilitator_settlements")) {
      return [{ id: SETTLEMENT_ID }];
    }
    return [];
  };

  const unsafe = vi.fn(async (query: string, parameters: unknown[] = []) => {
    calls.push({ query: query.replace(/\s+/g, " ").trim(), parameters });
    return handler(query, parameters);
  });
  const session = { unsafe };
  const client = {
    unsafe,
    async begin<T>(callback: (transaction: typeof session) => Promise<T>): Promise<T> {
      return callback(session);
    },
  } as unknown as SqlClientParameter;
  return { client, calls, usage, unsafe };
}

describe("durable x402 v2 facilitator Postgres adapter (mock SQL only)", () => {
  it("resolves a credential by key hash and maps only supported scopes", async () => {
    const hash = "c".repeat(64);
    const { client, calls } = makeSqlClient((query) => {
      if (query.includes("from x402_facilitator_credentials")) {
        return [{
          id: CREDENTIAL_ID,
          org_id: ORG_ID,
          environment: "test",
          scopes: ["facilitator:verify", "admin:all"],
          is_active: true,
        }];
      }
      return [];
    });

    const credential = await createX402V2FacilitatorDbStore(client).resolveCredential(hash);

    expect(credential).toEqual({
      id: CREDENTIAL_ID,
      orgId: ORG_ID,
      environment: "test",
      scopes: ["facilitator:verify"],
      isActive: true,
    });
    expect(calls[0]?.parameters).toEqual([hash]);
    expect(calls[0]?.query).toContain("WHERE key_hash = $1");
  });

  it("scopes durable resource reads by organization and maps canonical payment terms", async () => {
    const { client, calls } = makeSqlClient((query) => {
      if (query.includes("from x402_facilitator_resources")) {
        return [{
          id: RESOURCE_ID,
          org_id: ORG_ID,
          method: "GET",
          url: "https://merchant.example/api/data",
          scheme: "exact",
          network: NETWORK,
          asset: "0x2222222222222222222222222222222222222222",
          amount_raw: "5000",
          pay_to: "0x1111111111111111111111111111111111111111",
          max_timeout_seconds: 60,
          extra: { name: "USDC" },
          is_active: true,
        }];
      }
      return [];
    });

    const result = await createX402V2FacilitatorDbStore(client).getResource(ORG_ID, RESOURCE_ID);

    expect(result).toMatchObject({
      id: RESOURCE_ID,
      orgId: ORG_ID,
      amount: "5000",
      network: NETWORK,
      isActive: true,
    });
    expect(calls[0]?.parameters).toEqual([ORG_ID, RESOURCE_ID]);
    expect(calls[0]?.query.toLowerCase()).toContain("where org_id = $1 and id = $2");
  });

  it("fails closed when the key has no configured request quota", async () => {
    const { client, calls } = makeSqlClient((query) => {
      if (query.includes("select is_active, request_limit_per_minute")) {
        return [{ is_active: true, request_limit_per_minute: null }];
      }
      return [];
    });

    const result = await createX402V2FacilitatorDbStore(client).consumeRequestQuota({
      credentialId: CREDENTIAL_ID,
      orgId: ORG_ID,
      operation: "verify",
    });

    expect(result).toBe("unavailable");
    expect(calls).toHaveLength(1);
    expect(calls.some((call) => call.query.includes("INSERT INTO x402_facilitator_request_quotas"))).toBe(false);
  });

  it("applies configured per-key request quotas with a conditional atomic upsert", async () => {
    for (const expected of ["allowed", "limited"] as const) {
      const { client, calls } = makeSqlClient((query) => {
        if (query.includes("select is_active, request_limit_per_minute")) {
          return [{ is_active: true, request_limit_per_minute: 2 }];
        }
        if (query.includes("pg_try_advisory_xact_lock")) return [{ acquired: false }];
        if (query.startsWith("insert into x402_facilitator_request_quotas")) {
          return expected === "allowed" ? [{ request_count: 1 }] : [];
        }
        return [];
      });
      const result = await createX402V2FacilitatorDbStore(client).consumeRequestQuota({
        credentialId: CREDENTIAL_ID,
        orgId: ORG_ID,
        operation: "verify",
      });

      expect(result).toBe(expected);
      const upsert = calls.find((call) => call.query.toLowerCase().startsWith("insert into x402_facilitator_request_quotas"));
      expect(upsert?.parameters).toContain(2);
      expect(upsert?.query.toLowerCase()).toContain("where quota.request_count < $4");
    }
  });

  it("fails closed when the global singleton controls row is absent", async () => {
    const { client, calls } = makeSqlClient(() => []);
    const result = await createX402V2FacilitatorDbStore(client).reserveSettlement(reservationInput());

    expect(result).toEqual({ kind: "blocked", reason: "limits_unconfigured" });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.query).toContain("FOR UPDATE");
  });

  it("fails closed when the network gas reservation buffer is not explicitly configured", async () => {
    const { client, calls } = makeConfiguredSqlClient({ bufferBps: null });
    const result = await createX402V2FacilitatorDbStore(client).reserveSettlement(reservationInput());

    expect(result).toEqual({ kind: "blocked", reason: "limits_unconfigured" });
    expect(calls.some((call) => call.query.toLowerCase().includes("insert into x402_facilitator_gas_usage"))).toBe(false);
    expect(calls.some((call) => call.query.toLowerCase().includes("insert into x402_facilitator_settlements"))).toBe(false);
  });

  it("reserves the rounded-up buffered estimate in all four atomic budget scopes", async () => {
    const { client, calls, usage } = makeConfiguredSqlClient({ bufferBps: 1000 });
    const result = await createX402V2FacilitatorDbStore(client).reserveSettlement(reservationInput());

    expect(result).toEqual({ kind: "reserved", settlementId: SETTLEMENT_ID });
    const day = new Date().toISOString().slice(0, 10);
    expect(usage.get(`global|global|${day}`)?.reserved).toBe(110n);
    expect(usage.get(`organization|${ORG_ID}|${day}`)?.reserved).toBe(110n);
    expect(usage.get(`credential|${CREDENTIAL_ID}|${day}`)?.reserved).toBe(110n);
    expect(usage.get(`network|test:${NETWORK}|${day}`)?.reserved).toBe(110n);
    const settlementInsert = calls.find((call) => call.query.toLowerCase().startsWith("insert into x402_facilitator_settlements"));
    expect(settlementInsert?.parameters).toContain("100");
    expect(settlementInsert?.parameters).toContain("110");
  });

  it("blocks a reservation that would exceed the global cap before updating any counters", async () => {
    const { client, calls, usage } = makeConfiguredSqlClient({
      globalUsedRaw: "950",
      bufferBps: 1000,
    });
    const result = await createX402V2FacilitatorDbStore(client).reserveSettlement(reservationInput());

    expect(result).toEqual({ kind: "blocked", reason: "global_limit" });
    expect(calls.some((call) => call.query.toLowerCase().startsWith("insert into x402_facilitator_settlements"))).toBe(false);
    expect(calls.some((call) => call.query.toLowerCase().includes("reserved_gas_raw = reserved_gas_raw +"))).toBe(false);
    const day = new Date().toISOString().slice(0, 10);
    expect(usage.get(`global|global|${day}`)?.reserved).toBe(950n);
  });

  it("treats request hashes with different hex casing as the same replay", async () => {
    const { client } = makeSqlClient((query) => {
      if (query.includes("from x402_facilitator_global_controls")) return [{ id: 1 }];
      if (query.includes("from x402_facilitator_settlements")) {
        return [{
          id: SETTLEMENT_ID,
          org_id: ORG_ID,
          resource_id: RESOURCE_ID,
          fingerprint: "a".repeat(64),
          request_hash: "b".repeat(64),
          status: "pending",
        }];
      }
      return [];
    });

    const result = await createX402V2FacilitatorDbStore(client).reserveSettlement({
      ...reservationInput(),
      requestHash: "B".repeat(64),
    });

    expect(result).toMatchObject({
      kind: "duplicate",
      record: { id: SETTLEMENT_ID, requestHash: "b".repeat(64) },
    });
  });

  it("commits the buffered estimate on completion and persists only safe provider fields", async () => {
    const { client, calls } = makeSqlClient((query) => {
      if (query.includes("from x402_facilitator_global_controls")) return [{ id: 1 }];
      if (query.includes("from x402_facilitator_settlements")) {
        return [{
          id: SETTLEMENT_ID,
          org_id: ORG_ID,
          credential_id: CREDENTIAL_ID,
          environment: "test",
          network: NETWORK,
          amount_raw: "5000",
          gas_budget_day: new Date().toISOString().slice(0, 10),
          budget_reservation_raw: "110",
          gas_budget_state: "reserved",
          status: "pending",
        }];
      }
      if (query.startsWith("update x402_facilitator_gas_usage")) return [{ id: "usage-row" }];
      if (query.startsWith("update x402_facilitator_settlements")) return [{ id: SETTLEMENT_ID }];
      return [];
    });

    await createX402V2FacilitatorDbStore(client).completeSettlement(SETTLEMENT_ID, {
      success: true,
      payer: "0x3333333333333333333333333333333333333333",
      transaction: `0x${"E".repeat(64)}`,
      network: NETWORK,
      amount: "5000",
      errorMessage: "provider internal secret",
      extra: { secret: "must not persist" },
    });

    const usageUpdates = calls.filter((call) => call.query.toLowerCase().startsWith("update x402_facilitator_gas_usage"));
    expect(usageUpdates).toHaveLength(4);
    expect(usageUpdates.every((call) => call.parameters[3] === "110")).toBe(true);
    const settlementUpdate = calls.find((call) => call.query.toLowerCase().startsWith("update x402_facilitator_settlements"));
    expect(settlementUpdate?.parameters[1]).toBe("confirmed");
    const persisted = JSON.parse(String(settlementUpdate?.parameters[2])) as Record<string, unknown>;
    expect(persisted.transaction).toBe(`0x${"e".repeat(64)}`);
    expect(settlementUpdate?.parameters[3]).toBe(`0x${"e".repeat(64)}`);
    expect(persisted).not.toHaveProperty("errorMessage");
    expect(persisted).not.toHaveProperty("extra");
    expect(JSON.stringify(persisted)).not.toContain("secret");
  });

  it("does not confirm a success response without a valid transaction hash", async () => {
    const { client, calls } = makeSqlClient((query) => {
      if (query.includes("from x402_facilitator_global_controls")) return [{ id: 1 }];
      if (query.includes("from x402_facilitator_settlements")) {
        return [{
          id: SETTLEMENT_ID,
          org_id: ORG_ID,
          credential_id: CREDENTIAL_ID,
          environment: "test",
          network: NETWORK,
          amount_raw: "5000",
          gas_budget_day: new Date().toISOString().slice(0, 10),
          budget_reservation_raw: "110",
          gas_budget_state: "reserved",
          status: "pending",
        }];
      }
      return [];
    });

    await expect(createX402V2FacilitatorDbStore(client).completeSettlement(SETTLEMENT_ID, {
      success: true,
      network: NETWORK,
      amount: "5000",
    })).rejects.toThrow("Settlement success result does not match reservation");
    expect(calls.some((call) => call.query.toLowerCase().startsWith("update x402_facilitator_gas_usage"))).toBe(false);
  });

  it("rejects a base58 transaction identifier for a Base EVM settlement", async () => {
    const { client, calls } = makeSqlClient((query) => {
      if (query.includes("from x402_facilitator_global_controls")) return [{ id: 1 }];
      if (query.includes("from x402_facilitator_settlements")) {
        return [{
          id: SETTLEMENT_ID,
          org_id: ORG_ID,
          credential_id: CREDENTIAL_ID,
          environment: "test",
          network: NETWORK,
          amount_raw: "5000",
          gas_budget_day: new Date().toISOString().slice(0, 10),
          budget_reservation_raw: "110",
          gas_budget_state: "reserved",
          status: "pending",
        }];
      }
      return [];
    });

    await expect(createX402V2FacilitatorDbStore(client).completeSettlement(SETTLEMENT_ID, {
      success: true,
      transaction: "A".repeat(88),
      network: NETWORK,
      amount: "5000",
    })).rejects.toThrow("Settlement success result does not match reservation");
    expect(calls.some((call) => call.query.toLowerCase().startsWith("update x402_facilitator_gas_usage"))).toBe(false);
  });

  it("returns conflict rather than exposing a replay owned by another tenant", async () => {
    const { client } = makeSqlClient((query) => {
      if (query.includes("from x402_facilitator_global_controls")) {
        return [{ id: 1, daily_gas_limit_raw: "1000", is_enabled: false, emergency_stop: true }];
      }
      if (query.includes("from x402_facilitator_settlements")) {
        return [{
          id: SETTLEMENT_ID,
          org_id: OTHER_ORG_ID,
          resource_id: RESOURCE_ID,
          fingerprint: "a".repeat(64),
          request_hash: "b".repeat(64),
          status: "confirmed",
          result: { success: true, transaction: `0x${"d".repeat(64)}` },
        }];
      }
      return [];
    });

    const result = await createX402V2FacilitatorDbStore(client).reserveSettlement(reservationInput());
    expect(result).toEqual({ kind: "conflict" });
  });

  it("scopes settlement status reads by organization and settlement ID", async () => {
    const { client, calls } = makeSqlClient((query) => {
      if (query.includes("from x402_facilitator_settlements")) {
        return [{
          id: SETTLEMENT_ID,
          org_id: ORG_ID,
          resource_id: RESOURCE_ID,
          fingerprint: "a".repeat(64),
          request_hash: "b".repeat(64),
          status: "confirmed",
          result: { success: true, transaction: `0x${"d".repeat(64)}` },
        }];
      }
      return [];
    });

    const result = await createX402V2FacilitatorDbStore(client).getSettlement(ORG_ID, SETTLEMENT_ID);

    expect(result).toMatchObject({
      id: SETTLEMENT_ID,
      orgId: ORG_ID,
      status: "confirmed",
      result: { success: true },
    });
    expect(calls[0]?.parameters).toEqual([ORG_ID, SETTLEMENT_ID]);
    expect(calls[0]?.query.toLowerCase()).toContain("where org_id = $1 and id = $2");
  });
});
