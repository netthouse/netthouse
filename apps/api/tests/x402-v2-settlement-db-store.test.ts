import { describe, expect, it, vi } from "vitest";
import type { Hex } from "viem";
import type { SettleResponse } from "@x402/core/types";
import {
  createFeeSplitSettlementDbStore,
  type FeeSplitSettlementSqlClient,
} from "../src/x402/v2/settlement-db-store.js";
import { createSignedTransactionCipher } from "../src/x402/v2/signed-transaction-cipher.js";
import { createKeyringSignedTransactionCipher } from "../src/x402/v2/signed-transaction-keyring.js";
import { hashFeeQuote, makeAuthorizationNonce } from "@netthouse/sdk/x402-v2";
import {
  ASSET,
  BUYER_ACCOUNT,
  FEE_RECIPIENT_ACCOUNT,
  NETWORK,
  SELLER_ACCOUNT,
  SPLITTER,
  makeFeeQuoteEnvelope,
} from "./fixtures/x402-v2.js";
import type { FeeSplitCall } from "../src/x402/v2/fee-split-facilitator.js";
import { InMemoryFeeSplitSettlementStore, type FeeSplitTransactionPlan } from "../src/x402/v2/settlement-store.js";

const TX_HASH = `0x${"c".repeat(64)}` as Hex;
const SETTLEMENT_ID = "11111111-1111-4111-8111-111111111111";
const TEST_RAW_TRANSACTION = "0x01" as Hex;
const TEST_LEGACY_ENVELOPE = createSignedTransactionCipher(`0x${"1".repeat(64)}` as Hex)
  .encrypt(TEST_RAW_TRANSACTION);
const TEST_KEYRING_ENVELOPE = createKeyringSignedTransactionCipher({
  activeKeyId: "test-key-a",
  keys: { "test-key-a": `0x${"2".repeat(64)}` as Hex },
}).encrypt(TEST_RAW_TRANSACTION);

