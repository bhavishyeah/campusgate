/**
 * Guardians LIVE behavioral suite. TEST Supabase project only (live-test-env.ts
 * refuses the production ref). Self-contained under the GRDX_TEST_ prefix.
 * Run alone: npx vitest run --config vitest.integration.config.ts guardians.behavioral
 *
 * Proves what the mocked suites cannot: real RLS, composite same-tenant FKs,
 * guard triggers, the partial unique index, activation then login claims for a
 * GUARDIAN, the overdue claim (once under concurrency, 51 pre-claimed starvation
 * case), the campass_app DELETE on notifications, and the notifyInstitution
 * exclusion.
 */
import Fastify from "fastify";
import jwt from "@fastify/jwt";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pinLiveTestEnv } from "./helpers/live-test-env.js";

pinLiveTestEnv("full");

const PFX = "GRDX_TEST_";
const inst = `${PFX}inst`;
const inst2 = `${PFX}inst2`;
const dept = `${PFX}dept`;
const dept2 = `${PFX}dept2`;
const reason = `${PFX}reason`;

let db: typeof import("@campusgate/db");
let tokens: typeof import("../../services/account-tokens.js");
let alerts: typeof import("../../services/guardians/alerts.js");
let sched: typeof import("../../services/guardians/overdue-scheduler.js");
let notif: typeof import("../../services/notifications.js");
let authMod: typeof import("../auth.js");
let o: any; // owner client
let seq = 0;

async function withRetry<T>(fn: () => Promise<T>, attempts = 5): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (err) {
      const msg = String((err as Error)?.message ?? err);
      const transient = ["Can't reach database server", "P1001", "Timed out", "ECONNRESET", "max clients reached", "EMAXCONNSESSION", "Transaction API error", "connection pool", "tenant or user not found"].some((s) => msg.includes(s));
      if (!transient || i >= attempts - 1) throw err;
      await new Promise((r) => setTimeout(r, 600 * (i + 1)));
    }
  }
}

async function mkUser(institutionId: string, role: string, tag: string) {
  const n = ++seq;
  return withRetry(() =>
    o.user.create({
      data: { id: `${PFX}${tag}${n}`, email: `${PFX.toLowerCase()}${tag}${n}@example.test`, role, institutionId, accountStatus: "ACTIVE" },
    }),
  );
}

async function mkStudent(institutionId: string, departmentId: string, dob: string | null, tag: string) {
  const user = await mkUser(institutionId, "STUDENT", `s${tag}`);
  const n = ++seq;
  return withRetry(() =>
    o.studentProfile.create({
      data: {
        id: `${PFX}sp${n}`,
        userId: user.id,
        institutionId,
        name: `Aarav Test${n}`,
        enrollmentNo: `${PFX}ENR${n}`,
        departmentId,
        program: "BTech",
        semester: 1,
        dob,
        status: "ACTIVE",
      },
    }),
  );
}

async function mkGuardian(institutionId: string, tag: string) {
  const user = await mkUser(institutionId, "GUARDIAN", `g${tag}`);
  await withRetry(() => o.guardianProfile.create({ data: { userId: user.id, institutionId, name: `Guardian ${tag}` } }));
  return user;
}

async function mkLink(institutionId: string, guardianUserId: string, studentId: string, createdByUserId: string) {
  return withRetry(() =>
    o.guardianLink.create({ data: { institutionId, guardianUserId, studentId, relationship: "MOTHER", createdByUserId } }),
  );
}

async function mkPass(studentId: string, minutesAgoExpected: number, status = "OUTSIDE") {
  const n = ++seq;
  const exp = new Date(Date.now() - minutesAgoExpected * 60_000);
  return withRetry(() =>
    o.gatePass.create({
      data: {
        id: `${PFX}pass${n}`,
        passNumber: `${PFX}GP${n}`,
        institutionId: inst,
        studentId,
        reasonId: reason,
        requestedExit: new Date(exp.getTime() - 3 * 3_600_000),
        expectedReturn: exp,
        status,
        actualExit: new Date(exp.getTime() - 2 * 3_600_000),
      },
    }),
  );
}

