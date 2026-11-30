import Fastify from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  hashFacilitatorKey,
  hashX402V2Request,
  x402V2FacilitatorContractRoutes,
  type FacilitatorCredential,
  type MerchantResourcePolicy,
  type SettlementRecord,
  type X402SettleResult,
  type X402V2FacilitatorStore,
  type X402V2Provider,
} from "../src/routes/x402-facilitator-v2-contract.js";

const ORG_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_ORG_ID = "22222222-2222-4222-8222-222222222222";
const RESOURCE_ID = "33333333-3333-4333-8333-333333333333";
const SETTLEMENT_ID = "44444444-4444-4444-8444-444444444444";
const OTHER_SETTLEMENT_ID = "55555555-5555-4555-8555-555555555555";
const KEY = `ntf_test_${"a".repeat(64)}`;
const PAY_TO = "0x1111111111111111111111111111111111111111";
const ASSET = "0x2222222222222222222222222222222222222222";
const PAYER = "0x3333333333333333333333333333333333333333";
const TX_HASH = `0x${"b".repeat(64)}`;

const requirements = {
  scheme: "exact" as const,
  network: "eip155:84532" as const,
  asset: ASSET,
  amount: "100000",
  payTo: PAY_TO,
  maxTimeoutSeconds: 60,
  extra: { name: "USDC", version: "2" },
};

const baseBody = {
  resourceId: RESOURCE_ID,
  method: "GET" as const,
  x402Version: 2 as const,
  paymentPayload: {
    x402Version: 2 as const,
    accepted: { ...requirements },
    payload: {
      signature: "0xdeadbeef",
      authorization: {
        from: PAYER,
        to: PAY_TO,
        value: "100000",
        validAfter: "1",
        validBefore: "9999999999",
        nonce: `0x${"c".repeat(64)}`,
      },
    },
    resource: {
      url: "https://merchant.example/api/data",
      description: "Data feed",
      mimeType: "application/json",
    },
  },
  paymentRequirements: { ...requirements },
};

const resource: MerchantResourcePolicy = {
  id: RESOURCE_ID,
  orgId: ORG_ID,
  method: "GET",
  url: "https://merchant.example/api/data",
  scheme: "exact",
  network: "eip155:84532",
  asset: ASSET,
  amount: "100000",
  payTo: PAY_TO,
  maxTimeoutSeconds: 60,
  extra: { name: "USDC", version: "2" },
  isActive: true,
};

const successResult: X402SettleResult = {
  success: true,
  payer: PAYER,
  transaction: TX_HASH,
  network: "eip155:84532",
  amount: "100000",
};

const credential: FacilitatorCredential = {
  id: "66666666-6666-4666-8666-666666666666",
  orgId: ORG_ID,
  environment: "test",
  scopes: ["facilitator:verify", "facilitator:settle", "facilitator:status"],
  isActive: true,
};

function makeRecord(overrides: Partial<SettlementRecord> = {}): SettlementRecord {
  return {
    id: SETTLEMENT_ID,
    orgId: ORG_ID,
    resourceId: RESOURCE_ID,
    fingerprint: "e".repeat(64),
    requestHash: hashX402V2Request(baseBody),
    status: "pending",
    ...overrides,
  };
}

async function makeApp(options: {
  credential?: FacilitatorCredential | null;
  resource?: MerchantResourcePolicy | null;
  quota?: "allowed" | "limited" | "unavailable";
  reserve?:
    | Awaited<ReturnType<X402V2FacilitatorStore["reserveSettlement"]>>
    | ((input: Parameters<X402V2FacilitatorStore["reserveSettlement"]>[0]) => Promise<Awaited<ReturnType<X402V2FacilitatorStore["reserveSettlement"]>>>);
  storedSettlement?: SettlementRecord | null;
  providerVerify?: Awaited<ReturnType<X402V2Provider["verify"]>>;
  providerSettle?: X402SettleResult;
  gasEstimate?: string;
  settleThrows?: boolean;
  liveSettlementEnabled?: boolean;
} = {}) {
  const events: string[] = [];
  const store: X402V2FacilitatorStore = {
    resolveCredential: vi.fn(async (keyHash: string) => {
      expect(keyHash).toMatch(/^[a-f0-9]{64}$/);
      return options.credential === undefined ? credential : options.credential;
    }),
    consumeRequestQuota: vi.fn(async () => options.quota ?? "allowed"),
    getResource: vi.fn(async (orgId: string) => {
      expect(orgId).toBe(credential.orgId);
      return options.resource === undefined ? resource : options.resource;
    }),
    reserveSettlement: vi.fn(async (input) => {
      events.push("reserve");
      if (typeof options.reserve === "function") return options.reserve(input);
      return options.reserve ?? { kind: "reserved", settlementId: SETTLEMENT_ID };
    }),
    completeSettlement: vi.fn(async () => undefined),
    markSettlementUnknown: vi.fn(async () => undefined),
    getSettlement: vi.fn(async () => options.storedSettlement ?? null),
  };
  const provider: X402V2Provider = {
    verify: vi.fn(async () => {
      events.push("verify");
      return options.providerVerify ?? { isValid: true, payer: PAYER };
    }),
    estimateGasRaw: vi.fn(async () => {
      events.push("estimate");
      return options.gasEstimate ?? "1000";
    }),
    settle: vi.fn(async () => {
      events.push("settle");
      if (options.settleThrows) throw new Error("provider secret must not escape");
      return options.providerSettle ?? successResult;
    }),
  };
  const app = Fastify({ logger: false });
  app.register(
    x402V2FacilitatorContractRoutes({
      store,
      provider,
      liveSettlementEnabled: options.liveSettlementEnabled,
    }),
  );
  await app.ready();
  return { app, store, provider, events };
}

