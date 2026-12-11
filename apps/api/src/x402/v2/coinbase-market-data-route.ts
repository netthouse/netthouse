import type { FeeSplitV2ResourceRoute } from "./fastify.js";
import {
  createCoinbaseMarketDataProvider,
  type CoinbaseMarketDataProviderOptions,
  type CoinbaseMarketDataSnapshot,
} from "./coinbase-market-data.js";

export const COINBASE_MARKET_DATA_RESOURCE_PATH = "/x402/v2/market-data";

export interface CoinbaseMarketDataResourceOptions {
  price: string;
  provider?: { getFreshSnapshot(): Promise<CoinbaseMarketDataSnapshot> };
  providerOptions?: CoinbaseMarketDataProviderOptions;
}

export function createCoinbaseMarketDataResourceRoute(
  options: CoinbaseMarketDataResourceOptions,
): FeeSplitV2ResourceRoute {
  if (!options.price.trim()) throw new TypeError("Market-data resource price is required");
  const provider = options.provider ?? createCoinbaseMarketDataProvider(options.providerOptions);
  return {
    path: COINBASE_MARKET_DATA_RESOURCE_PATH,
    resourceUrl: "https://api.netthouse.com/x402/v2/market-data",
    price: options.price,
    description: "Fresh indicative BTC/USD and ETH/USD spot prices from Coinbase Data API",
    mimeType: "application/json",
    serviceName: "Netthouse market data",
    maxTimeoutSeconds: 60,
    preflight: () => provider.getFreshSnapshot(),
    handle: (_request, preparedData) => preparedData,
  };
}
