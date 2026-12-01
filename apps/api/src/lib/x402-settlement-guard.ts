/**
 * The legacy facilitator has no enforced durable spend caps or emergency stop.
 * Keep Base Sepolia as the only enabled settlement network until those controls
 * are wired into every production settlement path and verified with integration tests.
 */
const LEGACY_SETTLEMENT_NETWORKS = new Set(["base-sepolia"]);

export function isLegacyX402SettlementEnabled(network: string): boolean {
  return LEGACY_SETTLEMENT_NETWORKS.has(network);
}

export function getLegacyX402DisabledResponse(network: string) {
  if (network === "base") {
    return {
      error:
        "Base mainnet x402 settlement is temporarily disabled until spend limits and an emergency stop are enforced.",
      code: "X402_MAINNET_SETTLEMENT_DISABLED",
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
