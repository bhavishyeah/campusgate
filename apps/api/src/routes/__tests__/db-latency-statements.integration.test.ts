/**
 * LIVE (TEST project): statement counts and behaviour of the db-latency item 5 handlers.
 * Real Postgres under RLS (campass_app) through withTenant; only authenticate and the
 * permission gates are replaced so the handlers run as a chosen tenant user. Counts are
 * Prisma "query" events (DB_QUERY_TIMING) per call, measured against the previous query
 * shapes replayed in this file ("before"), on whatever pooler mode the .env.test uses.
 */
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { adminClient, cleanup, disconnect, seedBothTenants, seeded } from "./helpers/tenant-escape-setup.js";

const who = vi.hoisted(() => ({ userId: "", institutionId: "", role: "ADMIN" }));
vi.mock("../../middleware/auth.js", () => ({
  authenticate: async (request: any) => {
    request.user = { ...who };
    request.tenant = { institutionId: who.institutionId };
  },
}));
vi.mock("../../services/authz-engine.js", () => ({
  requirePermission: () => async () => undefined,
  requireModuleActive: () => async () => undefined,
}));

const report: Record<string, { before?: number; after: number }> = {};
let db: typeof import("@campusgate/db");
let app: ReturnType<typeof Fastify>;
const createdNotificationIds: string[] = [];

const measure = <T>(fn: () => Promise<T>) => db.runWithDbTiming(fn);

async function legacyStats(institutionId: string) {
  const today = new Date(new Date().setHours(0, 0, 0, 0));
  const [totalStudents, totalHods, totalGuards, totalGates, todayExits, todayReturns, currentlyOutside, pendingApprovals, pendingRegistrations] =
    await db.withTenant(institutionId, (tx) =>
      Promise.all([
        tx.user.count({ where: { institutionId, role: "STUDENT", accountStatus: "ACTIVE" } }),
        tx.user.count({ where: { institutionId, role: "HOD", accountStatus: "ACTIVE" } }),
        tx.user.count({ where: { institutionId, role: "GUARD", accountStatus: "ACTIVE" } }),
        tx.gate.count({ where: { institutionId, isActive: true } }),
        tx.gateEvent.count({ where: { eventType: "EXIT", timestamp: { gte: today }, pass: { student: { user: { institutionId } } } } }),
        tx.gateEvent.count({ where: { eventType: "RETURN", timestamp: { gte: today }, pass: { student: { user: { institutionId } } } } }),
        tx.gatePass.count({ where: { status: "OUTSIDE", student: { user: { institutionId } } } }),
        tx.gatePass.count({ where: { status: "PENDING", student: { user: { institutionId } } } }),
        tx.user.count({ where: { institutionId, accountStatus: "PENDING_APPROVAL" } }),
      ]),
    );
  return { totalStudents, totalHods, totalGuards, totalGates, todayExits, todayReturns, currentlyOutside, pendingApprovals, pendingRegistrations };
}

beforeAll(async () => {
  process.env.DB_QUERY_TIMING = "1";
  db = await import("@campusgate/db");
  expect(db.isDbTimingEnabled()).toBe(true);
  await seedBothTenants();
  const A = seeded.A!;
  await adminClient.gatePass.update({
    where: { id: A.gatePassId },
    data: { status: "APPROVED", qrToken: `QR_${A.gatePassId}`, qrExpiresAt: new Date(Date.now() + 3_600_000) },
  });
  const { adminRoutes } = await import("../admin.js");
  const { guardRoutes } = await import("../guard.js");
  const { studentRoutes } = await import("../student.js");
  const { notificationRoutes } = await import("../notifications.js");
  app = Fastify();
  await app.register(adminRoutes, { prefix: "/api/admin" });
  await app.register(guardRoutes, { prefix: "/api/guard" });
  await app.register(studentRoutes, { prefix: "/api/student" });
  await app.register(notificationRoutes, { prefix: "/api/notifications" });
}, 600_000);

afterAll(async () => {
  if (createdNotificationIds.length) {
    await adminClient.notification.deleteMany({ where: { id: { in: createdNotificationIds } } }).catch(() => undefined);
  }
  writeFileSync(join(tmpdir(), "db-latency-statements.json"), JSON.stringify(report, null, 2));
  await cleanup();
  await disconnect();
}, 600_000);

