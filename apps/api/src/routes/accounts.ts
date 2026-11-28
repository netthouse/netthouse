import { FastifyInstance } from "fastify";
import { z } from "zod";
import { db, getAccountBalance } from "@netthouse/db";
import { accounts, agents, organizations } from "@netthouse/db";
import { eq, and } from "drizzle-orm";
import { requireClerkUser, requireOwnClerkOrg } from "../lib/auth.js";

const createAccountSchema = z.object({
  orgId: z.string().uuid(),
  name: z.string().trim().min(1).max(200).optional(),
  agentId: z.string().uuid().optional(),
  currency: z.string().trim().regex(/^[A-Za-z0-9]{1,10}$/).transform((value) => value.toUpperCase()).default("USD"),
}).strict();

export default async function accountRoutes(fastify: FastifyInstance) {
  
     // GET /accounts — список счетов пользователя (опционально по одной org)
  fastify.get("/accounts", async (request) => {
    const userId = await requireClerkUser(request);
    const { orgId } = request.query as { orgId?: string };

    const attachBalance = async (rows: any[]) =>
      Promise.all(
        rows.map(async (acc) => ({
          ...acc,
          balance: await getAccountBalance(acc.id),
        }))
      );

    if (orgId) {
      await requireOwnClerkOrg(request, orgId);
      const rows = await db
        .select({
          id: accounts.id,
          orgId: accounts.orgId,
          agentId: accounts.agentId,
          agentName: agents.name,
          name: accounts.name,
          currency: accounts.currency,
          createdAt: accounts.createdAt,
        })
        .from(accounts)
        .leftJoin(agents, and(eq(accounts.agentId, agents.id), eq(accounts.orgId, agents.orgId)))
        .where(eq(accounts.orgId, orgId));
      return { accounts: await attachBalance(rows) };
    }

    const rows = await db
      .select({
        id: accounts.id,
        orgId: accounts.orgId,
        agentId: accounts.agentId,
        agentName: agents.name,
        name: accounts.name,
        currency: accounts.currency,
        createdAt: accounts.createdAt,
      })
      .from(accounts)
      .innerJoin(organizations, eq(accounts.orgId, organizations.id))
      .leftJoin(agents, and(eq(accounts.agentId, agents.id), eq(accounts.orgId, agents.orgId)))
      .where(eq(organizations.clerkUserId, userId));
    return { accounts: await attachBalance(rows) };
  });

  // POST /accounts — создать счёт в СВОЕЙ организации
  fastify.post("/accounts", async (request, reply) => {
    const parsed = createAccountSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: "Validation failed", details: parsed.error.issues });
    }
    const { orgId, name, agentId, currency } = parsed.data;

    // проверка: org принадлежит пользователю
    await requireOwnClerkOrg(request, orgId);
    if (agentId) {
      const [agent] = await db.select({ orgId: agents.orgId }).from(agents).where(eq(agents.id, agentId)).limit(1);
      if (!agent || agent.orgId !== orgId) {
        return reply.status(404).send({ error: "Agent not found in this organization" });
      }
    }
    const [newAccount] = await db
      .insert(accounts)
      .values({ orgId, name: name ?? `${currency} account`, agentId, currency, balance: "0" })
      .returning();

    return reply.status(201).send({ account: newAccount });
  });

  // GET /accounts/:id — получить один счёт (только свой)
  fastify.get("/accounts/:id", async (request) => {
    const { id } = request.params as { id: string };
    const [account] = await db.select().from(accounts).where(eq(accounts.id, id));
    if (!account) {
      const err = new Error("Account not found") as Error & { statusCode?: number };
      err.statusCode = 404;
      throw err;
    }
    // проверка: org этого счёта принадлежит пользователю
    await requireOwnClerkOrg(request, account.orgId);
    return { account };
  });
}
