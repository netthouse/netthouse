import { decodeEventLog, encodeFunctionData, keccak256, type Address, type Hex, type Log } from "viem";
import type { SettleResponse } from "@x402/core/types";
import { sameAddress, type FeeQuote, type ReceiveAuthorization } from "./fee-split-quote.js";
import type { FeeSplitCall, FeeSplitSettlementAdapter } from "./fee-split-facilitator.js";
import {
  FeeSplitSettlementStateInconsistentError,
  feeSplitFingerprint,
  feeSplitRequestHash,
  InMemoryFeeSplitSettlementStore,
  type FeeSplitSettlementRecord,
  type FeeSplitSettlementStore,
  type FeeSplitActualFeeBreakdown,
  type FeeSplitTransactionPlan,
} from "./settlement-store.js";
import type { SignedTransactionCipher } from "./signed-transaction-cipher.js";
import {
  createFeeSplitSenderNonceLookup,
  matchesFeeSplitTransactionPlan,
  type FeeSplitSenderNonceLookupOutcome,
} from "./sender-nonce-lookup.js";
import { waitForFeeSplitReceiptFinality } from "./receipt-finality.js";
import { estimateBaseFeeReserve, readBaseActualFeeBreakdown } from "./base-fee-oracle.js";

export { InMemoryFeeSplitSettlementStore } from "./settlement-store.js";

export const NETTHOUSE_FEE_SPLITTER_ABI = [
  {
    type: "function",
    name: "splitAndSettle",
    stateMutability: "nonpayable",
    inputs: [
      {
        name: "quote",
        type: "tuple",
        components: [
          { name: "seller", type: "address" },
          { name: "feeRecipient", type: "address" },
          { name: "feeBps", type: "uint16" },
          { name: "gross", type: "uint256" },
          { name: "token", type: "address" },
          { name: "chainId", type: "uint256" },
          { name: "splitter", type: "address" },
          { name: "resourceHash", type: "bytes32" },
          { name: "policyHash", type: "bytes32" },
          { name: "expiry", type: "uint64" },
          { name: "salt", type: "bytes32" },
        ],
      },
      {
        name: "authorization",
        type: "tuple",
        components: [
          { name: "from", type: "address" },
          { name: "to", type: "address" },
          { name: "value", type: "uint256" },
          { name: "validAfter", type: "uint256" },
          { name: "validBefore", type: "uint256" },
          { name: "nonce", type: "bytes32" },
        ],
      },
      { name: "quoteSignature", type: "bytes" },
      { name: "buyerSignature", type: "bytes" },
    ],
    outputs: [{ name: "quoteId", type: "bytes32" }],
  },
  {
    type: "event",
    name: "PaymentSplit",
    anonymous: false,
    inputs: [
      { name: "payer", type: "address", indexed: true },
      { name: "seller", type: "address", indexed: true },
      { name: "feeRecipient", type: "address", indexed: true },
      { name: "token", type: "address", indexed: false },
      { name: "gross", type: "uint256", indexed: false },
      { name: "fee", type: "uint256", indexed: false },
      { name: "sellerNet", type: "uint256", indexed: false },
      { name: "quoteId", type: "bytes32", indexed: false },
      { name: "resourceHash", type: "bytes32", indexed: false },
      { name: "policyHash", type: "bytes32", indexed: false },
    ],
  },
] as const;

export interface SplitterReceipt {
  status: "success" | "reverted";
  logs: readonly Log[];
  blockNumber?: bigint;
  blockHash?: Hex;
  gasUsed?: bigint;
  effectiveGasPrice?: bigint;
  l1Fee?: bigint | string | null;
}

export interface FeeSplitChainClient {
  simulate(call: FeeSplitCall): Promise<unknown>;
  prepare(simulationRequest: unknown): Promise<{ serializedTransaction: Hex; plan: FeeSplitTransactionPlan }>;
  broadcast(serializedTransaction: Hex): Promise<Hex>;
  waitForReceipt(hash: Hex, timeoutMs: number): Promise<SplitterReceipt | null>;
  lookupBySenderAndNonce(relayerAddress: Address, nonce: number): Promise<FeeSplitSenderNonceLookupOutcome>;
  getActualBaseFeeBreakdown?(receipt: SplitterReceipt): Promise<FeeSplitActualFeeBreakdown>;
  getCurrentBlockNumber(): Promise<bigint>;
  getBlockHash(blockNumber: bigint): Promise<Hex | null>;
  getFinalizedBlockNumber?(): Promise<bigint>;
}

