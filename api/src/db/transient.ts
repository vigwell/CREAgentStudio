/**
 * Database errors that pass on their own. The Studio database is Azure SQL
 * serverless: after a quiet period it pauses, and the first requests while it
 * resumes fail with "database not currently available" (40613) or time out.
 * Callers answer these with 503 so the web app can wait and retry.
 */
const TRANSIENT_NUMBERS = new Set([40613, 40197, 40501, 49918, 49919, 49920, 10928, 10929, 4060, 4221]);
const TRANSIENT_CODES = new Set(["ETIMEOUT", "ESOCKET", "ECONNCLOSED", "ECONNRESET", "ENOTOPEN"]);

export function isTransientDbError(err: unknown): boolean {
  for (let e = err as { number?: number; code?: string; originalError?: unknown; cause?: unknown } | undefined, depth = 0; e && depth < 4; depth++) {
    if (typeof e.number === "number" && TRANSIENT_NUMBERS.has(e.number)) return true;
    if (typeof e.code === "string" && TRANSIENT_CODES.has(e.code)) return true;
    e = (e.originalError ?? e.cause) as typeof e;
  }
  return false;
}
