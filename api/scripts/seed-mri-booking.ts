/**
 * Demo for the CRE presentation (Jacky, 18 Dec 2026): the MRI protocol
 * workflow with a REST API call in it.
 *
 *   Referral → Anatomy (AI) → MRI protocol (AI) → Clinic availability (REST GET)
 *            → slots found / no free slots / clinic system unavailable → Result
 *
 * The REST call goes to the Studio's demo clinic API (made-up data) through a
 * clinic connection "Demo clinic (REST)"; its demo key is a fixed header, not
 * a stored credential. Uses the approved MRI table of `npm run seed:mri` (run
 * that first). The agent is authored by the demo author and frozen as
 * candidate #1; a real approver approves and activates it in the Studio
 * (Release), and then it appears in CRE's Agents area. Safe to run again.
 *
 *   npm run seed:mri-booking [-- https://ast.medilis.ai/api]
 */
import sql from "mssql";
import { loadConfig } from "../src/config.js";
import { createPool } from "../src/db/pool.js";
import { withTenant } from "../src/db/tenant.js";
import type { StudioUser } from "../src/services/users.js";
import { KnowledgeService } from "../src/knowledge/service.js";
import { AgentService } from "../src/agents/service.js";
import { ConnectionService } from "../src/connections/service.js";
import { AI_PROVIDER } from "../src/runtime/aiClient.js";
import { MOCK_API_KEY } from "../src/runtime/mockClinic.js";
import { DEFAULT_ANATOMY_PROMPT, DEFAULT_SELECTION_PROMPT } from "../src/runtime/mriPrompts.js";

const TENANT = process.env.AUTO_PROVISION_TENANT_ID || "a6da57a3-bfe5-592d-a9a6-6c840a27d7a0";
const SOURCE = "TEST · MRI protocols V2 (Medilis)";
const AGENT = "MRI protocol + clinic availability (REST)";
const CONNECTION = "Demo clinic (REST)";
const BASE_URL = process.argv[2] ?? "https://ast.medilis.ai/api";
const log = (...a: unknown[]) => console.log(...a);