export interface ViemFeeSplitClients {
  publicClient: unknown;
  walletClient: unknown;
  relayerAddress: Address;
  splitterAddress: Address;
}

interface ViemPublicPort {
  simulateContract(args: unknown): Promise<{ request: unknown }>;
  waitForTransactionReceipt(args: unknown): Promise<SplitterReceipt>;
  request(args: { method: string; params: unknown[] }): Promise<unknown>;
  readContract(args: unknown): Promise<unknown>;
  getTransaction(args: { hash: Hex }): Promise<unknown>;
  getChainId(): Promise<number>;
  getBlockNumber(args?: { cacheTime?: number }): Promise<bigint>;
  getBlock(args: { blockNumber: bigint }): Promise<{ hash: Hex } | null>;
  getBlock(args: { blockTag: "finalized" }): Promise<{ number: bigint | null; hash?: Hex } | null>;
}

interface ViemWalletPort {
  account?: { address: Address; type: "local" | "json-rpc" };
  prepareTransactionRequest(request: unknown): Promise<unknown>;
  signTransaction(request: unknown): Promise<Hex>;
  sendRawTransaction(args: { serializedTransaction: Hex }): Promise<Hex>;
}

function toContractQuote(quote: FeeQuote) {
  return {
    seller: quote.seller as Address,
    feeRecipient: quote.feeRecipient as Address,
    feeBps: quote.feeBps,
    gross: BigInt(quote.gross),
    token: quote.token as Address,
    chainId: BigInt(quote.chainId),
    splitter: quote.splitter as Address,
    resourceHash: quote.resourceHash as Hex,
    policyHash: quote.policyHash as Hex,
    expiry: BigInt(quote.expiry),
    salt: quote.salt as Hex,
  };
}

function toContractAuthorization(authorization: ReceiveAuthorization) {
  return {
    from: authorization.from as Address,
    to: authorization.to as Address,
    value: BigInt(authorization.value),
    validAfter: BigInt(authorization.validAfter),
    validBefore: BigInt(authorization.validBefore),
    nonce: authorization.nonce as Hex,
  };
}

