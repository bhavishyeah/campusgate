import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ queryRaw: vi.fn(), tenants: [] as string[], txCalls: [] as string[] }));
vi.mock("@campusgate/db", () => {
  const deep: any = new Proxy(() => undefined, { get: () => deep, apply: () => undefined });
  return {
    privilegedPrisma: deep,
    prisma: deep,
    Prisma: {},
    withTenant: (institutionId: string, fn: any) => {
      h.tenants.push(institutionId);
      const tx = new Proxy(
        { $queryRaw: h.queryRaw },
        {
          get: (t: any, k: string) => {
            if (k in t) return t[k];
            h.txCalls.push(String(k));
            return deep;
          },
        },
      );
      return fn(tx);
    },
  };
});
vi.mock("../../middleware/auth.js", () => ({
  authenticate: async (request: any) => {
    request.user = { userId: "admin-1", institutionId: "inst-1", role: "ADMIN" };
    request.tenant = { institutionId: "inst-1" };
  },
}));
vi.mock("../../services/authz-engine.js", () => ({
  requirePermission: () => async () => undefined,
  requireModuleActive: () => async () => undefined,
}));
import { adminRoutes } from "../admin.js";

const row = {
  totalStudents: 10,
  totalHods: 2,
  totalGuards: 3,
  totalGates: 4,
  todayExits: 5,
  todayReturns: 6,
  currentlyOutside: 7,
  pendingApprovals: 8,
  pendingRegistrations: 9,
};

beforeEach(() => {
  h.queryRaw.mockReset();
  h.tenants.length = 0;
  h.txCalls.length = 0;
});

describe("GET /api/admin/stats (one merged statement)", () => {
  it("returns the nine counts as plain numbers under the same keys", async () => {
    h.queryRaw.mockResolvedValue([row]);
    const app = Fastify();
    await app.register(adminRoutes, { prefix: "/api/admin" });
    const res = await app.inject({ method: "GET", url: "/api/admin/stats" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual(row);
    expect(Object.values(res.json()).every((v) => typeof v === "number")).toBe(true);
  });

  it("issues exactly one statement, in the caller's tenant, with institutionId and today bound", async () => {
    h.queryRaw.mockResolvedValue([row]);
    const app = Fastify();
    await app.register(adminRoutes, { prefix: "/api/admin" });
    await app.inject({ method: "GET", url: "/api/admin/stats" });
    expect(h.tenants).toEqual(["inst-1"]);
    expect(h.queryRaw).toHaveBeenCalledTimes(1);
    expect(h.txCalls).toEqual([]);
    const [strings, ...values] = h.queryRaw.mock.calls[0];
    const sql = (strings as string[]).join("?");
    const today = values.find((v) => v instanceof Date) as Date;
    expect(today.getHours()).toBe(0);
    expect(today.getMinutes()).toBe(0);
    expect(values.filter((v) => typeof v === "string").every((v) => v === "inst-1")).toBe(true);
    // every one of the nine sub-selects is institution scoped (users/gates directly, the rest through users)
    expect(values.filter((v) => v === "inst-1")).toHaveLength(9);
    expect(sql).not.toMatch(/inst-1/);
    expect((sql.match(/"institutionId" = \?|u\."institutionId" = \?/g) ?? []).length).toBe(9);
  });
});