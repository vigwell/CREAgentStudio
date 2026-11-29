import { describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { isTransientDbError } from "../src/db/transient.js";
import type { Db } from "../src/db/pool.js";

describe("database waking up (Azure SQL serverless)", () => {
  it("recognises the resume and connection errors, not ordinary failures", () => {
    expect(isTransientDbError({ number: 40613, message: "Database is not currently available" })).toBe(true);
    expect(isTransientDbError({ code: "ETIMEOUT" })).toBe(true);
    expect(isTransientDbError({ code: "EREQUEST", originalError: { number: 40613 } })).toBe(true);
    expect(isTransientDbError({ number: 2627, message: "duplicate key" })).toBe(false);
    expect(isTransientDbError(new Error("boom"))).toBe(false);
    expect(isTransientDbError(undefined)).toBe(false);
  });

  it("answers 503 'starting' instead of a bare 500", async () => {
    const asleep = { request: () => ({ query: async () => { throw Object.assign(new Error("not available"), { number: 40613 }); } }) } as unknown as Db;
    const app = buildApp({ db: asleep, verifyToken: async () => { throw new Error("unused"); }, logLevel: "silent" });
    const res = await app.inject("/health");
    expect(res.statusCode).toBe(503);
    expect(res.headers["retry-after"]).toBe("5");
    expect(res.json()).toMatchObject({ error: "starting" });

    const broken = { request: () => ({ query: async () => { throw new Error("syntax"); } }) } as unknown as Db;
    const app2 = buildApp({ db: broken, verifyToken: async () => { throw new Error("unused"); }, logLevel: "silent" });
    expect((await app2.inject("/health")).statusCode).toBe(500);
    await app.close();
    await app2.close();
  });
});
