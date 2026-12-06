import Fastify from "fastify";
import { describe, expect, it, vi } from "vitest";

vi.mock("../src/middleware/x402.js", () => ({
  x402Middleware: vi.fn(),
}));

describe("GET /premium/requirements network guard", () => {
  it("returns 503 instead of mainnet payment requirements", async () => {
    vi.stubEnv("X402_NETWORK", "base");
    vi.resetModules();

    const app = Fastify();
    try {
      const { default: premiumRoutes } = await import(
        "../src/routes/premium.js"
      );
      await app.register(premiumRoutes);

      const response = await app.inject({
        method: "GET",
        url: "/premium/requirements",
      });

      expect(response.statusCode).toBe(503);
      expect(response.json()).toMatchObject({
        code: "X402_MAINNET_SETTLEMENT_DISABLED",
      });
    } finally {
      await app.close();
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });

  it("returns isolated Base Sepolia requirements", async () => {
    vi.stubEnv("X402_NETWORK", "base-sepolia");
    vi.resetModules();

    const app = Fastify();
    try {
      const { default: premiumRoutes } = await import(
        "../src/routes/premium.js"
      );
      await app.register(premiumRoutes);

      const response = await app.inject({
        method: "GET",
        url: "/premium/requirements",
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({
        network: "base-sepolia",
        payTo: process.env.X402_TEST_SELLER_ADDRESS,
        asset: "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
        amount: "100000",
      });
    } finally {
      await app.close();
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });
});
