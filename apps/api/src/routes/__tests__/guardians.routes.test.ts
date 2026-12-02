import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  moduleActive: true,
  emailConfigured: true,
  inviteResult: { status: "SENT" } as any,
  seq: 0,
  users: [] as any[],
  profiles: [] as any[],
  links: [] as any[],
  students: [] as any[],
  settings: null as any,
  passes: [] as any[],
  grace: 10,
  audits: [] as any[],
  raw: [] as any[],
  memberships: [] as any[],
  invites: [] as any[],
  lookupDelayMs: 0,
}));

vi.mock("@campusgate/db", () => {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const match = (row: any, where: any = {}): boolean =>
    Object.entries(where).every(([k, v]: [string, any]) => {
      if (v === undefined) return true;
      if (k === "guardian") {
        const u = db.users.find((x) => x.id === row.guardianUserId);
        return !!u && Object.entries(v).every(([a, b]) => u[a] === b);
      }
      if (v && typeof v === "object" && !(v instanceof Date)) {
        if ("in" in v) return v.in.includes(row[k]);
        if ("not" in v) return row[k] !== v.not;
        return true;
      }
      return row[k] === v;
    });
  const expandLink = (l: any) => {
    const s = db.students.find((x) => x.id === l.studentId);
    const u = db.users.find((x) => x.id === l.guardianUserId);
    const p = db.profiles.find((x) => x.userId === l.guardianUserId);
    return {
      ...l,
      student: s ? { ...s } : null,
      guardian: u ? { ...u, guardianProfile: p ? { name: p.name } : null } : null,
    };
  };
  const tx: any = {
    $queryRaw: async (_s: any, studentId: string, institutionId: string) => {
      await sleep(0);
      return db.students.filter((s) => s.id === studentId && s.institutionId === institutionId).map((s) => ({ id: s.id }));
    },
    $executeRaw: async (_s: any, ...values: any[]) => void db.raw.push(values),
    studentProfile: {
      findFirst: async ({ where }: any) => {
        await sleep(0);
        const s = db.students.find(
          (x) =>
            (where.id === undefined || x.id === where.id) &&
            (where.userId === undefined || x.userId === where.userId) &&
            (where.institutionId === undefined || x.institutionId === where.institutionId) &&
            (where.user?.institutionId === undefined || x.institutionId === where.user.institutionId) &&
            (where.status?.in === undefined || where.status.in.includes(x.status)),
        );
        if (!s) return null;
        return { ...s, user: { email: db.users.find((u) => u.id === s.userId)?.email } };
      },
      findMany: async ({ where }: any) =>
        db.students.filter((s) => s.institutionId === where.institutionId && where.status.in.includes(s.status)),
    },
    user: {
      findFirst: async ({ where }: any) => {
        const found = db.users.find((u) => u.email.toLowerCase() === String(where.email.equals).toLowerCase()) ?? null;
        if (db.lookupDelayMs) await sleep(db.lookupDelayMs);
        return found ? { ...found } : null;
      },
      create: async ({ data }: any) => {
        await sleep(0);
        if (db.users.some((u) => u.email.toLowerCase() === data.email.toLowerCase())) {
          throw Object.assign(new Error("dup"), { code: "P2002", meta: { target: ["email"] } });
        }
        const row = { id: `u${++db.seq}`, ...data };
        db.users.push(row);
        return { id: row.id };
      },
      count: async () =>
        db.users.filter(
          (u) =>
            u.role === "GUARDIAN" &&
            u.passwordHash == null &&
            db.links.some((l) => l.guardianUserId === u.id && l.status === "ACTIVE"),
        ).length,
    },
    guardianProfile: {
      findUnique: async ({ where }: any) => db.profiles.find((p) => p.userId === where.userId) ?? null,
      create: async ({ data }: any) => {
        db.profiles.push({ id: `gp${++db.seq}`, ...data });
        return data;
      },
    },
    guardianLink: {
      count: async ({ where }: any) => db.links.filter((l) => match(l, where)).length,
      findFirst: async ({ where }: any) => {
        const l = db.links.find((x) => match(x, where));
        return l ? expandLink(l) : null;
      },
      findMany: async ({ where, distinct }: any) => {
        let rows = db.links.filter((l) => match(l, where)).map(expandLink);
        if (distinct) rows = rows.filter((r, i) => rows.findIndex((q) => q.studentId === r.studentId) === i);
        return rows;
      },
      create: async ({ data }: any) => {
        if (db.links.some((l) => l.status === "ACTIVE" && l.guardianUserId === data.guardianUserId && l.studentId === data.studentId)) {
          throw Object.assign(new Error("dup"), { code: "P2002", meta: { target: "guardian_links_active_guardian_student_key" } });
        }
        const row = { id: `l${++db.seq}`, createdAt: new Date(), revokedAt: null, revokedByUserId: null, revokeReason: null, ...data };
        db.links.push(row);
        return { ...row };
      },
      updateMany: async ({ where, data }: any) => {
        const hit = db.links.filter((l) => match(l, where));
        for (const l of hit) Object.assign(l, data);
        return { count: hit.length };
      },
    },
    guardianSettings: {
      findUnique: async () => db.settings,
      upsert: async ({ create, update }: any) => {
        db.settings = db.settings ? { ...db.settings, ...update, updatedAt: new Date() } : { ...create, updatedAt: new Date() };
        return db.settings;
      },
    },
    institutionConfig: { findUnique: async () => ({ timezone: "Asia/Kolkata" }) },
    allowancePolicy: { findUnique: async () => ({ gracePeriod: db.grace }) },
    gatePass: {
      findMany: async ({ where, take }: any) => {
        const now = new Date();
        if (where.OR) {
          return db.passes.filter(
            (p) =>
              where.studentId.in.includes(p.studentId) &&
              (p.status === "OUTSIDE" ||
                (["APPROVED", "ACTIVE"].includes(p.status) && p.qrExpiresAt > now && p.expectedReturn > now)),
          );
        }
        return db.passes
          .filter(
            (p) =>
              p.studentId === where.studentId &&
              where.status.in.includes(p.status) &&
              p.actualExit &&
              p.actualExit >= where.actualExit.gte,
          )
          .sort((a, b) => b.actualExit - a.actualExit)
          .slice(0, take);
      },
    },
  };
  return {
    withTenant: (_i: string, fn: any) => fn(tx),
    privilegedPrisma: {
      institutionModule: { findUnique: async () => (db.moduleActive ? { state: "ACTIVE" } : { state: "ENTITLED" }) },
      institution: { findUnique: async () => ({ name: "Test College" }) },
    },
    prisma: {},
    Prisma: {},
  };
});
vi.mock("../../services/audit.js", () => ({ recordAuditEvent: async (a: any) => void db.audits.push(a) }));
vi.mock("../../services/account-tokens.js", () => ({
  ensureMembership: async (_tx: any, input: any) => void db.memberships.push(input),
}));
vi.mock("../../services/account-invites.js", () => ({
  inviteCeiling: () => 250,
  issueAndSend: async (input: any) => {
    db.invites.push(input);
    return db.inviteResult.status === "SENT" ? { status: "SENT", expiresAt: new Date(), id: "t1" } : db.inviteResult;
  },
}));
vi.mock("../../services/email/index.js", () => ({
  getEmailSender: () => ({ isConfigured: () => db.emailConfigured }),
}));
vi.mock("../../middleware/auth.js", () => ({
  authenticate: async (request: any, reply: any) => {
    const who = request.headers["x-test-user"];
    if (!who) return reply.status(401).send({ error: "Unauthorized" });
    const inst = String(request.headers["x-test-inst"] ?? "inst-1");
    const perms = String(request.headers["x-test-perms"] ?? "").split(",").filter(Boolean);
    request.user = { userId: String(who), institutionId: inst, role: "ADMIN" };
    request.auth = { userId: String(who), institutionId: inst, roles: ["ADMIN"], permissions: perms, membershipId: "m", permissionsVersion: 1, departmentScope: null };
    request.tenant = { institutionId: inst };
  },
}));

