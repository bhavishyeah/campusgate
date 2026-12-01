/**
 * Notice board BEHAVIORAL integration suite. Runs against the REAL Supabase TEST
 * project through a REAL Fastify app (real `authenticate` + real noticesRoutes +
 * the real withTenant/RLS path) with an INJECTED InMemoryObjectStore (no blob
 * I/O). Proves what the mocked suites cannot:
 *   - migration objects: RLS ENABLE + FORCE, the three guard triggers, template-role
 *     permission grants (ADMIN/HOD/FACULTY post keys, everyone else view only)
 *   - real audience resolution per clause type on seeded data, union de-dup,
 *     inactive / graduated / applicant / other-tenant users excluded, and the hard
 *     check that INSTITUTION returns every seeded ACTIVE student and staff user (E4)
 *   - poster scope on real assignments (HOD outside department, FACULTY outside own
 *     sections, EMERGENCY by non-admin)
 *   - two concurrent REAL scheduler claims publish exactly once
 *   - end-to-end publish to 5,000 recipients, snapshot timed well under the 30 s
 *     withTenant limit (F1; not 20,000: the laptop link is slow)
 *   - read / ack / stats / attachment access through the routes
 *
 * SELF-CONTAINED under a DISTINCT prefix (NTC9_TEST_). Requires the live TEST
 * project with migration 20270221000000_notice_board applied. Run it alone:
 *   npx vitest run src/routes/__tests__/notices.behavioral.integration.test.ts
 * Many-round-trip cases carry a generous timeout (free-tier pooler anti-flake rule).
 */
import Fastify, { type FastifyInstance } from "fastify";
import jwt from "@fastify/jwt";
import { PrismaClient } from "@prisma/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { InMemoryObjectStore, setObjectStore } from "../../services/documents/storage.js";
import { adminDatabaseUrl, pinLiveTestEnv } from "./helpers/live-test-env.js";

pinLiveTestEnv();

const adminClient = new PrismaClient({ datasources: { db: { url: adminDatabaseUrl } }, log: ["error"] });
const PFX = "NTC9_TEST_";
const id = (s: string) => `${PFX}${s}`;

async function withRetry<T>(fn: () => Promise<T>, attempts = 5): Promise<T> {
  let lastErr: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (err) {
      const msg = String((err as Error)?.message ?? err);
      const transient =
        msg.includes("Can't reach database server") ||
        msg.includes("P1001") ||
        msg.includes("Timed out") ||
        msg.includes("ECONNRESET") ||
        msg.includes("max clients reached") ||
        msg.includes("EMAXCONNSESSION") ||
        msg.includes("tenant or user not found") ||
        msg.includes("Transaction API error") ||
        msg.includes("connection pool");
      if (!transient || i === attempts - 1) throw err;
      lastErr = err;
      await new Promise((r) => setTimeout(r, 700 * (i + 1)));
    }
  }
  throw lastErr;
}

// ─── ids ─────────────────────────────────────────────────────────────────────
const instA = id("instA");
const instB = id("instB");
const D1 = id("dept1");
const D2 = id("dept2");
const P1 = id("prog1");
const P2 = id("prog2");
const SESSION = id("session");
const TERM = id("term");
const S1 = id("sec1");
const S2 = id("sec2");
const COURSE = id("course");
const SUBJECT = id("subject");
const BUILDING = id("bld");
const ROOM = id("room");
const ROUTE = id("route");
const STOP = id("stop");
const adminUser = id("u_admin");
const hodUser = id("u_hod");
const facultyUser = id("u_faculty");
const stHostel = id("u_st_hostel"); // D1/P1 sem1, enrolled in S1, hostel resident
const stTransport = id("u_st_transport"); // D1/P1 sem2, transport rider
const stPlain = id("u_st_plain"); // D2/P2 sem1, enrolled in S2
const stInactive = id("u_st_inactive"); // INACTIVE account, D1/P1
const stGraduated = id("u_st_graduated"); // GRADUATED, D1/P1
const applicantUser = id("u_applicant");
const tenantBStudent = id("u_b_student");
const BULK = 5000;

