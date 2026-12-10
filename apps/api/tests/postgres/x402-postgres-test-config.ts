const TEST_DATABASE_NAME = "x402_local_test";

/**
 * Never read DATABASE_URL here. Integration tests may connect only to the
 * dedicated local test database created by run-x402-postgres-integration.sh.
 */
export function requireLocalPostgresTestUrl(): string {
  if (process.env.X402_POSTGRES_INTEGRATION !== "1") {
    throw new Error("Set X402_POSTGRES_INTEGRATION=1 through the local test runner");
  }

  const connectionString = process.env.X402_TEST_POSTGRES_URL;
  if (!connectionString) throw new Error("X402_TEST_POSTGRES_URL is required");

  let url: URL;
  try {
    url = new URL(connectionString);
  } catch {
    throw new Error("X402_TEST_POSTGRES_URL is not a valid PostgreSQL URL");
  }

  const databaseName = decodeURIComponent(url.pathname.replace(/^\//, ""));
  if (
    !["postgres:", "postgresql:"].includes(url.protocol) ||
    url.hostname !== "127.0.0.1" ||
    url.username !== "x402_test" ||
    url.password !== "" ||
    url.search !== "" ||
    databaseName !== TEST_DATABASE_NAME
  ) {
    throw new Error("Refusing non-local or non-dedicated x402 PostgreSQL test database");
  }

  return connectionString;
}
