import { writeSync } from "node:fs";
import postgres from "postgres";
import { keccak256, type Hex } from "viem";
import { hashFeeQuote, makeAuthorizationNonce } from "@netthouse/sdk/x402-v2";
import { createFeeSplitSettlementDbStore, type FeeSplitSettlementSqlClient } from "../../src/x402/v2/settlement-db-store.js";
import { createKeyringSignedTransactionCipher } from "../../src/x402/v2/signed-transaction-keyring.js";
import type { FeeSplitCall } from "../../src/x402/v2/fee-split-facilitator.js";
import { BUYER_ACCOUNT, NETWORK, RELAYER_ACCOUNT, SPLITTER, makeFeeQuoteEnvelope } from "../fixtures/x402-v2.js";
import { requireLocalPostgresTestUrl } from "./x402-postgres-test-config.js";

const SERIALIZED_TRANSACTION = "0x1234567890abcdef" as Hex;
const TEST_CIPHER = createKeyringSignedTransactionCipher({
  activeKeyId: "postgres-test",
  keys: { "postgres-test": `0x${"4".repeat(64)}` as Hex },
});

async function main(): Promise<void> {
  const mode = process.argv[2];
  if (mode !== "before-prepared" && mode !== "after-prepared") {
    throw new Error("Crash writer mode must be before-prepared or after-prepared");
  }
  const sql = postgres(requireLocalPostgresTestUrl(), {
    max: 1,
    connect_timeout: 5,
    idle_timeout: 5,
    prepare: false,
  });
  const store = createFeeSplitSettlementDbStore(sql as unknown as FeeSplitSettlementSqlClient);
  const envelope = await makeFeeQuoteEnvelope();
  const quoteId = hashFeeQuote(envelope.quote);
  const call: FeeSplitCall = {
    network: NETWORK,
    quote: envelope.quote,
    quoteId,
    quoteSignature: envelope.quoteSignature as Hex,
    authorization: {
      from: BUYER_ACCOUNT.address,
      to: SPLITTER,
      value: envelope.quote.gross,
      validAfter: "100",
      validBefore: String(Number(envelope.quote.expiry) - 1),
      nonce: makeAuthorizationNonce(quoteId),
    },
    buyerSignature: `0x${"b".repeat(130)}` as Hex,
  };

  const reservation = await store.reserve(call);
  if (reservation.kind !== "reserved") throw new Error(`Expected a new reservation, got ${reservation.kind}`);
  let transaction: Hex | undefined;
  if (mode === "after-prepared") {
    transaction = keccak256(SERIALIZED_TRANSACTION);
    const result = await store.markPrepared({
      fingerprint: reservation.record.fingerprint,
      requestHash: reservation.record.requestHash,
      transaction,
      transactionPlan: {
        chainId: Number(call.quote.chainId),
        relayerAddress: RELAYER_ACCOUNT.address.toLowerCase(),
        nonce: 7,
        to: SPLITTER.toLowerCase(),
        value: "0",
        dataHash: keccak256("0xabcd"),
        gas: "500000",
        type: "eip1559",
        maxFeePerGas: "1000000000",
        maxPriorityFeePerGas: "100000000",
      },
      encryptedSignedTransaction: TEST_CIPHER.encrypt(SERIALIZED_TRANSACTION),
    });
    if (result.kind !== "prepared") throw new Error(`Could not durably save prepared signed bytes: ${result.kind}`);
  }

  // The transaction is committed before this synchronous write. Exit without sql.end()
  // and without any RPC client to emulate abrupt process loss before a chain call.
  writeSync(1, `${JSON.stringify({
    mode,
    fingerprint: reservation.record.fingerprint,
    requestHash: reservation.record.requestHash,
    ...(transaction ? { transaction } : {}),
  })}\n`);
  process.exit(0);
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.stack ?? error.message : String(error);
  writeSync(2, `${message}\n`);
  process.exit(1);
});