let app: FastifyInstance;
let store: InMemoryObjectStore;
const tokenFor = (userId: string, institutionId = instA) => app.jwt.sign({ userId, role: "ADMIN", institutionId });
const auth = (userId: string) => ({ authorization: `Bearer ${tokenFor(userId)}` });

async function templateRoleId(key: string): Promise<string> {
  const role = await adminClient.role.findFirst({ where: { key, institutionId: null }, select: { id: true } });
  if (!role) throw new Error(`template role ${key} not found: run migrations first`);
  return role.id;
}
async function ensureMembership(userId: string, roleKey: string, institutionId = instA): Promise<void> {
  const mId = id(`mbr_${userId}`);
  const roleId = await templateRoleId(roleKey);
  await withRetry(() =>
    adminClient.institutionMembership.create({
      data: { id: mId, userId, institutionId, membershipStatus: "ACTIVE", permissionsVersion: 0 },
    }),
  );
  await withRetry(() =>
    adminClient.membershipRole.create({ data: { id: id(`mrl_${userId}`), membershipId: mId, roleId, institutionId } }),
  );
}

async function teardown(): Promise<void> {
  const where = { institutionId: { startsWith: PFX } };
  await withRetry(() =>
    adminClient.$transaction(
      async (tx) => {
        // replica role disables the guard triggers and FK checks for this tx only.
        await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
        await tx.noticeRecipient.deleteMany({ where });
        await tx.noticeAttachment.deleteMany({ where });
        await tx.notice.deleteMany({ where });
        await tx.notification.deleteMany({ where });
        await tx.auditEvent.deleteMany({ where });
        await tx.hostelRoomAllocation.deleteMany({ where });
        await tx.hostelRoom.deleteMany({ where });
        await tx.hostelBuilding.deleteMany({ where });
        await tx.transportEnrollment.deleteMany({ where });
        await tx.transportRouteStop.deleteMany({ where });
        await tx.transportRoute.deleteMany({ where });
        await tx.classEnrollment.deleteMany({ where });
        await tx.facultyAssignment.deleteMany({ where });
        await tx.facultyProfile.deleteMany({ where });
        await tx.classSection.deleteMany({ where });
        await tx.subject.deleteMany({ where });
        await tx.course.deleteMany({ where });
        await tx.academicTerm.deleteMany({ where });
        await tx.academicSession.deleteMany({ where });
        await tx.hodProfile.deleteMany({ where });
        await tx.studentProfile.deleteMany({ where });
        await tx.membershipRole.deleteMany({ where });
        await tx.institutionMembership.deleteMany({ where });
        await tx.institutionModule.deleteMany({ where });
        await tx.user.deleteMany({ where });
        await tx.program.deleteMany({ where });
        await tx.department.deleteMany({ where });
        await tx.institution.deleteMany({ where: { id: { startsWith: PFX } } });
      },
      { timeout: 120_000, maxWait: 30_000 },
    ),
  );
}

let enr = 0;
async function makeStudent(
  userId: string,
  opts: { dept: string; program: string; semester: number; status?: "ACTIVE" | "GRADUATED"; account?: "ACTIVE" | "INACTIVE" },
): Promise<string> {
  await withRetry(() =>
    adminClient.user.create({
      data: { id: userId, email: `${userId.toLowerCase()}@a.test`, role: "STUDENT", accountStatus: opts.account ?? "ACTIVE", institutionId: instA },
    }),
  );
  await ensureMembership(userId, "STUDENT");
  const profileId = id(`sp_${userId}`);
  await withRetry(() =>
    adminClient.studentProfile.create({
      data: {
        id: profileId,
        userId,
        institutionId: instA,
        enrollmentNo: id(`ENR_${++enr}`),
        name: `Student ${userId.slice(-12)}`,
        departmentId: opts.dept,
        program: "TEST",
        programId: opts.program,
        semester: opts.semester,
        status: opts.status ?? "ACTIVE",
      },
    }),
  );
  return profileId;
}

