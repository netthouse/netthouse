import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import Fastify, { type FastifyInstance } from "fastify";
import cors from "@fastify/cors";
import { x402Client } from "@x402/core/client";
import {
  decodePaymentRequiredHeader,
  decodePaymentResponseHeader,
  x402HTTPClient,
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
import { createFeeSplitClientHandler } from "@netthouse/sdk/x402-v2";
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
  FEE_SPLIT_FACILITATOR_PREFIX,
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
  it("settles, verifies the split, recovers after restart, and serves the resource after confirmation without rebroadcast", async () => {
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
          account: walletClient.account,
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
      const chainClient = {
        simulate: (call: Parameters<typeof baseViemChain.simulate>[0]) => baseViemChain.simulate(call),
        prepare: (request: unknown) => baseViemChain.prepare(request),
        broadcast: (serializedTransaction: Hex) => baseViemChain.broadcast(serializedTransaction),
        lookupBySenderAndNonce: (relayerAddress: `0x${string}`, nonce: number) =>
          baseViemChain.lookupBySenderAndNonce(relayerAddress, nonce),
        getCurrentBlockNumber: () => baseViemChain.getCurrentBlockNumber(),
        getBlockHash: (blockNumber: bigint) => baseViemChain.getBlockHash(blockNumber),
        async waitForReceipt(hash: Hex, timeoutMs: number) {
          const receipt = await baseViemChain.waitForReceipt(hash, timeoutMs);
          if (!receiptRecoveryEnabled) return null;
          if (hideReceiptOnce) {
            hideReceiptOnce = false;
            return null;
          }
          return receipt;
        },
      };
      const durableStore = new InMemoryFeeSplitSettlementStore();
      let activeAdapter = new ViemFeeSplitSettlementAdapter(
        chainClient,
        splitter,
        TEST_CIPHER,
        durableStore,
        5_000,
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

      const challenge = await app.inject({ method: "GET", url: LOCAL_FEE_SPLIT_RESOURCE_PATH });
      expect(challenge.statusCode).toBe(402);
      const paymentRequired = decodePaymentRequiredHeader(String(challenge.headers["payment-required"]));
      const httpClient = new x402HTTPClient(x402Client.fromConfig({
        schemes: [{
          network: LOCAL_X402_V2_NETWORK,
          client: createFeeSplitClientHandler({
            network: LOCAL_X402_V2_NETWORK,
            asset: token,
            splitter,
            feeRecipient: FEE_RECIPIENT_ACCOUNT.address,
            assetDomainName: "USD Coin",
            quoteSigner: QUOTE_ACCOUNT.address,
            account: BUYER_ACCOUNT,
            nowSeconds: () => NOW,
          }),
        }],
        spendControls: {
          allowedAssets: [{ network: LOCAL_X402_V2_NETWORK, asset: token, maxAmountPerPayment: "1000000" }],
        },
      }));
      const paymentPayload = await httpClient.createPaymentPayload(paymentRequired);
      const requirements = paymentPayload.accepted;
      const facilitatorRequest = {
        x402Version: 2,
        paymentPayload,
        paymentRequirements: requirements,
      };

      const verify = await app.inject({
        method: "POST",
        url: `${FEE_SPLIT_FACILITATOR_PREFIX}/verify`,
        payload: facilitatorRequest,
      });
      expect(verify.statusCode).toBe(200);
      expect(verify.json()).toMatchObject({ isValid: true, payer: BUYER_ACCOUNT.address });

      const paid = await app.inject({
        method: "GET",
        url: LOCAL_FEE_SPLIT_RESOURCE_PATH,
        headers: httpClient.encodePaymentSignatureHeader(paymentPayload),
      });
      const pendingHeader = paid.headers["payment-response"];
      expect(pendingHeader).toBeDefined();
      const pendingResult = decodePaymentResponseHeader(String(pendingHeader));
      expect(pendingResult).toMatchObject({
        success: false,
        errorReason: "settlement_pending",
      });
      expect(pendingResult.transaction).toMatch(/^0x[0-9a-f]{64}$/i);
      // x402 core retries settlement_pending once with the same payload; both attempts fail before RPC.
      expect(splitterBroadcasts).toBe(2);
      expect(broadcastedRawTransactions).toHaveLength(2);
      expect(new Set(broadcastedRawTransactions).size).toBe(1);
      expect(keccak256(broadcastedRawTransactions[0] as Hex)).toBe(pendingResult.transaction);
      expect(durableStore.snapshot()).toMatchObject([{ status: "prepared", transaction: pendingResult.transaction }]);

      receiptRecoveryEnabled = true;
      faultMode = "accept_then_lose_response";
      const attemptsBeforeRecovery = splitterBroadcasts;
      // Restart after prepared persistence and again after Anvil accepts a transaction whose RPC response is lost.
      let settlement: Record<string, unknown> | undefined;
      for (let attempt = 0; attempt < 4; attempt += 1) {
        activeAdapter = new ViemFeeSplitSettlementAdapter(chainClient, splitter, TEST_CIPHER, durableStore, 5_000);
        const recovered = await app.inject({
          method: "POST",
          url: `${FEE_SPLIT_FACILITATOR_PREFIX}/settle`,
          payload: facilitatorRequest,
        });
        expect(recovered.statusCode).toBe(200);
        const response = recovered.json() as Record<string, unknown>;
        if (response.success === true) {
          settlement = response;
          break;
        }
        expect(response).toMatchObject({
          success: false,
          errorReason: "settlement_pending",
          transaction: pendingResult.transaction,
        });
      }
      if (!settlement) throw new Error("The Anvil settlement did not recover within four persisted-outbox attempts");
      expect(settlement).toMatchObject({
        success: true,
        transaction: pendingResult.transaction,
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
      expect(splitterBroadcasts).toBe(attemptsBeforeRecovery + 1);
      expect(broadcastedRawTransactions).toHaveLength(splitterBroadcasts);
      expect(new Set(broadcastedRawTransactions).size).toBe(1);
      expect(keccak256(broadcastedRawTransactions[0] as Hex)).toBe(pendingResult.transaction);

      const txHash = settlement.transaction as Hex;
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

      const quoteEnvelope = requirements.extra?.feeSplitQuote as { quoteId: Hex };
      expect(splitEvents[0]?.quoteId.toLowerCase()).toBe(quoteEnvelope.quoteId.toLowerCase());
      const [buyerBalance, sellerBalance, feeBalance, splitterBalance, authorizationUsed] = await Promise.all([
        publicClient.readContract({ address: token, abi: tokenArtifact.abi, functionName: "balanceOf", args: [BUYER_ACCOUNT.address] } as never) as Promise<bigint>,
        publicClient.readContract({ address: token, abi: tokenArtifact.abi, functionName: "balanceOf", args: [SELLER_ACCOUNT.address] } as never) as Promise<bigint>,
        publicClient.readContract({ address: token, abi: tokenArtifact.abi, functionName: "balanceOf", args: [FEE_RECIPIENT_ACCOUNT.address] } as never) as Promise<bigint>,
        publicClient.readContract({ address: token, abi: tokenArtifact.abi, functionName: "balanceOf", args: [splitter] } as never) as Promise<bigint>,
        publicClient.readContract({ address: token, abi: tokenArtifact.abi, functionName: "authorizationState", args: [BUYER_ACCOUNT.address, quoteEnvelope.quoteId] } as never) as Promise<boolean>,
      ]);
      expect({ buyerBalance, sellerBalance, feeBalance, splitterBalance, authorizationUsed }).toEqual({
        buyerBalance: BUYER_MINT - TEST_GROSS,
        sellerBalance: 47_500n,
        feeBalance: 2_500n,
        splitterBalance: 0n,
        authorizationUsed: true,
      });

      const recoveredResource = await app.inject({
        method: "GET",
        url: LOCAL_FEE_SPLIT_RESOURCE_PATH,
        headers: httpClient.encodePaymentSignatureHeader(paymentPayload),
      });
      expect(recoveredResource.statusCode).toBe(200);
      expect(recoveredResource.json()).toMatchObject({
        data: {
          type: "local-fee-split-test",
          network: LOCAL_X402_V2_NETWORK,
        },
      });
      expect(splitterBroadcasts).toBe(attemptsBeforeRecovery + 1);

      const repeatedSettle = await app.inject({
        method: "POST",
        url: `${FEE_SPLIT_FACILITATOR_PREFIX}/settle`,
        payload: facilitatorRequest,
      });
      expect(repeatedSettle.statusCode).toBe(200);
      expect(repeatedSettle.json()).toMatchObject({
        success: true,
        transaction: txHash,
      });
      expect(splitterBroadcasts).toBe(attemptsBeforeRecovery + 1);

      expect(await publicClient.getChainId()).toBe(31337);
    } finally {
      if (app) await app.close();
      if (anvil) await stopAnvil(anvil.child);
    }
  }, 30_000);
});