function authHeaders(key = KEY) {
  return { authorization: `Bearer ${key}` };
}

const apps: Array<ReturnType<typeof Fastify>> = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

async function trackedApp(options: Parameters<typeof makeApp>[0] = {}) {
  const setup = await makeApp(options);
  apps.push(setup.app);
  return setup;
}

describe("x402 v2 facilitator contract (mock-only)", () => {
  it("advertises only v2 exact on Base Sepolia and labels itself mock-only", async () => {
    const { app } = await trackedApp();
    const response = await app.inject({ method: "GET", url: "/v1/facilitator/supported" });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      x402Versions: [2],
      schemes: ["exact"],
      networks: ["eip155:84532"],
      mode: "mock-contract-only",
    });
  });

  it("verifies using org identity resolved from the hashed server key", async () => {
    const { app, store, provider } = await trackedApp();
    const response = await app.inject({
      method: "POST",
      url: "/v1/facilitator/verify",
      headers: authHeaders(),
      payload: baseBody,
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ isValid: true, payer: PAYER });
    expect(store.resolveCredential).toHaveBeenCalledWith(hashFacilitatorKey(KEY));
    expect(store.getResource).toHaveBeenCalledWith(ORG_ID, RESOURCE_ID);
    expect(provider.verify).toHaveBeenCalledOnce();
  });

  it("rejects missing and malformed keys before provider calls", async () => {
    const { app, provider } = await trackedApp();
    const response = await app.inject({
      method: "POST",
      url: "/v1/facilitator/verify",
      payload: baseBody,
    });

    expect(response.statusCode).toBe(401);
    expect(response.json().code).toBe("FACILITATOR_KEY_REQUIRED");
    expect(provider.verify).not.toHaveBeenCalled();
  });

  it("rejects revoked credentials and missing scopes", async () => {
    const revoked = await trackedApp({ credential: { ...credential, isActive: false } });
    const revokedResponse = await revoked.app.inject({
      method: "POST",
      url: "/v1/facilitator/verify",
      headers: authHeaders(),
      payload: baseBody,
    });
    expect(revokedResponse.statusCode).toBe(401);
    expect(revoked.provider.verify).not.toHaveBeenCalled();

    const wrongScope = await trackedApp({ credential: { ...credential, scopes: ["facilitator:settle"] } });
    const scopeResponse = await wrongScope.app.inject({
      method: "POST",
      url: "/v1/facilitator/verify",
      headers: authHeaders(),
      payload: baseBody,
    });
    expect(scopeResponse.statusCode).toBe(403);
    expect(scopeResponse.json().code).toBe("FACILITATOR_SCOPE_REQUIRED");
    expect(wrongScope.provider.verify).not.toHaveBeenCalled();
  });

  it("rejects buyer-supplied orgId and v1 payloads", async () => {
    const { app, provider } = await trackedApp();
    const orgSpoof = await app.inject({
      method: "POST",
      url: "/v1/facilitator/verify",
      headers: authHeaders(),
      payload: { ...baseBody, orgId: OTHER_ORG_ID },
    });
    expect(orgSpoof.statusCode).toBe(400);

    const v1 = await app.inject({
      method: "POST",
      url: "/v1/facilitator/verify",
      headers: authHeaders(),
      payload: { ...baseBody, x402Version: 1 },
    });
    expect(v1.statusCode).toBe(400);
    expect(provider.verify).not.toHaveBeenCalled();
  });

  it("binds resource lookup to the key organization and hides cross-tenant resources", async () => {
    const { app, provider } = await trackedApp({
      resource: { ...resource, orgId: OTHER_ORG_ID },
    });
    const response = await app.inject({
      method: "POST",
      url: "/v1/facilitator/verify",
      headers: authHeaders(),
      payload: baseBody,
    });

    expect(response.statusCode).toBe(404);
    expect(response.json().code).toBe("RESOURCE_NOT_FOUND");
    expect(provider.verify).not.toHaveBeenCalled();
  });

  it("rejects any mismatch from canonical resource terms before verification", async () => {
    const { app, provider } = await trackedApp();
    const forged = {
      ...baseBody,
      paymentRequirements: { ...requirements, payTo: "0x4444444444444444444444444444444444444444" },
    };
    const response = await app.inject({
      method: "POST",
      url: "/v1/facilitator/verify",
      headers: authHeaders(),
      payload: forged,
    });

    expect(response.statusCode).toBe(400);
    expect(response.json().code).toBe("REQUIREMENTS_MISMATCH");
    expect(provider.verify).not.toHaveBeenCalled();
  });

  it("rejects a disabled resource, non-HTTPS URL and accepted/requirements mismatch", async () => {
    const disabled = await trackedApp({ resource: { ...resource, isActive: false } });
    const disabledResponse = await disabled.app.inject({
      method: "POST",
      url: "/v1/facilitator/verify",
      headers: authHeaders(),
      payload: baseBody,
    });
    expect(disabledResponse.statusCode).toBe(403);
    expect(disabled.provider.verify).not.toHaveBeenCalled();

    const badUrlBody = {
      ...baseBody,
      paymentPayload: {
        ...baseBody.paymentPayload,
        resource: { ...baseBody.paymentPayload.resource, url: "http://merchant.example/api/data" },
      },
    };
    const badUrl = await trackedApp();
    const badUrlResponse = await badUrl.app.inject({
      method: "POST",
      url: "/v1/facilitator/verify",
      headers: authHeaders(),
      payload: badUrlBody,
    });
    expect(badUrlResponse.statusCode).toBe(400);
    expect(badUrl.provider.verify).not.toHaveBeenCalled();

    const mismatchedAccepted = {
      ...baseBody,
      paymentPayload: {
        ...baseBody.paymentPayload,
        accepted: { ...requirements, amount: "200000" },
      },
    };
    const accepted = await trackedApp();
    const acceptedResponse = await accepted.app.inject({
      method: "POST",
      url: "/v1/facilitator/verify",
      headers: authHeaders(),
      payload: mismatchedAccepted,
    });
    expect(acceptedResponse.statusCode).toBe(400);
    expect(accepted.provider.verify).not.toHaveBeenCalled();
  });

  it("returns rate-limit and quota failures closed", async () => {
    const limited = await trackedApp({ quota: "limited" });
    const limitedResponse = await limited.app.inject({
      method: "POST",
      url: "/v1/facilitator/verify",
      headers: authHeaders(),
      payload: baseBody,
    });
    expect(limitedResponse.statusCode).toBe(429);
    expect(limited.provider.verify).not.toHaveBeenCalled();

    const unavailable = await trackedApp({ quota: "unavailable" });
    const unavailableResponse = await unavailable.app.inject({
      method: "POST",
      url: "/v1/facilitator/verify",
      headers: authHeaders(),
      payload: baseBody,
    });
    expect(unavailableResponse.statusCode).toBe(503);
    expect(unavailable.provider.verify).not.toHaveBeenCalled();
  });

  it("verifies and reserves all gas caps before calling settlement", async () => {
    const { app, store, provider, events } = await trackedApp();
    const response = await app.inject({
      method: "POST",
      url: "/v1/facilitator/settle",
      headers: authHeaders(),
      payload: baseBody,
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual(successResult);
    expect(events).toEqual(["verify", "estimate", "reserve", "settle"]);
    expect(store.reserveSettlement).toHaveBeenCalledWith(expect.objectContaining({
      credentialId: credential.id,
      orgId: ORG_ID,
      resourceId: RESOURCE_ID,
      network: "eip155:84532",
      estimatedGasRaw: "1000",
      fingerprint: expect.stringMatching(/^[a-f0-9]{64}$/),
      requestHash: expect.stringMatching(/^[a-f0-9]{64}$/),
    }));
    expect(store.completeSettlement).toHaveBeenCalledWith(SETTLEMENT_ID, successResult);
  });

  it("does not settle when verification fails or gas policy blocks", async () => {
    const invalid = await trackedApp({ providerVerify: { isValid: false, invalidReason: "invalid_payload" } });
    const invalidResponse = await invalid.app.inject({
      method: "POST",
      url: "/v1/facilitator/settle",
      headers: authHeaders(),
      payload: baseBody,
    });
    expect(invalidResponse.statusCode).toBe(402);
    expect(invalid.provider.estimateGasRaw).not.toHaveBeenCalled();
    expect(invalid.provider.settle).not.toHaveBeenCalled();

    for (const reason of ["per_key_limit", "per_org_limit", "network_limit", "global_limit"] as const) {
      const blocked = await trackedApp({ reserve: { kind: "blocked", reason } });
      const blockedResponse = await blocked.app.inject({
        method: "POST",
        url: "/v1/facilitator/settle",
        headers: authHeaders(),
        payload: baseBody,
      });
      expect(blockedResponse.statusCode).toBe(429);
      expect(blockedResponse.json().code).toBe(`GAS_POLICY_${reason.toUpperCase()}`);
      expect(blocked.provider.settle).not.toHaveBeenCalled();
    }

    const emergencyStop = await trackedApp({ reserve: { kind: "blocked", reason: "emergency_stop" } });
    const stoppedResponse = await emergencyStop.app.inject({
      method: "POST",
      url: "/v1/facilitator/settle",
      headers: authHeaders(),
      payload: baseBody,
    });
    expect(stoppedResponse.statusCode).toBe(503);
    expect(emergencyStop.provider.settle).not.toHaveBeenCalled();
  });

  it("does not start settlement when limits are not configured or the global wallet is low", async () => {
    for (const reason of ["limits_unconfigured", "wallet_balance_low"] as const) {
      const setup = await trackedApp({ reserve: { kind: "blocked", reason } });
      const response = await setup.app.inject({
        method: "POST",
        url: "/v1/facilitator/settle",
        headers: authHeaders(),
        payload: baseBody,
      });
      expect(response.statusCode).toBe(503);
      expect(setup.provider.settle).not.toHaveBeenCalled();
    }
  });

  it("returns the stored idempotent result without resettling a duplicate", async () => {
    const result = { ...successResult };
    const duplicate = makeRecord({ status: "confirmed", result });
    const setup = await trackedApp({ reserve: { kind: "duplicate", record: duplicate } });
    const response = await setup.app.inject({
      method: "POST",
      url: "/v1/facilitator/settle",
      headers: authHeaders(),
      payload: baseBody,
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual(result);
    expect(setup.provider.settle).not.toHaveBeenCalled();
  });

  it("returns pending for an in-flight duplicate without a second settlement call", async () => {
    const setup = await trackedApp({
      reserve: { kind: "duplicate", record: makeRecord({ status: "pending" }) },
    });
    const response = await setup.app.inject({
      method: "POST",
      url: "/v1/facilitator/settle",
      headers: authHeaders(),
      payload: baseBody,
    });

    expect(response.statusCode).toBe(202);
    expect(response.json()).toMatchObject({ status: "pending", settlementId: SETTLEMENT_ID });
    expect(setup.provider.settle).not.toHaveBeenCalled();
  });

  it("allows only one provider call when two identical settle requests race", async () => {
    let claimed = false;
    const atomicReserve = async (input: Parameters<X402V2FacilitatorStore["reserveSettlement"]>[0]) => {
      if (claimed) {
        return {
          kind: "duplicate" as const,
          record: makeRecord({ requestHash: input.requestHash, status: "pending" }),
        };
      }
      claimed = true;
      return { kind: "reserved" as const, settlementId: SETTLEMENT_ID };
    };
    const setup = await trackedApp({ reserve: atomicReserve });
    const requests = [1, 2].map(() =>
      setup.app.inject({
        method: "POST",
        url: "/v1/facilitator/settle",
        headers: authHeaders(),
        payload: baseBody,
      }),
    );
    const responses = await Promise.all(requests);

    expect(responses.map((response) => response.statusCode).sort()).toEqual([200, 202]);
    expect(setup.provider.settle).toHaveBeenCalledOnce();
  });

  it("does not disclose a duplicate settlement owned by another tenant", async () => {
    const setup = await trackedApp({
      reserve: {
        kind: "duplicate",
        record: makeRecord({ orgId: OTHER_ORG_ID, status: "confirmed", result: successResult }),
      },
    });
    const response = await setup.app.inject({
      method: "POST",
      url: "/v1/facilitator/settle",
      headers: authHeaders(),
      payload: baseBody,
    });

    expect(response.statusCode).toBe(409);
    expect(response.body).not.toContain(TX_HASH);
    expect(setup.provider.settle).not.toHaveBeenCalled();
  });

  it("does not retry on an uncertain provider timeout and stores an unknown state", async () => {
    const setup = await trackedApp({ settleThrows: true });
    const response = await setup.app.inject({
      method: "POST",
      url: "/v1/facilitator/settle",
      headers: authHeaders(),
      payload: baseBody,
    });

    expect(response.statusCode).toBe(202);
    expect(response.json()).toMatchObject({ status: "unknown", settlementId: SETTLEMENT_ID });
    expect(response.body).not.toContain("provider secret");
    expect(setup.provider.settle).toHaveBeenCalledOnce();
    expect(setup.store.markSettlementUnknown).toHaveBeenCalledWith(SETTLEMENT_ID, "SETTLEMENT_STATUS_UNKNOWN");
  });

  it("treats an incomplete provider success as unknown instead of confirming it", async () => {
    const setup = await trackedApp({
      providerSettle: { success: true, network: "eip155:84532", amount: "100000" },
    });
    const response = await setup.app.inject({
      method: "POST",
      url: "/v1/facilitator/settle",
      headers: authHeaders(),
      payload: baseBody,
    });

    expect(response.statusCode).toBe(202);
    expect(response.json()).toMatchObject({ status: "unknown", settlementId: SETTLEMENT_ID });
    expect(setup.store.markSettlementUnknown).toHaveBeenCalledWith(SETTLEMENT_ID, "SETTLEMENT_RESULT_INCOMPLETE");
    expect(setup.store.completeSettlement).not.toHaveBeenCalled();
  });

  it("redacts provider-supplied failure messages", async () => {
    const setup = await trackedApp({
      providerSettle: {
        success: false,
        errorReason: "insufficient_funds",
        errorMessage: "internal provider secret",
      },
    });
    const response = await setup.app.inject({
      method: "POST",
      url: "/v1/facilitator/settle",
      headers: authHeaders(),
      payload: baseBody,
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ success: false, errorMessage: "Settlement failed" });
    expect(response.body).not.toContain("internal provider secret");
  });

  it("keeps live settlement disabled even for a live key unless explicitly enabled", async () => {
    const liveCredential: FacilitatorCredential = { ...credential, environment: "live" };
    const liveKey = `ntf_live_${"d".repeat(64)}`;
    const setup = await makeApp({
      credential: liveCredential,
      liveSettlementEnabled: false,
    });
    apps.push(setup.app);
    const response = await setup.app.inject({
      method: "POST",
      url: "/v1/facilitator/settle",
      headers: authHeaders(liveKey),
      payload: {
        ...baseBody,
        paymentPayload: {
          ...baseBody.paymentPayload,
          accepted: { ...requirements, network: "eip155:8453" },
        },
        paymentRequirements: { ...requirements, network: "eip155:8453" },
      },
    });

    expect(response.statusCode).toBe(503);
    expect(response.json().code).toBe("LIVE_SETTLEMENT_DISABLED");
    expect(setup.provider.verify).not.toHaveBeenCalled();
    expect(setup.provider.settle).not.toHaveBeenCalled();
  });

  it("scopes settlement status lookups to the authenticated organization", async () => {
    const setup = await trackedApp({
      storedSettlement: { ...makeRecord(), orgId: OTHER_ORG_ID },
    });
    const response = await setup.app.inject({
      method: "GET",
      url: `/v1/facilitator/settlements/${OTHER_SETTLEMENT_ID}`,
      headers: authHeaders(),
    });

    expect(response.statusCode).toBe(404);
    expect(response.json().code).toBe("SETTLEMENT_NOT_FOUND");
  });

  it("returns settlement status to its owning organization", async () => {
    const setup = await trackedApp({
      storedSettlement: makeRecord({ status: "confirmed", result: successResult }),
    });
    const response = await setup.app.inject({
      method: "GET",
      url: `/v1/facilitator/settlements/${SETTLEMENT_ID}`,
      headers: authHeaders(),
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      settlementId: SETTLEMENT_ID,
      status: "confirmed",
      result: successResult,
    });
  });
});