const config = loadConfig();
const db = await createPool(config);
try {
  const users = await withTenant(db, TENANT, async (tx) => {
    const out: Record<string, StudioUser> = {};
    for (const [key, name, role] of [
      ["demo-author", "Dr. Demo Author", "author"],
      ["demo-admin", "Demo Integration Admin", "admin"],
    ] as const) {
      let r = (await new sql.Request(tx).input("oid", key).query("SELECT id, role FROM studio.users WHERE cre_oid = @oid")).recordset[0];
      if (!r) {
        r = (
          await new sql.Request(tx)
            .input("t", sql.UniqueIdentifier, TENANT)
            .input("oid", key)
            .input("name", name)
            .input("role", role)
            .query("INSERT INTO studio.users (tenant_id, cre_oid, display_name, role) OUTPUT inserted.id, inserted.role VALUES (@t, @oid, @name, @role)")
        ).recordset[0];
      }
      out[key] = { id: String(r.id).toLowerCase(), tenantId: TENANT, email: null, displayName: name, role };
    }
    return out;
  });
  const author = users["demo-author"];
  const admin = users["demo-admin"];

  const source = (await new KnowledgeService(db).listSources(author)).find((s) => s.name === SOURCE);
  if (!source?.latestRevision || source.latestRevision.status !== "approved") throw new Error(`${SOURCE} is not approved yet: run npm run seed:mri first`);
  const revisionId = source.latestRevision.id;

  log("Connection");
  const connections = new ConnectionService(db, null);
  let conn = (await connections.list(admin)).find((c) => c.name === CONNECTION);
  if (conn) log(`  = ${CONNECTION} (exists, ${conn.baseUrl})`);
  else {
    conn = await connections.create(admin, {
      name: CONNECTION,
      baseUrl: BASE_URL,
      authType: "none",
      // A demo value the demo clinic API asks for, not a secret.
      headers: { "X-Api-Key": MOCK_API_KEY },
      timeoutMs: 10000,
      retries: 1,
    });
    log(`  + ${CONNECTION} → ${BASE_URL}`);
  }

  log("Agent");
  const agents = new AgentService(db, config.AI_API_KEY ? { provider: AI_PROVIDER, deployment: config.AI_DEPLOYMENT } : null);
  if ((await agents.list(author)).some((a) => a.name === AGENT)) {
    log(`  = ${AGENT} (exists)`);
  } else {
    const a = await agents.create(author, {
      kind: "cds",
      name: AGENT,
      intendedUse: "Suggest one MRI protocol for a referral from the local protocol table, then check the clinic's free MRI slots for the requested date through the clinic's REST API.",
      scope: { department: "Radiology", modality: "MRI" },
    });
    const P = (x: number, y: number) => ({ x, y });
    await agents.saveDraft(author, a.id, {
      version: 1,
      agentPrompt: {
        draftText: "Read the MRI referral, select one protocol from the approved table with a short Hebrew explanation, then look up free MRI slots on the requested date. Never choose a protocol outside the table.",
      },
      prohibitions: { optional: ["P09"], custom: [] },
      graph: {
        nodes: [
          { id: "start", type: "start", label: "Referral", position: P(0, 200) },
          { id: "anatomy", type: "anatomy_detection", label: "Anatomy", executionKind: "ai", knowledgeRevisionId: revisionId, prompt: { draftText: DEFAULT_ANATOMY_PROMPT }, position: P(240, 200) },
          { id: "protocol", type: "protocol_selection", label: "MRI protocol", executionKind: "ai", knowledgeRevisionId: revisionId, prompt: { draftText: DEFAULT_SELECTION_PROMPT }, position: P(480, 200) },
          {
            id: "slots",
            type: "http_request",
            label: "Clinic availability (REST)",
            position: P(720, 200),
            http: {
              connectionId: conn.id,
              method: "GET",
              path: "/mock/clinic/availability",
              query: [
                { name: "department", source: "value", value: "mri" },
                { name: "date", source: "input", field: "visitDate" },
              ],
              body: [],
              response: [
                { name: "slots", path: "slots", type: "list" },
                { name: "firstTime", path: "firstTime", type: "string" },
                { name: "count", path: "count", type: "number" },
              ],
              noResultWhenEmpty: "slots",
            },
          },
          { id: "noSlots", type: "instruction", label: "No free MRI slots on that date", position: P(960, 320) },
          { id: "down", type: "instruction", label: "Clinic system unavailable", position: P(960, 440) },
          {
            id: "final",
            type: "final_synthesis",
            label: "Result",
            executionKind: "deterministic",
            prompt: { draftText: "List the selected protocol and the free slots, or what needs review." },
            outputCategories: ["protocol_match", "missing_data_notice", "safety_flag"],
            position: P(1200, 200),
          },
        ],
        edges: [
          { id: "e1", from: "start", port: "out", to: "anatomy" },
          { id: "e2", from: "anatomy", port: "out", to: "protocol" },
          { id: "e3", from: "protocol", port: "out", to: "slots" },
          { id: "e4", from: "slots", port: "success", to: "final" },
          { id: "e5", from: "slots", port: "no_result", to: "noSlots" },
          { id: "e6", from: "slots", port: "failed", to: "down" },
          { id: "e7", from: "noSlots", port: "out", to: "final" },
          { id: "e8", from: "down", port: "out", to: "final" },
        ],
      },
    } as never);
    const compiled = await agents.compileDraft(author, a.id);
    if (!compiled.ok) throw new Error(`${AGENT} does not compile: ${compiled.issues.map((i) => i.message).join("; ")}`);
    await agents.createCandidate(author, a.id);
    log(`  + ${AGENT} (candidate #1 frozen)`);
  }
  log("Done. In the Studio: Agents → the agent → Test runs, then Release → approve and activate (another user than the author).");
} finally {
  await db.close();
}
