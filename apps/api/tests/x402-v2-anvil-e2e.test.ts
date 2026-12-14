import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import Fastify, { type FastifyInstance } from "fastify";
import cors from "@fastify/cors";
import {
  decodePaymentRequiredHeader,
  decodePaymentResponseHeader,
} from "@x402/core/http";
import { keccak256, type Abi, type Hex } from "viem";
import {
  createPublicClient,
  createWalletClient,
  decodeEventLog,
  defineChain,
  http,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import { createNetthouseX402V2Client } from "@netthouse/sdk/x402-v2";
import {
  createFeeSplitFacilitatorHandler,
  type FeeSplitSettlementAdapter,
} from "../src/x402/v2/fee-split-facilitator.js";
import {
  createViemFeeSplitChainClient,
  InMemoryFeeSplitSettlementStore,
  NETTHOUSE_FEE_SPLITTER_ABI,
  ViemFeeSplitSettlementAdapter,
} from "../src/x402/v2/contract-adapter.js";
import {
  LOCAL_FEE_SPLIT_RESOURCE_PATH,
  LOCAL_X402_V2_NETWORK,
  registerLocalFeeSplitV2Routes,
} from "../src/x402/v2/fastify.js";
import { createFeeSplitServerHandler } from "../src/x402/v2/fee-split-server.js";
import { createKeyringSignedTransactionCipher } from "../src/x402/v2/signed-transaction-keyring.js";
import {
  BUYER_ACCOUNT,
  FEE_RECIPIENT_ACCOUNT,
  NOW,
  QUOTE_ACCOUNT,
  SELLER_ACCOUNT,
} from "./fixtures/x402-v2.js";

const RUN_ANVIL_E2E = process.env.X402_ANVIL_E2E === "1";
const runDescribe = RUN_ANVIL_E2E ? describe : describe.skip;
const REPO_ROOT = resolve(fileURLToPath(new URL("../../../", import.meta.url)));
const ANVIL_DEVELOPMENT_KEY =
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80" as const;
const RELAYER_ACCOUNT = privateKeyToAccount(ANVIL_DEVELOPMENT_KEY);
const TEST_GROSS = 50_000n;
const BUYER_MINT = 1_000_000n;
const TEST_CIPHER = createKeyringSignedTransactionCipher({
  activeKeyId: "anvil-test",
  keys: { "anvil-test": `0x${"3".repeat(64)}` as Hex },
});

type FoundryArtifact = {
  abi: Abi;
  bytecode: { object: string };
};

interface StartedAnvil {
  child: ChildProcess;
  rpcUrl: string;
  chain: ReturnType<typeof defineChain>;
  publicClient: ReturnType<typeof createPublicClient>;
  stderr: () => string;
}

function readArtifact(path: string): { abi: Abi; bytecode: Hex } {
  const artifactPath = resolve(REPO_ROOT, path);
  if (!existsSync(artifactPath)) {
    throw new Error(`Missing Foundry artifact ${artifactPath}; run forge build in contracts/ first`);
  }
  const artifact = JSON.parse(readFileSync(artifactPath, "utf8")) as FoundryArtifact;
  const object = artifact.bytecode.object;
  if (!object || object === "0x") throw new Error(`Artifact has no deployable bytecode: ${artifactPath}`);
  return {
    abi: artifact.abi,
    bytecode: (object.startsWith("0x") ? object : `0x${object}`) as Hex,
  };
}

async function pickLoopbackPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolveListen);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Could not allocate a loopback port");
  const port = address.port;
  await new Promise<void>((resolveClose, reject) => {
    server.close((error) => error ? reject(error) : resolveClose());
  });
  return port;
}

function resolveAnvilBinary(): string {
  if (process.env.ANVIL_BIN) return process.env.ANVIL_BIN;
  const foundryBin = process.env.FOUNDRY_BIN ?? join(homedir(), ".foundry", "bin");
  const binary = join(foundryBin, process.platform === "win32" ? "anvil.exe" : "anvil");
  return existsSync(binary) ? binary : "anvil";
}

async function stopAnvil(child: ChildProcess): Promise<void> {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise<void>((resolveExit) => child.once("exit", () => resolveExit()));
  child.kill("SIGTERM");
  const stopped = await Promise.race([
    exited.then(() => true),
    new Promise<boolean>((resolveTimeout) => setTimeout(() => resolveTimeout(false), 2_000)),
  ]);
  if (!stopped && child.exitCode === null && child.signalCode === null) {
    child.kill("SIGKILL");
    await Promise.race([
      exited,
      new Promise<void>((resolveTimeout) => setTimeout(resolveTimeout, 1_000)),
    ]);
  }
}

