/**
 * CORS for the routes other Medilis web apps call from the browser: the public
 * run API and the scanned-referral reader. Only listed origins; bearer tokens
 * (no cookies), so credentials are never allowed.
 */
import type { FastifyReply, FastifyRequest } from "fastify";

const PATHS = ["/public/", "/referrals/text"];

export function corsHook(origins: string[], prefix: string) {
  const allowed = new Set(origins.map((o) => o.replace(/\/+$/, "").toLowerCase()));
  return async (req: FastifyRequest, reply: FastifyReply) => {
    const path = req.url.split("?")[0];
    if (!PATHS.some((p) => path.startsWith(prefix + p))) return;
    const origin = String(req.headers.origin ?? "");
    if (!origin || !allowed.has(origin.toLowerCase())) return;
    reply.header("Access-Control-Allow-Origin", origin);
    reply.header("Vary", "Origin");
    if (req.method === "OPTIONS") {
      reply
        .header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        .header("Access-Control-Allow-Headers", "Authorization, Content-Type")
        .header("Access-Control-Max-Age", "600")
        .code(204)
        .send();
    }
  };
}

/** CRE_WEB_ORIGINS: comma-separated origins. */
export function parseOrigins(v: string | undefined): string[] {
  return (v ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => /^https?:\/\/[^/\s]+$/i.test(s));
}
