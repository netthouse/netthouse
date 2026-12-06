export const X402_ASSET_ADDRESSES = {
  "base-sepolia": "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
  base: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
} as const;

export type X402Network = keyof typeof X402_ASSET_ADDRESSES;

export function getX402Network(env: NodeJS.ProcessEnv = process.env): X402Network {
  const network = env.X402_NETWORK ?? "base-sepolia";
  if (network !== "base-sepolia" && network !== "base") {
    throw new Error(`Unsupported X402_NETWORK: ${network}`);
  }
  return network;
}

export function getX402AssetAddress(network: X402Network): string {
  return X402_ASSET_ADDRESSES[network];
}

export function getX402SellerAddress(
  network: X402Network,
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  if (network === "base-sepolia") return env.X402_TEST_SELLER_ADDRESS;
  return env.X402_LIVE_SELLER_ADDRESS ?? env.X402_SELLER_ADDRESS;
}

export function getX402FacilitatorPrivateKeyEnvName(network: X402Network): string {
  return network === "base-sepolia"
    ? "X402_TEST_FACILITATOR_PRIVATE_KEY"
    : "X402_LIVE_FACILITATOR_PRIVATE_KEY";
}

export function getX402FacilitatorPrivateKey(
  network: X402Network,
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  return env[getX402FacilitatorPrivateKeyEnvName(network)];
}

function isAddress(value: string | undefined): value is string {
  return typeof value === "string" && /^0x[a-f0-9]{40}$/i.test(value);
}

function isPrivateKey(value: string | undefined): value is string {
  if (typeof value !== "string" || !/^0x[a-f0-9]{64}$/i.test(value)) return false;
  const scalar = BigInt(value);
  const curveOrder = BigInt(
    "0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141"
  );
  return scalar > 0n && scalar < curveOrder;
}

/**
 * Base Sepolia settlement is available only with an explicit opt-in and
 * credentials that are valid and distinct from any configured live credentials.
 */
export function isIsolatedBaseSepoliaConfigured(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (env.X402_TESTNET_SETTLEMENT_ENABLED !== "true") return false;

  const testSeller = env.X402_TEST_SELLER_ADDRESS;
  const testKey = env.X402_TEST_FACILITATOR_PRIVATE_KEY;
  if (!isAddress(testSeller) || !isPrivateKey(testKey)) return false;

  const liveSellers = [env.X402_LIVE_SELLER_ADDRESS, env.X402_SELLER_ADDRESS];
  if (liveSellers.some((liveSeller) =>
    liveSeller && isAddress(liveSeller) && liveSeller.toLowerCase() === testSeller.toLowerCase()
  )) {
    return false;
  }

  const liveKeys = [env.X402_LIVE_FACILITATOR_PRIVATE_KEY, env.X402_FACILITATOR_PRIVATE_KEY];
  if (liveKeys.some((liveKey) => liveKey && liveKey.toLowerCase() === testKey.toLowerCase())) {
    return false;
  }

  return true;
}