async function startLocalAnvil(): Promise<StartedAnvil> {
  const port = await pickLoopbackPort();
  const rpcUrl = `http://127.0.0.1:${port}`;
  const args = [
    "--host", "127.0.0.1",
    "--port", String(port),
    "--chain-id", "31337",
    "--timestamp", String(NOW),
    "--silent",
  ];
  const child = spawn(resolveAnvilBinary(), args, {
    stdio: ["ignore", "ignore", "pipe"],
    windowsHide: true,
  });
  let stderrText = "";
  let startupError: Error | undefined;
  child.stderr?.on("data", (chunk: Buffer) => {
    stderrText = `${stderrText}${chunk.toString("utf8")}`.slice(-4_000);
  });
  child.once("error", (error) => { startupError = error; });

  const chain = defineChain({
    id: 31337,
    name: "Netthouse Local Anvil",
    nativeCurrency: { name: "Anvil ETH", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [rpcUrl] } },
    testnet: true,
  });
  const publicClient = createPublicClient({ chain, transport: http(rpcUrl, { timeout: 1_500 }) });

  try {
    for (let attempt = 0; attempt < 60; attempt += 1) {
      if (startupError) throw startupError;
      if (child.exitCode !== null) throw new Error(`Anvil exited with code ${child.exitCode}`);
      try {
        const chainId = await publicClient.getChainId();
        if (chainId !== 31337) throw new Error(`Unexpected local chain ID ${chainId}`);
        return { child, rpcUrl, chain, publicClient, stderr: () => stderrText };
      } catch (error) {
        if (error instanceof Error && error.message.startsWith("Unexpected local chain ID")) throw error;
        await new Promise((resolveDelay) => setTimeout(resolveDelay, 100));
      }
    }
    throw new Error(`Anvil did not become ready at ${rpcUrl}`);
  } catch (error) {
    await stopAnvil(child);
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`${message}${stderrText ? `\n${stderrText}` : ""}`);
  }
}

