/**
 * Connection credentials at rest: AES-256-GCM with a key from the
 * CONNECTION_SECRET_KEY app setting (32 bytes, base64). The connection id is
 * bound in, so an encrypted value can't be moved to another connection.
 */
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { AppError } from "../errors.js";

export function parseSecretKey(raw: string | undefined | null): Buffer | null {
  if (!raw || !raw.trim()) return null;
  const key = Buffer.from(raw.trim(), "base64");
  if (key.length !== 32) throw new Error("CONNECTION_SECRET_KEY must be 32 bytes, base64-encoded");
  return key;
}

function need(key: Buffer | null): Buffer {
  if (!key) throw new AppError(503, "secrets_not_configured", "Storing connection credentials is not set up (CONNECTION_SECRET_KEY)");
  return key;
}

export function encryptSecret(key: Buffer | null, connectionId: string, secret: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", need(key), iv);
  c.setAAD(Buffer.from(connectionId.toLowerCase()));
  const body = Buffer.concat([c.update(secret, "utf8"), c.final()]);
  return `v1:${Buffer.concat([iv, c.getAuthTag(), body]).toString("base64")}`;
}

export function decryptSecret(key: Buffer | null, connectionId: string, stored: string): string {
  if (!stored.startsWith("v1:")) throw new AppError(500, "secret_format", "Unknown credential format");
  const raw = Buffer.from(stored.slice(3), "base64");
  const d = createDecipheriv("aes-256-gcm", need(key), raw.subarray(0, 12));
  d.setAAD(Buffer.from(connectionId.toLowerCase()));
  d.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString("utf8");
}
