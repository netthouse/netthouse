import { FastifyInstance } from "fastify";
import { z } from "zod";
import { db } from "@netthouse/db";
import { agents } from "@netthouse/db";
import { and, eq } from "drizzle-orm";
import { requireAuth } from "../middleware/auth.js";

const createAgentSchema = z.object({
  orgId: z.string().uuid(),
  name: z.string().min(1).max(200),
  status: z.string().optional().default("active"),
});

export default async function agentRoutes(fastify: FastifyInstance) {
  // GET /agents - список агентов организации, к которой привязан API key
  fastify.get("/agents", async (request) => {
    await requireAuth(request, "read");
    const allAgents = await db
      .select()
      .from(agents)
      .where(eq(agents.orgId, request.apiKey!.orgId));
    return { agents: allAgents };
  });

  // POST /agents - создать агента только в организации API key
  fastify.post("/agents", async (request, reply) => {
    await requireAuth(request, "write");

    const parsed = createAgentSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: "Validation failed", details: parsed.error.issues });
    }

    const { orgId, name, status } = parsed.data;
    if (orgId !== request.apiKey!.orgId) {
      return reply.status(403).send({ error: "Forbidden: organization mismatch" });
    }

    const [newAgent] = await db
      .insert(agents)
      .values({ orgId, name, status })
      .returning();

    return reply.status(201).send({ agent: newAgent });
  });

  // GET /agents/:id - искать одновременно по ID и организации API key
  fastify.get("/agents/:id", async (request, reply) => {
    await requireAuth(request, "read");

    const { id } = request.params as { id: string };
    const [agent] = await db
      .select()
      .from(agents)
      .where(and(eq(agents.id, id), eq(agents.orgId, request.apiKey!.orgId)));
    if (!agent) {
      return reply.status(404).send({ error: "Agent not found" });
    }
    return { agent };
  });
}