export function createViemFeeSplitChainClient(
  clients: ViemFeeSplitClients,
): FeeSplitChainClient {
  const publicClient = clients.publicClient as ViemPublicPort;
  const walletClient = clients.walletClient as ViemWalletPort;
  const makeArguments = (call: FeeSplitCall) => ({
    address: clients.splitterAddress,
    abi: NETTHOUSE_FEE_SPLITTER_ABI,
    functionName: "splitAndSettle",
    args: [
      toContractQuote(call.quote),
      toContractAuthorization(call.authorization),
      call.quoteSignature,
      call.buyerSignature,
    ],
    account: clients.relayerAddress,
  });

  return {
    lookupBySenderAndNonce: createFeeSplitSenderNonceLookup(publicClient),
    getCurrentBlockNumber: () => publicClient.getBlockNumber({ cacheTime: 0 }),
    async getBlockHash(blockNumber) {
      const block = await publicClient.getBlock({ blockNumber });
      return block?.hash ?? null;
    },
    async getFinalizedBlockNumber() {
      const block = await publicClient.getBlock({ blockTag: "finalized" });
      if (!block || typeof block.number !== "bigint" || block.number < 0n ||
        typeof block.hash !== "string" || !/^0x[a-f0-9]{64}$/i.test(block.hash)) {
        throw new Error("Base finalized block number is unavailable");
      }
      return block.number;
    },
    async getActualBaseFeeBreakdown(receipt) {
      if (receipt.blockNumber === undefined || receipt.gasUsed === undefined ||
        receipt.effectiveGasPrice === undefined || receipt.l1Fee === undefined) {
        throw new Error("Base transaction receipt is missing an actual fee component");
      }
      return readBaseActualFeeBreakdown({
        reader: publicClient,
        blockNumber: receipt.blockNumber,
        gasUsed: receipt.gasUsed,
        effectiveGasPrice: receipt.effectiveGasPrice,
        l1Fee: receipt.l1Fee,
      });
    },
    async simulate(call) {
      const contractArguments = makeArguments(call);
      await publicClient.simulateContract(contractArguments);
      return {
        account: clients.relayerAddress,
        to: clients.splitterAddress,
        data: encodeFunctionData({
          abi: NETTHOUSE_FEE_SPLITTER_ABI,
          functionName: "splitAndSettle",
          args: contractArguments.args as never,
        }),
        value: 0n,
      };
    },
    async prepare(simulationRequest) {
      const preparedRequest = await walletClient.prepareTransactionRequest(simulationRequest) as Record<string, unknown>;
      const transactionType = preparedRequest.type;
      if (transactionType !== "legacy" && transactionType !== "eip2930" && transactionType !== "eip1559") {
        throw new Error("Viem did not determine a supported transaction type");
      }
      const request = { ...preparedRequest };
      if (transactionType === "eip1559") {
        delete request.gasPrice;
      } else {
        delete request.maxFeePerGas;
        delete request.maxPriorityFeePerGas;
      }
      const chainId = Number(request.chainId);
      const nonce = Number(request.nonce);
      const to = typeof request.to === "string" ? request.to as Address : undefined;
      const data = typeof request.data === "string" ? request.data as Hex : undefined;
      const type = transactionType;
      const value = typeof request.value === "bigint" ? request.value : 0n;
      const gas = typeof request.gas === "bigint" ? request.gas : undefined;
      if (!Number.isSafeInteger(chainId) || chainId < 1 || !Number.isSafeInteger(nonce) || nonce < 0 ||
        !to || !sameAddress(to, clients.splitterAddress) || !data || !gas || !type || value !== 0n) {
        throw new Error("Viem did not prepare a complete fee-split transaction");
      }
      const relayerAccount = walletClient.account;
      if (!relayerAccount || relayerAccount.type !== "local" ||
        !sameAddress(relayerAccount.address, clients.relayerAddress)) {
        throw new Error("Viem wallet client is not configured with the local relayer account");
      }
      const serializedTransaction = await walletClient.signTransaction({
        ...request,
        account: relayerAccount,
      });
      const feePerGas = type === "eip1559" ? request.maxFeePerGas : request.gasPrice;
      const baseFeeReserve = chainId === 8453
        ? await estimateBaseFeeReserve({
          reader: publicClient,
          serializedTransaction,
          gasLimit: gas,
          l2FeeReserveWei: gas * (typeof feePerGas === "bigint" ? feePerGas : 0n),
        })
        : undefined;
      const plan: FeeSplitTransactionPlan = {
        chainId,
        relayerAddress: clients.relayerAddress.toLowerCase(),
        nonce,
        to: to.toLowerCase(),
        value: value.toString(),
        dataHash: keccak256(data),
        gas: gas.toString(),
        type,
        ...(type !== "eip1559" && typeof request.gasPrice === "bigint" ? { gasPrice: request.gasPrice.toString() } : {}),
        ...(type === "eip1559" && typeof request.maxFeePerGas === "bigint" ? { maxFeePerGas: request.maxFeePerGas.toString() } : {}),
        ...(type === "eip1559" && typeof request.maxPriorityFeePerGas === "bigint"
          ? { maxPriorityFeePerGas: request.maxPriorityFeePerGas.toString() }
          : {}),
        ...(baseFeeReserve ?? {}),
      };
      return { serializedTransaction, plan };
    },
    async broadcast(serializedTransaction) {
      return walletClient.sendRawTransaction({ serializedTransaction });
    },
    async waitForReceipt(hash, timeoutMs) {
      try {
        return await publicClient.waitForTransactionReceipt({
          hash,
          timeout: timeoutMs,
          confirmations: 1,
        });
      } catch {
        // A timeout/RPC error after broadcast is indeterminate; never treat it as permission to rebroadcast.
        return null;
      }
    },
  };
}

function pendingResponse(call: FeeSplitCall, transaction: Hex | ""): SettleResponse {
  return {
    success: false,
    errorReason: "settlement_pending",
    errorMessage: "Settlement is still being confirmed; do not sign a new payment",
    transaction,
    network: call.network,
    payer: call.authorization.from,
    amount: call.quote.gross,
  };
}

