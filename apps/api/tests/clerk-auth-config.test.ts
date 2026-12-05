import { describe, expect, it } from "vitest";
import { getClerkAuthorizedParties } from "../src/lib/clerk-auth-config.js";

const DEFAULT_PARTIES = [
  "https://app.netthouse.com",
  "https://netthouse.com",
  "https://www.netthouse.com",
  "http://localhost:3000",
];

describe("Clerk authorized parties", () => {
  it("keeps the existing production and local origins when no extras are set", () => {
    expect(getClerkAuthorizedParties("")).toEqual(DEFAULT_PARTIES);
  });

  it("adds explicit Preview origins without replacing the existing allowlist", () => {
    expect(
      getClerkAuthorizedParties(
        " https://netthouse-preview.vercel.app, https://netthouse-branch.vercel.app ",
      ),
    ).toEqual([
      ...DEFAULT_PARTIES,
      "https://netthouse-preview.vercel.app",
      "https://netthouse-branch.vercel.app",
    ]);
  });

  it("ignores blank entries and deduplicates configured origins", () => {
    expect(
      getClerkAuthorizedParties(
        " , https://netthouse-preview.vercel.app, https://netthouse-preview.vercel.app, ",
      ),
    ).toEqual([...DEFAULT_PARTIES, "https://netthouse-preview.vercel.app"]);
  });
});