describe("db-latency item 5 on the live TEST database", () => {
  it("GET /api/admin/stats: same numbers as the nine counts, fewer statements, no cross-tenant counts", async () => {
    for (const key of ["A", "B"] as const) {
      const t = seeded[key]!;
      Object.assign(who, { userId: t.userId, institutionId: t.institutionId, role: "ADMIN" });
      const before = await measure(() => legacyStats(t.institutionId));
      const after = await measure(() => app.inject({ method: "GET", url: "/api/admin/stats" }));
      expect(after.result.statusCode).toBe(200);
      expect(after.result.json()).toEqual(JSON.parse(JSON.stringify(before.result)));
      expect(after.statements).toBeLessThan(before.statements);
      if (key === "A") report["/api/admin/stats"] = { before: before.statements, after: after.statements };
    }
  });

  it("POST /api/guard/verify: valid response, fewer statements than the old include tree", async () => {
    const A = seeded.A!;
    Object.assign(who, { userId: A.userId, institutionId: A.institutionId, role: "GUARD" });
    const qrToken = `QR_${A.gatePassId}`;
    const before = await measure(() =>
      db.withTenant(A.institutionId, (tx) =>
        tx.gatePass.findFirst({
          where: { qrToken, student: { user: { institutionId: A.institutionId } } },
          include: { student: { include: { department: true } }, reason: true, approvedBy: true, gateEvents: { include: { gate: true } } },
        }),
      ),
    );
    expect(before.result).not.toBeNull();
    const after = await measure(() => app.inject({ method: "POST", url: "/api/guard/verify", payload: { qrToken } }));
    expect(after.result.statusCode).toBe(200);
    expect(after.result.json()).toMatchObject({ valid: true, status: "APPROVED", action: "MARK_EXIT", pass: { id: A.gatePassId } });
    expect(after.statements).toBeLessThan(before.statements);
    report["/api/guard/verify"] = { before: before.statements, after: after.statements };
    // another tenant's token is still invisible
    Object.assign(who, { userId: seeded.B!.userId, institutionId: seeded.B!.institutionId });
    const cross = await app.inject({ method: "POST", url: "/api/guard/verify", payload: { qrToken } });
    expect(cross.json()).toEqual({ valid: false, status: "INVALID", message: "Pass not found" });
  });

  it("GET /api/student/dashboard: response and statement count (unchanged, no join loading available)", async () => {
    const A = seeded.A!;
    Object.assign(who, { userId: A.userId, institutionId: A.institutionId, role: "STUDENT" });
    const r = await measure(() => app.inject({ method: "GET", url: "/api/student/dashboard" }));
    expect(r.result.statusCode).toBe(200);
    expect(r.result.json()).toMatchObject({ movementState: "GATE_PASS_APPROVED", student: { id: A.studentProfileId } });
    report["/api/student/dashboard"] = { after: r.statements };
  });

  it("notifyUser: same row, one statement less when institutionId is passed", async () => {
    const A = seeded.A!;
    const { notifyUser } = await import("../../services/notifications.js");
    const payload = { title: "t", body: "b", type: "GATE_EXIT", data: {} };
    const before = await measure(() => db.withTenant(A.institutionId, (tx) => notifyUser(A.userId, payload, tx, { push: false })));
    const after = await measure(() => db.withTenant(A.institutionId, (tx) => notifyUser(A.userId, payload, tx, { push: false, institutionId: A.institutionId })));
    createdNotificationIds.push(before.result.id, after.result.id);
    expect(after.result.institutionId).toBe(before.result.institutionId);
    expect(after.result.userId).toBe(A.userId);
    expect(after.statements).toBeLessThan(before.statements);
    report.notifyUser = { before: before.statements, after: after.statements };
    // RLS WITH CHECK still blocks a wrong tenant id even if a caller misuses the option
    await expect(
      db.withTenant(A.institutionId, (tx) => notifyUser(A.userId, payload, tx, { push: false, institutionId: seeded.B!.institutionId })),
    ).rejects.toBeTruthy();
  });

  it("GET /api/notifications: statement count (unchanged)", async () => {
    const A = seeded.A!;
    Object.assign(who, { userId: A.userId, institutionId: A.institutionId, role: "STUDENT" });
    const r = await measure(() => app.inject({ method: "GET", url: "/api/notifications" }));
    expect(r.result.statusCode).toBe(200);
    report["/api/notifications"] = { after: r.statements };
  });
});