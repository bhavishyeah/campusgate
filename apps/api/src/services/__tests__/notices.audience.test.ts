import { describe, expect, it } from "vitest";
import { previewAudience, resolveAudience } from "../notices/audience.js";

// A tiny fake that applies the filters resolveAudience builds, so inactive users,
// bad student statuses and other tenants are genuinely excluded by the where clauses.
interface U { id: string; inst: string; active: boolean }
const users: U[] = [
  { id: "s1", inst: "i", active: true },
  { id: "s2", inst: "i", active: true },
  { id: "sInactive", inst: "i", active: false },
  { id: "sGrad", inst: "i", active: true },
  { id: "f1", inst: "i", active: true },
  { id: "h1", inst: "i", active: true },
  { id: "x1", inst: "other", active: true },
];
const userOk = (id: string, where: any) => {
  const u = users.find((x) => x.id === id)!;
  const cond = where?.user ?? where;
  return u.inst === cond.institutionId && (cond.accountStatus ? u.active : true);
};
const students = [
  { userId: "s1", dept: "D1", program: "P1", semester: 1, status: "ACTIVE" },
  { userId: "s2", dept: "D1", program: "P1", semester: 2, status: "ON_LEAVE" },
  { userId: "sInactive", dept: "D1", program: "P1", semester: 1, status: "ACTIVE" },
  { userId: "sGrad", dept: "D1", program: "P1", semester: 1, status: "GRADUATED" },
  { userId: "x1", dept: "D1", program: "P1", semester: 1, status: "ACTIVE" },
];

const tx: any = {
  institutionMembership: {
    findMany: async (a: any) => {
      const notIn = a.where.roles.some.role.key.notIn as string[] | undefined;
      const inn = a.where.roles.some.role.key.in as string[] | undefined;
      const memberships = [
        { userId: "s1", role: "STUDENT" }, { userId: "sInactive", role: "STUDENT" }, { userId: "f1", role: "FACULTY" },
        { userId: "h1", role: "HOD" }, { userId: "x1", role: "STUDENT" }, { userId: "app", role: "APPLICANT" },
      ];
      return memberships
        .filter((m) => (inn ? inn.includes(m.role) : !notIn!.includes(m.role)))
        .filter((m) => m.userId === "app" ? false : a.where.user.institutionId === (users.find((u) => u.id === m.userId)?.inst) && users.find((u) => u.id === m.userId)!.active)
        .map((m) => ({ userId: m.userId }));
    },
  },
  studentProfile: {
    findMany: async (a: any) => {
      const w = a.where;
      return students
        .filter((s) => (w.departmentId ? s.dept === w.departmentId : true))
        .filter((s) => (w.programId ? s.program === w.programId : true))
        .filter((s) => (w.semester !== undefined ? s.semester === w.semester : true))
        .filter((s) => w.status.in.includes(s.status))
        .filter((s) => userOk(s.userId, w))
        .map((s) => ({ userId: s.userId }));
    },
  },
  facultyProfile: { findMany: async (a: any) => (userOk("f1", a.where) && a.where.departmentId === "D1" ? [{ userId: "f1" }] : []) },
  hodProfile: { findMany: async (a: any) => (userOk("h1", a.where) && a.where.departmentId === "D1" ? [{ userId: "h1" }] : []) },
  classEnrollment: {
    findMany: async (a: any) =>
      a.where.classSectionId === "SEC1"
        ? students.filter((s) => ["s1", "s2", "sGrad", "sInactive", "x1"].includes(s.userId) && a.where.student.status.in.includes(s.status) && userOk(s.userId, a.where.student)).map((s) => ({ student: { userId: s.userId } }))
        : [],
  },
  facultyAssignment: { findMany: async () => [{ faculty: { userId: "f1" } }, { faculty: { userId: "f1" } }] },
  hostelRoomAllocation: {
    findMany: async (a: any) =>
      ["s1", "x1"].filter((id) => userOk(id, a.where.student)).map((id) => ({ student: { userId: id } })),
  },
  transportEnrollment: { findMany: async () => [{ student: { userId: "s2" } }, { student: { userId: "s1" } }] },
};

const run = (clauses: any[]) => resolveAudience(tx, "i", { clauses } as any).then((r) => r.sort());

describe("audience resolution", () => {
  it("INSTITUTION returns every active student and staff user, not applicants, inactive or other tenants", async () => {
    expect(await run([{ type: "INSTITUTION" }])).toEqual(["f1", "h1", "s1"]);
  });
  it("INSTITUTION with roles restricts to those roles", async () => {
    expect(await run([{ type: "INSTITUTION", roles: ["FACULTY", "HOD"] }])).toEqual(["f1", "h1"]);
  });
  it("DEPARTMENT unions students, faculty and HODs; roles narrow it; statuses and inactive users excluded", async () => {
    expect(await run([{ type: "DEPARTMENT", departmentId: "D1" }])).toEqual(["f1", "h1", "s1", "s2"]);
    expect(await run([{ type: "DEPARTMENT", departmentId: "D1", roles: ["FACULTY"] }])).toEqual(["f1"]);
  });
  it("PROGRAM with and without semester", async () => {
    expect(await run([{ type: "PROGRAM", programId: "P1" }])).toEqual(["s1", "s2"]);
    expect(await run([{ type: "PROGRAM", programId: "P1", semester: 2 }])).toEqual(["s2"]);
  });
  it("SECTION, optionally with its faculty", async () => {
    expect(await run([{ type: "SECTION", sectionId: "SEC1" }])).toEqual(["s1", "s2"]);
    expect(await run([{ type: "SECTION", sectionId: "SEC1", includeFaculty: true }])).toEqual(["f1", "s1", "s2"]);
  });
  it("HOSTEL and TRANSPORT residents and riders", async () => {
    expect(await run([{ type: "HOSTEL" }])).toEqual(["s1"]);
    expect(await run([{ type: "TRANSPORT", routeId: "R1" }])).toEqual(["s1", "s2"]);
  });
  it("de-duplicates users matched by several clauses", async () => {
    const ids = await resolveAudience(tx, "i", { clauses: [{ type: "PROGRAM", programId: "P1" }, { type: "HOSTEL" }, { type: "TRANSPORT" }] } as any);
    expect(ids.length).toBe(new Set(ids).size);
    expect(ids.sort()).toEqual(["s1", "s2"]);
  });
  it("preview returns the union total and pre-dedup per-clause counts", async () => {
    const p = await previewAudience(tx, "i", { clauses: [{ type: "PROGRAM", programId: "P1" }, { type: "HOSTEL" }] } as any);
    expect(p).toEqual({ total: 2, perClause: [2, 1] });
  });
});
