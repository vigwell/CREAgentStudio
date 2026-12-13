import { describe, expect, it } from "vitest";
import Fastify from "fastify";
import { inputsOf, interactionOf, manualValuesFrom, shapeResult } from "../src/public/schema.js";
import { corsHook, parseOrigins } from "../src/public/cors.js";
import { runnerId } from "../src/public/routes.js";

const manifest = (...types: string[]) => JSON.stringify({ nodes: types.map((type, i) => ({ id: `n${i}`, type })) });

describe("public schema", () => {
  it("MRI agent: referral, age and pediatric flag, referral first and required, with file reading", () => {
    const inputs = inputsOf(manifest("start", "anatomy_detection", "protocol_selection"));
    expect(inputs.map((i) => i.name)).toEqual(["clinicalNote", "ageYears", "pediatric"]);
    expect(inputs[0]).toMatchObject({ type: "longtext", required: true, file: { maxMb: 30 } });
    expect(inputs[1]).toMatchObject({ type: "number", required: false });
    expect(inputs[2].type).toBe("dropdown");
    expect(inputs[2].options!.map((o) => o.value)).toEqual(["true", "false"]);
    expect(inputs[0].label.he).toBeTruthy();
  });

  it("ACR agent: the referral categories", () => {
    expect(inputsOf(manifest("acr_topic_detection")).map((i) => i.name)).toEqual(["clinicalNote", "priors", "labs", "diagnoses"]);
  });

  it("API call block inputs: required text, date by name, readable label", () => {
    const m = JSON.stringify({ nodes: [{ id: "h", type: "http", http: { query: [{ name: "id", source: "input", field: "patientId" }, { name: "d", source: "input", field: "visitDate" }], body: [], response: [] } }] });
    const api = inputsOf(m).filter((i) => i.source === "api");
    expect(api).toEqual([
      { name: "patientId", type: "text", label: { en: "Patient id" }, required: true, source: "api" },
      { name: "visitDate", type: "date", label: { en: "Visit date" }, required: true, source: "api" },
    ]);
  });

  it("form values: checked, trimmed, typed; empty = not given", () => {
    const inputs = inputsOf(manifest("anatomy_detection"));
    expect(manualValuesFrom(inputs, { clinicalNote: "  knee pain ", ageYears: "41", pediatric: "" })).toEqual({ values: { clinicalNote: "knee pain", ageYears: 41 }, errors: [] });
    const bad = manualValuesFrom(inputs, { clinicalNote: " ", ageYears: "old", pediatric: "maybe", egfr: "60" });
    expect(bad.errors.map((e) => e.field).sort()).toEqual(["ageYears", "clinicalNote", "egfr", "pediatric"]);
    const dated = inputsOf(JSON.stringify({ nodes: [{ id: "h", type: "http", http: { query: [{ name: "d", source: "input", field: "date" }], body: [] } }] }));
    expect(manualValuesFrom(dated, { date: "11/12/2026" }).errors[0].message).toMatch(/YYYY-MM-DD/);
  });

  it("form or chat comes from the agent's scope", () => {
    expect(interactionOf('{"interaction":"chat"}')).toBe("chat");
    expect(interactionOf({})).toBe("form");
    expect(interactionOf("not json")).toBe("form");
  });

  it("result: summary, findings table and report text", () => {
    const r = shapeResult({
      outcome: "findings",
      summary: { text: "Knee MRI.", ai: "used" },
      missingInputs: [],
      durationMs: 1200,
      findings: [{ title: "Protocol 400", severity: "info", detail: "ACL", details: [{ label: "Tesla", value: "3T" }] } as never],
    });
    expect(r.findings[0]).toEqual({ title: "Protocol 400", severity: "info", detail: "ACL", details: [{ label: "Tesla", value: "3T" }] });
    expect(r.report).toBe("Knee MRI.\nProtocol 400: ACL\n  Tesla: 3T");
  });
});