function terminalFailure(call: FeeSplitCall, transaction: string, errorReason: string): SettleResponse {
  return {
    success: false,
    errorReason,
    errorMessage: "Settlement could not be verified",
    transaction,
    network: call.network,
    payer: call.authorization.from,
    amount: call.quote.gross,
  };
}

function unknownSubmissionResponse(call: FeeSplitCall): SettleResponse {
  return {
    success: false,
    errorReason: "settlement_status_unknown",
    errorMessage: "Submission outcome is unknown; do not sign or submit another payment",
    transaction: "",
    network: call.network,
    payer: call.authorization.from,
    amount: call.quote.gross,
  };
}

function calculateFee(quote: FeeQuote): bigint {
  return (BigInt(quote.gross) * BigInt(quote.feeBps)) / 10_000n;
}

function hasExpectedPaymentSplit(logs: readonly Log[], call: FeeSplitCall, splitter: Address): boolean {
  for (const log of logs) {
    if (!sameAddress(log.address, splitter)) continue;
    try {
      const decoded = decodeEventLog({
        abi: NETTHOUSE_FEE_SPLITTER_ABI,
        data: log.data,
        topics: log.topics,
        strict: true,
      });
      if (decoded.eventName !== "PaymentSplit") continue;
      const args = decoded.args;
      const fee = calculateFee(call.quote);
      if (
        sameAddress(args.payer, call.authorization.from) &&
        sameAddress(args.seller, call.quote.seller) &&
        sameAddress(args.feeRecipient, call.quote.feeRecipient) &&
        sameAddress(args.token, call.quote.token) &&
        args.gross === BigInt(call.quote.gross) &&
        args.fee === fee &&
        args.sellerNet === BigInt(call.quote.gross) - fee &&
        args.quoteId.toLowerCase() === call.quoteId.toLowerCase() &&
        args.resourceHash.toLowerCase() === call.quote.resourceHash.toLowerCase() &&
        args.policyHash.toLowerCase() === call.quote.policyHash.toLowerCase()
      ) {
        return true;
      }
    } catch {
      // Ignore unrelated or malformed logs and keep looking for the expected split event.
    }
  }
  return false;
}

export class ViemFeeSplitSettlementAdapter implements FeeSplitSettlementAdapter {
  private readonly inFlight = new Map<string, Promise<SettleResponse>>();
  private readonly recoveryInFlight = new Map<string, Promise<SettleResponse | undefined>>();

  constructor(
    private readonly chain: FeeSplitChainClient,
    private readonly splitterAddress: Address,
    private readonly transactionCipher: SignedTransactionCipher,
    private readonly settlementStore: FeeSplitSettlementStore = new InMemoryFeeSplitSettlementStore(),
    private readonly receiptTimeoutMs = 15_000,
    private readonly confirmationsRequired = 1,
    private readonly finalityTimeoutMs = receiptTimeoutMs,
    private readonly requireBaseFinalizedBlock = false,
    private readonly inlineFinalityWaitMs = 0,
  ) {
    if (!Number.isSafeInteger(receiptTimeoutMs) || receiptTimeoutMs < 1) {
      throw new TypeError("Invalid splitter receipt timeout");
    }
    if (!Number.isSafeInteger(confirmationsRequired) || confirmationsRequired < 1 || confirmationsRequired > 100_000) {
      throw new TypeError("Invalid splitter confirmation depth");
    }
    if (!Number.isSafeInteger(finalityTimeoutMs) || finalityTimeoutMs < 1 || finalityTimeoutMs > 120_000) {
      throw new TypeError("Invalid splitter finality RPC timeout");
    }
    if (!Number.isSafeInteger(inlineFinalityWaitMs) || inlineFinalityWaitMs < 0 || inlineFinalityWaitMs > 10_000) {
      throw new TypeError("Invalid inline finality polling timeout");
    }
  }

  async simulate(call: FeeSplitCall): Promise<void> {
    const fingerprint = feeSplitFingerprint(call);
    const requestHash = feeSplitRequestHash(call);
    const existing = await this.settlementStore.get(fingerprint);
    if (existing?.requestHash === requestHash && existing.status === "reserved" && existing.transaction) {
      throw new FeeSplitSettlementStateInconsistentError();
    }
    if (existing?.requestHash === requestHash && existing.transaction &&
      ["prepared", "submitted", "confirmed", "failed", "unknown"].includes(existing.status)) {
      // An exact persisted transaction is reconciled by settle(); re-simulating its consumed
      // authorization would reject a safe idempotent retry after the original broadcast.
      return;
    }
    await this.chain.simulate(call);
  }

