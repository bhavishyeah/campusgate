import { describe, expect, it, vi } from "vitest";

vi.mock("@campusgate/db", () => ({ privilegedPrisma: {}, withTenant: vi.fn() }));

import { assertAudienceInScope, loadPosterScope, posterGrant } from "../notices/scope.js";

// Departments D1 (HOD's own) and D2. Programs P1 in D1, P2 in D2. Sections S1 (P1), S2 (P1), S3 (P2).
function fakeTx(opts: { hodDept?: string | null; sections?: string[] } = {}) {
  const programs: Record<string, string> = { P1: "D1", P2: "D2" };
  const sections: Record<string, string> = { S1: "P1", S2: "P1", S3: "P2" };
  const pick = (ids: string[], known: string[]) => ids.filter((i) => known.includes(i));
  return {
    hodProfile: { findFirst: async () => (opts.hodDept ? { departmentId: opts.hodDept } : null) },
    facultyAssignment: {
      findMany: async () => (opts.sections ?? []).map((s) => ({ classSectionId: s })),
    },
    department: { findMany: async (a: any) => pick(a.where.id.in, ["D1", "D2"]).map((id) => ({ id })) },
    program: {
      findMany: async (a: any) =>
        pick(a.where.id.in, Object.keys(programs)).map((id) => ({ id, departmentId: programs[id] })),
    },
    classSection: {
      findMany: async (a: any) =>
        pick(a.where.id.in, Object.keys(sections)).map((id) => ({ id, program: { departmentId: programs[sections[id]!] } })),
    },
    hostelBuilding: { findMany: async (a: any) => pick(a.where.id.in, ["B1"]).map((id) => ({ id })) },
    transportRoute: { findMany: async (a: any) => pick(a.where.id.in, ["R1"]).map((id) => ({ id })) },
  } as any;
}

const aud = (...clauses: any[]) => ({ clauses }) as any;

describe("poster scope", () => {
  it("loads scope from the poster's real records", async () => {
    const hod = await loadPosterScope(fakeTx({ hodDept: "D1" }), { userId: "u", institutionId: "i", permissions: ["notices.post.department"] });
    expect(hod).toEqual({ institution: false, departmentId: "D1", sectionIds: null });
    const fac = await loadPosterScope(fakeTx({ sections: ["S1"] }), { userId: "u", institutionId: "i", permissions: ["notices.post.section"] });
    expect([...fac.sectionIds!]).toEqual(["S1"]);
    expect(posterGrant(hod)).toEqual({ posterScope: "DEPARTMENT", posterRoleKey: "HOD" });
    expect(posterGrant(fac)).toEqual({ posterScope: "SECTION", posterRoleKey: "FACULTY" });
    expect(posterGrant({ institution: true, departmentId: "D1", sectionIds: null })?.posterRoleKey).toBe("ADMIN");
  });

  it("HOD outside own department is refused; ADMIN with the same payload succeeds", async () => {
    const tx = fakeTx();
    const hod = { institution: false, departmentId: "D1", sectionIds: null };
    for (const c of [
      { type: "DEPARTMENT", departmentId: "D2" },
      { type: "PROGRAM", programId: "P2" },
      { type: "SECTION", sectionId: "S3" },
    ]) {
      const r = await assertAudienceInScope(tx, "i", hod, aud(c), "NORMAL");
      expect(r).toMatchObject({ ok: false, status: 403 });
      const admin = await assertAudienceInScope(tx, "i", { institution: true, departmentId: null, sectionIds: null }, aud(c), "NORMAL");
      expect(admin.ok).toBe(true);
    }
    expect((await assertAudienceInScope(tx, "i", hod, aud({ type: "DEPARTMENT", departmentId: "D1" }, { type: "PROGRAM", programId: "P1" }, { type: "SECTION", sectionId: "S2" }), "NORMAL")).ok).toBe(true);
  });

  it("HOD cannot use institution, hostel, transport or includeFaculty clauses", async () => {
    const tx = fakeTx();
    const hod = { institution: false, departmentId: "D1", sectionIds: null };
    for (const c of [
      { type: "INSTITUTION" },
      { type: "HOSTEL" },
      { type: "TRANSPORT", routeId: "R1" },
      { type: "SECTION", sectionId: "S1", includeFaculty: true },
    ]) {
      expect(await assertAudienceInScope(tx, "i", hod, aud(c), "NORMAL")).toMatchObject({ ok: false, status: 403 });
    }
  });

  it("FACULTY is limited to assigned sections and nothing else", async () => {
    const tx = fakeTx();
    const fac = { institution: false, departmentId: null, sectionIds: new Set(["S1"]) };
    expect((await assertAudienceInScope(tx, "i", fac, aud({ type: "SECTION", sectionId: "S1" }), "NORMAL")).ok).toBe(true);
    expect(await assertAudienceInScope(tx, "i", fac, aud({ type: "SECTION", sectionId: "S2" }), "NORMAL")).toMatchObject({ ok: false, status: 403 });
    // an ended assignment is simply absent from the set
    const ended = { institution: false, departmentId: null, sectionIds: new Set<string>() };
    expect(await assertAudienceInScope(tx, "i", ended, aud({ type: "SECTION", sectionId: "S1" }), "NORMAL")).toMatchObject({ ok: false, status: 403 });
    for (const c of [{ type: "DEPARTMENT", departmentId: "D1" }, { type: "HOSTEL" }, { type: "INSTITUTION" }, { type: "PROGRAM", programId: "P1" }]) {
      expect(await assertAudienceInScope(tx, "i", fac, aud(c), "NORMAL")).toMatchObject({ ok: false, status: 403 });
    }
    // one bad clause refuses the whole audience
    expect((await assertAudienceInScope(tx, "i", fac, aud({ type: "SECTION", sectionId: "S1" }, { type: "SECTION", sectionId: "S2" }), "NORMAL")).ok).toBe(false);
  });

  it("EMERGENCY is refused for everyone but the institution grant", async () => {
    const tx = fakeTx();
    const a = aud({ type: "SECTION", sectionId: "S1" });
    expect(await assertAudienceInScope(tx, "i", { institution: false, departmentId: "D1", sectionIds: null }, a, "EMERGENCY")).toMatchObject({ ok: false, status: 403 });
    expect(await assertAudienceInScope(tx, "i", { institution: false, departmentId: null, sectionIds: new Set(["S1"]) }, a, "EMERGENCY")).toMatchObject({ ok: false, status: 403 });
    expect((await assertAudienceInScope(tx, "i", { institution: true, departmentId: null, sectionIds: null }, a, "EMERGENCY")).ok).toBe(true);
  });

  it("a poster with no scope (HOD without HodProfile) is refused; unknown references are 400", async () => {
    const tx = fakeTx();
    expect(await assertAudienceInScope(tx, "i", { institution: false, departmentId: null, sectionIds: null }, aud({ type: "INSTITUTION" }), "NORMAL")).toMatchObject({ ok: false, status: 403, message: "No posting scope" });
    const admin = { institution: true, departmentId: null, sectionIds: null };
    expect(await assertAudienceInScope(tx, "i", admin, aud({ type: "SECTION", sectionId: "OTHER-TENANT" }), "NORMAL")).toMatchObject({ ok: false, status: 400 });
    expect(await assertAudienceInScope(tx, "i", admin, aud({ type: "HOSTEL", buildingId: "nope" }), "NORMAL")).toMatchObject({ ok: false, status: 400 });
  });
});
