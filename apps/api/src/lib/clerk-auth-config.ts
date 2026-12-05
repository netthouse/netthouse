const DEFAULT_CLERK_AUTHORIZED_PARTIES = [
  "https://app.netthouse.com",
  "https://netthouse.com",
  "https://www.netthouse.com",
  "http://localhost:3000",
];

export function getClerkAuthorizedParties(
  extraAuthorizedParties = process.env.CLERK_EXTRA_AUTHORIZED_PARTIES,
): string[] {
  const extraParties = (extraAuthorizedParties ?? "")
    .split(",")
    .map((party) => party.trim())
    .filter(Boolean);

  return [...new Set([...DEFAULT_CLERK_AUTHORIZED_PARTIES, ...extraParties])];
}