async function clearPasses() {
  await withRetry(() =>
    o.$transaction(async (tx: any) => {
      await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
      await tx.guardianOverdueAlert.deleteMany({ where: { institutionId: { startsWith: PFX } } });
      await tx.notification.deleteMany({ where: { institutionId: { startsWith: PFX } } });
      await tx.gatePass.deleteMany({ where: { institutionId: { startsWith: PFX } } });
    }),
  );
}

async function teardown() {
  const where = { institutionId: { startsWith: PFX } };
  await withRetry(() =>
    o.$transaction(async (tx: any) => {
      // The guard triggers forbid DELETE; replica role pins one backend and skips them.
      await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
      await tx.guardianOverdueAlert.deleteMany({ where });
      await tx.guardianLink.deleteMany({ where });
      await tx.guardianSettings.deleteMany({ where });
      await tx.guardianProfile.deleteMany({ where });
      await tx.notification.deleteMany({ where });
      await tx.gatePass.deleteMany({ where });
      await tx.exitReason.deleteMany({ where });
    }),
  );
  await withRetry(() => o.accountToken.deleteMany({ where }));
  await withRetry(() => o.securityEvent.deleteMany({ where }));
  await withRetry(() => o.session.deleteMany({ where: { user: { institutionId: { startsWith: PFX } } } }));
  await withRetry(() => o.membershipRole.deleteMany({ where }));
  await withRetry(() => o.institutionMembership.deleteMany({ where }));
  await withRetry(() => o.institutionModule.deleteMany({ where }));
  await withRetry(() => o.studentProfile.deleteMany({ where }));
  await withRetry(() => o.user.deleteMany({ where }));
  await withRetry(() => o.department.deleteMany({ where }));
  await withRetry(() => o.institution.deleteMany({ where: { id: { startsWith: PFX } } }));
}

let admin: any;
let adminB: any;
let minor: any; // student in inst
let adult: any;
let studentB: any; // student in inst2
let guardian: any;
let guardianB: any; // guardian in inst2

beforeAll(async () => {
  db = await import("@campusgate/db");
  tokens = await import("../../services/account-tokens.js");
  alerts = await import("../../services/guardians/alerts.js");
  sched = await import("../../services/guardians/overdue-scheduler.js");
  notif = await import("../../services/notifications.js");
  authMod = await import("../auth.js");
  o = db.privilegedPrisma;
  await teardown();
  for (const [i, c] of [[inst, "C1"], [inst2, "C2"]]) {
    await withRetry(() => o.institution.create({ data: { id: i, name: `${PFX}${c}`, code: `${PFX}${c}`, status: "ACTIVE" } }));
  }
  await withRetry(() => o.department.create({ data: { id: dept, name: `${PFX}D`, code: `${PFX}D1`, institutionId: inst } }));
  await withRetry(() => o.department.create({ data: { id: dept2, name: `${PFX}D2`, code: `${PFX}D2`, institutionId: inst2 } }));
  await withRetry(() => o.exitReason.create({ data: { id: reason, label: "Test", institutionId: inst } }));
  await withRetry(() =>
    o.institutionModule.create({
      data: { id: `${PFX}imod`, institutionId: inst, moduleKey: "guardians", state: "ACTIVE", entitledAt: new Date(), activatedAt: new Date() },
    }),
  );
  admin = await mkUser(inst, "ADMIN", "admin");
  adminB = await mkUser(inst2, "ADMIN", "adminb");
  const minorDob = new Date(Date.now() - 12 * 365.25 * 86_400_000).toISOString().slice(0, 10);
  minor = await mkStudent(inst, dept, minorDob, "m");
  adult = await mkStudent(inst, dept, "1990-01-01", "a");
  studentB = await mkStudent(inst2, dept2, "1990-01-01", "b");
  guardian = await mkGuardian(inst, "1");
  guardianB = await mkGuardian(inst2, "b");
}, 240_000);

afterAll(async () => {
  await teardown().catch(() => {});
  await db.privilegedPrisma.$disconnect();
  await db.prisma.$disconnect();
}, 120_000);