  async recover(call: FeeSplitCall): Promise<SettleResponse | undefined> {
    const fingerprint = feeSplitFingerprint(call);
    const current = this.inFlight.get(fingerprint);
    if (current) return current;
    const recovery = this.recoveryInFlight.get(fingerprint);
    if (recovery) return recovery;
    const requestHash = feeSplitRequestHash(call);
    const operation = this.recoverOnce(call, fingerprint, requestHash).finally(() => {
      if (this.recoveryInFlight.get(fingerprint) === operation) this.recoveryInFlight.delete(fingerprint);
    });
    this.recoveryInFlight.set(fingerprint, operation);
    return operation;
  }

  private async recoverOnce(
    call: FeeSplitCall,
    fingerprint: string,
    requestHash: string,
  ): Promise<SettleResponse | undefined> {
    const existing = await this.settlementStore.get(fingerprint);
    if (existing?.requestHash !== requestHash || !existing.transaction) return undefined;

    if (existing.status === "confirmed") {
      return this.revalidateCachedTerminal(call, existing, "confirmed");
    }
    if (existing.status === "failed") {
      return this.revalidateCachedTerminal(call, existing, "failed");
    }
    if (existing.status === "reserved") {
      return terminalFailure(call, existing.transaction, "settlement_state_inconsistent");
    }
    if (existing.status === "prepared" || existing.status === "submitted" || existing.status === "unknown") {
      return this.reconcile(
        call,
        fingerprint,
        requestHash,
        existing.transaction,
        existing,
        existing.status === "prepared",
      );
    }
    return pendingResponse(call, existing.transaction);
  }

  async settle(call: FeeSplitCall): Promise<SettleResponse> {
    const key = feeSplitFingerprint(call);
    const recovery = this.recoveryInFlight.get(key);
    if (recovery) {
      const recovered = await recovery;
      if (recovered) return recovered;
    }
    const current = this.inFlight.get(key);
    if (current) return current;

    const operation = this.settleOnce(call, key, feeSplitRequestHash(call)).finally(() => {
      this.inFlight.delete(key);
    });
    this.inFlight.set(key, operation);
    return operation;
  }

  private async settleOnce(call: FeeSplitCall, fingerprint: string, requestHash: string): Promise<SettleResponse> {
    let reservation;
    try {
      reservation = await this.settlementStore.reserve(call);
    } catch {
      return unknownSubmissionResponse(call);
    }
    if (reservation.kind === "unavailable") return unknownSubmissionResponse(call);
    if (reservation.kind === "conflict") return terminalFailure(call, "", "settlement_request_conflict");
    if (reservation.kind === "budget_exceeded") return terminalFailure(call, "", "settlement_daily_limit_exceeded");
    if (reservation.kind === "existing") {
      return this.reconcileExisting(call, fingerprint, requestHash, reservation.record);
    }

    return this.prepareAndBroadcast(call, fingerprint, requestHash);
  }

