/**
 * Clinic connections (external API flow): where an API call block sends its
 * request and with which credentials. Managed by admins; any Studio user can
 * list them (without credentials) to pick one in the editor.
 */
import { randomUUID } from "node:crypto";
import sql from "mssql";
import type { Db } from "../db/pool.js";
import { withTenant } from "../db/tenant.js";
import { AppError } from "../errors.js";
import { writeAudit } from "../services/audit.js";
import type { StudioUser } from "../services/users.js";
import type { AuthType, ConnectionForCall } from "../runtime/httpCall.js";
import { decryptSecret, encryptSecret } from "./secrets.js";

export interface ConnectionInput {
  name: string;
  baseUrl: string;
  authType: AuthType;
  authName?: string | null;
  authIn?: "header" | "query";
  username?: string | null;
  /** Write-only. undefined = keep the stored one; "" = remove it. */
  secret?: string;
  headers?: Record<string, string>;
  timeoutMs?: number;
  retries?: number;
  status?: "active" | "disabled";
}

export interface ConnectionView {
  id: string;
  name: string;
  baseUrl: string;
  authType: AuthType;
  authName: string | null;
  authIn: "header" | "query";
  username: string | null;
  hasSecret: boolean;
  headers: Record<string, string>;
  timeoutMs: number;
  retries: number;
  status: "active" | "disabled";
  updatedAt: string;
}

const HEADER_RE = /^[A-Za-z0-9-]{1,60}$/;
/** Set by Studio or carried by the credential, never as a fixed header. */
const RESERVED_HEADERS = new Set(["authorization", "cookie", "host", "content-length", "content-type", "idempotency-key", "transfer-encoding", "connection"]);

export function checkConnection(c: ConnectionInput): void {
  const bad = (m: string) => {
    throw new AppError(422, "bad_connection", m);
  };
  if (!c.name?.trim() || c.name.length > 120) bad("Name is required (up to 120 characters)");
  let url: URL;
  try {
    url = new URL(c.baseUrl);
  } catch {
    return bad("The address is not a valid URL");
  }
  if (url.protocol !== "https:") bad("The address must use HTTPS");
  if (url.username || url.password) bad("Put credentials in the authentication fields, not in the address");
  if (url.search || url.hash) bad("The address can't contain ? or #; use query fields in the API call block");
  if (c.baseUrl.length > 500) bad("The address is too long");
  if (!["none", "api_key", "bearer", "basic"].includes(c.authType)) bad("Unknown authentication type");
  if (c.authType === "api_key" && !HEADER_RE.test(c.authName ?? "")) bad("Name the header or query parameter that carries the API key");
  if (c.authType === "basic" && !c.username?.trim()) bad("Basic authentication needs a user name");
  if (c.authIn && !["header", "query"].includes(c.authIn)) bad("The API key goes in a header or a query parameter");
  for (const [k, v] of Object.entries(c.headers ?? {})) {
    if (!HEADER_RE.test(k) || RESERVED_HEADERS.has(k.toLowerCase())) bad(`"${k}" can't be a fixed header`);
    if (typeof v !== "string" || v.length > 500 || /[\r\n]/.test(v)) bad(`Header "${k}": up to 500 characters on one line`);
  }
  if (Object.keys(c.headers ?? {}).length > 20) bad("At most 20 fixed headers");
  if (c.timeoutMs !== undefined && (c.timeoutMs < 1000 || c.timeoutMs > 30000)) bad("Timeout must be 1–30 seconds");
  if (c.retries !== undefined && (c.retries < 0 || c.retries > 3)) bad("Retries must be 0–3");
  if (c.secret !== undefined && c.secret.length > 4000) bad("The credential is too long");
}

const ADMINS = new Set(["admin"]);
const lower = (x: unknown) => String(x).toLowerCase();

function view(r: Record<string, unknown>): ConnectionView {
  return {
    id: lower(r.id),
    name: String(r.name),
    baseUrl: String(r.base_url),
    authType: r.auth_type as AuthType,
    authName: (r.auth_name as string) ?? null,
    authIn: (r.auth_in as "header" | "query") ?? "header",
    username: (r.username as string) ?? null,
    hasSecret: !!r.secret_enc,
    headers: JSON.parse(String(r.headers ?? "{}")),
    timeoutMs: Number(r.timeout_ms),
    retries: Number(r.retries),
    status: r.status as "active" | "disabled",
    updatedAt: new Date(r.updated_at as string).toISOString(),
  };
}

export class ConnectionService {
  constructor(
    private readonly db: Db,
    private readonly secretKey: Buffer | null,
  ) {}

  async list(user: StudioUser): Promise<ConnectionView[]> {
    return withTenant(this.db, user.tenantId, async (tx) => {
      const r = await new sql.Request(tx).query("SELECT * FROM studio.connections ORDER BY name");
      return r.recordset.map(view);
    });
  }

  async create(user: StudioUser, c: ConnectionInput): Promise<ConnectionView> {
    if (!ADMINS.has(user.role)) throw new AppError(403, "forbidden", "Only admins manage connections");
    checkConnection(c);
    const id = randomUUID();
    const secretEnc = c.authType !== "none" && c.secret ? encryptSecret(this.secretKey, id, c.secret) : null;
    if (c.authType !== "none" && !secretEnc) throw new AppError(422, "bad_connection", "Enter the credential for this authentication type");
    return withTenant(this.db, user.tenantId, async (tx) => {
      await this.write(tx, user, id, c, secretEnc, true);
      await writeAudit(tx, { tenantId: user.tenantId, userId: user.id, action: "connection.created", entityType: "connection", entityId: id, details: { name: c.name, authType: c.authType } });
      return this.getIn(tx, id);
    });
  }