import { guardiansRoutes, resetGuardianSummaryCache } from "../guardians.js";
import { resetAllLimiters } from "../../services/rate-limit.js";

const MANAGE = "guardians.links.manage";
const SETTINGS = "guardians.settings.manage";
const ADMIN = `${MANAGE},${SETTINGS}`;
const GUARDIAN = "guardians.view_own";
const STUDENT = "guardians.links.view_own";

const YEAR = new Date().getUTCFullYear();
const MINOR_DOB = `${YEAR - 10}-01-01`;
const ADULT_DOB = `${YEAR - 25}-01-01`;

const h = (user: string, perms: string, inst = "inst-1") => ({ "x-test-user": user, "x-test-perms": perms, "x-test-inst": inst });
async function build() {
  const app = Fastify();
  await app.register(guardiansRoutes, { prefix: "/api/guardians" });
  return app;
}

function addStudent(id: string, dob: string | null, over: any = {}) {
  db.users.push({ id: `su-${id}`, email: `${id}@college.edu`, role: "STUDENT", institutionId: "inst-1", passwordHash: "x", accountStatus: "ACTIVE" });
  const s = { id, userId: `su-${id}`, institutionId: "inst-1", name: "Aarav Kumar Singh", dob, status: "ACTIVE", enrollmentNo: `E-${id}`, ...over };
  db.students.push(s);
  return s;
}
function addGuardianUser(id: string, over: any = {}) {
  const u = { id, email: `${id}@mail.com`, role: "GUARDIAN", institutionId: "inst-1", passwordHash: null, accountStatus: "ACTIVE", ...over };
  db.users.push(u);
  db.profiles.push({ id: `gp-${id}`, institutionId: "inst-1", userId: id, name: `Parent ${id}` });
  return u;
}
function addLink(guardianUserId: string, studentId: string, over: any = {}) {
  const l = { id: `l${++db.seq}`, institutionId: "inst-1", guardianUserId, studentId, relationship: "MOTHER", status: "ACTIVE", createdByUserId: "admin", createdAt: new Date(), revokedAt: null, revokedByUserId: null, revokeReason: null, ...over };
  db.links.push(l);
  return l;
}
const body = (over: any = {}) => ({ studentId: "s1", name: "Meera Singh", email: "Meera@Mail.com", relationship: "MOTHER", ...over });