  private async prepareAndBroadcast(
    call: FeeSplitCall,
    fingerprint: string,
    requestHash: string,
  ): Promise<SettleResponse> {
    let simulationRequest: unknown;
    try {
      simulationRequest = await this.chain.simulate(call);
    } catch {
      const result = terminalFailure(call, "", "splitter_simulation_failed");
      try {
        await this.settlementStore.markPreparationFailed({ fingerprint, requestHash, result });
      } catch {
        // The reservation remains a fail-closed replay barrier if persistence is unavailable.
      }
      return result;
    }

    let signed: { serializedTransaction: Hex; plan: FeeSplitTransactionPlan };
    try {
      signed = await this.chain.prepare(simulationRequest);
    } catch {
      const result = terminalFailure(call, "", "splitter_transaction_preparation_failed");
      try {
        await this.settlementStore.markPreparationFailed({ fingerprint, requestHash, result });
      } catch {
        // No raw transaction has been broadcast; preserve the reservation if persistence is unavailable.
      }
      return result;
    }

    const transaction = keccak256(signed.serializedTransaction);
    if (!Number.isSafeInteger(signed.plan.chainId) || signed.plan.chainId !== Number(call.quote.chainId) ||
      !Number.isSafeInteger(signed.plan.nonce) || signed.plan.nonce < 0 ||
      !/^0x[a-f0-9]{40}$/i.test(signed.plan.relayerAddress) ||
      !/^0x[a-f0-9]{64}$/i.test(signed.plan.dataHash) ||
      !/^0x[a-f0-9]{40}$/i.test(signed.plan.to) || !sameAddress(signed.plan.to, this.splitterAddress) ||
      signed.plan.value !== "0" || !/^[1-9][0-9]{0,77}$/.test(signed.plan.gas)) {
      const result = terminalFailure(call, "", "splitter_transaction_plan_invalid");
      try { await this.settlementStore.markPreparationFailed({ fingerprint, requestHash, result }); } catch { /* fail closed */ }
      return result;
    }

    let encryptedSignedTransaction: string;
    try {
      encryptedSignedTransaction = this.transactionCipher.encrypt(signed.serializedTransaction);
    } catch {
      const result = terminalFailure(call, "", "splitter_transaction_encryption_failed");
      try { await this.settlementStore.markPreparationFailed({ fingerprint, requestHash, result }); } catch { /* fail closed */ }
      return result;
    }

    let prepared;
    try {
      prepared = await this.settlementStore.markPrepared({
        fingerprint,
        requestHash,
        transaction,
        transactionPlan: signed.plan,
        encryptedSignedTransaction,
      });
    } catch {
      return unknownSubmissionResponse(call);
    }
    if (prepared.kind === "budget_exceeded") {
      const result = terminalFailure(call, "", "settlement_fee_budget_exceeded");
      try {
        await this.settlementStore.markPreparationFailed({ fingerprint, requestHash, result });
      } catch {
        // The reservation remains a fail-closed replay barrier; no RPC broadcast was attempted.
      }
      return result;
    }
    if (!("record" in prepared)) {
      return unknownSubmissionResponse(call);
    }
    return this.broadcastPrepared(call, fingerprint, requestHash, prepared.record);
  }

  private async broadcastPrepared(
    call: FeeSplitCall,
    fingerprint: string,
    requestHash: string,
    record: FeeSplitSettlementRecord,
  ): Promise<SettleResponse> {
    const transaction = record.transaction;
    if (!transaction || !record.encryptedSignedTransaction) return unknownSubmissionResponse(call);
    let serializedTransaction: Hex;
    try {
      serializedTransaction = this.transactionCipher.decrypt(record.encryptedSignedTransaction);
      if (keccak256(serializedTransaction).toLowerCase() !== transaction.toLowerCase()) {
        return pendingResponse(call, transaction);
      }
    } catch {
      return pendingResponse(call, transaction);
    }
    try {
      const broadcastHash = await this.chain.broadcast(serializedTransaction);
      if (broadcastHash.toLowerCase() !== transaction.toLowerCase()) return pendingResponse(call, transaction);
      await this.settlementStore.markSubmitted({ fingerprint, requestHash, transaction });
    } catch {
      // A failed/ambiguous RPC response leaves a durable prepared row; recovery can only resend these exact bytes.
      return pendingResponse(call, transaction);
    }
    return this.reconcile(call, fingerprint, requestHash, transaction, record, false);
  }

  private async reconcileExisting(
    call: FeeSplitCall,
    fingerprint: string,
    requestHash: string,
    record: FeeSplitSettlementRecord,
  ): Promise<SettleResponse> {
    if (record.requestHash !== requestHash) return terminalFailure(call, "", "settlement_request_conflict");
    if (record.status === "reserved" && record.transaction) {
      return terminalFailure(call, record.transaction, "settlement_state_inconsistent");
    }
    if (record.status === "confirmed") {
      return this.revalidateCachedTerminal(call, record, "confirmed");
    }
    if (record.status === "failed") {
      return this.revalidateCachedTerminal(call, record, "failed");
    }
    if (!record.transaction && record.outboxVersion === 1 && record.status === "reserved") {
      return this.prepareAndBroadcast(call, fingerprint, requestHash);
    }
    if (!record.transaction) return record.result ?? unknownSubmissionResponse(call);
    return this.reconcile(call, fingerprint, requestHash, record.transaction, record, record.status === "prepared");
  }

