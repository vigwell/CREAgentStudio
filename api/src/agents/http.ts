/**
 * HTTP / API block (external API flow, phase 1): configuration, typed outputs,
 * request building and response mapping. Shared by the compiler (checks) and
 * the engine (deterministic part of a call). The network call itself is in
 * runtime/httpCall.ts; credentials live in clinic connections, never here.
 */
import type { FieldType, OutputField } from "./blocks.js";

export type HttpMethod = "GET" | "POST";

/** One request field: a run input, an earlier block's output, or a fixed value. */
export interface HttpParam {
  name: string;
  source: "input" | "node" | "value";
  /** source "input": the run input's name (shown in Test runs). source "node": the output field. */
  field?: string;
  /** source "node": the block it comes from. */
  nodeId?: string;
  /** source "value": the fixed value. */
  value?: string;
  /** Masked in logs and run traces (e.g. ID number). */
  sensitive?: boolean;
}

export type HttpOutputType = Exclude<FieldType, "code">;

/** One typed output read from the response JSON by path (e.g. "slots", "data.slots[].time"). */
export interface HttpResponseField {
  name: string;
  path: string;
  type: HttpOutputType;
  sensitive?: boolean;
}

export interface HttpConfig {
  connectionId: string | null;
  method: HttpMethod;
  /** Path after the connection's base URL ("/availability"); never a full URL. */
  path: string;
  query: HttpParam[];
  body: HttpParam[];
  response: HttpResponseField[];
  /** Output that decides "no result" when it is missing or empty (e.g. the slot list). */
  noResultWhenEmpty?: string | null;
}

export const HTTP_PORTS = ["success", "no_result", "failed"] as const;
export const HTTP_OUTPUT_TYPES: readonly HttpOutputType[] = ["string", "number", "boolean", "date", "list", "record"];
/** Always there, whatever the mapping. */
export const HTTP_FIXED_OUTPUTS: readonly OutputField[] = [
  { name: "status", type: "number" },
  { name: "ok", type: "boolean" },
];

const NAME_RE = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;
const PATH_RE = /^[A-Za-z0-9_]+(\[\]|\[\d+\])?(\.[A-Za-z0-9_]+(\[\]|\[\d+\])?)*$/;

export function emptyHttpConfig(): HttpConfig {
  return { connectionId: null, method: "GET", path: "/", query: [], body: [], response: [], noResultWhenEmpty: null };
}

/** Typed outputs of an HTTP block: status, ok and the mapped response fields. */
export function httpOutputs(cfg: HttpConfig | null | undefined): OutputField[] {
  return [...HTTP_FIXED_OUTPUTS, ...(cfg?.response ?? []).filter((r) => NAME_RE.test(r.name)).map((r) => ({ name: r.name, type: r.type }))];
}

/** Run inputs an HTTP block asks for (source "input"). */
export function httpInputNames(cfg: HttpConfig | null | undefined): string[] {
  return [...(cfg?.query ?? []), ...(cfg?.body ?? [])].filter((p) => p.source === "input" && p.field && NAME_RE.test(p.field)).map((p) => p.field!);
}

/**
 * Problems with an HTTP block's configuration (connection and upstream checks
 * are done by the compiler, which knows the graph).
 */
