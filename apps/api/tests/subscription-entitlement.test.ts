import { describe, expect, it } from "vitest";
import {
  getEffectiveSubscriptionTier,
  isPaidSubscriptionExpired,
} from "../src/lib/subscription-entitlement.js";

describe("subscription entitlement expiry", () => {
  const now = new Date("2026-11-29T17:00:00.000Z");

  it("keeps paid tiers active until their period end", () => {
    const future = new Date(now.getTime() + 1);

    expect(getEffectiveSubscriptionTier("pro", future, now)).toBe("pro");
    expect(getEffectiveSubscriptionTier("enterprise", future, now)).toBe(
      "enterprise",
    );
    expect(isPaidSubscriptionExpired("pro", future, now)).toBe(false);
  });

  it("treats a period as expired at or after the end timestamp", () => {
    const past = new Date(now.getTime() - 1);

    expect(getEffectiveSubscriptionTier("pro", now, now)).toBe("free");
    expect(getEffectiveSubscriptionTier("enterprise", past, now)).toBe("free");
    expect(isPaidSubscriptionExpired("enterprise", past, now)).toBe(true);
  });

  it("fails closed for paid tiers without a valid period end", () => {
    expect(getEffectiveSubscriptionTier("pro", null, now)).toBe("free");
    expect(
      getEffectiveSubscriptionTier("enterprise", new Date(Number.NaN), now),
    ).toBe("free");
    expect(isPaidSubscriptionExpired("pro", null, now)).toBe(true);
  });

  it("keeps Free as Free and does not call it an expired paid subscription", () => {
    expect(
      getEffectiveSubscriptionTier(
        "free",
        new Date(now.getTime() + 60_000),
        now,
      ),
    ).toBe("free");
    expect(isPaidSubscriptionExpired("free", now, now)).toBe(false);
  });
});