beforeEach(() => {
  Object.assign(db, {
    moduleActive: true, emailConfigured: true, inviteResult: { status: "SENT" }, seq: 0, users: [], profiles: [], links: [],
    students: [], settings: null, passes: [], grace: 10, audits: [], raw: [], memberships: [], invites: [], lookupDelayMs: 0,
  });
  resetAllLimiters();
  resetGuardianSummaryCache();
  addStudent("s1", MINOR_DOB);
});

describe("gates", () => {
  const routes: Array<[string, string, string]> = [
    ["GET", "/api/guardians/summary", MANAGE],
    ["GET", "/api/guardians", MANAGE],
    ["GET", "/api/guardians/links", MANAGE],
    ["POST", "/api/guardians/links", MANAGE],
    ["POST", "/api/guardians/links/l1/revoke", MANAGE],
    ["POST", "/api/guardians/links/l1/resend-invite", MANAGE],
    ["GET", "/api/guardians/settings", SETTINGS],
    ["PUT", "/api/guardians/settings", SETTINGS],
    ["GET", "/api/guardians/me/guardians", STUDENT],
    ["GET", "/api/guardians/me/children", GUARDIAN],
    ["GET", "/api/guardians/me/children/s1", GUARDIAN],
  ];
  it("401 without a session, 403 module off, 403 for every other permission set (acceptance 4, 16)", async () => {
    const app = await build();
    expect((await app.inject({ method: "GET", url: "/api/guardians/summary" })).statusCode).toBe(401);
    const all = [GUARDIAN, STUDENT, MANAGE, SETTINGS];
    for (const [method, url, need] of routes) {
      for (const perms of ["", ...all.filter((p) => p !== need)]) {
        const r = await app.inject({ method: method as any, url, headers: h("u", perms), payload: {} });
        expect(r.statusCode, `${method} ${url} with [${perms}]`).toBe(403);
      }
    }
    db.moduleActive = false;
    for (const [method, url, need] of routes) {
      const r = await app.inject({ method: method as any, url, headers: h("u", need), payload: {} });
      expect(r.statusCode, `${method} ${url}`).toBe(403);
      expect(r.json().error).toBe("Module not active: guardians");
    }
    expect(db.users).toHaveLength(1); // nothing written
  });
});