async function makeCall(): Promise<FeeSplitCall> {
  const envelope = await makeFeeQuoteEnvelope();
  const quoteId = hashFeeQuote(envelope.quote);
  return {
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
}

interface LedgerRow {
  id: string;
  fingerprint: string;
  request_hash: string;
  reservation_token: string;
  status: string;
  outbox_version?: number | null;
  network: string;
  quote_id: string;
  payer_address: string;
  seller_address: string;
  fee_recipient_address: string;
  token_address: string;
  splitter_address: string;
  gross_raw: string;
  fee_bps: number;
  resource_hash: string;
  policy_hash: string;
  transaction_hash: string | null;
  transaction_chain_id?: string | null;
  relayer_address?: string | null;
  relayer_nonce?: string | null;
  transaction_plan?: Record<string, unknown> | null;
  gas_cost_raw?: string | null;
  total_fee_reserve_raw?: string | null;
  actual_l2_fee_raw?: string | null;
  actual_l1_fee_raw?: string | null;
  actual_operator_fee_raw?: string | null;
  actual_total_fee_raw?: string | null;
  encrypted_signed_transaction?: string | null;
  prepared_at?: Date | null;
  receipt_block_number?: string | null;
  receipt_block_hash?: string | null;
  result: Record<string, unknown> | null;
  created_at: Date;
  updated_at: Date;
}

function makePlan(): FeeSplitTransactionPlan {
  return {
    chainId: 31337,
    relayerAddress: BUYER_ACCOUNT.address.toLowerCase(),
    nonce: 7,
    to: SPLITTER.toLowerCase(),
    value: "0",
    dataHash: `0x${"a".repeat(64)}` as Hex,
    gas: "500000",
    type: "eip1559",
    maxFeePerGas: "1000000000",
    maxPriorityFeePerGas: "100000000",
    l1FeeReserveWei: "100000000000000",
    operatorFeeReserveWei: "100000000000000",
    totalFeeReserveWei: "700000000000000",
  };
}

function makeSqlClient(options: {
  fail?: boolean;
  totalFeeUsedWei?: string;
  unboundedTotalFeeTransactions?: string;
} = {}) {
  const calls: Array<{ query: string; parameters: unknown[] }> = [];
  let row: LedgerRow | undefined;
  const unsafe = vi.fn(async (query: string, parameters: unknown[] = []) => {
    const normalized = query.replace(/\s+/g, " ").trim().toLowerCase();
    calls.push({ query: normalized, parameters });
    if (options.fail) throw new Error("database unavailable");

    if (normalized.startsWith("insert into x402_fee_split_settlements")) {
      if (row) return [];
      const [fingerprint, requestHash, reservationToken, network, quoteId, payer, seller,
        feeRecipient, token, splitter, gross, feeBps, resourceHash, policyHash] = parameters;
      row = {
        id: SETTLEMENT_ID,
        fingerprint: String(fingerprint),
        request_hash: String(requestHash),
        reservation_token: String(reservationToken),
        status: "reserved",
        outbox_version: 1,
        network: String(network),
        quote_id: String(quoteId),
        payer_address: String(payer),
        seller_address: String(seller),
        fee_recipient_address: String(feeRecipient),
        token_address: String(token),
        splitter_address: String(splitter),
        gross_raw: String(gross),
        fee_bps: Number(feeBps),
        resource_hash: String(resourceHash),
        policy_hash: String(policyHash),
        transaction_hash: null,
        transaction_chain_id: null,
        relayer_address: null,
        relayer_nonce: null,
        transaction_plan: null,
        gas_cost_raw: null,
        total_fee_reserve_raw: null,
        actual_l2_fee_raw: null,
        actual_l1_fee_raw: null,
        actual_operator_fee_raw: null,
        actual_total_fee_raw: null,
        encrypted_signed_transaction: null,
        prepared_at: null,
        receipt_block_number: null,
        receipt_block_hash: null,
        result: null,
        created_at: new Date("2026-12-07T00:00:00.000Z"),
        updated_at: new Date("2026-12-07T00:00:00.000Z"),
      };
      return [{ ...row }];
    }
    if (normalized.startsWith("select") && normalized.includes("from x402_fee_split_settlements")) {
      if (!row) return [];
      if (normalized.includes("sum(coalesce(actual_total_fee_raw")) {
        return [{
          gas_used_wei: "0",
          unbounded_transaction_count: "0",
          total_fee_used_wei: options.totalFeeUsedWei ?? "0",
          unbounded_total_fee_transactions: options.unboundedTotalFeeTransactions ?? "0",
        }];
      }
      if (normalized.includes("outbox_version is null") && normalized.includes("total_fee_reserve_raw is null")) {
        return ((row.outbox_version === null || (row.transaction_hash !== null && !row.total_fee_reserve_raw)) &&
          ["reserved", "prepared", "submitted", "unknown"].includes(row.status))
          ? [{ fingerprint: row.fingerprint }]
          : [];
      }
      if (normalized.includes("where status in ('confirmed', 'failed')") &&
        normalized.includes("receipt_block_hash is not null")) return [];
      if (normalized.includes("order by case when transaction_hash is not null then 0 else 1 end")) {
        return ["reserved", "prepared", "submitted", "unknown"].includes(row.status) ? [{ ...row }] : [];
      }
      if (normalized.includes("where transaction_chain_id = $1::numeric")) return [];
      if (normalized.includes("where fingerprint = $1 and request_hash = $2")) {
        if (String(parameters[0]).toLowerCase() !== row.fingerprint.toLowerCase() ||
            String(parameters[1]).toLowerCase() !== row.request_hash.toLowerCase()) return [];
      } else if (normalized.includes("where fingerprint = $1")) {
        if (String(parameters[0]).toLowerCase() !== row.fingerprint.toLowerCase()) return [];
      }
      if (normalized.includes("select status, transaction_hash")) {
        return [{ status: row.status, transaction_hash: row.transaction_hash }];
      }
      return [{ ...row }];
    }
    if (normalized.startsWith("update x402_fee_split_settlements")) {
      if (!row) return [];
      if (normalized.includes("set updated_at = now()")) {
        const [fingerprint, requestHash, transaction] = parameters.map(String);
        if (row.fingerprint === fingerprint && row.request_hash === requestHash &&
            row.transaction_hash === transaction && ["prepared", "submitted", "unknown"].includes(row.status)) {
          row.updated_at = new Date();
          return [{ id: row.id }];
        }
      }
      if (normalized.includes("set status = 'prepared'")) {
        const [fingerprint, requestHash, transaction, chainId, relayer, nonce, plan, encrypted, gasCost, totalReserve] =
          parameters.map((value) => value === null ? "" : String(value));
        if (row.fingerprint === fingerprint && row.request_hash === requestHash &&
            row.status === "reserved" && !row.transaction_hash && row.outbox_version === 1) {
          row.status = "prepared";
          row.transaction_hash = transaction;
          row.transaction_chain_id = chainId;
          row.relayer_address = relayer;
          row.relayer_nonce = nonce;
          row.transaction_plan = JSON.parse(plan) as Record<string, unknown>;
          row.gas_cost_raw = gasCost || null;
          row.total_fee_reserve_raw = totalReserve || null;
          row.encrypted_signed_transaction = encrypted;
          row.prepared_at = new Date();
          row.updated_at = new Date();
          return [{ ...row }];
        }
      }
      if (normalized.includes("set status = 'submitted'")) {
        const [fingerprint, requestHash, transaction] = parameters.map(String);
        if (row.fingerprint === fingerprint && row.request_hash === requestHash &&
            row.status === "prepared" && row.transaction_hash === transaction) {
          row.status = "submitted";
          row.updated_at = new Date();
          return [{ id: row.id }];
        }
      }
      if (normalized.includes("set status = 'failed'")) {
        const [fingerprint, requestHash, token, result] = parameters.map(String);
        if (row.fingerprint === fingerprint && row.request_hash === requestHash &&
            row.reservation_token === token && row.status === "reserved") {
          row.status = "failed";
          row.result = JSON.parse(result) as Record<string, unknown>;
          row.updated_at = new Date();
          return [{ id: row.id }];
        }
      }
      if (normalized.includes("set status = 'unknown'")) {
        const [fingerprint, requestHash, token, result] = parameters.map(String);
        if (row.fingerprint === fingerprint && row.request_hash === requestHash &&
            row.reservation_token === token && row.status === "reserved") {
          row.status = "unknown";
          row.result = JSON.parse(result) as Record<string, unknown>;
          row.updated_at = new Date();
          return [{ id: row.id }];
        }
      }
      if (normalized.includes("set status = $4")) {
        const [fingerprint, requestHash, transaction, status, blockNumber, blockHash, result, , l2, l1, operator, total] =
          parameters.map((value) => value === null ? "" : String(value));
        if (row.fingerprint === fingerprint && row.request_hash === requestHash &&
            row.transaction_hash === transaction && ["prepared", "submitted", "unknown"].includes(row.status)) {
          row.status = status;
          row.receipt_block_number = blockNumber || null;
          row.receipt_block_hash = blockHash || null;
          row.result = JSON.parse(result) as Record<string, unknown>;
          row.actual_l2_fee_raw = l2 || null;
          row.actual_l1_fee_raw = l1 || null;
          row.actual_operator_fee_raw = operator || null;
          row.actual_total_fee_raw = total || null;
          row.encrypted_signed_transaction = null;
          row.updated_at = new Date();
          return [{ id: row.id }];
        }
      }
      return [];
    }
    return [];
  });
  const session = { unsafe };
  const client = {
    unsafe,
    async begin<T>(callback: (transaction: typeof session) => Promise<T>): Promise<T> {
      return callback(session);
    },
  } as unknown as FeeSplitSettlementSqlClient;
  return { client, calls, unsafe, getRow: () => row };
}

describe("fee-split Postgres settlement ledger (mock SQL only)", () => {
  it("atomically reserves a fingerprint before any chain operation and stores a complete verification snapshot", async () => {
    const call = await makeCall();
    const { client, calls } = makeSqlClient();
    const store = createFeeSplitSettlementDbStore(client);
    const result = await store.reserve(call);

    expect(result.kind).toBe("reserved");
    if (result.kind !== "reserved") throw new Error("Expected a fresh durable reservation");
    expect(result.record).toMatchObject({
      id: SETTLEMENT_ID,
      status: "reserved",
      snapshot: {
        network: NETWORK,
        payer: BUYER_ACCOUNT.address.toLowerCase(),
        seller: SELLER_ACCOUNT.address.toLowerCase(),
        feeRecipient: FEE_RECIPIENT_ACCOUNT.address.toLowerCase(),
        token: ASSET.toLowerCase(),
        splitter: SPLITTER.toLowerCase(),
        gross: "50000",
        feeBps: 1000,
      },
    });
    expect(result.reservationToken).toMatch(/^[0-9a-f-]{36}$/i);
    expect(calls[0]?.query).toContain("on conflict (fingerprint) do nothing");
    expect(calls[0]?.query).toContain("returning id, fingerprint, request_hash");
  });

  it("returns an explicit gas-budget rejection before prepared persistence when one transaction exceeds its cap", async () => {
    const call = await makeCall();
    const { client, calls, getRow } = makeSqlClient();
    const reservation = await createFeeSplitSettlementDbStore(client).reserve(call);
    if (reservation.kind !== "reserved") throw new Error("Expected reservation");
    const boundedStore = createFeeSplitSettlementDbStore(client, {
      maxDailySettlements: 10,
      maxDailyGasWei: 1_000_000_000_000_000n,
      maxGasPerSettlementWei: 100n,
    });

    const result = await boundedStore.markPrepared({
      fingerprint: reservation.record.fingerprint,
      requestHash: reservation.record.requestHash,
      transaction: TX_HASH,
      transactionPlan: makePlan(),
      encryptedSignedTransaction: TEST_LEGACY_ENVELOPE,
    });

    expect(result).toEqual({ kind: "budget_exceeded" });
    expect(getRow()?.status).toBe("reserved");
    expect(getRow()?.transaction_hash).toBeNull();
    expect(calls.some((call) => call.query.includes("set status = 'prepared'"))).toBe(false);
  });

  it("fails closed on per-settlement or daily all-in fee caps and unbounded prior transactions", async () => {
    const call = await makeCall();
    const perSettlement = makeSqlClient();
    const reservation = await createFeeSplitSettlementDbStore(perSettlement.client).reserve(call);
    if (reservation.kind !== "reserved") throw new Error("Expected reservation");
    const perSettlementStore = createFeeSplitSettlementDbStore(perSettlement.client, {
      maxDailySettlements: 10,
      maxDailyGasWei: 1_000_000_000_000_000n,
      maxGasPerSettlementWei: 800_000_000_000_000n,
      maxDailyTotalFeeWei: 1_000_000_000_000_000n,
      maxTotalFeePerSettlementWei: 600_000_000_000_000n,
    });
    expect(await perSettlementStore.markPrepared({
      fingerprint: reservation.record.fingerprint,
      requestHash: reservation.record.requestHash,
      transaction: TX_HASH,
      transactionPlan: makePlan(),
      encryptedSignedTransaction: TEST_LEGACY_ENVELOPE,
    })).toEqual({ kind: "budget_exceeded" });
    const { l1FeeReserveWei: _l1, operatorFeeReserveWei: _operator, totalFeeReserveWei: _total, ...missingEstimatePlan } = makePlan();
    const estimateRequiredStore = createFeeSplitSettlementDbStore(perSettlement.client, {
      maxDailySettlements: 10,
      maxDailyGasWei: 1_000_000_000_000_000n,
      maxGasPerSettlementWei: 800_000_000_000_000n,
      maxDailyTotalFeeWei: 1_000_000_000_000_000n,
      maxTotalFeePerSettlementWei: 800_000_000_000_000n,
    });
    expect(await estimateRequiredStore.markPrepared({
      fingerprint: reservation.record.fingerprint,
      requestHash: reservation.record.requestHash,
      transaction: TX_HASH,
      transactionPlan: missingEstimatePlan,
      encryptedSignedTransaction: TEST_LEGACY_ENVELOPE,
    })).toEqual({ kind: "budget_exceeded" });

    const daily = makeSqlClient({ totalFeeUsedWei: "700000000000000" });
    const dailyReservation = await createFeeSplitSettlementDbStore(daily.client).reserve(call);
    if (dailyReservation.kind !== "reserved") throw new Error("Expected daily-cap test reservation");
    const dailyStore = createFeeSplitSettlementDbStore(daily.client, {
      maxDailySettlements: 10,
      maxDailyGasWei: 2_000_000_000_000_000n,
      maxGasPerSettlementWei: 800_000_000_000_000n,
      maxDailyTotalFeeWei: 1_300_000_000_000_000n,
      maxTotalFeePerSettlementWei: 800_000_000_000_000n,
    });
    expect(await dailyStore.markPrepared({
      fingerprint: dailyReservation.record.fingerprint,
      requestHash: dailyReservation.record.requestHash,
      transaction: TX_HASH,
      transactionPlan: makePlan(),
      encryptedSignedTransaction: TEST_LEGACY_ENVELOPE,
    })).toEqual({ kind: "budget_exceeded" });

    const unbounded = makeSqlClient({ unboundedTotalFeeTransactions: "1" });
    const unboundedReservation = await createFeeSplitSettlementDbStore(unbounded.client).reserve(call);
    if (unboundedReservation.kind !== "reserved") throw new Error("Expected unbounded-cap test reservation");
    const unboundedStore = createFeeSplitSettlementDbStore(unbounded.client, {
      maxDailySettlements: 10,
      maxDailyGasWei: 2_000_000_000_000_000n,
      maxGasPerSettlementWei: 800_000_000_000_000n,
      maxDailyTotalFeeWei: 1_300_000_000_000_000n,
      maxTotalFeePerSettlementWei: 800_000_000_000_000n,
    });
    expect(await unboundedStore.markPrepared({
      fingerprint: unboundedReservation.record.fingerprint,
      requestHash: unboundedReservation.record.requestHash,
      transaction: TX_HASH,
      transactionPlan: makePlan(),
      encryptedSignedTransaction: TEST_LEGACY_ENVELOPE,
    })).toEqual({ kind: "budget_exceeded" });
  });

  it("returns an owner-safe duplicate without giving another process a broadcast token and detects request conflicts", async () => {
    const call = await makeCall();
    const { client } = makeSqlClient();
    const store = createFeeSplitSettlementDbStore(client);
    const first = await store.reserve(call);
    expect(first.kind).toBe("reserved");

    const duplicate = await store.reserve(call);
    expect(duplicate.kind).toBe("existing");
    expect(duplicate).not.toHaveProperty("reservationToken");

    const conflict = await store.reserve({ ...call, buyerSignature: `0x${"d".repeat(130)}` as Hex });
    expect(conflict).toEqual({ kind: "conflict" });
  });

  it("persists the hash and encrypted bytes as prepared before submitted, then finalizes idempotently", async () => {
    const call = await makeCall();
    const { client, getRow } = makeSqlClient();
    const store = createFeeSplitSettlementDbStore(client);
    const reservation = await store.reserve(call);
    if (reservation.kind !== "reserved") throw new Error("Expected reservation");
    const fingerprint = reservation.record.fingerprint;
    const requestHash = reservation.record.requestHash;

    const prepared = await store.markPrepared({
      fingerprint,
      requestHash,
      transaction: TX_HASH,
      transactionPlan: makePlan(),
      encryptedSignedTransaction: TEST_LEGACY_ENVELOPE,
    });
    expect(prepared.kind).toBe("prepared");
    expect(getRow()).toMatchObject({
      status: "prepared",
      transaction_hash: TX_HASH,
      transaction_chain_id: "31337",
      relayer_address: BUYER_ACCOUNT.address.toLowerCase(),
      relayer_nonce: "7",
      encrypted_signed_transaction: TEST_LEGACY_ENVELOPE,
    });
    expect(await store.markSubmitted({ fingerprint, requestHash, transaction: `0x${"f".repeat(64)}` as Hex })).toBe(false);

    expect(await store.markSubmitted({
      fingerprint,
      requestHash,
      transaction: TX_HASH,
    })).toBe(true);
    expect(getRow()).toMatchObject({ status: "submitted", transaction_hash: TX_HASH });

    const confirmed: SettleResponse = {
      success: true,
      transaction: TX_HASH,
      network: NETWORK,
      payer: BUYER_ACCOUNT.address,
      amount: "50000",
    };
    const finalization = {
      fingerprint,
      requestHash,
      transaction: TX_HASH,
      receiptBlockNumber: "123",
      receiptBlockHash: `0x${"e".repeat(64)}` as Hex,
      actualFeeBreakdown: { l2FeeWei: "400", l1FeeWei: "200", operatorFeeWei: "30", totalFeeWei: "630" },
      status: "confirmed" as const,
      result: confirmed,
    };
    expect(await store.finalize(finalization)).toBe(true);
    expect(await store.finalize(finalization)).toBe(true);
    expect(getRow()).toMatchObject({
      status: "confirmed", transaction_hash: TX_HASH, receipt_block_number: "123",
      receipt_block_hash: `0x${"e".repeat(64)}`, total_fee_reserve_raw: "700000000000000",
      actual_l2_fee_raw: "400", actual_l1_fee_raw: "200", actual_operator_fee_raw: "30", actual_total_fee_raw: "630",
    });
    const recovered = await store.get(fingerprint);
    expect(recovered).toMatchObject({
      status: "confirmed", transaction: TX_HASH, result: { success: true },
      totalFeeReserveWei: "700000000000000",
      actualFeeBreakdown: { l2FeeWei: "400", l1FeeWei: "200", operatorFeeWei: "30", totalFeeWei: "630" },
    });
  });

  it("accepts a validated key-ID v2 envelope and rejects malformed ciphertext before persistence", async () => {
    const call = await makeCall();
    const { client, getRow } = makeSqlClient();
    const store = createFeeSplitSettlementDbStore(client);
    const reservation = await store.reserve(call);
    if (reservation.kind !== "reserved") throw new Error("Expected reservation");
    const input = {
      fingerprint: reservation.record.fingerprint,
      requestHash: reservation.record.requestHash,
      transaction: TX_HASH,
      transactionPlan: makePlan(),
      encryptedSignedTransaction: TEST_KEYRING_ENVELOPE,
    };

    expect(await store.markPrepared({ ...input, encryptedSignedTransaction: "v2:test-key-a:dGVzdA==" })).toEqual({
      kind: "unavailable",
    });
    expect(await store.markPrepared({ ...input, encryptedSignedTransaction: "x".repeat(16_385) })).toEqual({
      kind: "unavailable",
    });
    expect((await store.markPrepared(input)).kind).toBe("prepared");
    expect(getRow()?.encrypted_signed_transaction).toBe(TEST_KEYRING_ENVELOPE);
  });

  it("does not finalize a different hash or a hash not first durably submitted", async () => {
    const call = await makeCall();
    const { client } = makeSqlClient();
    const store = createFeeSplitSettlementDbStore(client);
    const reservation = await store.reserve(call);
    if (reservation.kind !== "reserved") throw new Error("Expected reservation");
    expect(await store.finalize({
      fingerprint: reservation.record.fingerprint,
      requestHash: reservation.record.requestHash,
      transaction: TX_HASH,
      status: "confirmed",
      result: { success: true, transaction: TX_HASH, network: NETWORK, payer: BUYER_ACCOUNT.address, amount: "50000" },
    })).toBe(false);
  });

  it("scans unresolved states with a bounded batch size and never persists raw signatures", async () => {
    const call = await makeCall();
    const { client, calls } = makeSqlClient();
    const store = createFeeSplitSettlementDbStore(client);
    await store.reserve(call);
    const candidates = await store.listReconciliationCandidates(25);

    expect(candidates).toHaveLength(1);
    const pendingScan = calls.find((entry) => entry.query.includes("status in ('reserved', 'prepared', 'submitted', 'unknown')"));
    const terminalScan = calls.find((entry) => entry.query.includes("status in ('confirmed', 'failed')"));
    expect(pendingScan?.parameters).toEqual([25]);
    expect(pendingScan?.query).toContain("order by case when transaction_hash is not null then 0 else 1 end, updated_at asc");
    expect(terminalScan?.parameters).toEqual([3]);
    expect(terminalScan?.query).toContain("receipt_block_hash is not null");
    expect(terminalScan?.query).toContain("order by updated_at asc");
    expect(pendingScan?.query).not.toContain("signature");
    expect(terminalScan?.query).not.toContain("signature");
    expect(calls.some((entry) => entry.parameters.some((value) => String(value).includes(call.buyerSignature)))).toBe(false);
  });

  it("touches only the matching prepared/submitted hash to rotate bounded reconciliation priority", async () => {
    const call = await makeCall();
    const { client, calls } = makeSqlClient();
    const store = createFeeSplitSettlementDbStore(client);
    const reservation = await store.reserve(call);
    if (reservation.kind !== "reserved") throw new Error("Expected reservation");
    const prepared = await store.markPrepared({
      fingerprint: reservation.record.fingerprint,
      requestHash: reservation.record.requestHash,
      transaction: TX_HASH,
      transactionPlan: makePlan(),
      encryptedSignedTransaction: TEST_LEGACY_ENVELOPE,
    });
    expect(prepared.kind).toBe("prepared");
    expect(await store.touchPending({
      fingerprint: reservation.record.fingerprint,
      requestHash: reservation.record.requestHash,
      transaction: TX_HASH,
    })).toBe(true);
    expect(await store.markSubmitted({
      fingerprint: reservation.record.fingerprint,
      requestHash: reservation.record.requestHash,
      transaction: TX_HASH,
    })).toBe(true);
    const touch = calls.find((entry) => entry.query.startsWith("update x402_fee_split_settlements") && entry.query.includes("set updated_at = now()"));
    expect(touch?.query).toContain("transaction_hash = $3");
    expect(touch?.query).toContain("status in ('prepared', 'submitted', 'unknown')");
  });

  it("fails closed when Postgres is unavailable", async () => {
    const call = await makeCall();
    const { client } = makeSqlClient({ fail: true });
    expect(await createFeeSplitSettlementDbStore(client).reserve(call)).toEqual({ kind: "unavailable" });
  });
});

describe("in-memory settlement reconciliation candidates", () => {
  it("returns a due terminal audit despite an oversized hashless pending backlog", async () => {
    const store = new InMemoryFeeSplitSettlementStore();
    for (let index = 0; index < 12; index += 1) {
      const reservation = await store.reserve(await makeCall());
      expect(reservation.kind).toBe("reserved");
    }

    const terminalReservation = await store.reserve(await makeCall());
    if (terminalReservation.kind !== "reserved") throw new Error("Expected a terminal candidate reservation");
    expect((await store.markPrepared({
      fingerprint: terminalReservation.record.fingerprint,
      requestHash: terminalReservation.record.requestHash,
      transaction: TX_HASH,
      transactionPlan: makePlan(),
      encryptedSignedTransaction: TEST_LEGACY_ENVELOPE,
    })).kind).toBe("prepared");
    expect(await store.markSubmitted({
      fingerprint: terminalReservation.record.fingerprint,
      requestHash: terminalReservation.record.requestHash,
      transaction: TX_HASH,
    })).toBe(true);
    const receiptBlockHash = `0x${"d".repeat(64)}` as Hex;
    expect(await store.finalize({
      fingerprint: terminalReservation.record.fingerprint,
      requestHash: terminalReservation.record.requestHash,
      transaction: TX_HASH,
      receiptBlockNumber: "123",
      receiptBlockHash,
      status: "confirmed",
      result: { success: true, transaction: TX_HASH, network: NETWORK },
    })).toBe(true);

    vi.useFakeTimers();
    try {
      vi.setSystemTime(Date.now() + 120_000);
      const candidates = await store.listReconciliationCandidates(10);
      expect(candidates).toHaveLength(10);
      expect(candidates).toContainEqual(expect.objectContaining({
        fingerprint: terminalReservation.record.fingerprint,
        status: "confirmed",
      }));
    } finally {
      vi.useRealTimers();
    }
  });

  it("returns every pending candidate when no terminal audit is due and keeps invalid limits rejected", async () => {
    const store = new InMemoryFeeSplitSettlementStore();
    const fingerprints: string[] = [];
    for (let index = 0; index < 3; index += 1) {
      const reservation = await store.reserve(await makeCall());
      if (reservation.kind !== "reserved") throw new Error("Expected a pending reservation");
      fingerprints.push(reservation.record.fingerprint);
    }

    expect((await store.listReconciliationCandidates(10)).map((record) => record.fingerprint))
      .toEqual(expect.arrayContaining(fingerprints));
    await expect(store.listReconciliationCandidates(0)).rejects.toThrow("Invalid reconciliation batch size");
    await expect(store.listReconciliationCandidates(501)).rejects.toThrow("Invalid reconciliation batch size");
  });
});