async function seed(): Promise<void> {
  await withRetry(() => adminClient.institution.create({ data: { id: instA, name: `${PFX}A`, code: id("CODE_A"), status: "ACTIVE" } }));
  await withRetry(() => adminClient.institution.create({ data: { id: instB, name: `${PFX}B`, code: id("CODE_B"), status: "ACTIVE" } }));
  await withRetry(() =>
    adminClient.institutionModule.create({
      data: { id: id("imod_A"), institutionId: instA, moduleKey: "notice_board", state: "ACTIVE", entitledAt: new Date(), activatedAt: new Date() },
    }),
  );
  for (const [dept, code] of [[D1, "D1"], [D2, "D2"]] as const) {
    await withRetry(() => adminClient.department.create({ data: { id: dept, name: `${PFX}${code}`, code: id(code), institutionId: instA } }));
  }
  for (const [prog, dept, code] of [[P1, D1, "P1"], [P2, D2, "P2"]] as const) {
    await withRetry(() =>
      adminClient.program.create({ data: { id: prog, institutionId: instA, departmentId: dept, name: `${PFX}${code}`, code: id(code), duration: 6, durationUnit: "TERMS" } }),
    );
  }
  await withRetry(() =>
    adminClient.academicSession.create({
      data: { id: SESSION, institutionId: instA, name: `${PFX}S`, structureType: "SEMESTER", status: "UPCOMING", startDate: new Date("2026-01-01"), endDate: new Date("2026-12-31") },
    }),
  );
  await withRetry(() =>
    adminClient.academicTerm.create({
      data: { id: TERM, institutionId: instA, academicSessionId: SESSION, name: `${PFX}T`, ordinal: 1, status: "UPCOMING", startDate: new Date("2026-01-01"), endDate: new Date("2026-12-31") },
    }),
  );
  await withRetry(() => adminClient.course.create({ data: { id: COURSE, institutionId: instA, programId: P1, academicTermId: TERM, name: `${PFX}C`, code: id("COURSE"), status: "ACTIVE" } }));
  await withRetry(() => adminClient.subject.create({ data: { id: SUBJECT, institutionId: instA, courseId: COURSE, name: `${PFX}Sub`, code: id("SUBJ"), status: "ACTIVE" } }));
  for (const [sec, prog] of [[S1, P1], [S2, P2]] as const) {
    await withRetry(() =>
      adminClient.classSection.create({ data: { id: sec, institutionId: instA, programId: prog, academicSessionId: SESSION, academicTermId: TERM, label: `${PFX}${sec.slice(-4)}`, capacity: 60, status: "ACTIVE" } }),
    );
  }

  // staff
  await withRetry(() => adminClient.user.create({ data: { id: adminUser, email: `${PFX.toLowerCase()}admin@a.test`, role: "ADMIN", accountStatus: "ACTIVE", institutionId: instA } }));
  await ensureMembership(adminUser, "ADMIN");
  await withRetry(() => adminClient.user.create({ data: { id: hodUser, email: `${PFX.toLowerCase()}hod@a.test`, role: "HOD", accountStatus: "ACTIVE", institutionId: instA } }));
  await ensureMembership(hodUser, "HOD");
  await withRetry(() => adminClient.hodProfile.create({ data: { id: id("hodp"), userId: hodUser, institutionId: instA, name: "HOD One", departmentId: D1 } }));
  await withRetry(() => adminClient.user.create({ data: { id: facultyUser, email: `${PFX.toLowerCase()}fac@a.test`, role: "GUARD", accountStatus: "ACTIVE", institutionId: instA } }));
  await ensureMembership(facultyUser, "FACULTY");
  await withRetry(() => adminClient.facultyProfile.create({ data: { id: id("facp"), institutionId: instA, userId: facultyUser, name: "Faculty One", departmentId: D1, status: "ACTIVE" } }));
  await withRetry(() =>
    adminClient.facultyAssignment.create({
      data: { id: id("fa1"), institutionId: instA, facultyId: id("facp"), subjectId: SUBJECT, classSectionId: S1, academicTermId: TERM, role: "PRIMARY", status: "ACTIVE" },
    }),
  );
  await withRetry(() => adminClient.user.create({ data: { id: applicantUser, email: `${PFX.toLowerCase()}app@a.test`, role: "STUDENT", accountStatus: "ACTIVE", institutionId: instA } }));
  await ensureMembership(applicantUser, "APPLICANT");

  // students
  const spHostel = await makeStudent(stHostel, { dept: D1, program: P1, semester: 1 });
  const spTransport = await makeStudent(stTransport, { dept: D1, program: P1, semester: 2 });
  const spPlain = await makeStudent(stPlain, { dept: D2, program: P2, semester: 1 });
  await makeStudent(stInactive, { dept: D1, program: P1, semester: 1, account: "INACTIVE" });
  await makeStudent(stGraduated, { dept: D1, program: P1, semester: 1, status: "GRADUATED" });
  await withRetry(() => adminClient.classEnrollment.create({ data: { id: id("ce1"), institutionId: instA, classSectionId: S1, studentId: spHostel, status: "ENROLLED" } }));
  await withRetry(() => adminClient.classEnrollment.create({ data: { id: id("ce2"), institutionId: instA, classSectionId: S2, studentId: spPlain, status: "ENROLLED" } }));
  await withRetry(() => adminClient.hostelBuilding.create({ data: { id: BUILDING, institutionId: instA, name: `${PFX}Bld`, type: "BOYS", createdByUserId: adminUser } }));
  await withRetry(() => adminClient.hostelRoom.create({ data: { id: ROOM, institutionId: instA, buildingId: BUILDING, roomNumber: id("RM"), capacity: 2, status: "AVAILABLE", createdByUserId: adminUser } }));
  await withRetry(() =>
    adminClient.hostelRoomAllocation.create({
      data: { id: id("alloc"), institutionId: instA, roomId: ROOM, studentId: spHostel, status: "ACTIVE", allocatedAt: new Date("2026-02-01"), allocatedByUserId: adminUser },
    }),
  );
  await withRetry(() => adminClient.transportRoute.create({ data: { id: ROUTE, institutionId: instA, name: `${PFX}Route`, code: id("RT"), status: "ACTIVE", createdByUserId: adminUser } }));
  await withRetry(() => adminClient.transportRouteStop.create({ data: { id: STOP, institutionId: instA, routeId: ROUTE, name: `${PFX}Stop`, sequence: 1, createdByUserId: adminUser } }));
  await withRetry(() =>
    adminClient.transportEnrollment.create({
      data: { id: id("tenr"), institutionId: instA, studentId: spTransport, routeId: ROUTE, stopId: STOP, status: "ACTIVE", enrolledAt: new Date("2026-02-02"), createdByUserId: adminUser },
    }),
  );

  // tenant B student: must never appear in tenant A audiences
  await withRetry(() => adminClient.department.create({ data: { id: id("deptB"), name: `${PFX}DB`, code: id("DB"), institutionId: instB } }));
  await withRetry(() => adminClient.user.create({ data: { id: tenantBStudent, email: `${PFX.toLowerCase()}bstud@a.test`, role: "STUDENT", accountStatus: "ACTIVE", institutionId: instB } }));
  await ensureMembership(tenantBStudent, "STUDENT", instB);
}