  private async revalidateCachedTerminal(
    call: FeeSplitCall,
    record: FeeSplitSettlementRecord,
    terminalStatus: "confirmed" | "failed",
  ): Promise<SettleResponse> {
    const transaction = record.transaction;
    if (!transaction) return pendingResponse(call, "");
    const receiptBlockNumber = record.receiptBlockNumber;
    const receiptBlockHash = record.receiptBlockHash;
    if (!receiptBlockNumber || !/^(0|[1-9][0-9]*)$/.test(receiptBlockNumber) ||
      typeof receiptBlockHash !== "string" || !/^0x[a-f0-9]{64}$/i.test(receiptBlockHash)) {
      return pendingResponse(call, transaction);
    }

    let receipt: SplitterReceipt | null;
    try {
      receipt = await this.chain.waitForReceipt(transaction, this.receiptTimeoutMs);
    } catch {
      return pendingResponse(call, transaction);
    }
    if (!receipt || receipt.blockNumber === undefined || receipt.blockHash === undefined ||
      receipt.blockNumber.toString() !== receiptBlockNumber ||
      receipt.blockHash.toLowerCase() !== receiptBlockHash.toLowerCase()) {
      return pendingResponse(call, transaction);
    }

    const finality = await waitForFeeSplitReceiptFinality({
      reader: this.chain,
      receipt,
      confirmationsRequired: this.confirmationsRequired,
      requestTimeoutMs: Math.min(this.finalityTimeoutMs, this.inlineFinalityWaitMs || this.finalityTimeoutMs),
      waitTimeoutMs: this.inlineFinalityWaitMs,
      requireFinalizedBlock: this.requireBaseFinalizedBlock && call.network === "eip155:8453",
    });
    if (finality.status !== "finalized") return pendingResponse(call, transaction);

    const observedSuccess = receipt.status === "success" &&
      hasExpectedPaymentSplit(receipt.logs, call, this.splitterAddress);
    if (terminalStatus === "confirmed") {
      return observedSuccess ? this.successResponse(call, transaction) : pendingResponse(call, transaction);
    }
    if (observedSuccess) return pendingResponse(call, transaction);
    return record.result ?? terminalFailure(call, transaction, "settlement_failed");
  }

