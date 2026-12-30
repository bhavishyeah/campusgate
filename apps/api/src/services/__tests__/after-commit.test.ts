import { beforeEach, describe, expect, it, vi } from "vitest";

// Real @campusgate/db withTenant on top of a fake PrismaClient: exercises the
// post-commit hook registry without a database.
const fake = vi.hoisted(() => ({ commitError: null as Error | null }));
vi.mock("@prisma/client", () => {
  class PrismaClient {
    async $transaction(fn: (tx: any) => Promise<unknown>) {
      const tx = { $executeRawUnsafe: async () => 0, marker: "tx" };
      const out = await fn(tx); // a rejection here is a rollback
      if (fake.commitError) throw fake.commitError; // failure while committing
      return out;
    }
  }
  return { PrismaClient, Prisma: {} };
});

import { withTenant } from "@campusgate/db";
import { runAfterCommit } from "../after-commit.js";
import { notifyUsers } from "../notifications.js";
import { InMemoryPushSender, setPushSender } from "../push/index.js";
import { PushDispatcher, setPushDispatcher } from "../push/dispatcher.js";
import { registerSocket, wsConnections } from "../../routes/ws.js";

beforeEach(() => {
  fake.commitError = null;
  wsConnections.clear();
});

describe("runAfterCommit with withTenant", () => {
  it("defers until the transaction has committed", async () => {
    const order: string[] = [];
    await withTenant("inst-1", async (tx) => {
      runAfterCommit(tx, () => order.push("hook"));
      order.push("body-end");
    });
    order.push("after-withTenant");
    expect(order).toEqual(["body-end", "hook", "after-withTenant"]);
  });

  it("discards hooks when the callback throws (rollback)", async () => {
    const hook = vi.fn();
    await expect(
      withTenant("inst-1", async (tx) => {
        runAfterCommit(tx, hook);
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(hook).not.toHaveBeenCalled();
  });

  it("discards hooks when the commit itself fails", async () => {
    fake.commitError = new Error("commit failed");
    const hook = vi.fn();
    await expect(withTenant("inst-1", async (tx) => void runAfterCommit(tx, hook))).rejects.toThrow("commit failed");
    expect(hook).not.toHaveBeenCalled();
  });

  it("runs immediately for a non-transaction client", () => {
    const hook = vi.fn();
    runAfterCommit({}, hook);
    expect(hook).toHaveBeenCalledTimes(1);
  });

  it("a throwing hook does not fail the committed transaction or skip later hooks", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const later = vi.fn();
    const result = await withTenant("inst-1", async (tx) => {
      runAfterCommit(tx, () => {
        throw new Error("hook");
      });
      runAfterCommit(tx, later);
      return 42;
    });
    expect(result).toBe(42);
    expect(later).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});

describe("notification fan-out is sent only after commit", () => {
  const payload = { title: "T", body: "B", type: "fees.payment.captured" };
  function fakeDb() {
    return {
      user: { findMany: vi.fn(async ({ where }: any) => where.id.in.map((id: string) => ({ id }))) },
      notification: {
        createManyAndReturn: vi.fn(async ({ data }: any) =>
          data.map((d: any, i: number) => ({ id: `n${i}`, read: false, createdAt: new Date(), ...d })),
        ),
      },
    };
  }
  let enqueue: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    setPushSender(new InMemoryPushSender());
    const d = new PushDispatcher({ sender: () => new InMemoryPushSender() });
    enqueue = vi.fn();
    (d as any).enqueue = enqueue;
    setPushDispatcher(d);
  });

  function listen(userId: string) {
    const sent: string[] = [];
    registerSocket(userId, {
      socket: { readyState: 1, send: (m: string) => sent.push(m), close: () => {} } as any,
      institutionId: "inst-1",
    });
    return sent;
  }

  it("enqueues push and WebSocket sends after the wrapping withTenant resolves", async () => {
    const sent = listen("u1");
    const db = fakeDb();
    const seen: Array<{ enqueued: number; ws: number }> = [];
    await withTenant("inst-1", async (tx) => {
      // use the real tx identity for the hook, fake delegates for the queries
      await notifyUsers("inst-1", ["u1"], payload, Object.assign(tx, db) as any);
      seen.push({ enqueued: enqueue.mock.calls.length, ws: sent.length });
    });
    expect(seen).toEqual([{ enqueued: 0, ws: 0 }]);
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(sent).toHaveLength(1);
  });

  it("never sends when the transaction rolls back", async () => {
    const sent = listen("u1");
    const db = fakeDb();
    await expect(
      withTenant("inst-1", async (tx) => {
        await notifyUsers("inst-1", ["u1"], payload, Object.assign(tx, db) as any);
        throw new Error("rollback");
      }),
    ).rejects.toThrow("rollback");
    expect(enqueue).not.toHaveBeenCalled();
    expect(sent).toHaveLength(0);
  });

  it("sends immediately when called with a plain client (no transaction)", async () => {
    const sent = listen("u1");
    await notifyUsers("inst-1", ["u1"], payload, fakeDb() as any);
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(sent).toHaveLength(1);
  });
});