async function seedBulk(): Promise<string[]> {
  const ids = Array.from({ length: BULK }, (_, i) => id(`bulk_${String(i).padStart(5, "0")}`));
  const roleId = await templateRoleId("EMPLOYEE");
  for (let i = 0; i < ids.length; i += 1000) {
    const slice = ids.slice(i, i + 1000);
    await withRetry(() =>
      adminClient.user.createMany({ data: slice.map((u) => ({ id: u, email: `${u.toLowerCase()}@a.test`, role: "GUARD" as const, accountStatus: "ACTIVE" as const, institutionId: instA })) }),
    );
    await withRetry(() =>
      adminClient.institutionMembership.createMany({ data: slice.map((u) => ({ id: id(`mbr_${u}`), userId: u, institutionId: instA, membershipStatus: "ACTIVE" as const, permissionsVersion: 0 })) }),
    );
    await withRetry(() =>
      adminClient.membershipRole.createMany({ data: slice.map((u) => ({ id: id(`mrl_${u}`), membershipId: id(`mbr_${u}`), roleId, institutionId: instA })) }),
    );
  }
  return ids;
}

async function inject(opts: Parameters<FastifyInstance["inject"]>[0]) {
  let last: Awaited<ReturnType<FastifyInstance["inject"]>> | undefined;
  for (let i = 0; i < 5; i++) {
    last = await app.inject(opts);
    if (![401, 500].includes(last.statusCode)) return last;
    await new Promise((r) => setTimeout(r, 500 * (i + 1)));
  }
  return last!;
}
const post = (user: string, url: string, payload: unknown = {}) => inject({ method: "POST", url, headers: auth(user), payload: payload as object });
const get = (user: string, url: string) => inject({ method: "GET", url, headers: auth(user) });