describe("tables: RLS, composite FKs, partial unique, guard triggers", () => {
  it("rejects cross-tenant guardian and student on a link (composite FKs)", async () => {
    await expect(mkLink(inst, guardianB.id, minor.id, admin.id)).rejects.toThrow();
    await expect(mkLink(inst, guardian.id, studentB.id, admin.id)).rejects.toThrow();
    await expect(mkLink(inst, guardian.id, minor.id, adminB.id)).rejects.toThrow();
    await expect(
      withRetry(() => o.guardianProfile.create({ data: { userId: guardianB.id, institutionId: inst, name: "x" } })),
    ).rejects.toThrow();
  }, 60_000);

  it("partial unique: one ACTIVE link per (guardian, student); a new one is allowed after revoke", async () => {
    const link = await mkLink(inst, guardian.id, minor.id, admin.id);
    await expect(mkLink(inst, guardian.id, minor.id, admin.id)).rejects.toMatchObject({ code: "P2002" });
    await withRetry(() =>
      o.guardianLink.update({ where: { id: link.id }, data: { status: "REVOKED", revokedAt: new Date(), revokedByUserId: admin.id } }),
    );
    const again = await mkLink(inst, guardian.id, minor.id, admin.id);
    expect(again.status).toBe("ACTIVE");
    await withRetry(() =>
      o.guardianLink.update({ where: { id: again.id }, data: { status: "REVOKED", revokedAt: new Date(), revokedByUserId: admin.id } }),
    );
  }, 60_000);

  it("guard triggers: no DELETE, frozen identity, revoked is final; settings and overdue rows guarded", async () => {
    const link = await mkLink(inst, guardian.id, adult.id, admin.id);
    await expect(o.guardianLink.delete({ where: { id: link.id } })).rejects.toThrow(/guarded|restrict/i);
    await expect(o.guardianLink.update({ where: { id: link.id }, data: { studentId: minor.id } })).rejects.toThrow(/immutable|restrict/i);
    await o.guardianLink.update({ where: { id: link.id }, data: { status: "REVOKED", revokedAt: new Date(), revokedByUserId: admin.id } });
    await expect(o.guardianLink.update({ where: { id: link.id }, data: { status: "ACTIVE", revokedAt: null } })).rejects.toThrow();

    const s = await o.guardianSettings.create({ data: { institutionId: inst, shareAdultMovements: false } });
    await expect(o.guardianSettings.delete({ where: { id: s.id } })).rejects.toThrow(/guarded|restrict/i);
    await expect(o.guardianSettings.update({ where: { id: s.id }, data: { institutionId: inst2 } })).rejects.toThrow();
    await o.guardianSettings.update({ where: { id: s.id }, data: { shareAdultMovements: true } });

    const pass = await mkPass(adult.id, 30);
    const a = await o.guardianOverdueAlert.create({ data: { institutionId: inst, passId: pass.id } });
    await expect(o.guardianOverdueAlert.delete({ where: { id: a.id } })).rejects.toThrow(/guarded|restrict/i);
    await o.guardianOverdueAlert.update({ where: { id: a.id }, data: { completedAt: new Date(), recipientCount: 1 } });
    await expect(o.guardianOverdueAlert.update({ where: { id: a.id }, data: { recipientCount: 2 } })).rejects.toThrow();
    await clearPasses();
  }, 90_000);

  it("RLS: a tenant sees only its own rows and cannot write another tenant's; campass_app cannot DELETE guarded tables", async () => {
    const link = await mkLink(inst, guardian.id, adult.id, admin.id);
    const own = await db.withTenant(inst, (tx: any) => tx.guardianLink.findMany({ where: { id: link.id } }));
    expect(own).toHaveLength(1);
    const foreign = await db.withTenant(inst2, (tx: any) => tx.guardianLink.findMany({ where: { id: link.id } }));
    expect(foreign).toHaveLength(0);
    await expect(
      db.withTenant(inst2, (tx: any) =>
        tx.guardianLink.create({ data: { institutionId: inst, guardianUserId: guardian.id, studentId: minor.id, relationship: "FATHER", createdByUserId: admin.id } }),
      ),
    ).rejects.toThrow();
    await expect(db.withTenant(inst, (tx: any) => tx.$executeRaw`DELETE FROM "guardian_links" WHERE "id" = ${link.id}`)).rejects.toThrow();
    // No tenant context at all: nothing visible.
    expect(await db.prisma.guardianLink.findMany({ where: { id: link.id } }).catch(() => [])).toHaveLength(0);
    await o.guardianLink.update({ where: { id: link.id }, data: { status: "REVOKED", revokedAt: new Date(), revokedByUserId: admin.id } });
  }, 60_000);

  it("campass_app can DELETE notifications (D19 grant) scoped to its tenant", async () => {
    const mk = (institutionId: string, userId: string, type: string, studentId: string) =>
      o.notification.create({ data: { institutionId, userId, title: "t", body: "b", type, data: { studentId } } });
    const a = await mk(inst, guardian.id, "guardian.child_exit", minor.id);
    const keep = await mk(inst, guardian.id, "guardian.child_exit", adult.id);
    await db.withTenant(inst, (tx: any) =>
      tx.$executeRaw`
        DELETE FROM "notifications" n
        USING unnest(${[guardian.id]}::text[], ${[minor.id]}::text[]) AS p(g, s)
        WHERE n."institutionId" = ${inst} AND n."userId" = p.g AND n."type" LIKE 'guardian.%' AND n."data"->>'studentId' = p.s`,
    );
    expect(await o.notification.findUnique({ where: { id: a.id } })).toBeNull();
    expect(await o.notification.findUnique({ where: { id: keep.id } })).not.toBeNull();
  }, 60_000);
});

