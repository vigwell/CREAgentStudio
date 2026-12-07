/**
 * The network part of an API call block: one request through a clinic
 * connection, with timeout, retries and safety checks. Credentials are added
 * here and never recorded; the record keeps the call with sensitive fields
 * masked (see agents/http.ts).
 */
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { maskJson, sensitiveKeys, type HttpConfig } from "../agents/http.js";
import type { HttpCallRecord, HttpCallResult, HttpRequestSpec } from "./engine.js";

export type AuthType = "none" | "api_key" | "bearer" | "basic";

/** A clinic connection with its credential decrypted (in memory only, for the call). */
export interface ConnectionForCall {
  id: string;
  name: string;
  baseUrl: string;
  authType: AuthType;
  /** api_key: header or query parameter name. */
  authName: string | null;
  authIn: "header" | "query";
  username: string | null;
  secret: string | null;
  headers: Record<string, string>;
  timeoutMs: number;
  retries: number;
}

export interface CallDeps {
  fetch?: typeof fetch;
  /** Host → its addresses (to refuse internal addresses). */
  resolve?: (host: string) => Promise<string[]>;
  sleep?: (ms: number) => Promise<void>;
}

export const MAX_RESPONSE_BYTES = 1_000_000;
const RETRY_STATUS = new Set([429, 502, 503, 504]);

/** Loopback, private, link-local and other non-public addresses. */
export function isInternalAddress(ip: string): boolean {
  const v = ip.toLowerCase();
  if (v.startsWith("::ffff:")) return isInternalAddress(v.slice(7));
  if (isIP(v) === 4) {
    const [a, b] = v.split(".").map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a >= 224;
  }
  if (isIP(v) === 6) return v === "::" || v === "::1" || v.startsWith("fc") || v.startsWith("fd") || v.startsWith("fe8") || v.startsWith("fe9") || v.startsWith("fea") || v.startsWith("feb");
  return true;
}

async function defaultResolve(host: string): Promise<string[]> {
  return (await lookup(host, { all: true })).map((a) => a.address);
}

/** The request URL: the connection's address + the block's path (+ query). */
export function requestUrl(conn: ConnectionForCall, req: HttpRequestSpec): URL {
  const base = new URL(conn.baseUrl);
  const url = new URL(base.origin + base.pathname.replace(/\/+$/, "") + req.path);
  for (const [k, v] of Object.entries(req.query)) url.searchParams.set(k, v);
  return url;
}

export async function callConnection(
  conn: ConnectionForCall,
  req: HttpRequestSpec,
  cfg: HttpConfig,
  opts: { idempotencyKey: string; timeLeftMs: number; deps?: CallDeps },
): Promise<HttpCallResult> {
  const deps = opts.deps ?? {};
  const doFetch = deps.fetch ?? fetch;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const started = Date.now();
  const keys = sensitiveKeys(cfg);
  const record: HttpCallRecord = {
    nodeId: req.nodeId,
    connection: conn.name,
    method: req.method,
    path: req.path,
    query: maskJson(req.query, keys) as Record<string, unknown>,
    body: req.body ? maskJson(req.body, keys) : null,
    status: null,
    ms: 0,
    attempts: 0,
    result: "ok",
  };
  const fail = (result: string, error: string, status: number | null = null): HttpCallResult => {
    record.result = result;
    record.error = error;
    record.status = status;
    record.ms = Date.now() - started;
    return { status, json: undefined, error, record };
  };

  let url: URL;
  try {
    url = requestUrl(conn, req);
  } catch {
    return fail("blocked", "The connection address is not valid");
  }
  if (url.protocol !== "https:") return fail("blocked", "Only HTTPS addresses are allowed");
  if (url.origin !== new URL(conn.baseUrl).origin) return fail("blocked", "The path leaves the connection's address");
  try {
    const host = url.hostname.replace(/^\[|\]$/g, "");
    const addresses = isIP(host) ? [host] : await (deps.resolve ?? defaultResolve)(host);
    if (!addresses.length || addresses.some(isInternalAddress)) return fail("blocked", "The address is internal or private; calls go only to public addresses");
  } catch {
    return fail("network", "The address could not be resolved");
  }

  const headers: Record<string, string> = { Accept: "application/json", ...conn.headers };
  if (conn.authType === "api_key" && conn.secret && conn.authName) {
    if (conn.authIn === "query") url.searchParams.set(conn.authName, conn.secret);
    else headers[conn.authName] = conn.secret;
  } else if (conn.authType === "bearer" && conn.secret) headers.Authorization = `Bearer ${conn.secret}`;
  else if (conn.authType === "basic" && conn.secret) headers.Authorization = `Basic ${Buffer.from(`${conn.username ?? ""}:${conn.secret}`).toString("base64")}`;
  let body: string | undefined;
  if (req.method === "POST") {
    headers["Content-Type"] = "application/json";
    // The same key on a retry: the API can tell it apart from a second booking.
    headers["Idempotency-Key"] = opts.idempotencyKey;
    body = JSON.stringify(req.body ?? {});
  }

  const maxAttempts = 1 + Math.max(0, Math.min(conn.retries, 3));
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    record.attempts = attempt;
    const left = opts.timeLeftMs - (Date.now() - started);
    if (left < 500) return fail("timeout", "No time left for the call");
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), Math.min(conn.timeoutMs, left));
    let res: Response;
    try {
      res = await doFetch(url, { method: req.method, headers, body, redirect: "manual", signal: ctrl.signal });
    } catch (err) {
      clearTimeout(timer);
      const timedOut = ctrl.signal.aborted;
      // A POST is repeated only when it never reached the server (not after a timeout).
      const canRetry = attempt < maxAttempts && (req.method === "GET" || !timedOut);
      if (canRetry) {
        await sleep(300 * attempt);
        continue;
      }
      return fail(timedOut ? "timeout" : "network", timedOut ? `No answer within ${Math.round(Math.min(conn.timeoutMs, left) / 1000)} s` : `Connection failed (${(err as Error).name})`);
    }
    let text: string;
    try {
      const len = Number(res.headers.get("content-length") ?? 0);
      if (len > MAX_RESPONSE_BYTES) return fail("too_large", "The response is larger than 1 MB", res.status);
      text = await res.text();
    } catch {
      clearTimeout(timer);
      return fail("network", "The response could not be read", res.status);
    } finally {
      clearTimeout(timer);
    }
    if (text.length > MAX_RESPONSE_BYTES) return fail("too_large", "The response is larger than 1 MB", res.status);
    if (RETRY_STATUS.has(res.status) && req.method === "GET" && attempt < maxAttempts) {
      await sleep(300 * attempt);
      continue;
    }
    let json: unknown;
    if (text.trim()) {
      try {
        json = JSON.parse(text);
      } catch {
        json = undefined;
      }
    }
    record.status = res.status;
    record.ms = Date.now() - started;
    if (json !== undefined) record.response = maskJson(json, keys);
    if (res.status >= 300 && res.status < 400) return fail("http_error", "Redirects are not followed", res.status);
    if (res.status < 200 || res.status >= 300) {
      record.result = "http_error";
      // 404 = nothing found ("no result"); anything else fails the call.
      return { status: res.status, json, ...(res.status === 404 ? {} : { error: `HTTP ${res.status}` }), record };
    }
    if (text.trim() && json === undefined && cfg.response.length) return fail("bad_json", "The response is not valid JSON", res.status);
    return { status: res.status, json, record };
  }
  return fail("network", "The call failed");
}
