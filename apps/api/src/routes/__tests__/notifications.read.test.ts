import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";

interface Row {
  id: string;
  userId: string;
  institutionId: string;
  read: boolean;
  createdAt: Date;
}
const store = vi.hoisted(() => ({
  rows: [] as any[],
  lastOrderBy: undefined as unknown,
  afterUpdate: null as null | (() => void),
  queries: 0,
}));

vi.mock("@campusgate/db", () => {
  // Tenant isolation is simulated like RLS: a tx only sees rows of its institution.
  const makeTx = (institutionId: string) => {
    const visible = () => store.rows.filter((r: Row) => r.institutionId === institutionId);
    const match = (r: Row, where: any) =>
      (where.id === undefined || r.id === where.id) &&
      (where.userId === undefined || r.userId === where.userId) &&
      (where.read === undefined || r.read === where.read);
    return {
      noticeRecipient: {
        updateMany: async ({ where, data }: any) => {
          const hit = store.recipients.filter(
            (r: any) =>
              r.institutionId === institutionId &&
              r.institutionId === where.institutionId &&
              r.userId === where.userId &&
              (where.notificationId === undefined || r.notificationId === where.notificationId) &&
              (where.readAt === null ? r.readAt === null : true),
          );
          hit.forEach((r: any) => Object.assign(r, data));
          return { count: hit.length };
        },
      },
      notification: {
        groupBy: async ({ where }: any) => {
          store.queries++;
          const hit = visible().filter((r: Row) => match(r, where));
          return [true, false]
            .map((read) => ({ read, _count: { _all: hit.filter((r: Row) => r.read === read).length } }))
            .filter((g) => g._count._all > 0);
        },
        findMany: async ({ where, orderBy, skip = 0, take }: any) => {
          store.queries++;
          store.lastOrderBy = orderBy;
          const list = visible().filter((r: Row) => match(r, where));
          const sorted = [...list].sort(
            (a: Row, b: Row) => b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0),
          );
          return sorted.slice(skip, skip + take);
        },
        count: async ({ where }: any) => (store.queries++, visible()).filter((r: Row) => match(r, where)).length,
        updateMany: async ({ where, data }: any) => {
          const hit = visible().filter((r: Row) => match(r, where));
          hit.forEach((r: Row) => Object.assign(r, data));
          store.afterUpdate?.();
          return { count: hit.length };
        },
      },
    };
  };
  return { withTenant: (inst: string, fn: any) => fn(makeTx(inst)) };
});

vi.mock("../../middleware/auth.js", () => ({
  authenticate: async (request: any, reply: any) => {
    const who = request.headers["x-test-user"];
    if (!who) return reply.status(401).send({ error: "Unauthorized" });
    const [userId, institutionId = "inst-1"] = String(who).split("@");
    request.user = { userId, institutionId, role: "STUDENT" };
    request.tenant = { institutionId };
  },
}));

import { notificationRoutes } from "../notifications.js";

async function makeApp() {
  const app = Fastify();
  await app.register(notificationRoutes, { prefix: "/api/notifications" });
  return app;
}
type App = Awaited<ReturnType<typeof makeApp>>;
const call = (app: App, method: any, url: string, user: string) =>
  app.inject({ method, url: `/api/notifications${url}`, headers: { "x-test-user": user } });

const T0 = new Date(2026, 5, 1, 12, 0, 0);
const row = (id: string, userId: string, over: Partial<Row> = {}): Row => ({
  id,
  userId,
  institutionId: "inst-1",
  read: false,
  createdAt: T0,
  ...over,
});

let app: App;
beforeEach(async () => {
  store.rows = [];
  store.lastOrderBy = undefined;
  store.afterUpdate = null;
  store.queries = 0;
  store.recipients = [];
  app = await makeApp();
});

describe("POST /:id/read", () => {
  it("marks the caller's notification read and returns the remaining unread count", async () => {
    store.rows = [row("a", "u1"), row("b", "u1")];
    const r = await call(app, "POST", "/a/read", "u1");
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ success: true, unreadCount: 1 });
    expect(store.rows.find((x: Row) => x.id === "a").read).toBe(true);
  });

  it("returns 404 for another user's notification and leaves it unread", async () => {
    store.rows = [row("a", "u2")];
    expect((await call(app, "POST", "/a/read", "u1")).statusCode).toBe(404);
    expect(store.rows[0].read).toBe(false);
  });

  it("returns 404 for a notification of another tenant", async () => {
    store.rows = [row("a", "u1", { institutionId: "inst-2" })];
    expect((await call(app, "POST", "/a/read", "u1")).statusCode).toBe(404);
    expect(store.rows[0].read).toBe(false);
  });

  it("is idempotent: reading twice succeeds with the same count", async () => {
    store.rows = [row("a", "u1"), row("b", "u1")];
    const first = (await call(app, "POST", "/a/read", "u1")).json();
    const second = await call(app, "POST", "/a/read", "u1");
    expect(second.statusCode).toBe(200);
    expect(second.json()).toEqual(first);
  });
});