  async update(user: StudioUser, id: string, c: ConnectionInput): Promise<ConnectionView> {
    if (!ADMINS.has(user.role)) throw new AppError(403, "forbidden", "Only admins manage connections");
    checkConnection(c);
    return withTenant(this.db, user.tenantId, async (tx) => {
      const cur = (await new sql.Request(tx).input("id", sql.UniqueIdentifier, id).query("SELECT secret_enc FROM studio.connections WHERE id = @id")).recordset[0];
      if (!cur) throw new AppError(404, "not_found", "Connection not found");
      let secretEnc: string | null = cur.secret_enc ?? null;
      if (c.authType === "none" || c.secret === "") secretEnc = null;
      else if (c.secret) secretEnc = encryptSecret(this.secretKey, id, c.secret);
      if (c.authType !== "none" && !secretEnc) throw new AppError(422, "bad_connection", "Enter the credential for this authentication type");
      await this.write(tx, user, id, c, secretEnc, false);
      await writeAudit(tx, {
        tenantId: user.tenantId,
        userId: user.id,
        action: "connection.updated",
        entityType: "connection",
        entityId: id,
        details: { name: c.name, authType: c.authType, status: c.status ?? "active", credentialChanged: c.secret !== undefined },
      });
      return this.getIn(tx, id);
    });
  }

  private async write(tx: sql.Transaction, user: StudioUser, id: string, c: ConnectionInput, secretEnc: string | null, insert: boolean) {
    const req = new sql.Request(tx)
      .input("id", sql.UniqueIdentifier, id)
      .input("tenant", sql.UniqueIdentifier, user.tenantId)
      .input("name", sql.NVarChar(120), c.name.trim())
      .input("url", sql.NVarChar(500), c.baseUrl.trim())
      .input("auth", sql.NVarChar(20), c.authType)
      .input("authName", sql.NVarChar(100), c.authType === "api_key" ? c.authName ?? null : null)
      .input("authIn", sql.NVarChar(10), c.authIn ?? "header")
      .input("username", sql.NVarChar(200), c.authType === "basic" ? c.username?.trim() ?? null : null)
      .input("secret", sql.NVarChar(sql.MAX), secretEnc)
      .input("headers", sql.NVarChar(sql.MAX), JSON.stringify(c.headers ?? {}))
      .input("timeout", sql.Int, c.timeoutMs ?? 10000)
      .input("retries", sql.Int, c.retries ?? 1)
      .input("status", sql.NVarChar(20), c.status ?? "active")
      .input("user", sql.UniqueIdentifier, user.id);
    try {
      await req.query(
        insert
          ? `INSERT INTO studio.connections (id, tenant_id, name, base_url, auth_type, auth_name, auth_in, username, secret_enc, headers, timeout_ms, retries, status, created_by, updated_by)
             VALUES (@id, @tenant, @name, @url, @auth, @authName, @authIn, @username, @secret, @headers, @timeout, @retries, @status, @user, @user)`
          : `UPDATE studio.connections SET name = @name, base_url = @url, auth_type = @auth, auth_name = @authName, auth_in = @authIn, username = @username,
               secret_enc = @secret, headers = @headers, timeout_ms = @timeout, retries = @retries, status = @status, updated_by = @user, updated_at = SYSUTCDATETIME()
             WHERE id = @id`,
      );
    } catch (err) {
      const num = (err as { number?: number }).number;
      if (num === 2601 || num === 2627) throw new AppError(409, "name_taken", "A connection with this name already exists");
      throw err;
    }
  }

  private async getIn(tx: sql.Transaction, id: string): Promise<ConnectionView> {
    const r = (await new sql.Request(tx).input("id", sql.UniqueIdentifier, id).query("SELECT * FROM studio.connections WHERE id = @id")).recordset[0];
    if (!r) throw new AppError(404, "not_found", "Connection not found");
    return view(r);
  }
}

/** Statuses for the compiler (id → status). */
export async function connectionStatuses(tx: sql.Transaction, ids: string[]): Promise<Map<string, { status: string }>> {
  const out = new Map<string, { status: string }>();
  for (const id of ids.filter((x) => /^[0-9a-f-]{36}$/i.test(x))) {
    const row = (await new sql.Request(tx).input("id", sql.UniqueIdentifier, id).query("SELECT status FROM studio.connections WHERE id = @id")).recordset[0];
    if (row) out.set(id.toLowerCase(), { status: row.status });
  }
  return out;
}

/** The connections a run needs, credentials decrypted for the call only. */
export async function connectionsForRun(tx: sql.Transaction, key: Buffer | null, ids: string[]): Promise<Map<string, ConnectionForCall & { status: string }>> {
  const out = new Map<string, ConnectionForCall & { status: string }>();
  for (const id of ids.filter((x) => /^[0-9a-f-]{36}$/i.test(x))) {
    const r = (await new sql.Request(tx).input("id", sql.UniqueIdentifier, id).query("SELECT * FROM studio.connections WHERE id = @id")).recordset[0];
    if (!r) continue;
    let secret: string | null = null;
    try {
      secret = r.secret_enc ? decryptSecret(key, lower(r.id), String(r.secret_enc)) : null;
    } catch {
      secret = null; // reported as "not configured" by the call
    }
    out.set(id.toLowerCase(), {
      ...view(r),
      secret,
      ...(r.secret_enc && secret === null ? { status: "credential_unavailable" } : {}),
    });
  }
  return out;
}
