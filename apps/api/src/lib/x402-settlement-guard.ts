import { isIsolatedBaseSepoliaConfigured } from "./x402-config.js";

/**
 * The legacy facilitator has no durable spend caps or emergency stop.
 * It may run only on Base Sepolia with explicit, isolated test credentials.
 * Base mainnet settlement remains disabled.
 */
export function isLegacyX402SettlementEnabled(network: string): boolean {
  return network === "base-sepolia" && isIsolatedBaseSepoliaConfigured();
}

export function getLegacyX402DisabledResponse(network: string) {
  if (network === "base") {
    return {
      error:
        "Base mainnet x402 settlement is temporarily disabled until spend limits and an emergency stop are enforced.",
      code: "X402_MAINNET_SETTLEMENT_DISABLED",
    } as const;
  }

  if (network === "base-sepolia") {
    return {
      error:
        "Base Sepolia x402 settlement is disabled until explicit test-only credentials are configured.",
      code: "X402_TESTNET_SETTLEMENT_DISABLED",
    } as const;
  }

  return {
    error: "x402 settlement is disabled for the configured network.",
    code: "X402_NETWORK_DISABLED",
  } as const;
}

export function assertLegacyX402SettlementEnabled(network: string): void {
  if (!isLegacyX402SettlementEnabled(network)) {
    const disabled = getLegacyX402DisabledResponse(network);
    throw new Error(`${disabled.code}: ${disabled.error}`);
  }
}
