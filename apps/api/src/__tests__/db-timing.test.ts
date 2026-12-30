import Fastify from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";

async function load(flag: string | undefined) {
  vi.resetModules();
  if (flag === undefined) delete process.env.DB_QUERY_TIMING;
  else process.env.DB_QUERY_TIMING = flag;
  process.env.DATABASE_URL ??= "postgresql://u:p@localhost:5432/db";
  const db = await import("@campusgate/db");
  const { registerDbTiming } = await import("../services/db-timing.js");
  return { db, registerDbTiming };
}

afterEach(() => {
  delete process.env.DB_QUERY_TIMING;
});

describe("DB timing (DB_QUERY_TIMING)", () => {
  it("flag off: disabled, no hooks registered, recording outside a store is a no-op", async () => {
    const { db, registerDbTiming } = await load(undefined);
    expect(db.isDbTimingEnabled()).toBe(false);
    const app = Fastify();
    const spy = vi.spyOn(app, "addHook");
    expect(registerDbTiming(app)).toBe(false);
    expect(spy).not.toHaveBeenCalled();
    db.recordDbOperation(5); // no store: must not throw
  });

  it("flag on: counters increment inside the request context", async () => {
    const { db } = await load("1");
    expect(db.isDbTimingEnabled()).toBe(true);
    const out = await db.runWithDbTiming(async () => {
      db.recordDbOperation(2);
      db.recordDbStatement(1);
      await Promise.resolve();
      db.recordDbOperation(3);
      db.recordDbStatement(2);
      db.recordTxWait(7);
      return "x";
    });
    expect(out).toEqual({ result: "x", operations: 2, opMs: 5, txCount: 1, txWaitMs: 7, statements: 2, dbMs: 3, overlapped: false });
  });

  it("flag on: overlapping requests are flagged", async () => {
    const { db } = await load("1");
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const a = db.runWithDbTiming(() => gate);
    const b = await db.runWithDbTiming(async () => undefined);
    release();
    expect(b.overlapped).toBe(true);
    expect((await a).overlapped).toBe(true);
  });

  it("flag on: logs only route template, method and counters", async () => {
    const { db, registerDbTiming } = await load("1");
    const logs: Array<Record<string, unknown>> = [];
    const app = Fastify({
      logger: {
        level: "info",
        stream: {
          write: (s: string) => {
            const j = JSON.parse(s);
            if (j.msg === "db timing") logs.push(j);
          },
        },
      },
    });
    expect(registerDbTiming(app)).toBe(true);
    app.get("/things/:id", async () => {
      db.recordDbOperation(4);
      db.recordDbStatement(1);
      await new Promise((r) => setTimeout(r, 1));
      db.recordDbOperation(6);
      db.recordDbStatement(1);
      db.recordDbStatement(1);
      db.recordTxWait(2.5);
      return { ok: true };
    });
    await app.inject({ method: "GET", url: "/things/secret-id-123?token=abc" });
    await app.close();
    expect(logs).toHaveLength(1);
    const o = logs[0];
    expect(o.route).toBe("/things/:id");
    expect(o.method).toBe("GET");
    expect(o.operations).toBe(2);
    expect(o.opMs).toBe(10);
    expect(o.txCount).toBe(1);
    expect(o.txWaitMs).toBe(2.5);
    expect(o.statements).toBe(3);
    expect(o.dbMs).toBe(3);
    expect(o.overlapped).toBe(false);
    expect(JSON.stringify(o)).not.toMatch(/secret-id-123|token=abc/);
    const allowed = new Set([
      "level", "time", "pid", "hostname", "reqId", "msg",
      "route", "method", "operations", "opMs", "txCount", "txWaitMs", "statements", "dbMs", "overlapped",
    ]);
    expect(Object.keys(o).filter((k) => !allowed.has(k))).toEqual([]);
  });
});