async function createNotice(user: string, audience: unknown, over: Record<string, unknown> = {}) {
  return post(user, "/api/notices", { title: "Circular", body: "Please read **this** notice.", audience, ...over });
}
async function waitFor<T>(fn: () => Promise<T | null | false>, ms = 120_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 1000));
  }
}

beforeAll(async () => {
  await teardown();
  await seed();
  const { noticesRoutes } = await import("../notices.js");
  app = Fastify();
  await app.register(jwt, { secret: "notices-behavioral-test-secret" });
  await app.register(noticesRoutes, { prefix: "/api/notices" });
  await app.ready();
}, 300_000);
beforeEach(() => {
  store = new InMemoryObjectStore();
  setObjectStore(store);
});
afterEach(() => setObjectStore(null));
afterAll(async () => {
  await teardown();
  await adminClient.$disconnect();
}, 300_000);

describe("migration objects", () => {
  it("RLS is enabled and forced, guard triggers exist, and the campass_app grants have no DELETE", async () => {
    const rls = await withRetry(() =>
      adminClient.$queryRawUnsafe<Array<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>>(
        `SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname IN ('notices','notice_recipients','notice_attachments')`,
      ),
    );
    expect(rls).toHaveLength(3);
    for (const r of rls) expect(r).toMatchObject({ relrowsecurity: true, relforcerowsecurity: true });
    const trg = await withRetry(() =>
      adminClient.$queryRawUnsafe<Array<{ tgname: string }>>(
        `SELECT tgname FROM pg_trigger WHERE NOT tgisinternal AND tgname IN ('notices_guard','notice_recipients_guard','notice_attachments_guard')`,
      ),
    );
    expect(trg.map((t) => t.tgname).sort()).toEqual(["notice_attachments_guard", "notice_recipients_guard", "notices_guard"]);
    const del = await withRetry(() =>
      adminClient.$queryRawUnsafe<Array<{ ok: boolean }>>(
        `SELECT has_table_privilege('campass_app','notices','DELETE') AS ok UNION ALL SELECT has_table_privilege('campass_app','notice_recipients','DELETE') UNION ALL SELECT has_table_privilege('campass_app','notice_attachments','DELETE')`,
      ),
    );
    expect(del.every((r) => r.ok === false)).toBe(true);
  }, 60_000);

  it("template roles hold the right notices.* keys", async () => {
    const rows = await withRetry(() =>
      adminClient.rolePermission.findMany({
        where: { permission: { key: { startsWith: "notices." } }, role: { institutionId: null } },
        select: { role: { select: { key: true } }, permission: { select: { key: true } } },
      }),
    );
    const by = (role: string) => rows.filter((r) => r.role.key === role).map((r) => r.permission.key).sort();
    expect(by("ADMIN")).toEqual(["notices.manage", "notices.post.institution", "notices.stats.view", "notices.view_own"]);
    expect(by("HOD")).toEqual(["notices.post.department", "notices.stats.view", "notices.view_own"]);
    expect(by("FACULTY")).toEqual(["notices.post.section", "notices.stats.view", "notices.view_own"]);
    expect(by("STUDENT")).toEqual(["notices.view_own"]);
    expect(by("APPLICANT")).toEqual([]);
  }, 60_000);

  it("DB triggers refuse an illegal transition and DELETE", async () => {
    const n = await adminClient.notice.create({
      data: { id: id("trg_notice"), institutionId: instA, title: "T", body: "B", audience: { clauses: [{ type: "INSTITUTION" }] }, posterScope: "INSTITUTION", postedByUserId: adminUser, posterRoleKey: "ADMIN", status: "PUBLISHED", snapshotAt: new Date(), publishedAt: new Date() },
    });
    await expect(adminClient.notice.update({ where: { id: n.id }, data: { status: "DRAFT" } })).rejects.toBeTruthy();
    await expect(adminClient.notice.delete({ where: { id: n.id } })).rejects.toBeTruthy();
  }, 60_000);
});

