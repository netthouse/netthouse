import { describe, expect, it, vi } from "vitest";
import { estimateBaseFeeReserve, readBaseActualFeeBreakdown } from "../src/x402/v2/base-fee-oracle.js";

const RAW_TRANSACTION = "0x01020304" as const;

describe("Base GasPriceOracle fee reserve", () => {
  it("reserves the greater L1 estimate plus operator and L2 fee before broadcast", async () => {
    const readContract = vi.fn()
      .mockResolvedValueOnce(100n)
      .mockResolvedValueOnce(120n)
      .mockResolvedValueOnce(10n);

    const result = await estimateBaseFeeReserve({
      reader: { readContract },
      serializedTransaction: RAW_TRANSACTION,
      gasLimit: 500n,
      l2FeeReserveWei: 5_000n,
    });

    expect(result).toEqual({
      l1FeeReserveWei: "120",
      operatorFeeReserveWei: "10",
      totalFeeReserveWei: "5130",
    });
    expect(readContract).toHaveBeenNthCalledWith(1, expect.objectContaining({
      functionName: "getL1Fee",
      args: [RAW_TRANSACTION],
    }));
    expect(readContract).toHaveBeenNthCalledWith(2, expect.objectContaining({
      functionName: "getL1FeeUpperBound",
      args: [4n],
    }));
    expect(readContract).toHaveBeenNthCalledWith(3, expect.objectContaining({
      functionName: "getOperatorFee",
      args: [500n],
    }));
  });

  it("uses the exact L1 estimate when it exceeds the size upper-bound response", async () => {
    const result = await estimateBaseFeeReserve({
      reader: { readContract: vi.fn().mockResolvedValueOnce(150n).mockResolvedValueOnce(120n).mockResolvedValueOnce(0n) },
      serializedTransaction: RAW_TRANSACTION,
      gasLimit: 500n,
      l2FeeReserveWei: 5_000n,
    });
    expect(result.l1FeeReserveWei).toBe("150");
    expect(result.totalFeeReserveWei).toBe("5150");
  });

  it("fails closed on an oracle error or malformed fee result", async () => {
    await expect(estimateBaseFeeReserve({
      reader: { readContract: vi.fn().mockRejectedValue(new Error("RPC unavailable")) },
      serializedTransaction: RAW_TRANSACTION,
      gasLimit: 500n,
      l2FeeReserveWei: 5_000n,
    })).rejects.toThrow("RPC unavailable");

    await expect(estimateBaseFeeReserve({
      reader: { readContract: vi.fn().mockResolvedValueOnce("not-a-number") },
      serializedTransaction: RAW_TRANSACTION,
      gasLimit: 500n,
      l2FeeReserveWei: 5_000n,
    })).rejects.toThrow("invalid getL1Fee");
  });

  it("combines receipt L2/L1 fees with the operator fee read at the receipt block", async () => {
    const readContract = vi.fn().mockResolvedValue(7n);
    const result = await readBaseActualFeeBreakdown({
      reader: { readContract },
      gasUsed: 2n,
      effectiveGasPrice: 3n,
      l1Fee: 5n,
      blockNumber: 10n,
    });
    expect(result).toEqual({
      l2FeeWei: "6",
      l1FeeWei: "5",
      operatorFeeWei: "7",
      totalFeeWei: "18",
    });
    expect(readContract).toHaveBeenCalledWith(expect.objectContaining({
      functionName: "getOperatorFee",
      args: [2n],
      blockNumber: 10n,
    }));
  });

  it("fails closed rather than substituting zero for missing receipt components", async () => {
    await expect(readBaseActualFeeBreakdown({
      reader: { readContract: vi.fn() },
      gasUsed: 2n,
      effectiveGasPrice: 3n,
      l1Fee: undefined,
      blockNumber: 10n,
    })).rejects.toThrow("invalid receipt.l1Fee");
  });
});
