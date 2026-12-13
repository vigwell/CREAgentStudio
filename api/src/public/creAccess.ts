/**
 * Who may run agents from CRE: the CRE users with the AI_AGENTS_USE permission
 * (Vigen, 13 Dec: CRE's role "AI Agent User", given in the BackOffice to the
 * selected hospital IT users), and CRE admins. CRE is the one source of truth:
 * the same check CRE web makes to show its Agents area, read from CRE's
 * TokenValidation/Validate with the user's own token.
 */
import { createHash } from "node:crypto";

export const AGENTS_PERMISSION = "AI_AGENTS_USE";
const RUN_PERMISSIONS = new Set([AGENTS_PERMISSION, "AI_AGENTS_MANAGE"]);

export interface CreAccessClient {
  canRunAgents(token: string): Promise<boolean>;
}

/** CRE replies { success, user: { isAdmin, permissions[] } } (camel or Pascal case). AI_AGENTS_MANAGE (authoring) also runs. */
export function allowedByValidate(body: unknown): boolean {
  const b = (body ?? {}) as Record<string, unknown>;
  if ((b.success ?? b.Success) === false) return false;
  const user = (b.user ?? b.User ?? (b.payload as Record<string, unknown> | undefined)?.user) as Record<string, unknown> | undefined;
  if (!user) return false;
  if ((user.isAdmin ?? user.IsAdmin) === true) return true;
  const perms = user.permissions ?? user.Permissions;
  return Array.isArray(perms) && perms.some((p) => RUN_PERMISSIONS.has(String(p).toUpperCase()));
}

export function createCreAccessClient(opts: { baseUrl: string; cacheMs?: number; fetchImpl?: typeof fetch }): CreAccessClient {
  const base = opts.baseUrl.replace(/\/+$/, "");
  const doFetch = opts.fetchImpl ?? fetch;
  const ttl = opts.cacheMs ?? 60_000;
  // Keyed by a hash of the token: one CRE call per sign-in per minute; the token itself is never kept.
  const cache = new Map<string, { ok: boolean; until: number }>();
  return {
    async canRunAgents(token) {
      const key = createHash("sha256").update(token).digest("hex");
      const hit = cache.get(key);
      if (hit && hit.until > Date.now()) return hit.ok;
      let ok = false;
      try {
        const res = await doFetch(`${base}/api/TokenValidation/Validate`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10_000) });
        ok = res.ok && allowedByValidate(await res.json());
      } catch {
        // CRE not reachable: no access (never open by default). Not cached, so the next call retries.
        return false;
      }
      if (cache.size > 5000) cache.clear();
      cache.set(key, { ok, until: Date.now() + ttl });
      return ok;
    },
  };
}