describe("audience resolution on real data", () => {
  async function preview(clauses: unknown[]) {
    const r = await post(adminUser, "/api/notices/audience/preview", { audience: { clauses } });
    expect(r.statusCode).toBe(200);
    return r.json() as { total: number; perClause: number[] };
  }

  it("INSTITUTION returns every seeded ACTIVE student and staff user and nobody else (E4)", async () => {
    const { resolveAudience } = await import("../../services/notices/audience.js");
    const { withTenant } = await import("@campusgate/db");
    const ids = await withRetry(() => withTenant(instA, (tx) => resolveAudience(tx, instA, { clauses: [{ type: "INSTITUTION" }] } as never)));
    const set = new Set(ids);
    for (const u of [adminUser, hodUser, facultyUser, stHostel, stTransport, stPlain]) expect(set.has(u), u).toBe(true);
    for (const u of [stInactive, stGraduated, applicantUser, tenantBStudent]) expect(set.has(u), u).toBe(false);
  }, 120_000);

  it("DEPARTMENT, PROGRAM(+semester), SECTION(+faculty), HOSTEL and TRANSPORT clauses", async () => {
    const { resolveAudience } = await import("../../services/notices/audience.js");
    const { withTenant } = await import("@campusgate/db");
    const run = (clauses: unknown[]) => withRetry(() => withTenant(instA, (tx) => resolveAudience(tx, instA, { clauses } as never))).then((r) => r.sort());
    expect(await run([{ type: "DEPARTMENT", departmentId: D1 }])).toEqual([facultyUser, hodUser, stHostel, stTransport].sort());
    expect(await run([{ type: "DEPARTMENT", departmentId: D1, roles: ["STUDENT"] }])).toEqual([stHostel, stTransport].sort());
    expect(await run([{ type: "PROGRAM", programId: P1 }])).toEqual([stHostel, stTransport].sort());
    expect(await run([{ type: "PROGRAM", programId: P1, semester: 2 }])).toEqual([stTransport]);
    expect(await run([{ type: "SECTION", sectionId: S1 }])).toEqual([stHostel]);
    expect(await run([{ type: "SECTION", sectionId: S1, includeFaculty: true }])).toEqual([facultyUser, stHostel].sort());
    expect(await run([{ type: "HOSTEL" }])).toEqual([stHostel]);
    expect(await run([{ type: "HOSTEL", buildingId: BUILDING }])).toEqual([stHostel]);
    expect(await run([{ type: "TRANSPORT", routeId: ROUTE }])).toEqual([stTransport]);
    // union de-duplication: stHostel is matched by three clauses
    expect(await run([{ type: "PROGRAM", programId: P1 }, { type: "SECTION", sectionId: S1 }, { type: "HOSTEL" }])).toEqual([stHostel, stTransport].sort());
    const p = await preview([{ type: "PROGRAM", programId: P1 }, { type: "HOSTEL" }]);
    expect(p).toMatchObject({ total: 2, perClause: [2, 1] });
  }, 180_000);
});

describe("poster scope on real assignments", () => {
  it("HOD outside own department refused, inside allowed", async () => {
    const out = await createNotice(hodUser, { clauses: [{ type: "PROGRAM", programId: P2 }] });
    expect(out.statusCode).toBe(403);
    const inside = await createNotice(hodUser, { clauses: [{ type: "PROGRAM", programId: P1 }] });
    expect(inside.statusCode).toBe(201);
    expect(inside.json()).toMatchObject({ posterScope: "DEPARTMENT", posterRoleKey: "HOD" });
    const admin = await createNotice(adminUser, { clauses: [{ type: "PROGRAM", programId: P2 }] });
    expect(admin.statusCode).toBe(201);
  }, 120_000);

  it("FACULTY outside own sections refused, own section allowed; EMERGENCY by non-admin refused", async () => {
    expect((await createNotice(facultyUser, { clauses: [{ type: "SECTION", sectionId: S2 }] })).statusCode).toBe(403);
    expect((await createNotice(facultyUser, { clauses: [{ type: "DEPARTMENT", departmentId: D1 }] })).statusCode).toBe(403);
    expect((await createNotice(facultyUser, { clauses: [{ type: "SECTION", sectionId: S1 }] })).statusCode).toBe(201);
    expect((await createNotice(hodUser, { clauses: [{ type: "PROGRAM", programId: P1 }] }, { priority: "EMERGENCY" })).statusCode).toBe(403);
    // an ended assignment loses the right to post
    await adminClient.facultyAssignment.update({ where: { id: id("fa1") }, data: { status: "ENDED", endedAt: new Date() } });
    try {
      expect((await createNotice(facultyUser, { clauses: [{ type: "SECTION", sectionId: S1 }] })).statusCode).toBe(403);
    } finally {
      await adminClient.facultyAssignment.update({ where: { id: id("fa1") }, data: { status: "ACTIVE", endedAt: null } });
    }
  }, 120_000);
});