describe("add guardian (acceptance 1-3)", () => {
  it("creates one user, profile, ACTIVE link, membership, invite and audits", async () => {
    const app = await build();
    const r = await app.inject({ method: "POST", url: "/api/guardians/links", headers: h("admin", ADMIN), payload: body() });
    expect(r.statusCode).toBe(201);
    const guardians = db.users.filter((u) => u.role === "GUARDIAN");
    expect(guardians).toHaveLength(1);
    expect(guardians[0]).toMatchObject({ email: "meera@mail.com", passwordHash: null, accountStatus: "ACTIVE", institutionId: "inst-1" });
    expect(db.profiles).toMatchObject([{ userId: guardians[0].id, name: "Meera Singh" }]);
    expect(db.links).toMatchObject([{ guardianUserId: guardians[0].id, studentId: "s1", status: "ACTIVE", relationship: "MOTHER", createdByUserId: "admin" }]);
    expect(db.memberships).toEqual([{ userId: guardians[0].id, institutionId: "inst-1", legacyRole: "GUARDIAN" }]);
    expect(db.invites).toHaveLength(1);
    expect(db.invites[0]).toMatchObject({ purpose: "ACCOUNT_ACTIVATION", email: "meera@mail.com", createdByUserId: "admin" });
    expect(r.json()).toMatchObject({ invite: { status: "SENT" }, guardian: { reusedExisting: false, nameKept: false } });
    expect(db.audits.map((a) => a.action).sort()).toEqual(["guardians.account.created", "guardians.invite.sent", "guardians.link.created"]);
    expect(JSON.stringify(db.audits)).not.toContain("meera@mail.com");
  });

  it("reuses a GUARDIAN of the same institution, keeps the profile name, creates no account", async () => {
    addGuardianUser("g1");
    const app = await build();
    const r = await app.inject({ method: "POST", url: "/api/guardians/links", headers: h("admin", ADMIN), payload: body({ email: "g1@mail.com", name: "Someone Else" }) });
    expect(r.statusCode).toBe(201);
    expect(db.users.filter((u) => u.role === "GUARDIAN")).toHaveLength(1);
    expect(db.profiles).toHaveLength(1);
    expect(r.json().guardian).toMatchObject({ userId: "g1", name: "Parent g1", reusedExisting: true, nameKept: true });
    expect(db.audits.map((a) => a.action)).not.toContain("guardians.account.created");
  });

  it("an activated guardian gets a link but no new invite", async () => {
    addGuardianUser("g1", { passwordHash: "hash" });
    const app = await build();
    const r = await app.inject({ method: "POST", url: "/api/guardians/links", headers: h("admin", ADMIN), payload: body({ email: "g1@mail.com" }) });
    expect(r.statusCode).toBe(201);
    expect(r.json().invite.status).toBe("NOT_NEEDED");
    expect(db.invites).toHaveLength(0);
  });

  it("409 EMAIL_IN_USE for a non-guardian user or a guardian of another institution; nothing is created", async () => {
    addGuardianUser("g2", { institutionId: "inst-2" });
    db.users.push({ id: "hod1", email: "hod@college.edu", role: "HOD", institutionId: "inst-1", passwordHash: "x", accountStatus: "ACTIVE" });
    const app = await build();
    for (const email of ["hod@college.edu", "g2@mail.com"]) {
      const r = await app.inject({ method: "POST", url: "/api/guardians/links", headers: h("admin", ADMIN), payload: body({ email }) });
      expect(r.statusCode, email).toBe(409);
      expect(r.json().code).toBe("EMAIL_IN_USE");
    }
    const hodRes = await app.inject({ method: "POST", url: "/api/guardians/links", headers: h("admin", ADMIN), payload: body({ email: "HOD@college.edu" }) });
    expect(hodRes.statusCode).toBe(409);
    expect(hodRes.json().code).toBe("EMAIL_IN_USE");
    expect(db.links).toHaveLength(0);
    expect(db.audits).toHaveLength(0);
  });

  it("422 when the email is the student's own", async () => {
    const app = await build();
    const r = await app.inject({ method: "POST", url: "/api/guardians/links", headers: h("admin", ADMIN), payload: body({ email: "s1@college.edu" }) });
    expect(r.statusCode).toBe(422);
    expect(r.json().code).toBe("EMAIL_IS_STUDENT");
  });

  it("404 for an unknown or other-tenant student, with no audit row (G5); 409 for a graduated student", async () => {
    addStudent("sx", MINOR_DOB, { institutionId: "inst-2" });
    addStudent("sg", MINOR_DOB, { status: "GRADUATED" });
    const app = await build();
    for (const studentId of ["nope", "sx"]) {
      const r = await app.inject({ method: "POST", url: "/api/guardians/links", headers: h("admin", ADMIN), payload: body({ studentId }) });
      expect(r.statusCode).toBe(404);
      expect(r.json().error).toBe("Student not found");
    }
    const g = await app.inject({ method: "POST", url: "/api/guardians/links", headers: h("admin", ADMIN), payload: body({ studentId: "sg" }) });
    expect(g.statusCode).toBe(409);
    expect(g.json().code).toBe("STUDENT_NOT_ELIGIBLE");
    expect(db.audits).toHaveLength(0);
    expect(db.links).toHaveLength(0);
  });

  it("400 on an invalid or unknown-key body", async () => {
    const app = await build();
    for (const payload of [{}, body({ email: "nope" }), body({ relationship: "UNCLE" }), body({ extra: 1 })]) {
      const r = await app.inject({ method: "POST", url: "/api/guardians/links", headers: h("admin", ADMIN), payload });
      expect(r.statusCode).toBe(400);
    }
  });

  it("rejects a second ACTIVE link for the same pair and a 6th guardian on one student", async () => {
    addGuardianUser("g1");
    addLink("g1", "s1");
    const app = await build();
    const dup = await app.inject({ method: "POST", url: "/api/guardians/links", headers: h("admin", ADMIN), payload: body({ email: "g1@mail.com" }) });
    expect(dup.statusCode).toBe(409);
    expect(dup.json().code).toBe("LINK_EXISTS");
    for (const n of [2, 3, 4, 5]) {
      addGuardianUser(`g${n}`);
      addLink(`g${n}`, "s1");
    }
    const sixth = await app.inject({ method: "POST", url: "/api/guardians/links", headers: h("admin", ADMIN), payload: body({ email: "new@mail.com" }) });
    expect(sixth.statusCode).toBe(409);
    expect(sixth.json().code).toBe("STUDENT_GUARDIAN_LIMIT");
    expect(db.users.filter((u) => u.email === "new@mail.com")).toHaveLength(0);
  });

  it("rejects an 11th child for one guardian", async () => {
    addGuardianUser("g1");
    for (let i = 0; i < 10; i++) {
      addStudent(`k${i}`, MINOR_DOB);
      addLink("g1", `k${i}`);
    }
    const app = await build();
    const r = await app.inject({ method: "POST", url: "/api/guardians/links", headers: h("admin", ADMIN), payload: body({ email: "g1@mail.com" }) });
    expect(r.statusCode).toBe(409);
    expect(r.json().code).toBe("GUARDIAN_CHILD_LIMIT");
  });

  it("keeps the link when the invite cannot be sent", async () => {
    db.inviteResult = { status: "BUDGET" };
    const app = await build();
    const r = await app.inject({ method: "POST", url: "/api/guardians/links", headers: h("admin", ADMIN), payload: body() });
    expect(r.statusCode).toBe(201);
    expect(r.json().invite).toEqual({ status: "NOT_SENT", code: "EMAIL_DAILY_LIMIT" });
    expect(db.links).toHaveLength(1);
    expect(db.audits.map((a) => a.action)).not.toContain("guardians.invite.sent");

    db.emailConfigured = false;
    addStudent("s2", MINOR_DOB);
    const r2 = await app.inject({ method: "POST", url: "/api/guardians/links", headers: h("admin", ADMIN), payload: body({ studentId: "s2", email: "other@mail.com" }) });
    expect(r2.statusCode).toBe(201);
    expect(r2.json().invite).toEqual({ status: "NOT_SENT", code: "EMAIL_NOT_CONFIGURED" });
  });

  it("two concurrent adds of the same new email for different students both succeed with one User (acceptance 26)", async () => {
    addStudent("s2", MINOR_DOB);
    db.lookupDelayMs = 25;
    const app = await build();
    const [a, b] = await Promise.all([
      app.inject({ method: "POST", url: "/api/guardians/links", headers: h("admin", ADMIN), payload: body({ studentId: "s1", email: "same@mail.com" }) }),
      app.inject({ method: "POST", url: "/api/guardians/links", headers: h("admin2", ADMIN), payload: body({ studentId: "s2", email: "same@mail.com" }) }),
    ]);
    expect([a.statusCode, b.statusCode]).toEqual([201, 201]);
    expect(db.users.filter((u) => u.email === "same@mail.com")).toHaveLength(1);
    expect(db.links.filter((l) => l.status === "ACTIVE")).toHaveLength(2);
    expect([a.json().guardian.reusedExisting, b.json().guardian.reusedExisting].sort()).toEqual([false, true]);
  });
});