export function httpConfigProblems(cfg: HttpConfig | null | undefined): string[] {
  const out: string[] = [];
  if (!cfg) return ["configure the API call"];
  if (!cfg.connectionId) out.push("choose a connection");
  if (cfg.method !== "GET" && cfg.method !== "POST") out.push("method must be GET or POST");
  const path = String(cfg.path ?? "");
  if (!path.startsWith("/") || /:\/\/|\s|\.\.|[?#]/.test(path) || path.length > 300) out.push("path must start with / and be a path only (no address, spaces, .., ? or #)");
  if (cfg.method === "GET" && (cfg.body ?? []).length) out.push("a GET request has no body; use query parameters");
  for (const [where, list] of [["query", cfg.query ?? []], ["body", cfg.body ?? []]] as const) {
    const names = new Set<string>();
    for (const p of list) {
      if (!NAME_RE.test(p.name ?? "")) out.push(`${where}: "${p.name}" is not a valid field name`);
      else if (names.has(p.name)) out.push(`${where}: "${p.name}" is used twice`);
      names.add(p.name);
      if (p.source === "input" && !NAME_RE.test(p.field ?? "")) out.push(`${where}.${p.name}: name the run input (letters, digits, _)`);
      else if (p.source === "node" && (!p.nodeId || !p.field)) out.push(`${where}.${p.name}: choose the block and its output`);
      else if (p.source === "value" && (p.value === undefined || String(p.value).length > 500)) out.push(`${where}.${p.name}: enter a fixed value (up to 500 characters)`);
      else if (!["input", "node", "value"].includes(p.source)) out.push(`${where}.${p.name}: unknown source`);
    }
  }
  const outs = new Set(HTTP_FIXED_OUTPUTS.map((o) => o.name));
  for (const r of cfg.response ?? []) {
    if (!NAME_RE.test(r.name ?? "")) out.push(`response: "${r.name}" is not a valid output name`);
    else if (outs.has(r.name)) out.push(`response: "${r.name}" is used twice or is reserved`);
    outs.add(r.name);
    if (!PATH_RE.test(r.path ?? "")) out.push(`response.${r.name}: "${r.path}" is not a valid JSON path (e.g. slots or data.slots[].time)`);
    if (!HTTP_OUTPUT_TYPES.includes(r.type)) out.push(`response.${r.name}: unknown type "${r.type}"`);
  }
  if (cfg.noResultWhenEmpty && !(cfg.response ?? []).some((r) => r.name === cfg.noResultWhenEmpty)) out.push(`"no result" must use one of the response outputs`);
  return out;
}

// ------------------------------------------------------------ JSON paths and typing

/** Value at a path: "a.b", "a[0].b", "a[].b" (a list of b). undefined = not there. */
export function readPath(root: unknown, path: string): unknown {
  let cur: unknown[] = [root];
  let many = false;
  for (const part of path.split(".")) {
    const m = /^([A-Za-z0-9_]+)(\[\]|\[(\d+)\])?$/.exec(part);
    if (!m) return undefined;
    const next: unknown[] = [];
    for (const c of cur) {
      const v = c && typeof c === "object" && !Array.isArray(c) ? (c as Record<string, unknown>)[m[1]] : undefined;
      if (m[2] === "[]") {
        if (Array.isArray(v)) next.push(...v);
        many = true;
      } else if (m[3] !== undefined) {
        if (Array.isArray(v)) next.push(v[Number(m[3])]);
      } else next.push(v);
    }
    cur = next;
  }
  if (many) return cur.filter((v) => v !== undefined);
  return cur[0];
}

/** The value as the declared type; undefined = can't be read as that type (unknown). */
export function asType(v: unknown, type: HttpOutputType): unknown {
  if (v === undefined || v === null) return undefined;
  switch (type) {
    case "string":
      return typeof v === "string" || typeof v === "number" || typeof v === "boolean" ? String(v) : undefined;
    case "number": {
      const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
      return Number.isFinite(n) ? n : undefined;
    }
    case "boolean":
      return typeof v === "boolean" ? v : v === "true" ? true : v === "false" ? false : undefined;
    case "date":
      return typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v) && !Number.isNaN(Date.parse(v)) ? v : undefined;
    case "list":
      return Array.isArray(v) ? v : undefined;
    case "record":
      return v && typeof v === "object" && !Array.isArray(v) ? v : undefined;
  }
}

export function isEmptyValue(v: unknown): boolean {
  return v === undefined || v === null || (typeof v === "string" && !v.trim()) || (Array.isArray(v) && v.length === 0);
}

// ------------------------------------------------------------ masking (logs and traces)

const MASK = "*****";

/** "123456789" → "*****6789"; short or non-text values are fully masked. */
export function maskValue(v: unknown): string {
  const s = typeof v === "string" || typeof v === "number" ? String(v) : "";
  return s.length >= 8 ? `${MASK}${s.slice(-4)}` : MASK;
}

/** A copy with the given keys masked at any depth; long text and big lists are cut. */
export function maskJson(v: unknown, keys: Set<string>, depth = 0): unknown {
  if (depth > 6) return "…";
  if (Array.isArray(v)) {
    const items = v.slice(0, 50).map((x) => maskJson(x, keys, depth + 1));
    return v.length > 50 ? [...items, `… ${v.length - 50} more`] : items;
  }
  if (v && typeof v === "object") {
    return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, keys.has(k.toLowerCase()) ? maskValue(x) : maskJson(x, keys, depth + 1)]));
  }
  if (typeof v === "string" && v.length > 500) return `${v.slice(0, 500)}…`;
  return v;
}

/** Field names to mask for a block: its sensitive request fields and outputs, plus common credential names. */
export function sensitiveKeys(cfg: HttpConfig): Set<string> {
  const keys = new Set(["password", "secret", "token", "access_token", "apikey", "api_key", "authorization"]);
  for (const p of [...cfg.query, ...cfg.body]) if (p.sensitive) keys.add(p.name.toLowerCase());
  for (const r of cfg.response) if (r.sensitive) keys.add(r.path.split(".").pop()!.replace(/\[.*\]$/, "").toLowerCase());
  return keys;
}
