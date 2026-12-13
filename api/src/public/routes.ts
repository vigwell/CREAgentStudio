/**
 * Public run API for other Medilis apps (CRE "Agents" area), with the user's CRE sign-in:
 *
 *   GET  /public/agents              published agents: an active version, CDS, standalone, and
 *                                    marked "show in CRE" by the author (PUT /agents/:id/cre)
 *   GET  /public/agents/:id/schema   inputs, outputs, form or chat
 *   POST /public/agents/:id/runs     start a run → 202 { runId, status: "running" }
 *   GET  /public/runs/:id            running | completed | failed, with the result
 *   POST /public/referrals/text      scanned referral → text (CRE OCR), for file fields
 *
 * A run takes 10–20 seconds (AI steps), so it runs in the background and the app polls.
 * Access (Jacky, 12 Dec: selected users of a hospital's IT department, not all CRE users):
 * Studio users, and CRE users with the AI_AGENTS_USE permission (or CRE admins), checked with CRE.
 * Those run the agents of CRE_RUNNER_TENANT_ID; they get no Studio account and see only
 * their own runs.
 */
import { createHash, randomUUID } from "node:crypto";
import sql from "mssql";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Db } from "../db/pool.js";
import { withTenant } from "../db/tenant.js";
import { AppError } from "../errors.js";
import { AuthError, bearerToken, type CreIdentity } from "../auth/creToken.js";
import { resolveUser, type StudioUser } from "../services/users.js";
import type { RunService } from "../runtime/service.js";
import { inputsOf, interactionOf, manualValuesFrom, OUTPUTS, shapeResult } from "./schema.js";
import { buildView } from "./views.js";
import type { CreAccessClient } from "./creAccess.js";
import { readReferral, type CreReferralClient } from "../runtime/creReferral.js";

