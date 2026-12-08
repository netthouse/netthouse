import type { Address, Hex } from "viem";
import type { FeeSplitActualFeeBreakdown } from "./settlement-store.js";

export const BASE_GAS_PRICE_ORACLE_ADDRESS =
  "0x420000000000000000000000000000000000000F" as Address;

export const BASE_GAS_PRICE_ORACLE_ABI = [
  {
    type: "function",
    name: "getL1Fee",
    stateMutability: "view",
    inputs: [{ name: "_data", type: "bytes" }],
    outputs: [{ name: "l1Fee", type: "uint256" }],
  },
  {
    type: "function",
    name: "getL1FeeUpperBound",
    stateMutability: "view",
    inputs: [{ name: "_txSize", type: "uint256" }],
    outputs: [{ name: "l1FeeUpperBound", type: "uint256" }],
  },
  {
    type: "function",
    name: "getOperatorFee",
    stateMutability: "view",
    inputs: [{ name: "_gasUsed", type: "uint256" }],
    outputs: [{ name: "operatorFee", type: "uint256" }],
  },
] as const;

export interface BaseFeeOracleReader {
  readContract(args: unknown): Promise<unknown>;
}

export interface BaseFeeReserveEstimate {
  l1FeeReserveWei: string;
  operatorFeeReserveWei: string;
  totalFeeReserveWei: string;
}

function asFeeWei(value: unknown, label: string): bigint {
  let parsed: bigint;
  try {
    if (typeof value === "bigint") parsed = value;
    else if (typeof value === "string" && /^(0|[1-9][0-9]*)$/.test(value)) parsed = BigInt(value);
    else throw new TypeError();
  } catch {
    throw new Error(`Base GasPriceOracle returned an invalid ${label}`);
  }
  if (parsed < 0n || parsed >= 10n ** 78n) {
    throw new Error(`Base GasPriceOracle returned an out-of-range ${label}`);
  }
  return parsed;
}

export async function estimateBaseFeeReserve(input: {
  reader: BaseFeeOracleReader;
  serializedTransaction: Hex;
  gasLimit: bigint;
  l2FeeReserveWei: bigint;
}): Promise<BaseFeeReserveEstimate> {
  if (!/^0x(?:[a-f0-9]{2})+$/i.test(input.serializedTransaction)) {
    throw new TypeError("Signed transaction bytes are required for Base fee estimation");
  }
  if (input.gasLimit <= 0n || input.l2FeeReserveWei <= 0n) {
    throw new TypeError("Positive gas limit and L2 fee reserve are required");
  }

  const txSize = BigInt((input.serializedTransaction.length - 2) / 2);
  const [exactL1Value, upperBoundL1Value, operatorValue] = await Promise.all([
    input.reader.readContract({
      address: BASE_GAS_PRICE_ORACLE_ADDRESS,
      abi: BASE_GAS_PRICE_ORACLE_ABI,
      functionName: "getL1Fee",
      args: [input.serializedTransaction],
    }),
    input.reader.readContract({
      address: BASE_GAS_PRICE_ORACLE_ADDRESS,
      abi: BASE_GAS_PRICE_ORACLE_ABI,
      functionName: "getL1FeeUpperBound",
      args: [txSize],
    }),
    input.reader.readContract({
      address: BASE_GAS_PRICE_ORACLE_ADDRESS,
      abi: BASE_GAS_PRICE_ORACLE_ABI,
      functionName: "getOperatorFee",
      args: [input.gasLimit],
    }),
  ]);

  const exactL1Fee = asFeeWei(exactL1Value, "getL1Fee");
  const upperBoundL1Fee = asFeeWei(upperBoundL1Value, "getL1FeeUpperBound");
  const operatorFee = asFeeWei(operatorValue, "getOperatorFee");
  const l1FeeReserve = exactL1Fee > upperBoundL1Fee ? exactL1Fee : upperBoundL1Fee;
  const totalFeeReserve = input.l2FeeReserveWei + l1FeeReserve + operatorFee;
  if (totalFeeReserve >= 10n ** 78n) throw new Error("Base total fee reserve exceeds the supported range");

  return {
    l1FeeReserveWei: l1FeeReserve.toString(),
    operatorFeeReserveWei: operatorFee.toString(),
    totalFeeReserveWei: totalFeeReserve.toString(),
  };
}

/** Resolve observed L2/L1 fees and the operator fee at the receipt's historical block. */
export async function readBaseActualFeeBreakdown(input: {
  reader: BaseFeeOracleReader;
  gasUsed: bigint;
  effectiveGasPrice: bigint;
  l1Fee: unknown;
  blockNumber: bigint;
}): Promise<FeeSplitActualFeeBreakdown> {
  if (input.gasUsed <= 0n || input.blockNumber <= 0n) {
    throw new TypeError("Positive receipt gas usage and block number are required for Base fee accounting");
  }
  const effectiveGasPrice = asFeeWei(input.effectiveGasPrice, "receipt.effectiveGasPrice");
  const l1Fee = asFeeWei(input.l1Fee, "receipt.l1Fee");
  if (effectiveGasPrice === 0n) throw new Error("Base receipt has no effective gas price");
  const l2Fee = input.gasUsed * effectiveGasPrice;
  if (l2Fee >= 10n ** 78n) throw new Error("Base receipt L2 fee exceeds the supported range");

  const operatorValue = await input.reader.readContract({
    address: BASE_GAS_PRICE_ORACLE_ADDRESS,
    abi: BASE_GAS_PRICE_ORACLE_ABI,
    functionName: "getOperatorFee",
    args: [input.gasUsed],
    blockNumber: input.blockNumber,
  });
  const operatorFee = asFeeWei(operatorValue, "getOperatorFee");
  const totalFee = l2Fee + l1Fee + operatorFee;
  if (totalFee >= 10n ** 78n) throw new Error("Base receipt total fee exceeds the supported range");

  return {
    l2FeeWei: l2Fee.toString(),
    l1FeeWei: l1Fee.toString(),
    operatorFeeWei: operatorFee.toString(),
    totalFeeWei: totalFee.toString(),
  };
}