  private async reconcile(
    call: FeeSplitCall,
    fingerprint: string,
    requestHash: string,
    transaction: Hex,
    recoveryRecord?: FeeSplitSettlementRecord,
    allowPreparedReplay = false,
  ): Promise<SettleResponse> {
    let receipt: SplitterReceipt | null;
    try {
      receipt = await this.chain.waitForReceipt(transaction, this.receiptTimeoutMs);
    } catch {
      return pendingResponse(call, transaction);
    }
    if (!receipt && recoveryRecord?.transactionPlan) {
      let lookup: FeeSplitSenderNonceLookupOutcome;
      try {
        lookup = await this.chain.lookupBySenderAndNonce(
          recoveryRecord.transactionPlan.relayerAddress as Address,
          recoveryRecord.transactionPlan.nonce,
        );
      } catch {
        lookup = { status: "provider_error" };
      }
      if (lookup.status === "found") {
        if (!matchesFeeSplitTransactionPlan(lookup.transaction, transaction, recoveryRecord.transactionPlan)) {
          try {
            await this.settlementStore.markNonceConflict({
              fingerprint,
              requestHash,
              transaction,
              result: {
                ...terminalFailure(call, transaction, "settlement_nonce_conflict"),
                extra: {
                  conflictingTransactionHash: lookup.transaction.hash,
                  relayerAddress: recoveryRecord.transactionPlan.relayerAddress,
                  nonce: String(recoveryRecord.transactionPlan.nonce),
                },
              },
            });
          } catch {
            // Keep the durable transaction hash/raw bytes and fail closed even if conflict persistence fails.
          }
        } else {
          try { await this.settlementStore.markSubmitted({ fingerprint, requestHash, transaction }); } catch { /* remain pending */ }
        }
      } else if (lookup.status === "not_found" && allowPreparedReplay &&
        recoveryRecord.status === "prepared" && recoveryRecord.encryptedSignedTransaction) {
        try {
          const serializedTransaction = this.transactionCipher.decrypt(recoveryRecord.encryptedSignedTransaction);
          if (keccak256(serializedTransaction).toLowerCase() === transaction.toLowerCase()) {
            const broadcastHash = await this.chain.broadcast(serializedTransaction);
            if (broadcastHash.toLowerCase() === transaction.toLowerCase()) {
              await this.settlementStore.markSubmitted({ fingerprint, requestHash, transaction });
            }
          }
        } catch {
          // Keep the prepared outbox row intact; only these exact bytes may be retried.
        }
      }
      return pendingResponse(call, transaction);
    }
    if (!receipt) return pendingResponse(call, transaction);
    const finality = await waitForFeeSplitReceiptFinality({
      reader: this.chain,
      receipt,
      confirmationsRequired: this.confirmationsRequired,
      requestTimeoutMs: Math.min(this.finalityTimeoutMs, this.inlineFinalityWaitMs || this.finalityTimeoutMs),
      waitTimeoutMs: this.inlineFinalityWaitMs,
      requireFinalizedBlock: this.requireBaseFinalizedBlock,
    });
    if (finality.status !== "finalized") return pendingResponse(call, transaction);
    let actualFeeBreakdown: FeeSplitActualFeeBreakdown | undefined;
    if (call.network === "eip155:8453") {
      try {
        if (!this.chain.getActualBaseFeeBreakdown) return pendingResponse(call, transaction);
        actualFeeBreakdown = await this.chain.getActualBaseFeeBreakdown(receipt);
      } catch {
        return pendingResponse(call, transaction);
      }
    }
    if (receipt.status === "reverted") {
      return this.persistTerminalFailure(call, fingerprint, requestHash, transaction, "splitter_transaction_reverted", receipt, actualFeeBreakdown);
    }
    if (!hasExpectedPaymentSplit(receipt.logs, call, this.splitterAddress)) {
      return this.persistTerminalFailure(call, fingerprint, requestHash, transaction, "splitter_event_mismatch", receipt, actualFeeBreakdown);
    }
    const result = this.successResponse(call, transaction);
    try {
      const finalized = await this.settlementStore.finalize({
        fingerprint,
        requestHash,
        transaction,
        ...(receipt.blockNumber !== undefined ? { receiptBlockNumber: receipt.blockNumber.toString() } : {}),
        ...(receipt.blockHash !== undefined ? { receiptBlockHash: receipt.blockHash } : {}),
        ...(actualFeeBreakdown ? { actualFeeBreakdown } : {}),
        status: "confirmed",
        result,
      });
      if (!finalized) return pendingResponse(call, transaction);
    } catch {
      return pendingResponse(call, transaction);
    }
    return result;
  }

  private async persistTerminalFailure(
    call: FeeSplitCall,
    fingerprint: string,
    requestHash: string,
    transaction: Hex,
    reason: string,
    receipt: SplitterReceipt,
    actualFeeBreakdown?: FeeSplitActualFeeBreakdown,
  ): Promise<SettleResponse> {
    const result = terminalFailure(call, transaction, reason);
    try {
      await this.settlementStore.finalize({
        fingerprint,
        requestHash,
        transaction,
        ...(receipt.blockNumber !== undefined ? { receiptBlockNumber: receipt.blockNumber.toString() } : {}),
        ...(receipt.blockHash !== undefined ? { receiptBlockHash: receipt.blockHash } : {}),
        ...(actualFeeBreakdown ? { actualFeeBreakdown } : {}),
        status: "failed",
        result,
      });
    } catch {
      // The submitted hash remains persisted and will be checked again on the next retry.
    }
    return result;
  }

  private successResponse(call: FeeSplitCall, transaction: Hex): SettleResponse {
    const fee = calculateFee(call.quote);
    return {
      success: true,
      transaction,
      network: call.network,
      payer: call.authorization.from,
      amount: call.quote.gross,
      extra: {
        assetTransferMethod: "netthouse-fee-split",
        quoteId: call.quoteId,
        token: call.quote.token,
        seller: call.quote.seller,
        feeRecipient: call.quote.feeRecipient,
        gross: call.quote.gross,
        fee: fee.toString(),
        sellerNet: (BigInt(call.quote.gross) - fee).toString(),
        feeBps: call.quote.feeBps,
        resourceHash: call.quote.resourceHash,
        policyHash: call.quote.policyHash,
      },
    };
  }
}