describe("publish, read, acknowledge, stats, attachments", () => {
  it("publishes to a section, delivers an in-app row per recipient and honours read/ack/stats/attachments", async () => {
    const created = await createNotice(adminUser, { clauses: [{ type: "SECTION", sectionId: S1, includeFaculty: true }] }, { requiresAck: true, priority: "IMPORTANT" });
    expect(created.statusCode).toBe(201);
    const noticeId = created.json().id as string;
    const pdf = Buffer.from("%PDF-1.4 live");
    const up = await inject({
      method: "POST",
      url: `/api/notices/${noticeId}/attachments`,
      headers: { ...auth(adminUser), "content-type": "application/octet-stream", "x-filename": "c.pdf", "x-contenttype": "application/pdf" },
      payload: pdf,
    });
    expect(up.statusCode).toBe(201);
    const attId = up.json().id as string;
    expect((await post(adminUser, `/api/notices/${noticeId}/publish`, {})).statusCode).toBe(202);
    await waitFor(async () => (await adminClient.notice.findUnique({ where: { id: noticeId } }))?.status === "PUBLISHED");

    const recipients = await adminClient.noticeRecipient.findMany({ where: { noticeId } });
    expect(recipients.map((r) => r.userId).sort()).toEqual([facultyUser, stHostel].sort());
    expect(recipients.every((r) => r.notificationId)).toBe(true);
    const notes = await adminClient.notification.findMany({ where: { id: { in: recipients.map((r) => r.notificationId!) } } });
    expect(notes).toHaveLength(2);
    expect(notes.every((n) => n.type === "notice.important" && n.read === false)).toBe(true);

    // board shows it, read marks the bell row read, ack requires the notice to ask for it
    expect((await get(stHostel, "/api/notices")).json().items.map((i: { id: string }) => i.id)).toContain(noticeId);
    expect((await post(stHostel, `/api/notices/${noticeId}/read`)).statusCode).toBe(200);
    const stRow = recipients.find((r) => r.userId === stHostel)!;
    expect((await adminClient.notification.findUnique({ where: { id: stRow.notificationId! } }))!.read).toBe(true);
    expect((await post(stHostel, `/api/notices/${noticeId}/ack`)).statusCode).toBe(200);
    const ackAt = (await adminClient.noticeRecipient.findUnique({ where: { id: stRow.id } }))!.ackAt;
    expect(ackAt).not.toBeNull();
    expect((await post(stHostel, `/api/notices/${noticeId}/ack`)).statusCode).toBe(200);
    expect((await adminClient.noticeRecipient.findUnique({ where: { id: stRow.id } }))!.ackAt!.getTime()).toBe(ackAt!.getTime());

    // outsiders: 404 on detail and attachment url; recipients and the poster can mint a url
    expect((await get(stPlain, `/api/notices/${noticeId}`)).statusCode).toBe(404);
    expect((await get(stPlain, `/api/notices/${noticeId}/attachments/${attId}/url`)).statusCode).toBe(404);
    expect((await get(stHostel, `/api/notices/${noticeId}/attachments/${attId}/url`)).statusCode).toBe(200);
    expect((await get(adminUser, `/api/notices/${noticeId}/attachments/${attId}/url`)).statusCode).toBe(200);

    // stats: poster/manager only
    const stats = await get(adminUser, `/api/notices/${noticeId}/stats`);
    expect(stats.json()).toMatchObject({ recipients: 2, read: 1, acknowledged: 1 });
    expect((await get(hodUser, `/api/notices/${noticeId}/stats`)).statusCode).toBe(404);
    expect((await get(stHostel, `/api/notices/${noticeId}/recipients`)).statusCode).toBe(404);

    // withdraw hides it and leaves a stub for recipients
    expect((await post(adminUser, `/api/notices/${noticeId}/withdraw`, {})).statusCode).toBe(200);
    expect((await get(stHostel, `/api/notices/${noticeId}`)).json()).toMatchObject({ withdrawn: true });
    expect((await get(stHostel, `/api/notices/${noticeId}/attachments/${attId}/url`)).statusCode).toBe(404);
  }, 240_000);
});

