/**
 * Public run API (CRE "Agents" area) against XCreAgents: only published
 * agents are listed; schema; background run + polling; input checks; a CRE
 * user without a Studio account runs in the runner tenant and sees only own runs.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import sql from "mssql";
import { loadConfig } from "../src/config.js";
import { createPool, type Db } from "../src/db/pool.js";
import { migrate } from "../src/db/migrate.js";
import { withSystem } from "../src/db/tenant.js";
import { buildApp } from "../src/app.js";
import { AuthError } from "../src/auth/creToken.js";

const hasDb = Boolean(process.env.DB_SERVER && process.env.DB_PASSWORD);
const TENANT_A = "00000000-0000-0000-0000-00000000a001";
const run = randomUUID().slice(0, 8);
const people = {
  author: { oid: `pb-author-${run}`, tenant: TENANT_A, role: "author" },
  approver: { oid: `pb-approver-${run}`, tenant: TENANT_A, role: "approver" },
} as const;
const creOnly = { a: randomUUID(), b: randomUUID() };
let db: Db;
let app: ReturnType<typeof buildApp>;

const call = (who: string, method: "GET" | "POST" | "PUT", url: string, payload?: unknown, headers: Record<string, string> = {}) =>
  app.inject({ method, url, headers: { authorization: `Bearer ${who}`, ...headers }, payload: payload as never });

async function until<T>(f: () => Promise<T>, ok: (x: T) => boolean): Promise<T> {
  for (let i = 0; i < 100; i++) {
    const x = await f();
    if (ok(x)) return x;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error("timed out");
}

describe.skipIf(!hasDb)("public run API (XCreAgents)", { timeout: 240_000 }, () => {
  beforeAll(async () => {
    db = await createPool(loadConfig());
    await migrate(db, undefined, () => {});
    await withSystem(db, async (tx) => {
      for (const p of Object.values(people)) {
        await new sql.Request(tx).input("t", p.tenant).input("oid", p.oid).input("role", p.role).query("INSERT INTO studio.users (tenant_id, cre_oid, display_name, role) VALUES (@t, @oid, @oid, @role)");
      }
    });
    app = buildApp({
      db,
      logLevel: "silent",
      runnerTenantId: TENANT_A,
      // CRE's AI_AGENTS_USE permission: A and B have it, C doesn't.
      creAccess: { canRunAgents: async (token) => token !== "creC" },
      verifyToken: async (token) => {
        const p = (people as Record<string, { oid: string }>)[token];
        if (p) return { oid: p.oid, email: null, name: p.oid };
        if (token === "creA") return { oid: creOnly.a, email: "a@cre", name: "A" };
        if (token === "creB") return { oid: creOnly.b, email: "b@cre", name: "B" };
        if (token === "creC") return { oid: randomUUID(), email: "c@cre", name: "C" };
        throw new AuthError("invalid token");
      },
    });
  });

  afterAll(async () => {
    if (!db) return;
    await app?.close();
    await withSystem(db, async (tx) => {
      for (const p of Object.values(people)) await new sql.Request(tx).input("oid", p.oid).query("DELETE FROM studio.users WHERE cre_oid = @oid");
    });
    await db.close();
  });

  it("published agents only → schema → run in the background → result", async () => {
    const agentId = (await call("author", "POST", "/agents", { kind: "cds", name: `Public ${run}`, intendedUse: "Referral summary" })).json().id;
    const graph = {
      nodes: [
        { id: "start", type: "start", label: "Referral" },
        { id: "final", type: "final_synthesis", label: "Summary", executionKind: "ai", prompt: { draftText: "Summarize." }, outputCategories: ["protocol_match"] },
      ],
      edges: [{ id: "e1", from: "start", port: "out", to: "final" }],
    };
    expect((await call("author", "PUT", `/agents/${agentId}/draft`, { version: 1, agentPrompt: { draftText: "Summarize referrals." }, prohibitions: { optional: [], custom: [] }, graph })).statusCode).toBe(200);
    const c1 = (await call("author", "POST", `/agents/${agentId}/candidates`)).json().id;

    // Not published yet.
    const listed = (await call("creA", "GET", "/public/agents")).json().agents as { id: string }[];
    expect(listed.some((a) => a.id === agentId)).toBe(false);
    expect((await call("creA", "GET", `/public/agents/${agentId}/schema`)).statusCode).toBe(404);

    await call("author", "POST", `/agents/${agentId}/test-cases`, { name: "Runs", inputs: { manualValues: { clinicalNote: "Knee pain" } }, expected: {} });
    await call("author", "POST", `/candidates/${c1}/tests`);
    expect((await call("approver", "POST", `/candidates/${c1}/approve`)).json().status).toBe("approved");
    expect((await call("approver", "POST", `/candidates/${c1}/activate`)).json().status).toBe("active");
    expect((await call("author", "PUT", `/agents/${agentId}/interaction`, { interaction: "chat" })).json().interaction).toBe("chat");
    // Active but not marked for CRE: still not listed.
    expect(((await call("creA", "GET", "/public/agents")).json().agents as { id: string }[]).some((a) => a.id === agentId)).toBe(false);
    expect((await call("author", "PUT", `/agents/${agentId}/cre`, { showInCre: true })).json().showInCre).toBe(true);

    const agent = ((await call("creA", "GET", "/public/agents")).json().agents as { id: string; interaction: string; version: number }[]).find((a) => a.id === agentId)!;
    expect(agent).toMatchObject({ interaction: "chat", version: 1 });
    const schema = (await call("creA", "GET", `/public/agents/${agentId}/schema`)).json();
    expect(schema.inputs.map((i: { name: string }) => i.name)).toEqual(["clinicalNote"]);
    expect(schema.outputs.map((o: { type: string }) => o.type)).toEqual(["text", "table", "report", "json"]);

    const bad = await call("creA", "POST", `/public/agents/${agentId}/runs`, { inputs: { clinicalNote: " ", egfr: 3 } });
    expect(bad.statusCode).toBe(422);
    expect(bad.json().fields.map((f: { field: string }) => f.field).sort()).toEqual(["clinicalNote", "egfr"]);

    const started = await call("creA", "POST", `/public/agents/${agentId}/runs`, { inputs: { clinicalNote: "Knee pain after a fall" } });
    expect(started.statusCode).toBe(202);
    const { runId } = started.json();
    // Another CRE user can't see it.
    expect((await call("creB", "GET", `/public/runs/${runId}`)).statusCode).toBe(404);
    const done = (await until(() => call("creA", "GET", `/public/runs/${runId}`).then((r) => r.json()), (x) => x.status !== "running")) as { status: string; result: { outcome: string; report: string } };
    expect(done.status).toBe("completed");
    expect(typeof done.result.outcome).toBe("string");
    expect((done as unknown as { view: { kind: string } }).view.kind).toBe("generic");

    // A CRE user got no Studio account.
    const users = await withSystem(db, (tx) => new sql.Request(tx).input("oid", creOnly.a).query("SELECT COUNT(*) AS n FROM studio.users WHERE cre_oid = @oid"));
    expect(users.recordset[0].n).toBe(0);
  });

  it("no token, bad token, unknown run", async () => {
    expect((await app.inject({ url: "/public/agents" })).statusCode).toBe(401);
    expect((await call("nobody", "GET", "/public/agents")).statusCode).toBe(401);
    // A CRE user without the AI_AGENTS_USE permission.
    expect((await call("creC", "GET", "/public/agents")).json().error).toBe("no_access");
    expect((await call("creA", "GET", `/public/runs/${randomUUID()}`)).statusCode).toBe(404);
  });
});
