/** Clinic connections HTTP API (admins manage; everyone lists, without credentials). */
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { AppError } from "../errors.js";
import { ConnectionService, type ConnectionInput } from "./service.js";

const Connection = z.object({
  name: z.string().max(120),
  baseUrl: z.string().max(500),
  authType: z.enum(["none", "api_key", "bearer", "basic"]),
  authName: z.string().max(100).nullable().optional(),
  authIn: z.enum(["header", "query"]).optional(),
  username: z.string().max(200).nullable().optional(),
  secret: z.string().max(4000).optional(),
  headers: z.record(z.string(), z.string()).optional(),
  timeoutMs: z.number().int().optional(),
  retries: z.number().int().optional(),
  status: z.enum(["active", "disabled"]).optional(),
});

function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const r = schema.safeParse(body);
  if (!r.success) throw new AppError(422, "bad_request", r.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "));
  return r.data;
}

export function registerConnectionRoutes(app: FastifyInstance, service: ConnectionService, requireUser: (req: FastifyRequest) => Promise<void>) {
  const auth = { preHandler: requireUser };
  app.get("/connections", auth, async (req) => ({ connections: await service.list(req.user!) }));
  app.post("/connections", auth, async (req, reply) => {
    reply.code(201);
    return service.create(req.user!, parse(Connection, req.body) as ConnectionInput);
  });
  app.put("/connections/:id", auth, async (req) => service.update(req.user!, (req.params as { id: string }).id, parse(Connection, req.body) as ConnectionInput));
}