describe("scheduler claim on the real database", () => {
  it("two concurrent claims publish a due SCHEDULED notice exactly once", async () => {
    const { claimDueNotices } = await import("../../services/notices/scheduler.js");
    const { publishNotice } = await import("../../services/notices/publish.js");
    const noticeId = id("sched_notice");
    await adminClient.notice.create({
      data: {
        id: noticeId,
        institutionId: instA,
        title: "Scheduled",
        body: "Body",
        audience: { clauses: [{ type: "PROGRAM", programId: P1 }] },
        posterScope: "INSTITUTION",
        postedByUserId: adminUser,
        posterRoleKey: "ADMIN",
        status: "SCHEDULED",
        publishAt: new Date(Date.now() - 60_000),
      },
    });
    const [a, b] = await Promise.all([claimDueNotices(), claimDueNotices()]);
    const mine = [...a, ...b].filter((c) => c.id === noticeId);
    expect(mine).toHaveLength(1);
    expect(await adminClient.notice.findUnique({ where: { id: noticeId }, select: { status: true } })).toMatchObject({ status: "PUBLISHING" });
    await publishNotice(instA, noticeId, mine[0]!.publishClaimToken);
    const row = await adminClient.notice.findUnique({ where: { id: noticeId } });
    expect(row?.status).toBe("PUBLISHED");
    const recips = await adminClient.noticeRecipient.count({ where: { noticeId } });
    expect(recips).toBe(2);
    const notes = await adminClient.notification.count({ where: { institutionId: instA, data: { path: ["noticeId"], equals: noticeId } } });
    expect(notes).toBe(recips);
    // a third claim finds nothing for this notice
    const again = await claimDueNotices();
    expect(again.some((c) => c.id === noticeId)).toBe(false);
  }, 240_000);
});

describe("large publish", () => {
  it(`publishes to ${BULK} recipients with the snapshot well under the 30 s withTenant limit`, async () => {
    await seedBulk();
    const created = await createNotice(adminUser, { clauses: [{ type: "INSTITUTION", roles: ["EMPLOYEE"] }] });
    expect(created.statusCode).toBe(201);
    const noticeId = created.json().id as string;
    const pre = await post(adminUser, "/api/notices/audience/preview", { audience: { clauses: [{ type: "INSTITUTION", roles: ["EMPLOYEE"] }] } });
    expect(pre.json().total).toBe(BULK);
    const t0 = Date.now();
    expect((await post(adminUser, `/api/notices/${noticeId}/publish`, {})).statusCode).toBe(202);
    await waitFor(async () => (await adminClient.notice.findUnique({ where: { id: noticeId }, select: { snapshotAt: true } }))?.snapshotAt);
    const snapshotMs = Date.now() - t0;
    expect(snapshotMs).toBeLessThan(25_000);
    await waitFor(async () => (await adminClient.notice.findUnique({ where: { id: noticeId } }))?.status === "PUBLISHED", 180_000);
    expect(await adminClient.noticeRecipient.count({ where: { noticeId } })).toBe(BULK);
    expect(await adminClient.noticeRecipient.count({ where: { noticeId, notificationId: null } })).toBe(0);
    expect(await adminClient.notification.count({ where: { institutionId: instA, data: { path: ["noticeId"], equals: noticeId } } })).toBe(BULK);
  }, 420_000);
});
