import { eq, inArray, sql } from "drizzle-orm";
import { db } from "./index.js";
import { ledgerTransactions, ledgerEntries, accounts } from "./schema.js";

export type LedgerEntry = {
  accountId: string;
  direction: "debit" | "credit";
  amount: string; // строка с числом, например "100.50"
};

export type PostTransactionInput = {
  orgId: string;
  description: string;
  entries: LedgerEntry[];
};

const AMOUNT_SCALE = 1_000_000n;

function parseAmountToMicros(value: string): bigint {
  const match = /^(\d+)(?:\.(\d{1,6}))?$/.exec(value);
  if (!match) {
    throw new Error(`Amount must be a decimal with up to 6 fractional digits: ${value}`);
  }
  return BigInt(match[1]!) * AMOUNT_SCALE + BigInt((match[2] ?? "").padEnd(6, "0"));
}

function formatMicros(value: bigint): string {
  const whole = value / AMOUNT_SCALE;
  const fraction = (value % AMOUNT_SCALE).toString().padStart(6, "0");
  return `${whole}.${fraction}`;
}

/**
 * Проводит транзакцию двойной записи.
 * Проверяет, что сумма дебетов = сумме кредитов.
 */
export async function postTransaction(input: PostTransactionInput) {
  const { orgId, description, entries } = input;

  if (entries.length < 2) {
    throw new Error("Transaction must have at least 2 entries");
  }

  // Проверяем баланс: сумма дебетов должна равняться сумме кредитов
  let debitSum = 0n;
  let creditSum = 0n;

  for (const entry of entries) {
    const amount = parseAmountToMicros(entry.amount);
    if (amount <= 0n) {
      throw new Error(`Amount must be positive: ${entry.amount}`);
    }
    if (entry.direction === "debit") {
      debitSum += amount;
    } else if (entry.direction === "credit") {
      creditSum += amount;
    } else {
      throw new Error(`Invalid direction: ${entry.direction}`);
    }
  }

  if (debitSum !== creditSum) {
    throw new Error(
      `Transaction not balanced: debits=${formatMicros(debitSum)}, credits=${formatMicros(creditSum)}`
    );
  }

  // Всё в одной БД-транзакции
  return await db.transaction(async (tx) => {
    const accountIds = [...new Set(entries.map((entry) => entry.accountId))];
    const accountRows = await tx
      .select({ id: accounts.id, orgId: accounts.orgId, currency: accounts.currency })
      .from(accounts)
      .where(inArray(accounts.id, accountIds));
    if (
      accountRows.length !== accountIds.length ||
      accountRows.some((account) => account.orgId !== orgId)
    ) {
      throw new Error("All transaction accounts must belong to the transaction organization");
    }
    if (new Set(accountRows.map((account) => account.currency)).size !== 1) {
      throw new Error("All transaction accounts must use the same currency");
    }

        const [transaction] = await tx
      .insert(ledgerTransactions)
      .values({ orgId, description })
      .returning();

    if (!transaction) {
      throw new Error("Failed to create transaction");
    }

    await tx.insert(ledgerEntries).values(
      entries.map((e) => ({
        transactionId: transaction.id,
        accountId: e.accountId,
        direction: e.direction,
        amount: e.amount,
      }))
    );

    return { transaction, entries };
  });
}

/**
 * Возвращает текущий баланс аккаунта.
 * balance = credit - debit (счёт пассивный)
 */
export async function getAccountBalance(accountId: string): Promise<string> {
  const [result] = await db
    .select({
      balance: sql<string>`(
        ${accounts.balance}::numeric + COALESCE(
          SUM(CASE
            WHEN ${ledgerEntries.direction} = 'credit' THEN ${ledgerEntries.amount}::numeric
            WHEN ${ledgerEntries.direction} = 'debit' THEN -${ledgerEntries.amount}::numeric
            ELSE 0::numeric
          END),
          0::numeric
        )
      )::text`,
    })
    .from(accounts)
    .leftJoin(ledgerEntries, eq(ledgerEntries.accountId, accounts.id))
    .where(eq(accounts.id, accountId))
    .groupBy(accounts.id, accounts.balance);

  return result?.balance ?? "0.000000";
}