runDescribe("x402 v2 Fastify → viem → local Anvil end-to-end", () => {
  it("delivers the first SDK payment after durable recovery with one on-chain split", async () => {
    let anvil: StartedAnvil | undefined;
    let app: FastifyInstance | undefined;
    try {
      anvil = await startLocalAnvil();
      const { publicClient, chain, rpcUrl } = anvil;
      if (new URL(rpcUrl).hostname !== "127.0.0.1") throw new Error("Anvil RPC must remain loopback-only");
      expect(await publicClient.getChainId()).toBe(31337);

      const walletClient = createWalletClient({
        account: RELAYER_ACCOUNT,
        chain,
        transport: http(rpcUrl),
      });
      const tokenArtifact = readArtifact("contracts/out/MockEip3009USDC.sol/MockEip3009USDC.json");
      const splitterArtifact = readArtifact("contracts/out/NetthouseFeeSplitter.sol/NetthouseFeeSplitter.json");

      const tokenDeployment = await walletClient.deployContract({
        account: RELAYER_ACCOUNT,
        chain,
        abi: tokenArtifact.abi,
        bytecode: tokenArtifact.bytecode,
        args: ["USD Coin"],
      } as never) as Hex;
      const tokenReceipt = await publicClient.waitForTransactionReceipt({ hash: tokenDeployment });
      if (!tokenReceipt.contractAddress) throw new Error("Local mock USDC deployment returned no contract address");
      const token = tokenReceipt.contractAddress;

      const splitterDeployment = await walletClient.deployContract({
        account: RELAYER_ACCOUNT,
        chain,
        abi: splitterArtifact.abi,
        bytecode: splitterArtifact.bytecode,
        args: [token, QUOTE_ACCOUNT.address, FEE_RECIPIENT_ACCOUNT.address, RELAYER_ACCOUNT.address],
      } as never) as Hex;
      const splitterReceipt = await publicClient.waitForTransactionReceipt({ hash: splitterDeployment });
      if (!splitterReceipt.contractAddress) throw new Error("Local splitter deployment returned no address");
      const splitter = splitterReceipt.contractAddress;

      const mintHash = await walletClient.writeContract({
        account: RELAYER_ACCOUNT,
        chain,
        address: token,
        abi: tokenArtifact.abi,
        functionName: "mint",
        args: [BUYER_ACCOUNT.address, BUYER_MINT],
      } as never) as Hex;
      await publicClient.waitForTransactionReceipt({ hash: mintHash });

      let splitterBroadcasts = 0;
      const broadcastedRawTransactions: Hex[] = [];
      let faultMode: "fail_before_rpc" | "accept_then_lose_response" | "none" = "fail_before_rpc";
      let hideReceiptOnce = false;
      const baseViemChain = createViemFeeSplitChainClient({
        publicClient,
        walletClient: {
          account: { address: RELAYER_ACCOUNT.address, type: "local" },
          prepareTransactionRequest: (request: unknown) => walletClient.prepareTransactionRequest(request as never),
          signTransaction: (request: unknown) => walletClient.signTransaction(request as never) as Promise<Hex>,
          sendRawTransaction: async ({ serializedTransaction }: { serializedTransaction: Hex }) => {
            splitterBroadcasts += 1;
            broadcastedRawTransactions.push(serializedTransaction);
            if (faultMode === "fail_before_rpc") {
              throw new Error("Injected failure before the raw transaction reaches Anvil");
            }
            const hash = await walletClient.sendRawTransaction({ serializedTransaction });
            if (faultMode === "accept_then_lose_response") {
              faultMode = "none";
              hideReceiptOnce = true;
              throw new Error("Injected lost RPC response after Anvil accepted the transaction");
            }
            return hash;
          },
        },
        relayerAddress: RELAYER_ACCOUNT.address,
        splitterAddress: splitter,
      });
      let receiptRecoveryEnabled = false;
      let receiptObserved = false;
      let finalityPollCount = 0;
      let minedSecondConfirmation = false;
      const chainClient = {
        simulate: (call: Parameters<typeof baseViemChain.simulate>[0]) => baseViemChain.simulate(call),
        prepare: (request: unknown) => baseViemChain.prepare(request),
        broadcast: (serializedTransaction: Hex) => baseViemChain.broadcast(serializedTransaction),
        lookupBySenderAndNonce: (relayerAddress: `0x${string}`, nonce: number) =>
          baseViemChain.lookupBySenderAndNonce(relayerAddress, nonce),
        async getCurrentBlockNumber() {
          const head = await baseViemChain.getCurrentBlockNumber();
          if (!receiptObserved || minedSecondConfirmation) return head;
          finalityPollCount += 1;
          if (finalityPollCount === 1) return head;
          await new Promise((resolveDelay) => setTimeout(resolveDelay, 50));
          await publicClient.request({ method: "anvil_mine", params: ["0x1"] } as never);
          minedSecondConfirmation = true;
          return baseViemChain.getCurrentBlockNumber();
        },
        getBlockHash: (blockNumber: bigint) => baseViemChain.getBlockHash(blockNumber),
        async waitForReceipt(hash: Hex, timeoutMs: number) {
          const receipt = await baseViemChain.waitForReceipt(hash, timeoutMs);
          if (!receiptRecoveryEnabled) return null;
          if (hideReceiptOnce) {
            hideReceiptOnce = false;
            return null;
          }
          if (receipt) receiptObserved = true;
          return receipt;
        },
      };
      const durableStore = new InMemoryFeeSplitSettlementStore();
      const activeAdapter = new ViemFeeSplitSettlementAdapter(
        chainClient,
        splitter,
        TEST_CIPHER,
        durableStore,
        100,
        2,
        1_000,
        false,
        1_000,
      );
      const settlementAdapter: FeeSplitSettlementAdapter = {
        simulate: (call) => activeAdapter.simulate(call),
        settle: (call) => activeAdapter.settle(call),
      };

      const serverHandler = createFeeSplitServerHandler({
        network: LOCAL_X402_V2_NETWORK,
        asset: token,
        splitter,
        assetDomainName: "USD Coin",
        quoteSigner: QUOTE_ACCOUNT,
        nowSeconds: () => NOW,
        resolvePolicy: () => ({
          seller: SELLER_ACCOUNT.address,
          feeRecipient: FEE_RECIPIENT_ACCOUNT.address,
          feeBps: 500,
          policyId: "anvil-e2e",
          policyVersion: 1,
        }),
      });
      const facilitatorHandler = createFeeSplitFacilitatorHandler({
        network: LOCAL_X402_V2_NETWORK,
        asset: token,
        splitter,
        feeRecipient: FEE_RECIPIENT_ACCOUNT.address,
        assetDomainName: "USD Coin",
        quoteSigner: QUOTE_ACCOUNT.address,
        relayerAddress: RELAYER_ACCOUNT.address,
        adapter: settlementAdapter,
        nowSeconds: () => NOW,
      });

      app = Fastify();
      await app.register(cors, {
        origin: ["http://localhost:3000"],
        methods: ["GET", "POST", "OPTIONS"],
        allowedHeaders: ["Content-Type", "PAYMENT-SIGNATURE"],
        exposedHeaders: ["PAYMENT-REQUIRED", "PAYMENT-RESPONSE"],
      });
      await registerLocalFeeSplitV2Routes(app, {
        network: LOCAL_X402_V2_NETWORK,
        asset: token,
        splitter,
        serverHandler,
        facilitatorHandler,
      });
      await app.ready();

      let firstPaidStatus: number | undefined;
      let firstPendingSettlement: { success?: boolean; errorReason?: string; transaction?: string } | undefined;
      let quoteId: Hex | undefined;
      let paidHttpRequests = 0;
      const paymentSignatures: string[] = [];
      const loopbackFetch: typeof fetch = async (input, init) => {
        const request = input instanceof Request ? input : new Request(input, init);
        const signature = request.headers.get("PAYMENT-SIGNATURE");
        if (signature) {
          paymentSignatures.push(signature);
          paidHttpRequests += 1;
        }
        const url = new URL(request.url);
        const injected = await app!.inject({
          method: request.method as "GET",
          url: `${url.pathname}${url.search}`,
          headers: Object.fromEntries(request.headers.entries()),
        });
        if (!signature && injected.statusCode === 402) {
          const requiredHeader = injected.headers["payment-required"];
          if (requiredHeader) {
            const challenge = decodePaymentRequiredHeader(String(requiredHeader));
            const quote = challenge.accepts[0]?.extra?.feeSplitQuote as { quoteId?: Hex } | undefined;
            quoteId = quote?.quoteId;
          }
        }
        if (signature && paidHttpRequests === 1) {
          firstPaidStatus = injected.statusCode;
          const responseHeader = injected.headers["payment-response"];
          if (responseHeader) {
            firstPendingSettlement = decodePaymentResponseHeader(String(responseHeader));
          }
          faultMode = "accept_then_lose_response";
          receiptRecoveryEnabled = true;
        }
        const headers = new Headers();
        for (const [name, value] of Object.entries(injected.headers)) {
          if (typeof value === "string") headers.set(name, value);
          else if (Array.isArray(value)) headers.set(name, value.join(", "));
        }
        return new Response(injected.body, { status: injected.statusCode, headers });
      };
      const client = createNetthouseX402V2Client({
        privateKey: `0x${"0".repeat(63)}2`,
        network: LOCAL_X402_V2_NETWORK,
        asset: token,
        splitter,
        feeRecipient: FEE_RECIPIENT_ACCOUNT.address,
        assetDomainName: "USD Coin",
        quoteSigner: QUOTE_ACCOUNT.address,
        nowSeconds: () => NOW,
        maxAmountPerPayment: TEST_GROSS.toString(),
        maxSettlementWaitMs: 1_000,
        settlementRetryIntervalMs: 1,
        fetch: loopbackFetch,
      });
      const result = await client.fetch(`http://localhost${LOCAL_FEE_SPLIT_RESOURCE_PATH}`);

      expect(firstPaidStatus).toBe(402);
      expect(firstPendingSettlement).toMatchObject({ success: false, errorReason: "settlement_pending" });
      const txHash = firstPendingSettlement?.transaction as Hex;
      expect(txHash).toMatch(/^0x[0-9a-f]{64}$/i);
      expect(quoteId).toMatch(/^0x[0-9a-f]{64}$/i);
      expect(result.response.status).toBe(200);
      expect(result.paid).toBe(true);
      expect(await result.response.json()).toMatchObject({ data: { type: "local-fee-split-test" } });
      expect(result.settlement).toMatchObject({
        success: true,
        transaction: txHash,
        network: LOCAL_X402_V2_NETWORK,
        payer: BUYER_ACCOUNT.address,
        amount: TEST_GROSS.toString(),
        extra: {
          gross: TEST_GROSS.toString(),
          fee: "2500",
          sellerNet: "47500",
          seller: SELLER_ACCOUNT.address,
          feeRecipient: FEE_RECIPIENT_ACCOUNT.address,
        },
      });
      expect(paidHttpRequests).toBeGreaterThanOrEqual(2);
      expect(new Set(paymentSignatures).size).toBe(1);
      expect(finalityPollCount).toBeGreaterThanOrEqual(2);
      expect(minedSecondConfirmation).toBe(true);
      expect(durableStore.snapshot()).toMatchObject([{ status: "confirmed", transaction: txHash }]);
      expect(new Set(broadcastedRawTransactions).size).toBe(1);
      expect(keccak256(broadcastedRawTransactions[0] as Hex)).toBe(txHash);

      const receipt = await publicClient.getTransactionReceipt({ hash: txHash });
      expect(receipt.status).toBe("success");
      const minedTransaction = await publicClient.getTransaction({ hash: txHash });
      if (!minedTransaction) throw new Error("Anvil did not return the mined transaction");
      const senderNonceLookup = await baseViemChain.lookupBySenderAndNonce(RELAYER_ACCOUNT.address, minedTransaction.nonce);
      expect(senderNonceLookup).toMatchObject({
        status: "found",
        transaction: {
          hash: txHash,
          chainId: 31337,
          from: RELAYER_ACCOUNT.address.toLowerCase(),
          nonce: minedTransaction.nonce,
          to: splitter.toLowerCase(),
        },
      });
      const splitEvents = receipt.logs.flatMap((log) => {
        if (log.address.toLowerCase() !== splitter.toLowerCase()) return [];
        try {
          const decoded = decodeEventLog({
            abi: NETTHOUSE_FEE_SPLITTER_ABI,
            data: log.data,
            topics: log.topics,
            strict: true,
          });
          return decoded.eventName === "PaymentSplit" ? [decoded.args] : [];
        } catch {
          return [];
        }
      });
      expect(splitEvents).toHaveLength(1);
      expect(splitEvents[0]?.token.toLowerCase()).toBe(token.toLowerCase());
      expect(splitEvents[0]).toMatchObject({
        payer: BUYER_ACCOUNT.address,
        seller: SELLER_ACCOUNT.address,
        feeRecipient: FEE_RECIPIENT_ACCOUNT.address,
        gross: TEST_GROSS,
        fee: 2_500n,
        sellerNet: 47_500n,
      });

      expect(splitEvents[0]?.quoteId.toLowerCase()).toBe(quoteId?.toLowerCase());
      const [buyerBalance, sellerBalance, feeBalance, splitterBalance, authorizationUsed] = await Promise.all([
        publicClient.readContract({ address: token, abi: tokenArtifact.abi, functionName: "balanceOf", args: [BUYER_ACCOUNT.address] } as never) as Promise<bigint>,
        publicClient.readContract({ address: token, abi: tokenArtifact.abi, functionName: "balanceOf", args: [SELLER_ACCOUNT.address] } as never) as Promise<bigint>,
        publicClient.readContract({ address: token, abi: tokenArtifact.abi, functionName: "balanceOf", args: [FEE_RECIPIENT_ACCOUNT.address] } as never) as Promise<bigint>,
        publicClient.readContract({ address: token, abi: tokenArtifact.abi, functionName: "balanceOf", args: [splitter] } as never) as Promise<bigint>,
        publicClient.readContract({ address: token, abi: tokenArtifact.abi, functionName: "authorizationState", args: [BUYER_ACCOUNT.address, quoteId as Hex] } as never) as Promise<boolean>,
      ]);
      expect({ buyerBalance, sellerBalance, feeBalance, splitterBalance, authorizationUsed }).toEqual({
        buyerBalance: BUYER_MINT - TEST_GROSS,
        sellerBalance: 47_500n,
        feeBalance: 2_500n,
        splitterBalance: 0n,
        authorizationUsed: true,
      });

      const broadcastsAfterDelivery = splitterBroadcasts;
      expect(result.paymentHeader).toBeDefined();
      const replayedPayment = await app.inject({
        method: "GET",
        url: LOCAL_FEE_SPLIT_RESOURCE_PATH,
        headers: { "PAYMENT-SIGNATURE": result.paymentHeader! },
      });
      expect(replayedPayment.statusCode).toBe(200);
      expect(decodePaymentResponseHeader(String(replayedPayment.headers["payment-response"]))).toMatchObject({
        success: true,
        transaction: txHash,
      });
      expect(splitterBroadcasts).toBe(broadcastsAfterDelivery);

      expect(await publicClient.getChainId()).toBe(31337);
    } finally {
      if (app) await app.close();
      if (anvil) await stopAnvil(anvil.child);
    }
  }, 30_000);
});