describe("CORS for CRE", () => {
  const app = Fastify();
  app.addHook("onRequest", corsHook(["https://cre.medilis.ai"], "/api"));
  app.get("/api/public/agents", async () => ({ ok: true }));
  app.get("/api/agents", async () => ({ ok: true }));

  it("allows the listed origin on the public API, preflight included", async () => {
    const pre = await app.inject({ method: "OPTIONS", url: "/api/public/agents", headers: { origin: "https://cre.medilis.ai" } });
    expect(pre.statusCode).toBe(204);
    expect(pre.headers["access-control-allow-headers"]).toContain("Authorization");
    const get = await app.inject({ url: "/api/public/agents", headers: { origin: "https://cre.medilis.ai" } });
    expect(get.headers["access-control-allow-origin"]).toBe("https://cre.medilis.ai");
    expect(get.headers["access-control-allow-credentials"]).toBeUndefined();
  });

  it("nothing for other origins or other routes", async () => {
    expect((await app.inject({ url: "/api/public/agents", headers: { origin: "https://evil.example" } })).headers["access-control-allow-origin"]).toBeUndefined();
    expect((await app.inject({ url: "/api/agents", headers: { origin: "https://cre.medilis.ai" } })).headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("origins setting: only well-formed origins", () => {
    expect(parseOrigins("https://cre.medilis.ai, http://localhost:3000 ,https://x/y,,nope")).toEqual(["https://cre.medilis.ai", "http://localhost:3000"]);
  });

  it("CRE user ids: object ids as they are, anything else as a stable UUID", () => {
    expect(runnerId("D6472548-E1A8-4FFB-BF5D-FE5B79B87390")).toBe("d6472548-e1a8-4ffb-bf5d-fe5b79b87390");
    expect(runnerId("abc")).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(runnerId("abc")).toBe(runnerId("abc"));
  });
});

import { buildView } from "../src/public/views.js";
import { allowedByValidate, createCreAccessClient } from "../src/public/creAccess.js";

const ev = (rowId: string) => ({ knowledgeRevisionId: "k", sourceName: "s", rowId, sheet: null, sourceRow: 1 });
const finding = (code: string, extra: Record<string, unknown> = {}) => ({ code, category: "c", severity: "review", title: code, detail: null, nodeId: "n", observedInputs: [], evidence: [], missingInputs: [], allowedActions: [], ...extra }) as never;

describe("run views for CRE pages", () => {
  it("MRI: anatomy, pediatric flag, selected protocol with its row and explanation", () => {
    const v = buildView({
      trace: [
        { nodeId: "a", type: "anatomy_detection", label: "Anatomy", state: "completed", outputs: { found: true, anatomy: "Knee", pediatric: false }, unknown: [] },
        { nodeId: "p", type: "protocol_selection", label: "Protocol", state: "completed", outputs: { protocolCode: "400", protocolName: "Knee ACL" }, unknown: [] },
      ],
      findings: [finding("PROTOCOL_SELECTED", { detail: "ACL tear suspected", evidence: [ev("r1")], details: [{ label: "Tesla", value: "3T" }] })],
      missingInputs: [],
      summary: null,
    });
    expect(v.kind).toBe("mri_protocol");
    expect(v.mri).toEqual({ status: "selected", anatomy: "Knee", pediatric: false, protocol: { code: "400", name: "Knee ACL", fields: [{ label: "Tesla", value: "3T" }] }, explanation: "ACL tear suspected", candidateRows: [] });
    expect(v.otherFindings).toEqual([]);
  });

  it("MRI: no anatomy → anatomy_unresolved, nothing chosen", () => {
    const v = buildView({ trace: [{ nodeId: "a", type: "anatomy_detection", label: "A", state: "completed", outputs: { found: false }, unknown: ["anatomy"] }], findings: [finding("ANATOMY_UNRESOLVED")], missingInputs: [], summary: null });
    expect(v.mri).toMatchObject({ status: "anatomy_unresolved", anatomy: null, protocol: null });
  });

  it("ACR: topic, recommended rule and related rules in rank order", () => {
    const v = buildView({
      trace: [
        { nodeId: "t", type: "acr_topic_detection", label: "Topic", state: "completed", outputs: { found: true, topic: "MRI_LSPINE_016", modality: "mri" }, unknown: [] },
        { nodeId: "s", type: "acr_rule_selection", label: "Rule", state: "completed", outputs: { recommendedExam: "MRI L-spine" }, unknown: [] },
      ],
      findings: [
        finding("ACR_RULE_PRIMARY", { title: "Review ACR rule R1: MRI L-spine", detail: "Red flags", evidence: [ev("R1")], details: [{ label: "Rating", value: "Usually appropriate" }] }),
        finding("ACR_RULE_RELATED", { title: "Related ACR rule R7 (rank 2)", evidence: [ev("R7")] }),
      ],
      missingInputs: [],
      summary: null,
    });
    expect(v.kind).toBe("acr");
    expect(v.acr!.primary).toEqual({ ruleId: "R1", recommendedExam: "MRI L-spine", explanation: "Red flags", fields: [{ label: "Rating", value: "Usually appropriate" }] });
    expect(v.acr!.related.map((r) => r.ruleId)).toEqual(["R7"]);
    expect([v.acr!.topic, v.acr!.modality, v.acr!.status]).toEqual(["MRI_LSPINE_016", "mri", "selected"]);
  });

  it("API calls: the call and its mapped answer; an empty answer is no_result", () => {
    const api = { nodeId: "h", connection: "Clinic", method: "GET", path: "/availability", query: {}, body: null, status: 200, ms: 120, attempts: 1, result: "ok" };
    const v = buildView({
      trace: [
        { nodeId: "h", type: "http", label: "Free slots", state: "completed", port: "success", api, outputs: { status: 200, ok: true, slots: [{ time: "09:00" }] }, unknown: [] },
        { nodeId: "h2", type: "http", label: "Prior visits", state: "completed", port: "no_result", api: { ...api, nodeId: "h2" }, outputs: { status: 200, ok: true }, unknown: ["visits"] },
      ] as never,
      findings: [finding("MISSING_INPUT")],
      missingInputs: ["clinicalNote"],
      summary: { text: " Done ", ai: "used" },
    });
    expect(v.kind).toBe("generic");
    expect(v.apiCalls[0]).toMatchObject({ label: "Free slots", method: "GET", result: "ok", httpStatus: 200, fields: [{ name: "slots", value: [{ time: "09:00" }] }] });
    expect(v.apiCalls[1].result).toBe("no_result");
    expect(v.otherFindings.map((f) => f.code)).toEqual(["MISSING_INPUT"]);
    expect([v.summary, v.missingInputs]).toEqual(["Done", ["clinicalNote"]]);
  });
});

describe("CRE AI_AGENTS_USE permission", () => {
  it("admins and users with AGENTS; nobody else", () => {
    expect(allowedByValidate({ success: true, user: { isAdmin: true, permissions: [] } })).toBe(true);
    expect(allowedByValidate({ Success: true, User: { IsAdmin: false, Permissions: ["BASIC", "ai_agents_use"] } })).toBe(true);
    expect(allowedByValidate({ success: true, user: { permissions: ["AI_AGENTS_MANAGE"] } })).toBe(true);
    expect(allowedByValidate({ success: true, user: { permissions: ["AGENTS"] } })).toBe(false);
    expect(allowedByValidate({ success: true, user: { permissions: ["ACR", "PROTOCOLS"] } })).toBe(false);
    expect(allowedByValidate({ success: false, user: { isAdmin: true } })).toBe(false);
    expect(allowedByValidate(null)).toBe(false);
  });

  it("asks CRE with the user's token, caches the answer, fails closed", async () => {
    const calls: string[] = [];
    let reply: () => Promise<Response> = async () => new Response(JSON.stringify({ success: true, user: { permissions: ["AI_AGENTS_USE"] } }), { status: 200 });
    const client = createCreAccessClient({
      baseUrl: "https://cre.example/Svc/",
      fetchImpl: (async (url: string, init: RequestInit) => {
        calls.push(`${url} ${(init.headers as Record<string, string>).Authorization}`);
        return reply();
      }) as never,
    });
    expect(await client.canRunAgents("t1")).toBe(true);
    expect(await client.canRunAgents("t1")).toBe(true);
    expect(calls).toEqual(["https://cre.example/Svc/api/TokenValidation/Validate Bearer t1"]);
    reply = async () => new Response("no", { status: 401 });
    expect(await client.canRunAgents("t2")).toBe(false);
    reply = async () => {
      throw new Error("down");
    };
    expect(await client.canRunAgents("t3")).toBe(false);
  });
});
