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
});