describe("POST /read-all", () => {
  it("only touches the caller and returns the real unread count", async () => {
    store.rows = [row("a", "u1"), row("b", "u1"), row("c", "u1", { read: true }), row("d", "u2"), row("e", "u1", { institutionId: "inst-2" })];
    const r = await call(app, "POST", "/read-all", "u1");
    expect(r.json()).toEqual({ success: true, updated: 2, unreadCount: 0 });
    expect(store.rows.find((x: Row) => x.id === "d").read).toBe(false);
    expect(store.rows.find((x: Row) => x.id === "e").read).toBe(false);
  });

  it("reports unread rows that arrive during the call instead of a hard-coded 0", async () => {
    store.rows = [row("a", "u1")];
    // a notification is inserted right after the update statement ran
    store.afterUpdate = () => store.rows.push(row("late", "u1"));
    const r = await call(app, "POST", "/read-all", "u1");
    expect(r.json()).toEqual({ success: true, updated: 1, unreadCount: 1 });
  });
  it("second call is a no-op with zero updated", async () => {
    store.rows = [row("a", "u1")];
    await call(app, "POST", "/read-all", "u1");
    expect((await call(app, "POST", "/read-all", "u1")).json()).toEqual({ success: true, updated: 0, unreadCount: 0 });
  });
});

describe("GET /", () => {
  it("orders by createdAt desc then id desc and pages without duplicates when createdAt ties", async () => {
    store.rows = Array.from({ length: 7 }, (_, i) => row(`n${i}`, "u1")); // identical createdAt
    const page = async (p: number) =>
      (await call(app, "GET", `/?page=${p}&limit=3`, "u1")).json().notifications.map((n: Row) => n.id);
    const all = [...(await page(1)), ...(await page(2)), ...(await page(3))];
    expect(store.lastOrderBy).toEqual([{ createdAt: "desc" }, { id: "desc" }]);
    expect(all).toEqual(["n6", "n5", "n4", "n3", "n2", "n1", "n0"]);
    expect(new Set(all).size).toBe(7);
  });

  it("unreadOnly lists only unread rows of the caller and always reports the full unread count", async () => {
    store.rows = [row("a", "u1"), row("b", "u1", { read: true }), row("c", "u2")];
    const j = (await call(app, "GET", "/?unreadOnly=true", "u1")).json();
    expect(j.notifications.map((n: Row) => n.id)).toEqual(["a"]);
    expect(j.unreadCount).toBe(1);
    expect(j.pagination.total).toBe(1);
    const all = (await call(app, "GET", "/", "u1")).json();
    expect(all.notifications.map((n: Row) => n.id).sort()).toEqual(["a", "b"]);
    expect(all.unreadCount).toBe(1);
  });

  it("list endpoint issues one query per independent need", async () => {
    store.rows = [row("a", "u1"), row("b", "u1", { read: true })];
    const j = (await call(app, "GET", "/", "u1")).json();
    expect(j.pagination.total).toBe(2);
    expect(j.unreadCount).toBe(1);
    expect(store.queries).toBe(2);
  });
  it("GET /unread-count counts only the caller's unread rows", async () => {
    store.rows = [row("a", "u1"), row("b", "u1", { read: true }), row("c", "u2")];
    expect((await call(app, "GET", "/unread-count", "u1")).json()).toEqual({ unreadCount: 1 });
  });
});

describe("notice board read state", () => {
  const rec = (id: string, userId: string, over: any = {}) => ({
    id,
    userId,
    institutionId: "inst-1",
    notificationId: null as string | null,
    readAt: null as Date | null,
    ...over,
  });
  const byId = (id: string) => store.recipients.find((r: any) => r.id === id);

  it("read-all sets readAt only for the caller's unread recipients in the same tenant", async () => {
    const earlier = new Date(2026, 0, 1);
    store.rows = [row("a", "u1")];
    store.recipients = [
      rec("r1", "u1"),
      rec("r2", "u1", { readAt: earlier }),
      rec("r3", "u2"),
      rec("r4", "u1", { institutionId: "inst-2" }),
    ];
    expect((await call(app, "POST", "/read-all", "u1")).json()).toEqual({ success: true, updated: 1, unreadCount: 0 });
    expect(byId("r1").readAt).toBeInstanceOf(Date);
    expect(byId("r2").readAt).toBe(earlier);
    expect(byId("r3").readAt).toBeNull();
    expect(byId("r4").readAt).toBeNull();
  });

  it("marking one notification read sets readAt only on its linked recipient", async () => {
    store.rows = [row("a", "u1"), row("b", "u1")];
    store.recipients = [rec("r1", "u1", { notificationId: "a" }), rec("r2", "u1", { notificationId: "b" })];
    expect((await call(app, "POST", "/a/read", "u1")).statusCode).toBe(200);
    expect(byId("r1").readAt).toBeInstanceOf(Date);
    expect(byId("r2").readAt).toBeNull();
  });

  it("another user's notification id changes no recipient", async () => {
    store.rows = [row("a", "u2")];
    store.recipients = [rec("r1", "u2", { notificationId: "a" })];
    expect((await call(app, "POST", "/a/read", "u1")).statusCode).toBe(404);
    expect(byId("r1").readAt).toBeNull();
  });
});
