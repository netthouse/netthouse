// Installed before any test module imports.
process.env.X402_NETWORK = "base-sepolia";
process.env.X402_TESTNET_SETTLEMENT_ENABLED = "true";
process.env.X402_TEST_SELLER_ADDRESS = "0x34798CCeF50aaa45194E5E20008711A5Fbfd182C";
// Known test-only scalar; this fixture must never be copied into a deployed environment.
process.env.X402_TEST_FACILITATOR_PRIVATE_KEY = `0x${"00".repeat(31)}01`;
delete process.env.X402_LIVE_SELLER_ADDRESS;
delete process.env.X402_LIVE_FACILITATOR_PRIVATE_KEY;
delete process.env.X402_SELLER_ADDRESS;
delete process.env.X402_FACILITATOR_PRIVATE_KEY;