const lower = (x: unknown) => (x ? String(x).toLowerCase() : null);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A CRE user's id as a UUID (Entra object ids already are). */
export function runnerId(oid: string): string {
  if (UUID.test(oid)) return oid.toLowerCase();
  const h = createHash("sha256").update(`cre-runner:${oid}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

interface Job {
  owner: string;
  tenantId: string;
  agentId: string;
  status: "running" | "completed" | "failed";
  runId?: string;
  error?: { code: string; message: string };
  startedAt: number;
}

/** Runs in progress and recently finished, by job id (also the run's idempotency key). */
export class RunJobs {
  private readonly jobs = new Map<string, Job>();
  constructor(private readonly keepMs = 60 * 60_000) {}
  add(id: string, job: Job) {
    this.prune();
    this.jobs.set(id, job);
  }
  get(id: string) {
    return this.jobs.get(id);
  }
  private prune() {
    const old = Date.now() - this.keepMs;
    for (const [id, j] of this.jobs) if (j.status !== "running" && j.startedAt < old) this.jobs.delete(id);
  }
}

export interface PublicDeps {
  db: Db;
  verifyToken: (token: string) => Promise<CreIdentity>;
  runs: RunService;
  /** Tenant whose published agents CRE users without a Studio account may run; null = Studio users only. */
  runnerTenantId: string | null;
  /** CRE's own permission check (AGENTS); null = CRE users without a Studio account have no access. */
  creAccess: CreAccessClient | null;
  /** Scanned referral → text (CRE OCR) for the CRE form's file fields. */
  creReferral?: CreReferralClient | null;
  jobs?: RunJobs;
}

export function registerPublicRoutes(app: FastifyInstance, deps: PublicDeps) {
  const jobs = deps.jobs ?? new RunJobs();

  // One database lookup per user per minute (as the Studio's own routes), not one per request.
  const known = new Map<string, { user: StudioUser | null; until: number }>();
  const KNOWN_MS = 60_000;

  async function runner(req: FastifyRequest): Promise<StudioUser> {
    const token = bearerToken(req.headers.authorization);
    if (!token) throw new AppError(401, "unauthorized", "missing bearer token");
    let identity: CreIdentity;
    try {
      identity = await deps.verifyToken(token);
    } catch (err) {
      if (err instanceof AuthError) throw new AppError(401, "unauthorized", err.message);
      throw err;
    }
    // Never auto-provision here: running an agent doesn't make anyone a Studio author.
    const hit = known.get(identity.oid);
    let studioUser: StudioUser | null;
    if (hit && hit.until > Date.now()) studioUser = hit.user;
    else {
      studioUser = await resolveUser(deps.db, identity);
      if (known.size > 5000) known.clear();
      known.set(identity.oid, { user: studioUser, until: Date.now() + KNOWN_MS });
    }
    if (studioUser) return studioUser;
    if (!deps.runnerTenantId || !deps.creAccess || !(await deps.creAccess.canRunAgents(token))) {
      throw new AppError(403, "no_access", "Agents are not enabled for your user. Ask your organization administrator.");
    }
    return { id: runnerId(identity.oid), tenantId: deps.runnerTenantId, email: identity.email, displayName: identity.name, role: "viewer" };
  }

  async function published(user: StudioUser, agentId?: string) {
    return withTenant(deps.db, user.tenantId, async (tx) => {
      const q = new sql.Request(tx);
      if (agentId) q.input("agent", sql.UniqueIdentifier, agentId);
      const r = await q.query(
        `SELECT a.id, a.name, a.intended_use, a.scope, c.id AS candidate_id, c.candidate_no, c.manifest, c.activated_at
         FROM studio.agents a JOIN studio.agent_candidates c ON c.agent_id = a.id AND c.status = N'active'
         WHERE a.kind = N'cds' AND a.execution_mode = N'standalone_cds'
           AND JSON_VALUE(a.scope, '$.showInCre') = 'true' ${agentId ? "AND a.id = @agent" : ""}
         ORDER BY a.name`,
      );
      return r.recordset as Record<string, unknown>[];
    });
  }

  const card = (x: Record<string, unknown>) => ({
    id: lower(x.id),
    name: x.name,
    description: x.intended_use ?? null,
    version: x.candidate_no,
    publishedAt: x.activated_at ?? null,
    interaction: interactionOf(x.scope),
  });

  async function one(user: StudioUser, id: string) {
    const row = (await published(user, id))[0];
    if (!row) throw new AppError(404, "not_found", "This agent is not published");
    return row;
  }

  app.get("/public/agents", async (req) => {
    const user = await runner(req);
    return { agents: (await published(user)).map(card) };
  });

  app.get("/public/agents/:id/schema", async (req) => {
    const user = await runner(req);
    const row = await one(user, (req.params as { id: string }).id);
    return { agent: card(row), inputs: inputsOf(String(row.manifest)), outputs: OUTPUTS };
  });

  app.post("/public/agents/:id/runs", async (req, reply) => {
    const user = await runner(req);
    const agentId = (req.params as { id: string }).id;
    const row = await one(user, agentId);
    const body = (req.body ?? {}) as { inputs?: Record<string, unknown>; caseRef?: unknown };
    if (body.inputs !== undefined && (typeof body.inputs !== "object" || body.inputs === null || Array.isArray(body.inputs))) {
      throw new AppError(422, "bad_request", "inputs must be an object of field values");
    }
    const { values, errors } = manualValuesFrom(inputsOf(String(row.manifest)), body.inputs ?? {});
    if (errors.length) return reply.code(422).send({ error: "bad_input", message: "Some inputs need attention", fields: errors });
    const caseRef = typeof body.caseRef === "string" && body.caseRef.trim() ? body.caseRef.trim().slice(0, 200) : `CRE ${new Date().toISOString()}`;

    const jobId = randomUUID();
    jobs.add(jobId, { owner: user.id, tenantId: user.tenantId, agentId, status: "running", startedAt: Date.now() });
    // Background: the request answers at once; the app polls GET /public/runs/:id.
    void deps.runs
      .start(user, jobId, { agentId, caseRef, executionMode: "standalone_cds", inputs: { manualValues: values } })
      .then((r) => Object.assign(jobs.get(jobId)!, { status: "completed", runId: r.runId }))
      .catch((err: unknown) => {
        const e = err instanceof AppError ? { code: err.code, message: err.message } : { code: "run_failed", message: "The agent could not run. Try again." };
        if (!(err instanceof AppError)) req.log.error({ err }, "public run failed");
        Object.assign(jobs.get(jobId)!, { status: "failed", error: e });
      });
    reply.code(202);
    return { runId: jobId, status: "running" };
  });

  app.post("/public/referrals/text", async (req) => {
    await runner(req);
    return readReferral(req, deps.creReferral ?? null);
  });

  app.get("/public/runs/:id", async (req) => {
    const user = await runner(req);
    const id = (req.params as { id: string }).id;
    const job = jobs.get(id);
    if (job && (job.owner !== user.id || job.tenantId !== user.tenantId)) throw new AppError(404, "not_found", "Run not found");
    if (job?.status === "running") return { runId: id, status: "running", elapsedMs: Date.now() - job.startedAt };
    if (job?.status === "failed") return { runId: id, status: "failed", error: job.error };
    // Finished (or the server restarted since): the stored run, found by its key.
    const runId =
      job?.runId ??
      lower(
        await withTenant(deps.db, user.tenantId, async (tx) =>
          (
            await new sql.Request(tx)
              .input("user", sql.UniqueIdentifier, user.id)
              .input("key", sql.NVarChar(100), id)
              .query("SELECT id FROM studio.agent_runs WHERE created_by = @user AND idempotency_key = @key")
          ).recordset[0]?.id,
        ),
      );
    if (!runId) throw new AppError(404, "not_found", "Run not found");
    const run = await deps.runs.get(user, runId);
    return { runId: id, status: "completed", agentName: run.agentName, result: shapeResult(run), view: buildView(run), raw: { outcome: run.outcome, state: run.state, findings: run.findings, missingInputs: run.missingInputs, summary: run.summary, durationMs: run.durationMs } };
  });
}

