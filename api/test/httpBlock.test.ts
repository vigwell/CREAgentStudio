import { describe, expect, it } from "vitest";
import Fastify from "fastify";
import { compile, type AgentGraph, type CompileContext } from "../src/agents/compiler.js";
import { httpConfigProblems, maskJson, maskValue, readPath, asType, type HttpConfig } from "../src/agents/http.js";
import { execute, type HttpCallResult, type InputSnapshot, type Manifest } from "../src/runtime/engine.js";
import { callConnection, isInternalAddress, type ConnectionForCall } from "../src/runtime/httpCall.js";
import { runAgent } from "../src/runtime/aiSteps.js";
import { registerMockClinicRoutes } from "../src/runtime/mockClinic.js";
import { decryptSecret, encryptSecret, parseSecretKey } from "../src/connections/secrets.js";
import { checkConnection } from "../src/connections/service.js";
import { factsFromManual } from "../src/runtime/service.js";
import { inputFieldsOf } from "../src/agents/service.js";

const CONN = "66666666-6666-6666-6666-666666666666";
const PUBLIC_IP = async () => ["93.184.216.34"];

function ctx(over: Partial<CompileContext> = {}): CompileContext {
  return {
    agentId: "agent-api",
    kind: "cds",
    scope: {},
    executionMode: "standalone_cds",
    agentPrompt: { draftText: "Find a slot and book it." },
    prohibitions: { optional: [], custom: [] },
    knowledge: new Map(),
    clinicProfiles: new Map(),
    connections: new Map([[CONN, { status: "active" }]]),
    ...over,
  };
}

const availability: HttpConfig = {
  connectionId: CONN,
  method: "GET",
  path: "/mock/clinic/availability",
  query: [
    { name: "department", source: "input", field: "department" },
    { name: "date", source: "input", field: "date" },
  ],
  body: [],
  response: [
    { name: "slots", path: "slots", type: "list" },
    { name: "firstSlotId", path: "firstSlotId", type: "string" },
    { name: "firstTime", path: "firstTime", type: "string" },
    { name: "times", path: "slots[].time", type: "list" },
  ],
  noResultWhenEmpty: "slots",
};
const booking: HttpConfig = {
  connectionId: CONN,
  method: "POST",
  path: "/mock/clinic/bookings",
  query: [],
  body: [
    { name: "patientId", source: "input", field: "patientId", sensitive: true },
    { name: "slotId", source: "node", nodeId: "avail", field: "firstSlotId" },
  ],
  response: [
    { name: "bookingId", path: "bookingId", type: "string" },
    { name: "patientId", path: "patientId", type: "string", sensitive: true },
  ],
  noResultWhenEmpty: null,
};

function graph(): AgentGraph {
  return {
    nodes: [
      { id: "start", type: "start", label: "Request" },
      { id: "avail", type: "http_request", label: "Availability", http: availability },
      { id: "book", type: "http_request", label: "Book first slot", http: booking },
      { id: "booked", type: "instruction", label: "Booked" },
      { id: "noSlots", type: "instruction", label: "No free slots" },
      { id: "down", type: "instruction", label: "Clinic system unavailable" },
      { id: "final", type: "final_synthesis", label: "Result", prompt: { draftText: "List the result." }, outputCategories: ["safety_flag", "missing_data_notice"] },
    ],
    edges: [
      { id: "e1", from: "start", port: "out", to: "avail" },
      { id: "e2", from: "avail", port: "success", to: "book" },
      { id: "e3", from: "avail", port: "no_result", to: "noSlots" },
      { id: "e4", from: "avail", port: "failed", to: "down" },
      { id: "e5", from: "book", port: "success", to: "booked" },
      { id: "e6", from: "book", port: "no_result", to: "down" },
      { id: "e7", from: "book", port: "failed", to: "down" },
      { id: "e8", from: "booked", port: "out", to: "final" },
      { id: "e9", from: "noSlots", port: "out", to: "final" },
      { id: "e10", from: "down", port: "out", to: "final" },
    ],
  };
}

