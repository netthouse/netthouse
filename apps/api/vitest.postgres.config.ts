import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/x402-v2-settlement-postgres.integration.ts"],
    environment: "node",
    testTimeout: 30_000,
    hookTimeout: 30_000,
    fileParallelism: false,
  },
});