describe("revoke (acceptance 5, 24)", () => {
  it("revokes, audits, deletes only that child's guardian alerts, and the next read is 404", async () => {
    addGuardianUser("g1");
    addStudent("s2", MINOR_DOB);
    const link = addLink("g1", "s1");
    addLink("g1", "s2");
    const app = await build();
    const before = await app.inject({ method: "GET", url: "/api/guardians/me/children/s1", headers: h("g1", GUARDIAN) });
    expect(before.statusCode).toBe(200);

    const r = await app.inject({ method: "POST", url: `/api/guardians/links/${link.id}/revoke`, headers: h("admin", ADMIN), payload: { reason: "moved" } });
    expect(r.statusCode).toBe(200);
    expect(db.links[0]).toMatchObject({ status: "REVOKED", revokedByUserId: "admin", revokeReason: "moved" });
    expect(db.links[0].revokedAt).toBeInstanceOf(Date);
    expect(db.audits.at(-1)).toMatchObject({ action: "guardians.link.revoked", resourceId: link.id });
    // one DELETE: guardians [g1], students [s1], institution
    expect(db.raw).toEqual([[["g1"], ["s1"], "inst-1"]]);

    const after = await app.inject({ method: "GET", url: "/api/guardians/me/children/s1", headers: h("g1", GUARDIAN) });
    expect(after.statusCode).toBe(404);
    const other = await app.inject({ method: "GET", url: "/api/guardians/me/children/s2", headers: h("g1", GUARDIAN) });
    expect(other.statusCode).toBe(200);
  });

  it("is idempotent, and 404 for an unknown or other-tenant link", async () => {
    addGuardianUser("g1");
    const link = addLink("g1", "s1");
    const app = await build();
    await app.inject({ method: "POST", url: `/api/guardians/links/${link.id}/revoke`, headers: h("admin", ADMIN), payload: {} });
    const again = await app.inject({ method: "POST", url: `/api/guardians/links/${link.id}/revoke`, headers: h("admin", ADMIN), payload: {} });
    expect(again.statusCode).toBe(200);
    expect(again.json()).toEqual({ revoked: true, alreadyRevoked: true });
    expect(db.audits.filter((a) => a.action === "guardians.link.revoked")).toHaveLength(1);
    expect(db.raw).toHaveLength(1);
    const missing = await app.inject({ method: "POST", url: "/api/guardians/links/zzz/revoke", headers: h("admin", ADMIN), payload: {} });
    expect(missing.statusCode).toBe(404);
    const otherTenant = await app.inject({ method: "POST", url: `/api/guardians/links/${link.id}/revoke`, headers: h("admin", ADMIN, "inst-2"), payload: {} });
    expect(otherTenant.statusCode).toBe(404);
  });
});

describe("resend invite", () => {
  it("sends for an active, unactivated link; 409 for activated, revoked; maps provider errors", async () => {
    addGuardianUser("g1");
    addGuardianUser("g2", { passwordHash: "h" });
    const ok = addLink("g1", "s1");
    const activated = addLink("g2", "s1");
    const revoked = addLink("g1", "s1", { status: "REVOKED", revokedAt: new Date(), revokedByUserId: "admin" });
    const app = await build();
    const post = (id: string) => app.inject({ method: "POST", url: `/api/guardians/links/${id}/resend-invite`, headers: h("admin", ADMIN), payload: {} });
    expect((await post(ok.id)).statusCode).toBe(200);
    expect(db.audits.at(-1)).toMatchObject({ action: "guardians.invite.sent", metadata: { resend: true } });
    expect((await post(activated.id)).json().code).toBe("ALREADY_ACTIVATED");
    expect((await post(revoked.id)).json().code).toBe("LINK_NOT_ACTIVE");
    expect((await post("zzz")).statusCode).toBe(404);
    db.inviteResult = { status: "THROTTLED" };
    expect((await post(ok.id)).statusCode).toBe(429);
    db.inviteResult = { status: "FAILED", reason: "x" };
    const failed = await post(ok.id);
    expect(failed.statusCode).toBe(502);
    expect(failed.json().code).toBe("EMAIL_SEND_FAILED");
    db.emailConfigured = false;
    expect((await post(ok.id)).statusCode).toBe(503);
  });
});

