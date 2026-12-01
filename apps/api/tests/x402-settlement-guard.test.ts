import { describe, expect, it, vi } from "vitest";
import type { PaymentPayload, PaymentRequirements } from "x402/types";
import { settle } from "../src/facilitator/index.js";
import {
  assertLegacyX402SettlementEnabled,
  getLegacyX402DisabledResponse,
  isLegacyX402SettlementEnabled,
} from "../src/lib/x402-settlement-guard.js";

const baseRequirements = {
  scheme: "exact",
  network: "base",
  payTo: "0x2222222222222222222222222222222222222222",
  maxAmountRequired: "100000",
  resource: "/premium/data",
  description: "Guard test",
  mimeType: "application/json",
  maxTimeoutSeconds: 60,
  asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
} as unknown as PaymentRequirements;
const baseSepoliaRequirements = {
  ...baseRequirements,
  network: "base-sepolia",
} as PaymentRequirements;

describe("legacy x402 settlement network guard", () => {
  it("allows only Base Sepolia", () => {
    expect(isLegacyX402SettlementEnabled("base-sepolia")).toBe(true);
    expect(isLegacyX402SettlementEnabled("base")).toBe(false);
    expect(isLegacyX402SettlementEnabled("unknown-network")).toBe(false);
    expect(() => assertLegacyX402SettlementEnabled("base")).toThrow(
      "X402_MAINNET_SETTLEMENT_DISABLED"
    );
  });

  it("returns a stable mainnet-disabled response", () => {
    expect(getLegacyX402DisabledResponse("base")).toEqual({
      error:
        "Base mainnet x402 settlement is temporarily disabled until spend limits and an emergency stop are enforced.",
      code: "X402_MAINNET_SETTLEMENT_DISABLED",
    });
  });

  it("rejects direct facilitator settlement on Base before loading a wallet key", async () => {
    await expect(
      settle({} as PaymentPayload, baseRequirements)
    ).rejects.toThrow("X402_MAINNET_SETTLEMENT_DISABLED");
  });

  it("rejects even Sepolia requirements when the facilitator is configured for Base mainnet", async () => {
    vi.stubEnv("X402_NETWORK", "base");
    vi.resetModules();

    try {
      const { settle: settleOnMainnetConfig } = await import(
        "../src/facilitator/index.js"
      );
      await expect(
        settleOnMainnetConfig({} as PaymentPayload, baseSepoliaRequirements)
      ).rejects.toThrow("X402_MAINNET_SETTLEMENT_DISABLED");
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });
});