describe("activation then login claims for a GUARDIAN", () => {
  it("an invited guardian activates and logs in with role GUARDIAN and only guardian permissions", async () => {
    const g = await mkGuardian(inst, "act");
    const issued = await tokens.issueToken({ userId: g.id, institutionId: inst, purpose: "ACCOUNT_ACTIVATION", budgetCeiling: 1_000_000 });
    if (issued.status !== "OK") throw new Error(`issue failed: ${issued.status}`);

    const app = Fastify();
    await app.register(jwt, { secret: "live-secret" });
    await app.register(authMod.authRoutes, { prefix: "/api/auth" });

    // Unactivated: generic login is refused (no password).
    const before = await app.inject({ method: "POST", url: "/api/auth/login", payload: { email: g.email, password: "correct-horse-1" } });
    expect(before.statusCode).toBe(401);

    expect(await tokens.consumeToken({ token: issued.token, purpose: "ACCOUNT_ACTIVATION", password: "correct-horse-1" })).toBe("OK");
    const login = await app.inject({ method: "POST", url: "/api/auth/login", payload: { email: g.email, password: "correct-horse-1" } });
    expect(login.statusCode).toBe(200);
    const claims = app.jwt.decode<any>(login.json().token);
    expect(claims.roles).toEqual(["GUARDIAN"]);
    expect(claims.role).toBe("GUARDIAN");
    expect(claims.permissions).toEqual(["guardians.view_own"]);
    await app.close();
  }, 120_000);
});