describe("settings (acceptance 16, 24)", () => {
  it("GET defaults to OFF; PUT audits from/to; unchanged value is a no-op without an audit", async () => {
    const app = await build();
    expect((await app.inject({ method: "GET", url: "/api/guardians/settings", headers: h("a", ADMIN) })).json().shareAdultMovements).toBe(false);
    const on = await app.inject({ method: "PUT", url: "/api/guardians/settings", headers: h("a", ADMIN), payload: { shareAdultMovements: true } });
    expect(on.json()).toEqual({ shareAdultMovements: true, changed: true });
    expect(db.audits.at(-1)).toMatchObject({ action: "guardians.setting.changed", metadata: { from: false, to: true } });
    const same = await app.inject({ method: "PUT", url: "/api/guardians/settings", headers: h("a", ADMIN), payload: { shareAdultMovements: true } });
    expect(same.json()).toEqual({ shareAdultMovements: true, changed: false });
    expect(db.audits).toHaveLength(1);
    expect((await app.inject({ method: "PUT", url: "/api/guardians/settings", headers: h("a", ADMIN), payload: { shareAdultMovements: "yes" } })).statusCode).toBe(400);
  });

  it("a links.manage holder without settings.manage cannot change it and nothing is written", async () => {
    const app = await build();
    const r = await app.inject({ method: "PUT", url: "/api/guardians/settings", headers: h("a", MANAGE), payload: { shareAdultMovements: true } });
    expect(r.statusCode).toBe(403);
    expect(db.settings).toBeNull();
    expect(db.audits).toHaveLength(0);
  });

  it("ON to OFF deletes guardian alerts for adult and unknown-DOB students only; minors keep theirs", async () => {
    addStudent("sa", ADULT_DOB);
    addStudent("su", null);
    addGuardianUser("g1");
    addLink("g1", "s1"); // minor
    addLink("g1", "sa");
    addLink("g1", "su");
    db.settings = { institutionId: "inst-1", shareAdultMovements: true };
    const app = await build();
    const r = await app.inject({ method: "PUT", url: "/api/guardians/settings", headers: h("a", ADMIN), payload: { shareAdultMovements: false } });
    expect(r.statusCode).toBe(200);
    expect(db.raw).toHaveLength(1);
    const [guardianIds, studentIds, inst] = db.raw[0];
    expect(inst).toBe("inst-1");
    expect(guardianIds).toEqual(["g1", "g1"]);
    expect([...studentIds].sort()).toEqual(["sa", "su"]);
    expect(db.audits.at(-1)).toMatchObject({ metadata: { from: true, to: false } });
  });

  it("OFF to ON deletes nothing", async () => {
    addStudent("sa", ADULT_DOB);
    addGuardianUser("g1");
    addLink("g1", "sa");
    const app = await build();
    await app.inject({ method: "PUT", url: "/api/guardians/settings", headers: h("a", ADMIN), payload: { shareAdultMovements: true } });
    expect(db.raw).toHaveLength(0);
  });
});

describe("student view (acceptance 15)", () => {
  it("shows only this student's ACTIVE guardians with masked emails and the basis", async () => {
    addStudent("s9", ADULT_DOB);
    addGuardianUser("g1", { email: "aarav.k@gmail.com" });
    addGuardianUser("g2");
    addLink("g1", "s1");
    addLink("g2", "s1", { status: "REVOKED", revokedAt: new Date(), revokedByUserId: "admin" });
    addLink("g2", "s9");
    const app = await build();
    const r = await app.inject({ method: "GET", url: "/api/guardians/me/guardians", headers: h("su-s1", STUDENT) });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({
      shared: true,
      basis: "MINOR",
      guardians: [{ name: "Parent g1", relationship: "MOTHER", maskedEmail: "a***@gmail.com", activated: false }],
    });
    const adult = await app.inject({ method: "GET", url: "/api/guardians/me/guardians", headers: h("su-s9", STUDENT) });
    expect(adult.json()).toMatchObject({ shared: false, basis: "ADULT_SETTING_OFF" });
    db.settings = { institutionId: "inst-1", shareAdultMovements: true };
    expect((await app.inject({ method: "GET", url: "/api/guardians/me/guardians", headers: h("su-s9", STUDENT) })).json()).toMatchObject({ shared: true, basis: "ADULT_SETTING_ON" });
    expect((await app.inject({ method: "GET", url: "/api/guardians/me/guardians", headers: h("nobody", STUDENT) })).statusCode).toBe(404);
  });
});

