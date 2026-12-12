import { describe, expect, it } from "vitest";
import {
  getX402AssetAddress,
  getX402FacilitatorPrivateKey,
  getX402FacilitatorPrivateKeyEnvName,
  getX402Network,
  getX402SellerAddress,
  isIsolatedBaseSepoliaConfigured,
} from "../src/lib/x402-config.js";

describe("x402 network configuration isolation", () => {
  it("pins USDC to the canonical contract for each supported network", () => {
    expect(getX402AssetAddress("base-sepolia")).toBe(
      "0x036CbD53842c5426634e7929541eC2318f3dCF7e"
    );
    expect(getX402AssetAddress("base")).toBe(
      "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"
    );
  });

  it("uses dedicated test seller and facilitator variables without live fallback", () => {
    const legacyOnly = {
      X402_SELLER_ADDRESS: "0x1111111111111111111111111111111111111111",
      X402_FACILITATOR_PRIVATE_KEY: `0x${"11".repeat(32)}`,
    } as NodeJS.ProcessEnv;

    expect(getX402SellerAddress("base-sepolia", legacyOnly)).toBeUndefined();
    expect(getX402FacilitatorPrivateKey("base-sepolia", legacyOnly)).toBeUndefined();
    expect(getX402FacilitatorPrivateKeyEnvName("base-sepolia")).toBe(
      "X402_TEST_FACILITATOR_PRIVATE_KEY"
    );

    const isolated = {
      ...legacyOnly,
      X402_TEST_SELLER_ADDRESS: "0x2222222222222222222222222222222222222222",
      X402_TEST_FACILITATOR_PRIVATE_KEY: `0x${"22".repeat(32)}`,
    } as NodeJS.ProcessEnv;
    expect(getX402SellerAddress("base-sepolia", isolated)).toBe(
      isolated.X402_TEST_SELLER_ADDRESS
    );
    expect(getX402FacilitatorPrivateKey("base-sepolia", isolated)).toBe(
      isolated.X402_TEST_FACILITATOR_PRIVATE_KEY
    );
  });

  it("accepts only supported network names", () => {
    expect(getX402Network({ X402_NETWORK: "base-sepolia" })).toBe("base-sepolia");
    expect(getX402Network({ X402_NETWORK: "base" })).toBe("base");
    expect(() => getX402Network({ X402_NETWORK: "ethereum" })).toThrow(
      "Unsupported X402_NETWORK"
    );
  });

  it("requires the explicit testnet gate and distinct valid test credentials", () => {
    const baseEnv = {
      X402_NETWORK: "base-sepolia",
      X402_TESTNET_SETTLEMENT_ENABLED: "true",
      X402_TEST_SELLER_ADDRESS: "0x2222222222222222222222222222222222222222",
      X402_TEST_FACILITATOR_PRIVATE_KEY: `0x${"22".repeat(32)}`,
      X402_SELLER_ADDRESS: "0x1111111111111111111111111111111111111111",
      X402_FACILITATOR_PRIVATE_KEY: `0x${"11".repeat(32)}`,
    } as NodeJS.ProcessEnv;
    expect(isIsolatedBaseSepoliaConfigured(baseEnv)).toBe(true);
    expect(
      isIsolatedBaseSepoliaConfigured({
        ...baseEnv,
        X402_TESTNET_SETTLEMENT_ENABLED: "false",
      } as NodeJS.ProcessEnv)
    ).toBe(false);
    expect(
      isIsolatedBaseSepoliaConfigured({
        ...baseEnv,
        X402_TEST_FACILITATOR_PRIVATE_KEY: baseEnv.X402_FACILITATOR_PRIVATE_KEY,
      } as NodeJS.ProcessEnv)
    ).toBe(false);
    expect(
      isIsolatedBaseSepoliaConfigured({
        ...baseEnv,
        X402_TEST_SELLER_ADDRESS: baseEnv.X402_SELLER_ADDRESS,
      } as NodeJS.ProcessEnv)
    ).toBe(false);
    expect(
      isIsolatedBaseSepoliaConfigured({
        ...baseEnv,
        X402_TEST_FACILITATOR_PRIVATE_KEY: `0x${"00".repeat(32)}`,
      } as NodeJS.ProcessEnv)
    ).toBe(false);
  });
});