describe("overdue claim", () => {
  it("two concurrent claims claim a pass once; delivery notifies the guardian and completes the claim row", async () => {
    await clearPasses();
    const link = await mkLink(inst, guardian.id, minor.id, admin.id);
    const pass = await mkPass(minor.id, 30);
    const [a, b] = await Promise.all([sched.claimOverduePasses(), sched.claimOverduePasses()]);
    const mine = [...a, ...b].filter((c) => c.passId === pass.id);
    expect(mine).toHaveLength(1);
    expect(mine[0].institutionId).toBe(inst);

    expect(await alerts.deliverGuardianOverdueAlert({ institutionId: inst, passId: pass.id })).toBe(1);
    const rows = await o.notification.findMany({ where: { userId: guardian.id, type: "guardian.child_overdue" } });
    expect(rows).toHaveLength(1);
    expect(rows[0].data).toEqual({ studentId: minor.id, event: "OVERDUE" });
    expect(rows[0].body).toMatch(/^Aarav has not returned yet\. Expected back by \d{1,2}:\d{2} (AM|PM)$/);
    const claim = await o.guardianOverdueAlert.findUnique({ where: { passId: pass.id } });
    expect(claim.completedAt).not.toBeNull();
    expect(claim.recipientCount).toBe(1);

    // A second claim finds nothing new for this pass.
    const again = await sched.claimOverduePasses();
    expect(again.filter((c) => c.passId === pass.id)).toHaveLength(0);
    await o.guardianLink.update({ where: { id: link.id }, data: { status: "REVOKED", revokedAt: new Date(), revokedByUserId: admin.id } });
  }, 120_000);

  it("a pass that returned before delivery is completed with 0 recipients", async () => {
    await clearPasses();
    const link = await mkLink(inst, guardian.id, minor.id, admin.id);
    const pass = await mkPass(minor.id, 30);
    const claimed = (await sched.claimOverduePasses()).filter((c) => c.passId === pass.id);
    expect(claimed).toHaveLength(1);
    await o.gatePass.update({ where: { id: pass.id }, data: { status: "COMPLETED", actualReturn: new Date() } });
    expect(await alerts.deliverGuardianOverdueAlert({ institutionId: inst, passId: pass.id })).toBe(0);
    const claim = await o.guardianOverdueAlert.findUnique({ where: { passId: pass.id } });
    expect(claim.recipientCount).toBe(0);
    expect(claim.completedAt).not.toBeNull();
    await o.guardianLink.update({ where: { id: link.id }, data: { status: "REVOKED", revokedAt: new Date(), revokedByUserId: admin.id } });
  }, 120_000);

  it("criterion 23: with 51 already-claimed OUTSIDE overdue passes, one tick claims the new one", async () => {
    await clearPasses();
    const old: string[] = [];
    for (let i = 0; i < 51; i++) old.push((await mkPass(adult.id, 600 - i)).id); // older expectedReturn sorts first
    await withRetry(() =>
      o.guardianOverdueAlert.createMany({ data: old.map((passId) => ({ institutionId: inst, passId, completedAt: new Date(), recipientCount: 0 })) }),
    );
    const fresh = await mkPass(adult.id, 20);
    const claimed = (await sched.claimOverduePasses()).filter((c) => c.institutionId === inst);
    expect(claimed.map((c) => c.passId)).toEqual([fresh.id]);
  }, 240_000);

  it("does not claim passes inside the grace period, older than 12 hours, or for an inactive module", async () => {
    await clearPasses();
    const inGrace = await mkPass(adult.id, 3);
    const stale = await mkPass(adult.id, 13 * 60);
    const claimed = (await sched.claimOverduePasses()).filter((c) => c.institutionId === inst);
    expect(claimed.map((c) => c.passId)).not.toContain(inGrace.id);
    expect(claimed.map((c) => c.passId)).not.toContain(stale.id);

    await o.institutionModule.update({ where: { id: `${PFX}imod` }, data: { state: "ENTITLED" } });
    const ok = await mkPass(adult.id, 30);
    const off = (await sched.claimOverduePasses()).filter((c) => c.passId === ok.id);
    expect(off).toHaveLength(0);
    await o.institutionModule.update({ where: { id: `${PFX}imod` }, data: { state: "ACTIVE" } });
  }, 120_000);
});

describe("broadcast exclusion", () => {
  it("notifyInstitution creates no notification for a GUARDIAN user but still reaches others", async () => {
    const title = `${PFX}broadcast`;
    await db.withTenant(inst, (tx: any) => notif.notifyInstitution(inst, { title, body: "b", type: "system.test" }, tx, { push: false }));
    const rows = await o.notification.findMany({ where: { institutionId: inst, title } });
    const ids = rows.map((r: any) => r.userId);
    expect(ids).toContain(admin.id);
    expect(ids).not.toContain(guardian.id);
  }, 60_000);
});