describe("guardian reads (acceptance 5-9, 25)", () => {
  const CHILD_KEYS = ["enrolled", "firstName", "relationship", "shared", "studentId"];
  const get = (app: any, id: string, user = "g1", inst = "inst-1") =>
    app.inject({ method: "GET", url: `/api/guardians/me/children/${id}`, headers: h(user, GUARDIAN, inst) });

  it("minor: shared with the setting OFF, exact key sets, movements newest first", async () => {
    addGuardianUser("g1");
    addLink("g1", "s1");
    const now = Date.now();
    db.passes.push(
      { studentId: "s1", status: "COMPLETED", requestedExit: new Date(now - 5 * 3600e3), expectedReturn: new Date(now - 3 * 3600e3), actualExit: new Date(now - 5 * 3600e3), actualReturn: new Date(now - 2 * 3600e3), overdueMinutes: 60, qrExpiresAt: null, reason: "SECRET", passNumber: "P-1" },
      { studentId: "s1", status: "COMPLETED", requestedExit: new Date(now - 30 * 3600e3), expectedReturn: new Date(now - 28 * 3600e3), actualExit: new Date(now - 30 * 3600e3), actualReturn: new Date(now - 28 * 3600e3), overdueMinutes: null, qrExpiresAt: null },
      { studentId: "s1", status: "COMPLETED", requestedExit: new Date(now - 40 * 86400e3), expectedReturn: new Date(now - 40 * 86400e3), actualExit: new Date(now - 40 * 86400e3), actualReturn: new Date(now - 40 * 86400e3), overdueMinutes: 0, qrExpiresAt: null },
    );
    const app = await build();
    const r = await get(app, "s1");
    expect(r.statusCode).toBe(200);
    const j = r.json();
    expect(Object.keys(j).sort()).toEqual(["child", "movements", "state"]);
    expect(Object.keys(j.child).sort()).toEqual(CHILD_KEYS);
    expect(j.child).toEqual({ studentId: "s1", firstName: "Aarav", relationship: "MOTHER", shared: true, enrolled: true });
    expect(j.state).toBe("ON_CAMPUS");
    expect(j.movements).toHaveLength(2); // the 40-day-old one is out of the window
    expect(Object.keys(j.movements[0]).sort()).toEqual(["exitAt", "minutesLate", "returnAt"]);
    expect(j.movements[0].minutesLate).toBe(60);
    expect(j.movements[1].minutesLate).toBe(0);
    expect(JSON.stringify(j)).not.toMatch(/SECRET|P-1|Singh|E-s1|college\.edu/);
  });

  it("adult with the setting OFF: not shared, no movement fields; ON: shared (acceptance 7)", async () => {
    addStudent("sa", ADULT_DOB);
    addGuardianUser("g1");
    addLink("g1", "sa");
    const app = await build();
    const off = await get(app, "sa");
    expect(off.statusCode).toBe(200);
    expect(off.json()).toEqual({ child: { studentId: "sa", firstName: "Aarav", relationship: "MOTHER", shared: false, notSharedReason: "ADULT_NOT_SHARED", enrolled: true } });
    db.settings = { institutionId: "inst-1", shareAdultMovements: true };
    const on = await get(app, "sa");
    expect(on.json().child.shared).toBe(true);
    expect(on.json().movements).toEqual([]);
    expect(JSON.stringify(off.json())).not.toMatch(/ADULT_SETTING|basis|dob/i);
  });

  it("missing or unreadable DOB behaves as an adult (acceptance 9)", async () => {
    for (const [id, dob] of [["sn", null], ["sb", "garbage"], ["sc", "2008-02-30"]] as const) {
      addStudent(id, dob);
      addGuardianUser(`g-${id}`);
      addLink(`g-${id}`, id);
    }
    const app = await build();
    for (const id of ["sn", "sb", "sc"]) {
      expect((await get(app, id, `g-${id}`)).json().child).toMatchObject({ shared: false, notSharedReason: "ADULT_NOT_SHARED" });
    }
    db.settings = { institutionId: "inst-1", shareAdultMovements: true };
    for (const id of ["sn", "sb", "sc"]) expect((await get(app, id, `g-${id}`)).json().child.shared).toBe(true);
  });

  it("a student no longer enrolled shows NOT_ENROLLED and nothing else", async () => {
    addStudent("sg", MINOR_DOB, { status: "GRADUATED" });
    addGuardianUser("g1");
    addLink("g1", "sg");
    const app = await build();
    expect((await get(app, "sg")).json()).toEqual({ child: { studentId: "sg", firstName: "Aarav", relationship: "MOTHER", shared: false, notSharedReason: "NOT_ENROLLED", enrolled: false } });
  });

  it("404 with the same body for no link, a revoked link, another tenant and an unknown id (acceptance 6)", async () => {
    addGuardianUser("g1");
    addGuardianUser("g2");
    addLink("g2", "s1");
    addStudent("sr", MINOR_DOB);
    addLink("g1", "sr", { status: "REVOKED", revokedAt: new Date(), revokedByUserId: "admin" });
    const app = await build();
    const bodies = [];
    for (const [id, user, inst] of [["s1", "g1", "inst-1"], ["sr", "g1", "inst-1"], ["s1", "g2", "inst-2"], ["nope", "g1", "inst-1"]] as const) {
      const r = await get(app, id, user, inst);
      expect(r.statusCode, `${id} ${user} ${inst}`).toBe(404);
      bodies.push(r.body);
    }
    expect(new Set(bodies).size).toBe(1);
    expect(bodies[0]).toBe(JSON.stringify({ error: "Child not found" }));
  });

  it("an inactive guardian account reads nothing", async () => {
    addGuardianUser("g1", { accountStatus: "SUSPENDED" });
    addLink("g1", "s1");
    const app = await build();
    expect((await get(app, "s1")).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: "/api/guardians/me/children", headers: h("g1", GUARDIAN) })).json()).toEqual([]);
  });

  it("list: exact keys, state only when shared, one entry per active link", async () => {
    addStudent("sa", ADULT_DOB);
    addGuardianUser("g1");
    addLink("g1", "s1");
    addLink("g1", "sa");
    const app = await build();
    const r = await app.inject({ method: "GET", url: "/api/guardians/me/children", headers: h("g1", GUARDIAN) });
    const items = r.json();
    expect(items).toHaveLength(2);
    expect(items[0]).toEqual({ studentId: "s1", firstName: "Aarav", relationship: "MOTHER", shared: true, enrolled: true, state: "ON_CAMPUS" });
    expect(items[1]).toEqual({ studentId: "sa", firstName: "Aarav", relationship: "MOTHER", shared: false, notSharedReason: "ADULT_NOT_SHARED", enrolled: true });
  });

  it("G2: an OUTSIDE pass decides the state even when a newer APPROVED pass exists", async () => {
    addGuardianUser("g1");
    addLink("g1", "s1");
    const now = Date.now();
    db.passes.push(
      { studentId: "s1", status: "OUTSIDE", requestedExit: new Date(now - 3600e3), expectedReturn: new Date(now + 3600e3), actualExit: new Date(now - 3500e3), actualReturn: null, overdueMinutes: null, qrExpiresAt: new Date(now + 3600e3) },
      { studentId: "s1", status: "APPROVED", requestedExit: new Date(now + 600e3), expectedReturn: new Date(now + 7200e3), actualExit: null, actualReturn: null, overdueMinutes: null, qrExpiresAt: new Date(now + 7200e3) },
    );
    const app = await build();
    const j = (await get(app, "s1")).json();
    expect(j.state).toBe("OUTSIDE");
    expect(j.expectedReturn).toBe(new Date(now + 3600e3).toISOString());
    expect(j.permittedWindow).toBeUndefined();
    const list = (await app.inject({ method: "GET", url: "/api/guardians/me/children", headers: h("g1", GUARDIAN) })).json();
    expect(list[0].state).toBe("OUTSIDE");
  });

  it("OVERDUE only after expectedReturn + grace", async () => {
    addGuardianUser("g1");
    addLink("g1", "s1");
    const now = Date.now();
    db.passes.push({ studentId: "s1", status: "OUTSIDE", requestedExit: new Date(now - 7200e3), expectedReturn: new Date(now - 5 * 60e3), actualExit: new Date(now - 7000e3), actualReturn: null, overdueMinutes: null, qrExpiresAt: null });
    const app = await build();
    expect((await get(app, "s1")).json().state).toBe("OUTSIDE"); // 5 min late, grace 10
    db.passes[0].expectedReturn = new Date(now - 11 * 60e3);
    expect((await get(app, "s1")).json().state).toBe("OVERDUE");
  });

  it("an approved, unused pass shows the permitted window only", async () => {
    addGuardianUser("g1");
    addLink("g1", "s1");
    const now = Date.now();
    db.passes.push(
      { studentId: "s1", status: "APPROVED", requestedExit: new Date(now + 600e3), expectedReturn: new Date(now + 7200e3), actualExit: null, actualReturn: null, overdueMinutes: null, qrExpiresAt: new Date(now + 7200e3) },
      { studentId: "s1", status: "APPROVED", requestedExit: new Date(now - 9 * 3600e3), expectedReturn: new Date(now - 8 * 3600e3), actualExit: null, actualReturn: null, overdueMinutes: null, qrExpiresAt: new Date(now - 3600e3) },
    );
    const app = await build();
    const j = (await get(app, "s1")).json();
    expect(j.state).toBe("ON_CAMPUS");
    expect(j.permittedWindow).toEqual({ from: new Date(now + 600e3).toISOString(), to: new Date(now + 7200e3).toISOString() });
    expect(j.expectedReturn).toBeUndefined();
  });
});

describe("admin summary (G6)", () => {
  it("returns the exact shape and counts unknown DOBs", async () => {
    addStudent("sa", ADULT_DOB);
    addStudent("su", null);
    addGuardianUser("g1");
    addLink("g1", "su");
    addLink("g1", "sa");
    const app = await build();
    const r = await app.inject({ method: "GET", url: "/api/guardians/summary", headers: h("a", MANAGE) });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({
      shareAdultMovements: false,
      activeLinks: 2,
      unactivatedGuardians: 1,
      linkedStudentsWithUnknownDob: 1,
      studentsWithUnknownDob: 1,
      capped: false,
    });
  });
});