function manifest(): Manifest {
  const r = compile(graph(), ctx());
  if (!r.ok) throw new Error(JSON.stringify(r.issues));
  return r.manifest as unknown as Manifest;
}

const present = (value: unknown) => ({ value, status: "present" as const });
function snap(facts: Record<string, unknown>): InputSnapshot {
  return { caseRef: "c-1", requestedAt: "2026-12-07T08:00:00Z", facts: Object.fromEntries(Object.entries(facts).map(([k, v]) => [k, present(v)])) };
}
function answer(status: number | null, json: unknown, error?: string): HttpCallResult {
  return { status, json, ...(error ? { error } : {}), record: { nodeId: "x", connection: "Demo", method: "GET", path: "/", query: {}, body: null, status, ms: 5, attempts: 1, result: error ? "http_error" : "ok" } };
}

describe("API call block: configuration and compiler", () => {
  it("accepts a valid configuration and explains problems", () => {
    expect(httpConfigProblems(availability)).toEqual([]);
    const bad = httpConfigProblems({ ...availability, connectionId: null, path: "https://evil.example/x", body: [{ name: "x", source: "value", value: "1" }], response: [{ name: "status", path: "a..b", type: "list" }], noResultWhenEmpty: "nope" });
    expect(bad.join(" | ")).toMatch(/choose a connection/);
    expect(bad.join(" | ")).toMatch(/path must start with \//);
    expect(bad.join(" | ")).toMatch(/GET request has no body/);
    expect(bad.join(" | ")).toMatch(/reserved/);
    expect(bad.join(" | ")).toMatch(/not a valid JSON path/);
    expect(bad.join(" | ")).toMatch(/no result/);
  });

  it("compiles: the call and its connection are frozen; later blocks can use the mapped outputs", () => {
    const r = compile(graph(), ctx());
    expect(r.issues).toEqual([]);
    const m = r.manifest as { connections: string[]; nodes: { id: string; http?: HttpConfig }[] };
    expect(m.connections).toEqual([CONN]);
    expect(m.nodes.find((n) => n.id === "book")?.http?.body[1]).toEqual({ name: "slotId", source: "node", nodeId: "avail", field: "firstSlotId", sensitive: false });
  });

  it("a version without API calls keeps its manifest shape (and hash)", () => {
    const g: AgentGraph = {
      nodes: [
        { id: "start", type: "start", label: "R" },
        { id: "final", type: "final_synthesis", label: "F", prompt: { draftText: "x" }, outputCategories: ["safety_flag"] },
      ],
      edges: [{ id: "e1", from: "start", port: "out", to: "final" }],
    };
    expect(compile(g, ctx()).manifest).not.toHaveProperty("connections");
  });

  it("reports a missing or disabled connection, an unconnected exit, and a field that isn't an output", () => {
    const g = graph();
    g.nodes[2].http = { ...booking, body: [booking.body[0], { name: "slotId", source: "node", nodeId: "avail", field: "nope" }] };
    g.edges = g.edges.filter((e) => e.id !== "e4");
    const codes = compile(g, ctx({ connections: new Map([[CONN, { status: "disabled" }]]) })).issues.map((i) => i.code);
    expect(codes).toEqual(expect.arrayContaining(["connection_inactive", "missing_branch", "http_source_field"]));
    expect(compile(graph(), ctx({ connections: new Map() })).issues.map((i) => i.code)).toContain("connection_missing");
  });

  it("a decision can read a mapped output (typed)", () => {
    const g = graph();
    g.nodes.push({ id: "many", type: "decision", label: "Several slots?", condition: { nodeId: "avail", field: "firstTime", operator: "eq", value: "08:00" } });
    g.edges = g.edges.map((e) => (e.id === "e2" ? { ...e, to: "many" } : e));
    g.edges.push({ id: "e11", from: "many", port: "yes", to: "book" }, { id: "e12", from: "many", port: "no", to: "book" });
    expect(compile(g, ctx()).issues.filter((i) => i.code.startsWith("condition"))).toEqual([]);
  });

  it("the run inputs the calls send are offered in Test runs", () => {
    expect(inputFieldsOf(manifest())).toEqual(expect.arrayContaining(["department", "date", "patientId"]));
    const facts = factsFromManual({ department: "mri", date: "2026-12-08", patientId: "123456789" }, "u", "now", ["department", "date", "patientId"]);
    expect(facts.patientId).toMatchObject({ value: "123456789", status: "present" });
    expect(() => factsFromManual({ other: "x" }, "u", "now", ["department"])).toThrow(/not an approved input field/);
  });
});

describe("API call block: engine", () => {
  const inputs = { department: "mri", date: "2026-12-08", patientId: "123456789" };

  it("stops at the call with the request built from the inputs", () => {
    const r = execute(manifest(), snap(inputs), new Map());
    expect(r.pendingHttp).toEqual({ nodeId: "avail", connectionId: CONN, method: "GET", path: "/mock/clinic/availability", query: { department: "mri", date: "2026-12-08" }, body: null });
  });

  it("a missing input pauses the run, like other blocks", () => {
    const r = execute(manifest(), snap({ department: "mri" }), new Map());
    expect(r.outcome).toBe("needs_input");
    expect(r.missingInputs).toEqual(["date"]);
    expect(r.pendingHttp).toBeUndefined();
  });

  it("success: outputs are mapped and the next call uses them", () => {
    const http = new Map([["avail", answer(200, { slots: [{ slotId: "mri-1", time: "08:00" }], firstSlotId: "mri-1", firstTime: "08:00" })]]);
    const r = execute(manifest(), snap(inputs), new Map(), new Map(), http);
    const avail = r.trace.find((t) => t.nodeId === "avail")!;
    expect(avail.port).toBe("success");
    expect(avail.outputs).toMatchObject({ status: 200, ok: true, firstSlotId: "mri-1", times: ["08:00"] });
    expect(r.pendingHttp).toMatchObject({ nodeId: "book", method: "POST", body: { patientId: "123456789", slotId: "mri-1" } });
  });

  it("no free slots → no result; 404 → no result; 500 or a network error → failed", () => {
    const run = (a: HttpCallResult) => execute(manifest(), snap(inputs), new Map(), new Map(), new Map([["avail", a]]));
    const exitOf = (a: HttpCallResult) => run(a).trace.find((t) => t.nodeId === "avail")!.port;
    expect(exitOf(answer(200, { slots: [], firstSlotId: null }))).toBe("no_result");
    expect(exitOf(answer(404, { error: "unknown_department" }))).toBe("no_result");
    expect(exitOf(answer(500, null, "HTTP 500"))).toBe("failed");
    expect(exitOf(answer(null, undefined, "No answer within 10 s"))).toBe("failed");
    const r = run(answer(200, { slots: [] }));
    expect(r.state).toBe("completed");
    expect(r.findings.map((f) => f.title)).toEqual(["No free slots"]);
  });

  it("sensitive outputs are masked in the stored trace", () => {
    const http = new Map([
      ["avail", answer(200, { slots: [{}], firstSlotId: "mri-1" })],
      ["book", answer(201, { bookingId: "BK-1", patientId: "123456789" })],
    ]);
    const r = execute(manifest(), snap(inputs), new Map(), new Map(), http);
    expect(r.trace.find((t) => t.nodeId === "book")!.outputs).toMatchObject({ bookingId: "BK-1", patientId: "*****6789" });
    expect(r.findings.map((f) => f.title)).toEqual(["Booked"]);
    expect(r.apiCalls).toHaveLength(2);
  });
});

describe("API call block: JSON paths and masking", () => {
  it("reads paths and types", () => {
    const j = { data: { slots: [{ time: "08:00" }, { time: "09:00" }] }, n: "3", ok: "true" };
    expect(readPath(j, "data.slots[].time")).toEqual(["08:00", "09:00"]);
    expect(readPath(j, "data.slots[1].time")).toBe("09:00");
    expect(readPath(j, "data.missing")).toBeUndefined();
    expect(asType(readPath(j, "n"), "number")).toBe(3);
    expect(asType(readPath(j, "ok"), "boolean")).toBe(true);
    expect(asType("x", "number")).toBeUndefined();
    expect(asType("2026-12-08", "date")).toBe("2026-12-08");
  });

  it("masks", () => {
    expect(maskValue("123456789")).toBe("*****6789");
    expect(maskValue("12")).toBe("*****");
    expect(maskJson({ patientId: "123456789", nested: { token: "abc" }, ok: 1 }, new Set(["patientid", "token"]))).toEqual({ patientId: "*****6789", nested: { token: "*****" }, ok: 1 });
  });
});

describe("API call block: the network call", () => {
  const conn: ConnectionForCall = { id: CONN, name: "Clinic", baseUrl: "https://clinic.example/api", authType: "bearer", authName: null, authIn: "header", username: null, secret: "s3cret-token", headers: { "X-Site": "tlv" }, timeoutMs: 2000, retries: 1 };
  const getReq = { nodeId: "avail", connectionId: CONN, method: "GET" as const, path: "/availability", query: { date: "2026-12-08" }, body: null };
  const postReq = { nodeId: "book", connectionId: CONN, method: "POST" as const, path: "/bookings", query: {}, body: { patientId: "123456789", slotId: "s1" } };
  const noSleep = async () => {};

  it("adds the credential and headers, never records the credential", async () => {
    const seen: { url: string; headers: Record<string, string> }[] = [];
    const fetch = (async (url: URL, init: RequestInit) => {
      seen.push({ url: String(url), headers: init.headers as Record<string, string> });
      return new Response(JSON.stringify({ slots: [] }), { status: 200 });
    }) as unknown as typeof globalThis.fetch;
    const r = await callConnection(conn, getReq, availability, { idempotencyKey: "k", timeLeftMs: 5000, deps: { fetch, resolve: PUBLIC_IP } });
    expect(r.status).toBe(200);
    expect(seen[0].url).toBe("https://clinic.example/api/availability?date=2026-12-08");
    expect(seen[0].headers).toMatchObject({ Authorization: "Bearer s3cret-token", "X-Site": "tlv" });
    expect(JSON.stringify(r.record)).not.toContain("s3cret");
  });

  it("an API key can go in the query; it isn't recorded either", async () => {
    let url = "";
    const fetch = (async (u: URL) => ((url = String(u)), new Response("{}", { status: 200 }))) as unknown as typeof globalThis.fetch;
    const r = await callConnection({ ...conn, authType: "api_key", authName: "key", authIn: "query" }, getReq, availability, { idempotencyKey: "k", timeLeftMs: 5000, deps: { fetch, resolve: PUBLIC_IP } });
    expect(url).toContain("key=s3cret-token");
    expect(JSON.stringify(r.record)).not.toContain("s3cret");
  });

  it("POST: idempotency key; sensitive request fields masked in the record", async () => {
    let headers: Record<string, string> = {};
    const fetch = (async (_u: URL, init: RequestInit) => ((headers = init.headers as Record<string, string>), new Response(JSON.stringify({ bookingId: "B1" }), { status: 201 }))) as unknown as typeof globalThis.fetch;
    const r = await callConnection(conn, postReq, booking, { idempotencyKey: "run-1-book", timeLeftMs: 5000, deps: { fetch, resolve: PUBLIC_IP } });
    expect(headers["Idempotency-Key"]).toBe("run-1-book");
    expect(r.record.body).toEqual({ patientId: "*****6789", slotId: "s1" });
  });

  it("GET is retried on 503; POST isn't repeated after a timeout", async () => {
    let calls = 0;
    const flaky = (async () => (++calls === 1 ? new Response("busy", { status: 503 }) : new Response("{}", { status: 200 }))) as unknown as typeof globalThis.fetch;
    const r = await callConnection(conn, getReq, availability, { idempotencyKey: "k", timeLeftMs: 5000, deps: { fetch: flaky, resolve: PUBLIC_IP, sleep: noSleep } });
    expect([r.status, r.record.attempts, calls]).toEqual([200, 2, 2]);

    let posts = 0;
    const hang = ((_u: URL, init: RequestInit) =>
      new Promise((_r, reject) => {
        posts++;
        init.signal!.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
      })) as unknown as typeof globalThis.fetch;
    const t = await callConnection({ ...conn, timeoutMs: 1000 }, postReq, booking, { idempotencyKey: "k", timeLeftMs: 5000, deps: { fetch: hang, resolve: PUBLIC_IP, sleep: noSleep } });
    expect([t.record.result, posts]).toEqual(["timeout", 1]);
  });

  it("refuses internal addresses, plain HTTP and redirects", async () => {
    const fetch = (async () => new Response("", { status: 302, headers: { location: "https://elsewhere" } })) as unknown as typeof globalThis.fetch;
    const internal = await callConnection(conn, getReq, availability, { idempotencyKey: "k", timeLeftMs: 5000, deps: { fetch, resolve: async () => ["10.0.0.5"] } });
    expect(internal.record.result).toBe("blocked");
    const plain = await callConnection({ ...conn, baseUrl: "http://clinic.example" }, getReq, availability, { idempotencyKey: "k", timeLeftMs: 5000, deps: { fetch, resolve: PUBLIC_IP } });
    expect(plain.record.result).toBe("blocked");
    const redirect = await callConnection(conn, getReq, availability, { idempotencyKey: "k", timeLeftMs: 5000, deps: { fetch, resolve: PUBLIC_IP } });
    expect(redirect.error).toMatch(/Redirects/);
    expect(["127.0.0.1", "192.168.1.2", "172.20.0.1", "169.254.169.254", "::1", "fd00::1", "::ffff:10.1.1.1"].every(isInternalAddress)).toBe(true);
    expect(isInternalAddress("93.184.216.34")).toBe(false);
  });
});

describe("API call block: a run against the demo clinic API", () => {
  async function demoFetch() {
    const app = Fastify();
    registerMockClinicRoutes(app);
    await app.ready();
    const fetch = (async (url: URL, init: RequestInit) => {
      const res = await app.inject({ method: init.method as "GET" | "POST", url: url.pathname + url.search, headers: init.headers as Record<string, string>, payload: init.body as string | undefined });
      return new Response(res.body, { status: res.statusCode });
    }) as unknown as typeof globalThis.fetch;
    return { app, fetch };
  }
  const demoConn = { id: CONN, name: "Demo clinic", baseUrl: "https://clinic.example", authType: "api_key" as const, authName: "X-Api-Key", authIn: "header" as const, username: null, secret: "demo-key", headers: {}, timeoutMs: 5000, retries: 1, status: "active" };

  it("availability → book the first slot → booked", async () => {
    const { app, fetch } = await demoFetch();
    const r = await runAgent(manifest(), snap({ department: "mri", date: "2026-12-08", patientId: "123456789" }), new Map(), null, {
      http: { connections: new Map([[CONN, demoConn]]), idempotencyKey: "u|run-1", deps: { fetch, resolve: PUBLIC_IP } },
    });
    expect(r.apiCalls?.map((c) => [c.method, c.status])).toEqual([["GET", 200], ["POST", 201]]);
    expect(r.findings.map((f) => f.title)).toEqual(["Booked"]);
    expect(String(r.trace.find((t) => t.nodeId === "book")!.outputs.bookingId)).toMatch(/^BK-/);
    expect(JSON.stringify(r)).not.toContain("123456789");
    await app.close();
  });

  it("Saturday: no slots → the no-result path; wrong key → failed", async () => {
    const { app, fetch } = await demoFetch();
    const saturday = await runAgent(manifest(), snap({ department: "mri", date: "2026-12-12", patientId: "1" }), new Map(), null, {
      http: { connections: new Map([[CONN, demoConn]]), idempotencyKey: "u|run-2", deps: { fetch, resolve: PUBLIC_IP } },
    });
    expect(saturday.findings.map((f) => f.title)).toEqual(["No free slots"]);
    const wrongKey = await runAgent(manifest(), snap({ department: "mri", date: "2026-12-08", patientId: "1" }), new Map(), null, {
      http: { connections: new Map([[CONN, { ...demoConn, secret: "nope" }]]), idempotencyKey: "u|run-3", deps: { fetch, resolve: PUBLIC_IP } },
    });
    expect(wrongKey.findings.map((f) => f.title)).toEqual(["Clinic system unavailable"]);
    expect(wrongKey.apiCalls?.[0]).toMatchObject({ status: 401, result: "http_error" });
    await app.close();
  });

  it("a disabled connection or none at all: failed path, the call isn't made", async () => {
    const off = await runAgent(manifest(), snap({ department: "mri", date: "2026-12-08", patientId: "1" }), new Map(), null, {
      http: { connections: new Map([[CONN, { ...demoConn, status: "disabled" }]]), idempotencyKey: "u|r", deps: { resolve: PUBLIC_IP } },
    });
    expect(off.apiCalls?.[0]).toMatchObject({ result: "not_configured", error: "The connection is disabled" });
    expect(off.findings.map((f) => f.title)).toEqual(["Clinic system unavailable"]);
    const none = await runAgent(manifest(), snap({ department: "mri", date: "2026-12-08", patientId: "1" }), new Map(), null);
    expect(none.findings.map((f) => f.title)).toEqual(["Clinic system unavailable"]);
  });

  it("booking twice with the same key gives the same booking; another key can't take the slot", async () => {
    const { app } = await demoFetch();
    const h = { "x-api-key": "demo-key" };
    const slot = (await app.inject({ method: "GET", url: "/mock/clinic/availability?department=ct&date=2026-12-09", headers: h })).json().firstSlotId;
    const post = (key: string) => app.inject({ method: "POST", url: "/mock/clinic/bookings", headers: { ...h, "idempotency-key": key }, payload: { patientId: "1", slotId: slot } });
    const a = await post("same");
    const b = await post("same");
    expect(a.statusCode).toBe(201);
    expect(b.json()).toMatchObject({ bookingId: a.json().bookingId, replayed: true });
    expect((await post("other")).statusCode).toBe(409);
    const left = (await app.inject({ method: "GET", url: "/mock/clinic/availability?department=ct&date=2026-12-09", headers: h })).json().slots;
    expect(left.some((x: { slotId: string }) => x.slotId === slot)).toBe(false);
    expect((await app.inject({ method: "GET", url: "/mock/clinic/availability?department=ct&date=2026-12-09" })).statusCode).toBe(401);
    await app.close();
  });
});

describe("connections: credentials and checks", () => {
  const key = parseSecretKey(Buffer.alloc(32, 7).toString("base64"));

  it("encrypts, binds the connection id, and refuses without a key", () => {
    const enc = encryptSecret(key, CONN, "s3cret");
    expect(enc).toMatch(/^v1:/);
    expect(enc).not.toContain("s3cret");
    expect(decryptSecret(key, CONN, enc)).toBe("s3cret");
    expect(() => decryptSecret(key, "77777777-7777-7777-7777-777777777777", enc)).toThrow();
    expect(() => encryptSecret(null, CONN, "x")).toThrow(/not set up/);
    expect(() => parseSecretKey("c2hvcnQ=")).toThrow(/32 bytes/);
    expect(parseSecretKey("")).toBeNull();
  });

  it("checks the address, the authentication and fixed headers", () => {
    const ok = { name: "Clinic", baseUrl: "https://clinic.example/api", authType: "bearer" as const };
    expect(() => checkConnection(ok)).not.toThrow();
    expect(() => checkConnection({ ...ok, baseUrl: "http://clinic.example" })).toThrow(/HTTPS/);
    expect(() => checkConnection({ ...ok, baseUrl: "https://user:pw@clinic.example" })).toThrow(/credentials/);
    expect(() => checkConnection({ ...ok, authType: "api_key" })).toThrow(/API key/);
    expect(() => checkConnection({ ...ok, headers: { Authorization: "x" } })).toThrow(/fixed header/);
    expect(() => checkConnection({ ...ok, timeoutMs: 60000 })).toThrow(/Timeout/);
  });
});
