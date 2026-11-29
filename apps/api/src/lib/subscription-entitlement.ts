export type EffectiveSubscriptionTier = "free" | "pro" | "enterprise";

type PaidSubscriptionTier = Exclude<EffectiveSubscriptionTier, "free">;

function isPaidTier(
  tier: string | null | undefined,
): tier is PaidSubscriptionTier {
  return tier === "pro" || tier === "enterprise";
}

export function getEffectiveSubscriptionTier(
  tier: string | null | undefined,
  currentPeriodEnd: Date | null | undefined,
  now = new Date(),
): EffectiveSubscriptionTier {
  if (!isPaidTier(tier) || !currentPeriodEnd) return "free";

  const endTime = currentPeriodEnd.getTime();
  const nowTime = now.getTime();
  if (
    !Number.isFinite(endTime) ||
    !Number.isFinite(nowTime) ||
    endTime <= nowTime
  ) {
    return "free";
  }

  return tier;
}

export function isPaidSubscriptionExpired(
  tier: string | null | undefined,
  currentPeriodEnd: Date | null | undefined,
  now = new Date(),
): boolean {
  return (
    isPaidTier(tier) &&
    getEffectiveSubscriptionTier(tier, currentPeriodEnd, now) === "free"
  );
}
