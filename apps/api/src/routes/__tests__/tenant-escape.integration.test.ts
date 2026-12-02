/**
 * Cross-tenant escape suite (tenancy.md §7) — runs against the REAL Supabase
 * tables through the `campass_app` runtime connection, proving Row-Level Security
 * isolates tenants even when the application layer forgets to filter.
 *
 * Requires live Supabase + the campass_app credentials in apps/api/.env.test
 * (the dedicated TEST project; see docs/test-database.md). This is
 * the real-DB suite; the other api integration suites mock @campusgate/db.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  appClient,
  adminClient,
  seedBothTenants,
  cleanup,
  countRemainingTestRows,
  disconnect,
  seeded,
  RLS_TABLES,
  EXPECTED_POLICIES,
  DEFAULT_POLICIES,
  PREFIX,
} from "./helpers/tenant-escape-setup.js";

// Imported dynamically in beforeAll so the setup module (which pins
// DATABASE_URL to campass_app) has executed before @campusgate/db is loaded.
type WithTenant = <T>(
  institutionId: string,
  fn: (tx: any) => Promise<T>,
) => Promise<T>;
let withTenant: WithTenant;

describe("Cross-tenant escape suite (real DB, RLS enforced)", () => {
  beforeAll(async () => {
    ({ withTenant } = (await import("@campusgate/db")) as unknown as {
      withTenant: WithTenant;
    });
    await seedBothTenants();
    // Seeding two full tenants over a slow or unstable link to the TEST project can
    // exceed 2 minutes; a timeout mid-seed leaves partial rows that block the next run.
  }, 600_000);

  afterAll(async () => {
    await cleanup();
    const remaining = await countRemainingTestRows();
    expect(remaining).toBe(0);
    await disconnect();
  }, 600_000);

  it("1. read escape: tenant A cannot read tenant B's pass by id or via list", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    const foreign = await withTenant(A.institutionId, (tx) =>
      tx.gatePass.findUnique({ where: { id: B.gatePassId } }),
    );
    expect(foreign).toBeNull();

    const own = await withTenant(A.institutionId, (tx) =>
      tx.gatePass.findMany({}),
    );
    expect(own.length).toBeGreaterThan(0);
    for (const row of own) {
      expect(row.institutionId).toBe(A.institutionId);
      expect(row.id).not.toBe(B.gatePassId);
    }
  }, 60_000);

  it("2. write escape: tenant A cannot create a pass referencing tenant B's student", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.gatePass.create({
          data: {
            passNumber: `${PREFIX}ILLEGAL_FOREIGN_PARENT`,
            institutionId: A.institutionId,
            studentId: B.studentProfileId, // B's student under A's tenant
            reasonId: A.reasonId,
            requestedExit: new Date(),
            expectedReturn: new Date(Date.now() + 3600_000),
          },
        }),
      ),
    ).rejects.toBeTruthy();
  }, 60_000);

  it("3. spoofed-tenant insert: tenant A cannot insert a row stamped institutionId = B", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.notification.create({
          data: {
            institutionId: B.institutionId, // spoof: claim to belong to B
            userId: B.userId,
            title: `${PREFIX}SPOOF`,
            body: "should be rejected by WITH CHECK",
            type: "TEST",
          },
        }),
      ),
    ).rejects.toBeTruthy();
  }, 60_000);

  it("3b. membership_roles read escape: tenant A cannot see tenant B's membership-role", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    // Direct fetch of B's membership-role under A's tenant context => RLS hides it.
    const foreign = await withTenant(A.institutionId, (tx) =>
      tx.membershipRole.findUnique({ where: { id: B.membershipRoleId } }),
    );
    expect(foreign).toBeNull();

    // Unscoped list under A still returns only A's rows, never B's.
    const own = await withTenant(A.institutionId, (tx) =>
      tx.membershipRole.findMany({}),
    );
    expect(own.length).toBeGreaterThan(0);
    for (const row of own) {
      expect(row.institutionId).toBe(A.institutionId);
      expect(row.id).not.toBe(B.membershipRoleId);
    }
  }, 60_000);

  it("3c. spoofed-tenant insert: tenant A cannot insert a membership-role stamped institutionId = B", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    // A real template role id, resolved via the RLS-bypassing admin client, so
    // the roleId FK is valid and the rejection is proven to come from the tenant
    // WITH CHECK, not an incidental FK failure.
    const studentTemplateRole = await adminClient.role.findFirst({
      where: { key: "STUDENT", institutionId: null },
      select: { id: true },
    });
    expect(studentTemplateRole).toBeTruthy();

    // Claim B's institutionId (and B's membership) while in A's context =>
    // tenant_isolation_modify WITH CHECK rejects the write.
    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.membershipRole.create({
          data: {
            id: `${PREFIX}SPOOF_MRL`,
            institutionId: B.institutionId, // spoof: claim to belong to B
            membershipId: B.membershipId,
            roleId: studentTemplateRole!.id,
          },
        }),
      ),
    ).rejects.toBeTruthy();
  }, 60_000);

  it("3d. institution_modules read escape: tenant A cannot see tenant B's module row", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    const foreign = await withTenant(A.institutionId, (tx) =>
      tx.institutionModule.findUnique({ where: { id: B.institutionModuleId } }),
    );
    expect(foreign).toBeNull();

    // Unscoped list under A still returns only A's rows, never B's.
    const own = await withTenant(A.institutionId, (tx) =>
      tx.institutionModule.findMany({}),
    );
    expect(own.length).toBeGreaterThan(0);
    for (const row of own) {
      expect(row.institutionId).toBe(A.institutionId);
      expect(row.id).not.toBe(B.institutionModuleId);
    }
  }, 60_000);

  it("3e. institution_modules spoofed-tenant insert: A cannot insert a row stamped institutionId = B", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.institutionModule.create({
          data: {
            id: `${PREFIX}SPOOF_IMOD`,
            institutionId: B.institutionId, // spoof: claim to belong to B
            moduleKey: "student_management",
            state: "ENTITLED",
          },
        }),
      ),
    ).rejects.toBeTruthy();
  }, 60_000);

  it("3f. institution_modules spoofed-tenant update: A cannot flip B's row to A", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    // Updating B's row under A's context: RLS makes B's row invisible to A, so
    // the update matches zero rows (count 0), never mutates B.
    const result = await withTenant(A.institutionId, (tx) =>
      tx.institutionModule.updateMany({
        where: { id: B.institutionModuleId },
        data: { state: "SUSPENDED" },
      }),
    );
    expect(result.count).toBe(0);

    // Confirm via admin that B's row is untouched.
    const bRow = await adminClient.institutionModule.findUnique({
      where: { id: B.institutionModuleId },
    });
    expect(bRow!.state).toBe("ACTIVE");
  }, 60_000);

  it("3g. institution_modules buggy-query backstop: unfiltered findMany under A returns only A's rows", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    const rows = await withTenant(A.institutionId, (tx) =>
      tx.institutionModule.findMany({}),
    );
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(row.institutionId).toBe(A.institutionId);
    expect(rows.some((r: { id: string }) => r.id === B.institutionModuleId)).toBe(false);

    const aCount = await adminClient.institutionModule.count({
      where: { institutionId: A.institutionId },
    });
    expect(rows.length).toBe(aCount);
  }, 60_000);

  it("3h. institution_modules fail-closed: three GUC states all yield zero visible rows", async () => {
    const A = seeded.A!;

    // (i) no tenant context set (appClient outside withTenant) => GUC unset => NULL => no rows
    const unset = await appClient.institutionModule.findMany({
      where: { institutionId: { startsWith: PREFIX } },
    });
    expect(unset.length).toBe(0);

    // (ii) empty-string GUC => nullif(...,'') => NULL => no rows
    const empty = await appClient.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SELECT set_config('app.current_institution_id', '', true)`);
      return tx.institutionModule.findMany({ where: { institutionId: { startsWith: PREFIX } } });
    });
    expect(empty.length).toBe(0);

    // (iii) wrong-tenant GUC => A's context cannot see B's rows (covered by 3d/3g);
    //       prove the complementary direction: A's own row IS visible under A's GUC.
    const aVisible = await withTenant(A.institutionId, (tx) =>
      tx.institutionModule.findMany({}),
    );
    expect(aVisible.some((r: { id: string }) => r.id === A.institutionModuleId)).toBe(true);
  }, 60_000);

  // ─── FEAT-003 academics tables (design §10.1) ──────────────────────────────
  // academic_sessions / academic_terms / programs: cross-tenant read denied,
  // spoofed/cross-tenant write denied, buggy-query backstop, three-GUC-state
  // fail-closed. The append-only academic_calendar_day_revisions table is covered
  // separately (its self-contained test) + the UPDATE/DELETE assertions below.

  it("3i. academic_sessions read escape: tenant A cannot see tenant B's session", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    const foreign = await withTenant(A.institutionId, (tx) =>
      tx.academicSession.findUnique({ where: { id: B.academicSessionId } }),
    );
    expect(foreign).toBeNull();

    const own = await withTenant(A.institutionId, (tx) => tx.academicSession.findMany({}));
    expect(own.length).toBeGreaterThan(0);
    for (const row of own) {
      expect(row.institutionId).toBe(A.institutionId);
      expect(row.id).not.toBe(B.academicSessionId);
    }
  }, 60_000);

  it("3j. academic_terms read escape: tenant A cannot see tenant B's term", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    const foreign = await withTenant(A.institutionId, (tx) =>
      tx.academicTerm.findUnique({ where: { id: B.academicTermId } }),
    );
    expect(foreign).toBeNull();

    const own = await withTenant(A.institutionId, (tx) => tx.academicTerm.findMany({}));
    expect(own.length).toBeGreaterThan(0);
    for (const row of own) {
      expect(row.institutionId).toBe(A.institutionId);
      expect(row.id).not.toBe(B.academicTermId);
    }
  }, 60_000);

  it("3k. programs read escape: tenant A cannot see tenant B's program", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    const foreign = await withTenant(A.institutionId, (tx) =>
      tx.program.findUnique({ where: { id: B.programId } }),
    );
    expect(foreign).toBeNull();

    const own = await withTenant(A.institutionId, (tx) => tx.program.findMany({}));
    expect(own.length).toBeGreaterThan(0);
    for (const row of own) {
      expect(row.institutionId).toBe(A.institutionId);
      expect(row.id).not.toBe(B.programId);
    }
  }, 60_000);

  it("3l. academic_sessions spoofed insert: A cannot stamp a session institutionId = B", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.academicSession.create({
          data: {
            id: `${PREFIX}SPOOF_SESS`,
            institutionId: B.institutionId, // spoof: claim to belong to B
            name: `${PREFIX}SPOOF Session`,
            structureType: "SEMESTER",
            startDate: new Date("2026-07-01T00:00:00.000Z"),
            endDate: new Date("2027-06-30T00:00:00.000Z"),
          },
        }),
      ),
    ).rejects.toBeTruthy();
  }, 60_000);

  it("3m. academic_terms composite-FK: A cannot create a term referencing B's session", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    // The composite same-tenant FK (institutionId, academicSessionId) makes it
    // physically impossible to reference B's session under A's tenant.
    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.academicTerm.create({
          data: {
            id: `${PREFIX}ILLEGAL_TERM`,
            institutionId: A.institutionId,
            academicSessionId: B.academicSessionId, // B's session under A's tenant
            name: `${PREFIX}Illegal Term`,
            ordinal: 9,
            startDate: new Date("2026-07-01T00:00:00.000Z"),
            endDate: new Date("2026-12-31T00:00:00.000Z"),
          },
        }),
      ),
    ).rejects.toBeTruthy();
  }, 60_000);

  it("3n. programs spoofed update: A cannot flip B's program to A's context", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    const result = await withTenant(A.institutionId, (tx) =>
      tx.program.updateMany({
        where: { id: B.programId },
        data: { status: "INACTIVE" },
      }),
    );
    expect(result.count).toBe(0);

    const bRow = await adminClient.program.findUnique({ where: { id: B.programId } });
    expect(bRow!.status).toBe("ACTIVE");
  }, 60_000);

  it("3o. academics buggy-query backstop: unfiltered findMany under A returns only A's rows", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    const sessions = await withTenant(A.institutionId, (tx) => tx.academicSession.findMany({}));
    for (const r of sessions) expect(r.institutionId).toBe(A.institutionId);
    expect(sessions.some((r: { id: string }) => r.id === B.academicSessionId)).toBe(false);

    const terms = await withTenant(A.institutionId, (tx) => tx.academicTerm.findMany({}));
    for (const r of terms) expect(r.institutionId).toBe(A.institutionId);
    expect(terms.some((r: { id: string }) => r.id === B.academicTermId)).toBe(false);

    const programs = await withTenant(A.institutionId, (tx) => tx.program.findMany({}));
    for (const r of programs) expect(r.institutionId).toBe(A.institutionId);
    expect(programs.some((r: { id: string }) => r.id === B.programId)).toBe(false);
  }, 60_000);

  it("3p. academics fail-closed: unset / empty-string GUC yield zero rows for every new table", async () => {
    // (i) no tenant context set => GUC unset => NULL => no rows
    const unsetSessions = await appClient.academicSession.findMany({
      where: { institutionId: { startsWith: PREFIX } },
    });
    expect(unsetSessions.length).toBe(0);
    const unsetTerms = await appClient.academicTerm.findMany({
      where: { institutionId: { startsWith: PREFIX } },
    });
    expect(unsetTerms.length).toBe(0);
    const unsetPrograms = await appClient.program.findMany({
      where: { institutionId: { startsWith: PREFIX } },
    });
    expect(unsetPrograms.length).toBe(0);

    // (ii) empty-string GUC => nullif(...,'') => NULL => no rows
    const empty = await appClient.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SELECT set_config('app.current_institution_id', '', true)`);
      const s = await tx.academicSession.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      const t = await tx.academicTerm.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      const p = await tx.program.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      return s.length + t.length + p.length;
    });
    expect(empty).toBe(0);

    // (iii) wrong-tenant direction already covered; prove A's own rows ARE visible under A.
    const A = seeded.A!;
    const aVisible = await withTenant(A.institutionId, (tx) => tx.academicSession.findMany({}));
    expect(aVisible.some((r: { id: string }) => r.id === A.academicSessionId)).toBe(true);
  }, 60_000);

  // NOTE: the academic_calendar_day_revisions APPEND-ONLY assertion (campass_app
  // cannot UPDATE/DELETE a revision) is deliberately NOT in this shared escape
  // suite — seeding a revision here would leave an append-only row that RESTRICTs
  // the shared cleanup()'s institution delete (the exact reason design §10.1 keeps
  // revisions OUT of the escape seed, mirroring audit_events). That coverage lives
  // in the self-contained academics-behavioral suite ("§10.4 revision append-only
  // + fail-closed"), which manages the trigger within its own prefix/DDL scope.
  // The policy meta-test (case 6) still asserts the append-only policy pair + the
  // absence of a modify policy on this table.

  // ─── FEAT-003 SIS tables (design §9.3/§10.1) ───────────────────────────────
  // student_documents (standard pair): cross-tenant read denied, spoofed-tenant
  // write rejected, foreign-parent composite-FK violation, buggy-query backstop,
  // three-GUC-state fail-closed. student_profile_history (append-only) is covered
  // by its own self-contained case (3w) + the policy meta-test — it is NOT seeded
  // in the shared setup (the trigger blocks the shared teardown).

  it("3q. student_documents read escape: tenant A cannot see tenant B's document", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    const foreign = await withTenant(A.institutionId, (tx) =>
      tx.studentDocument.findUnique({ where: { id: B.studentDocumentId } }),
    );
    expect(foreign).toBeNull();

    const own = await withTenant(A.institutionId, (tx) => tx.studentDocument.findMany({}));
    expect(own.length).toBeGreaterThan(0);
    for (const row of own) {
      expect(row.institutionId).toBe(A.institutionId);
      expect(row.id).not.toBe(B.studentDocumentId);
    }
  }, 60_000);

  it("3r. student_documents nested-include escape: B's docs never leak through A's studentProfile", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    // Reading the student profile WITH a documents include under A returns only
    // A's own doc, never B's (RLS applies to the nested relation read too).
    const profile = await withTenant(A.institutionId, (tx) =>
      tx.studentProfile.findFirst({
        where: { id: A.studentProfileId },
        include: { documents: true },
      }),
    );
    expect(profile).toBeTruthy();
    for (const doc of profile!.documents) {
      expect(doc.institutionId).toBe(A.institutionId);
      expect(doc.id).not.toBe(B.studentDocumentId);
    }
  }, 60_000);

  it("3s. student_documents spoofed-tenant insert: A cannot stamp a doc institutionId = B", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.studentDocument.create({
          data: {
            id: `${PREFIX}SPOOF_SDOC`,
            institutionId: B.institutionId, // spoof: claim to belong to B
            studentProfileId: B.studentProfileId,
            kind: "OTHER",
            title: `${PREFIX}spoof`,
            storageKey: `${PREFIX}spoof_store`,
            uploadedByUserId: A.userId,
          },
        }),
      ),
    ).rejects.toBeTruthy();
  }, 60_000);

  it("3t. student_documents foreign-parent: A cannot create a doc referencing B's studentProfile", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    // The composite same-tenant FK (institutionId, studentProfileId) makes it
    // physically impossible to reference B's student under A's tenant.
    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.studentDocument.create({
          data: {
            id: `${PREFIX}FOREIGN_SDOC`,
            institutionId: A.institutionId,
            studentProfileId: B.studentProfileId, // B's student under A's tenant
            kind: "OTHER",
            title: `${PREFIX}foreign-parent`,
            storageKey: `${PREFIX}foreign_store`,
            uploadedByUserId: A.userId,
          },
        }),
      ),
    ).rejects.toBeTruthy();
  }, 60_000);

  it("3u. student_documents buggy-query backstop: unfiltered findMany under A returns only A's rows", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    const rows = await withTenant(A.institutionId, (tx) => tx.studentDocument.findMany({}));
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(row.institutionId).toBe(A.institutionId);
    expect(rows.some((r: { id: string }) => r.id === B.studentDocumentId)).toBe(false);

    const aCount = await adminClient.studentDocument.count({
      where: { institutionId: A.institutionId },
    });
    expect(rows.length).toBe(aCount);
  }, 60_000);

  it("3v. student_profiles buggy-query backstop: generalized row unfiltered findMany under A returns only A's rows", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    // The generalized student_profiles row (status + structured links) is still
    // RLS-isolated — an unfiltered read under A never leaks B's student.
    const rows = await withTenant(A.institutionId, (tx) => tx.studentProfile.findMany({}));
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(row.institutionId).toBe(A.institutionId);
    expect(rows.some((r: { id: string }) => r.id === B.studentProfileId)).toBe(false);
  }, 60_000);

  it("3w. student_documents + generalized student_profiles fail-closed: unset / empty-string GUC yield zero rows", async () => {
    // (i) no tenant context set => GUC unset => NULL => no rows
    const unsetDocs = await appClient.studentDocument.findMany({
      where: { institutionId: { startsWith: PREFIX } },
    });
    expect(unsetDocs.length).toBe(0);
    const unsetProfiles = await appClient.studentProfile.findMany({
      where: { institutionId: { startsWith: PREFIX } },
    });
    expect(unsetProfiles.length).toBe(0);

    // (ii) empty-string GUC => nullif(...,'') => NULL => no rows
    const empty = await appClient.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SELECT set_config('app.current_institution_id', '', true)`);
      const d = await tx.studentDocument.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      const p = await tx.studentProfile.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      return d.length + p.length;
    });
    expect(empty).toBe(0);

    // (iii) A's own rows ARE visible under A's GUC (the complementary direction).
    const A = seeded.A!;
    const aVisible = await withTenant(A.institutionId, (tx) => tx.studentDocument.findMany({}));
    expect(aVisible.some((r: { id: string }) => r.id === A.studentDocumentId)).toBe(true);
  }, 60_000);

  it("3x. student_profile_history APPEND-ONLY (self-contained, one tenant): insert OK, UPDATE/DELETE denied", async () => {
    const A = seeded.A!;

    // Self-contained: insert a history row under A, assert campass_app can read
    // it, then assert UPDATE and DELETE are BOTH denied (REVOKE + trigger). The
    // row is left in place — the shared teardown deletes the parent studentProfile
    // via adminClient AFTER this, but the append-only trigger would block even
    // that, so we remove it here within THIS test's own trigger-disable scope
    // (mirrors the academics-behavioral suite's clearAcademics pattern).
    const histId = `${PREFIX}SPH_A`;
    await withTenant(A.institutionId, (tx) =>
      tx.studentProfileHistory.create({
        data: {
          id: histId,
          institutionId: A.institutionId,
          studentProfileId: A.studentProfileId,
          changeType: "UPDATED",
          actorUserId: A.userId,
        },
      }),
    );

    // Readable by campass_app under A's context.
    const readBack = await withTenant(A.institutionId, (tx) =>
      tx.studentProfileHistory.findUnique({ where: { id: histId } }),
    );
    expect(readBack).toBeTruthy();

    // UPDATE denied (REVOKE UPDATE + the BEFORE UPDATE trigger).
    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.studentProfileHistory.update({ where: { id: histId }, data: { reason: "mutate" } }),
      ),
    ).rejects.toBeTruthy();

    // DELETE denied (REVOKE DELETE + the BEFORE DELETE trigger).
    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.studentProfileHistory.delete({ where: { id: histId } }),
      ),
    ).rejects.toBeTruthy();

    // The row survived both attempts.
    const still = await adminClient.studentProfileHistory.findUnique({ where: { id: histId } });
    expect(still).toBeTruthy();

    // Clean up this suite-local history row within a scoped trigger-disable so
    // the shared teardown's studentProfile delete (RESTRICT parent) is not
    // blocked. This is the ONLY place the escape suite touches this table.
    await adminClient.$executeRawUnsafe(
      `ALTER TABLE "student_profile_history" DISABLE TRIGGER "student_profile_history_no_update_delete"`,
    );
    try {
      await adminClient.studentProfileHistory.deleteMany({
        where: { institutionId: { startsWith: PREFIX } },
      });
    } finally {
      await adminClient.$executeRawUnsafe(
        `ALTER TABLE "student_profile_history" ENABLE TRIGGER "student_profile_history_no_update_delete"`,
      );
    }
  }, 60_000);

  // ─── FEAT-004 Phase-3 classes tables (design §6) ───────────────────────────
  // courses / subjects / class_sections / class_enrollments / faculty_profiles /
  // faculty_assignments / timetables / scheduled_classes (the eight mutable
  // tables): cross-tenant read denied, spoofed/cross-tenant write denied,
  // foreign-parent composite-FK violation, buggy-query backstop, three-GUC-state
  // fail-closed. The append-only schedule_revisions table is covered by its own
  // self-contained case (3cc) + the policy meta-test — it is NOT seeded in the
  // shared setup (its trigger blocks the shared teardown).

  it("3y. classes read escape: tenant A cannot see tenant B's Phase-3 rows", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    const course = await withTenant(A.institutionId, (tx) =>
      tx.course.findUnique({ where: { id: B.courseId } }),
    );
    expect(course).toBeNull();

    const subject = await withTenant(A.institutionId, (tx) =>
      tx.subject.findUnique({ where: { id: B.subjectId } }),
    );
    expect(subject).toBeNull();

    const section = await withTenant(A.institutionId, (tx) =>
      tx.classSection.findUnique({ where: { id: B.classSectionId } }),
    );
    expect(section).toBeNull();

    const enrollment = await withTenant(A.institutionId, (tx) =>
      tx.classEnrollment.findUnique({ where: { id: B.classEnrollmentId } }),
    );
    expect(enrollment).toBeNull();

    const faculty = await withTenant(A.institutionId, (tx) =>
      tx.facultyProfile.findUnique({ where: { id: B.facultyProfileId } }),
    );
    expect(faculty).toBeNull();

    const assignment = await withTenant(A.institutionId, (tx) =>
      tx.facultyAssignment.findUnique({ where: { id: B.facultyAssignmentId } }),
    );
    expect(assignment).toBeNull();

    const timetable = await withTenant(A.institutionId, (tx) =>
      tx.timetable.findUnique({ where: { id: B.timetableId } }),
    );
    expect(timetable).toBeNull();

    const scheduled = await withTenant(A.institutionId, (tx) =>
      tx.scheduledClass.findUnique({ where: { id: B.scheduledClassId } }),
    );
    expect(scheduled).toBeNull();

    // Unscoped lists under A still return only A's rows, never B's.
    const ownCourses = await withTenant(A.institutionId, (tx) => tx.course.findMany({}));
    expect(ownCourses.length).toBeGreaterThan(0);
    for (const row of ownCourses) {
      expect(row.institutionId).toBe(A.institutionId);
      expect(row.id).not.toBe(B.courseId);
    }
  }, 60_000);

  it("3z. classes spoofed insert: A cannot stamp a course institutionId = B", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.course.create({
          data: {
            id: `${PREFIX}SPOOF_COURSE`,
            institutionId: B.institutionId, // spoof: claim to belong to B
            programId: B.programId,
            name: `${PREFIX}SPOOF Course`,
            code: `${PREFIX}SPOOF_COURSE_CODE`,
          },
        }),
      ),
    ).rejects.toBeTruthy();
  }, 60_000);

  it("3aa. classes foreign-parent: A cannot create a subject referencing B's course", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    // The composite same-tenant FK (institutionId, courseId) makes it physically
    // impossible to reference B's course under A's tenant.
    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.subject.create({
          data: {
            id: `${PREFIX}FOREIGN_SUBJ`,
            institutionId: A.institutionId,
            courseId: B.courseId, // B's course under A's tenant
            name: `${PREFIX}foreign-parent subject`,
            code: `${PREFIX}FOREIGN_SUBJ_CODE`,
          },
        }),
      ),
    ).rejects.toBeTruthy();
  }, 60_000);

  it("3bb. classes foreign-parent: A cannot enroll B's student into A's section", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    // class_enrollments.(institutionId, studentId) composite FK forbids enrolling
    // another tenant's student — the single-identity guarantee (design §6.5).
    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.classEnrollment.create({
          data: {
            id: `${PREFIX}FOREIGN_ENROLL`,
            institutionId: A.institutionId,
            classSectionId: A.classSectionId,
            studentId: B.studentProfileId, // B's student under A's tenant
            status: "ENROLLED",
          },
        }),
      ),
    ).rejects.toBeTruthy();
  }, 60_000);

  it("3cc. classes spoofed update: A cannot flip B's scheduled class to A's context", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    // Updating B's row under A's context: RLS makes B's row invisible to A, so
    // the update matches zero rows, never mutates B.
    const result = await withTenant(A.institutionId, (tx) =>
      tx.scheduledClass.updateMany({
        where: { id: B.scheduledClassId },
        data: { room: `${PREFIX}HIJACK` },
      }),
    );
    expect(result.count).toBe(0);

    const bRow = await adminClient.scheduledClass.findUnique({
      where: { id: B.scheduledClassId },
    });
    expect(bRow!.institutionId).toBe(B.institutionId);
    expect(bRow!.room).not.toBe(`${PREFIX}HIJACK`);
  }, 60_000);

  it("3dd. classes buggy-query backstop: unfiltered findMany under A returns only A's rows", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    const subjects = await withTenant(A.institutionId, (tx) => tx.subject.findMany({}));
    for (const r of subjects) expect(r.institutionId).toBe(A.institutionId);
    expect(subjects.some((r: { id: string }) => r.id === B.subjectId)).toBe(false);

    const sections = await withTenant(A.institutionId, (tx) => tx.classSection.findMany({}));
    for (const r of sections) expect(r.institutionId).toBe(A.institutionId);
    expect(sections.some((r: { id: string }) => r.id === B.classSectionId)).toBe(false);

    const enrollments = await withTenant(A.institutionId, (tx) => tx.classEnrollment.findMany({}));
    for (const r of enrollments) expect(r.institutionId).toBe(A.institutionId);
    expect(enrollments.some((r: { id: string }) => r.id === B.classEnrollmentId)).toBe(false);

    const faculty = await withTenant(A.institutionId, (tx) => tx.facultyProfile.findMany({}));
    for (const r of faculty) expect(r.institutionId).toBe(A.institutionId);
    expect(faculty.some((r: { id: string }) => r.id === B.facultyProfileId)).toBe(false);

    const assignments = await withTenant(A.institutionId, (tx) => tx.facultyAssignment.findMany({}));
    for (const r of assignments) expect(r.institutionId).toBe(A.institutionId);
    expect(assignments.some((r: { id: string }) => r.id === B.facultyAssignmentId)).toBe(false);

    const timetables = await withTenant(A.institutionId, (tx) => tx.timetable.findMany({}));
    for (const r of timetables) expect(r.institutionId).toBe(A.institutionId);
    expect(timetables.some((r: { id: string }) => r.id === B.timetableId)).toBe(false);

    const scheduled = await withTenant(A.institutionId, (tx) => tx.scheduledClass.findMany({}));
    for (const r of scheduled) expect(r.institutionId).toBe(A.institutionId);
    expect(scheduled.some((r: { id: string }) => r.id === B.scheduledClassId)).toBe(false);

    const aCount = await adminClient.scheduledClass.count({
      where: { institutionId: A.institutionId },
    });
    expect(scheduled.length).toBe(aCount);
  }, 60_000);

  it("3ee. classes fail-closed: unset / empty-string GUC yield zero rows for every mutable table", async () => {
    // (i) no tenant context set => GUC unset => NULL => no rows
    const unsetCourses = await appClient.course.findMany({
      where: { institutionId: { startsWith: PREFIX } },
    });
    expect(unsetCourses.length).toBe(0);
    const unsetScheduled = await appClient.scheduledClass.findMany({
      where: { institutionId: { startsWith: PREFIX } },
    });
    expect(unsetScheduled.length).toBe(0);

    // (ii) empty-string GUC => nullif(...,'') => NULL => no rows (all eight tables)
    const empty = await appClient.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SELECT set_config('app.current_institution_id', '', true)`);
      const c = await tx.course.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      const s = await tx.subject.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      const sec = await tx.classSection.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      const en = await tx.classEnrollment.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      const f = await tx.facultyProfile.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      const fa = await tx.facultyAssignment.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      const tt = await tx.timetable.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      const sc = await tx.scheduledClass.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      return c.length + s.length + sec.length + en.length + f.length + fa.length + tt.length + sc.length;
    });
    expect(empty).toBe(0);

    // (iii) A's own rows ARE visible under A's GUC (the complementary direction).
    const A = seeded.A!;
    const aVisible = await withTenant(A.institutionId, (tx) => tx.scheduledClass.findMany({}));
    expect(aVisible.some((r: { id: string }) => r.id === A.scheduledClassId)).toBe(true);
  }, 60_000);

  it("3ff. schedule_revisions APPEND-ONLY (self-contained, one tenant): insert OK, cross-tenant SELECT empty, UPDATE/DELETE denied", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    // Self-contained (mirrors the student_profile_history case 3x + the
    // audit_events precedent): INSERT one revision under A (a plain INSERT does
    // NOT trip the BEFORE UPDATE OR DELETE trigger, and satisfies the
    // schedule_revisions_tenant_insert policy), assert campass_app can read it
    // under A, assert B's context cannot see it (tenant isolation), then assert
    // UPDATE and DELETE are BOTH denied (REVOKE + trigger -> restrict_violation).
    // The row is removed here within THIS test's own trigger-disable scope so the
    // shared teardown is not blocked. This is the ONLY place the escape suite
    // touches schedule_revisions.
    const revId = `${PREFIX}SREV_A`;
    await withTenant(A.institutionId, (tx) =>
      tx.scheduleRevision.create({
        data: {
          id: revId,
          institutionId: A.institutionId,
          timetableId: A.timetableId,
          scheduledClassId: A.scheduledClassId,
          academicTermId: A.academicTermId,
          changeType: "TIMETABLE_PUBLISHED",
          newStatus: "PUBLISHED",
          actorUserId: A.userId,
        },
      }),
    );

    // Readable by campass_app under A's context.
    const readBack = await withTenant(A.institutionId, (tx) =>
      tx.scheduleRevision.findUnique({ where: { id: revId } }),
    );
    expect(readBack).toBeTruthy();

    // Cross-tenant SELECT from B's context returns empty (tenant isolation).
    const foreign = await withTenant(B.institutionId, (tx) =>
      tx.scheduleRevision.findUnique({ where: { id: revId } }),
    );
    expect(foreign).toBeNull();

    // UPDATE denied (REVOKE UPDATE + the BEFORE UPDATE trigger).
    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.scheduleRevision.update({ where: { id: revId }, data: { reason: "mutate" } }),
      ),
    ).rejects.toBeTruthy();

    // DELETE denied (REVOKE DELETE + the BEFORE DELETE trigger).
    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.scheduleRevision.delete({ where: { id: revId } }),
      ),
    ).rejects.toBeTruthy();

    // The row survived both attempts.
    const still = await adminClient.scheduleRevision.findUnique({ where: { id: revId } });
    expect(still).toBeTruthy();

    // Clean up this suite-local revision row within a scoped trigger-disable so
    // the shared teardown's timetable/scheduled_class deletes are not blocked by
    // a lingering append-only row.
    await adminClient.$executeRawUnsafe(
      `ALTER TABLE "schedule_revisions" DISABLE TRIGGER "schedule_revisions_no_update_delete"`,
    );
    try {
      await adminClient.scheduleRevision.deleteMany({
        where: { institutionId: { startsWith: PREFIX } },
      });
    } finally {
      await adminClient.$executeRawUnsafe(
        `ALTER TABLE "schedule_revisions" ENABLE TRIGGER "schedule_revisions_no_update_delete"`,
      );
    }
  }, 60_000);

  // ─── Phase-4 attendance tables (design §9/§10) ─────────────────────────────
  // attendance_sessions / attendance_records / attendance_corrections (the three
  // mutable tables): cross-tenant read denied, spoofed/cross-tenant write denied,
  // foreign-parent composite-FK violation (incl. the three-column term FK),
  // buggy-query backstop, three-GUC-state fail-closed. The append-only
  // attendance_record_history table is covered by its own self-contained case
  // (3kk) + the policy meta-test — it is NOT seeded in the shared setup (its
  // trigger blocks the shared teardown).

  it("3gg. attendance read escape: tenant A cannot see tenant B's Phase-4 rows", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    const session = await withTenant(A.institutionId, (tx) =>
      tx.attendanceSession.findUnique({ where: { id: B.attendanceSessionId } }),
    );
    expect(session).toBeNull();

    const record = await withTenant(A.institutionId, (tx) =>
      tx.attendanceRecord.findUnique({ where: { id: B.attendanceRecordId } }),
    );
    expect(record).toBeNull();

    const correction = await withTenant(A.institutionId, (tx) =>
      tx.attendanceCorrection.findUnique({ where: { id: B.attendanceCorrectionId } }),
    );
    expect(correction).toBeNull();

    // Unscoped lists under A still return only A's rows, never B's.
    const ownSessions = await withTenant(A.institutionId, (tx) => tx.attendanceSession.findMany({}));
    expect(ownSessions.length).toBeGreaterThan(0);
    for (const row of ownSessions) {
      expect(row.institutionId).toBe(A.institutionId);
      expect(row.id).not.toBe(B.attendanceSessionId);
    }
  }, 60_000);

  it("3hh. attendance spoofed insert: A cannot stamp a session institutionId = B", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.attendanceSession.create({
          data: {
            id: `${PREFIX}SPOOF_ASESSION`,
            institutionId: B.institutionId, // spoof: claim to belong to B
            scheduledClassId: B.scheduledClassId,
            academicTermId: B.academicTermId,
            date: new Date("2026-11-09T00:00:00.000Z"),
            status: "OPEN",
            markedByFacultyId: B.facultyProfileId,
          },
        }),
      ),
    ).rejects.toBeTruthy();
  }, 60_000);

  it("3ii. attendance foreign-parent: A cannot create a record referencing B's session", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    // The composite same-tenant FK (institutionId, attendanceSessionId) makes it
    // physically impossible to reference B's session under A's tenant.
    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.attendanceRecord.create({
          data: {
            id: `${PREFIX}FOREIGN_AREC`,
            institutionId: A.institutionId,
            attendanceSessionId: B.attendanceSessionId, // B's session under A's tenant
            studentId: A.studentProfileId,
            status: "PRESENT",
          },
        }),
      ),
    ).rejects.toBeTruthy();
  }, 60_000);

  it("3jj. attendance term-integrity: the three-column session->class->term FK rejects a tampered academicTermId", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    // The session->class link is a three-column FK
    // (institutionId, scheduledClassId, academicTermId) -> scheduled_classes.
    // A's scheduled class belongs to A's term; pairing it with B's term (even
    // within A's tenant) violates the FK, so a denormalized-term mismatch is
    // impossible by construction (design §3.2, MEDIUM-4).
    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.attendanceSession.create({
          data: {
            id: `${PREFIX}TAMPER_TERM`,
            institutionId: A.institutionId,
            scheduledClassId: A.scheduledClassId,
            academicTermId: B.academicTermId, // not A's scheduled class's term
            date: new Date("2026-11-16T00:00:00.000Z"),
            status: "OPEN",
            markedByFacultyId: A.facultyProfileId,
          },
        }),
      ),
    ).rejects.toBeTruthy();
  }, 60_000);

  it("3jk. attendance buggy-query backstop: unfiltered findMany under A returns only A's rows", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    const sessions = await withTenant(A.institutionId, (tx) => tx.attendanceSession.findMany({}));
    for (const r of sessions) expect(r.institutionId).toBe(A.institutionId);
    expect(sessions.some((r: { id: string }) => r.id === B.attendanceSessionId)).toBe(false);

    const records = await withTenant(A.institutionId, (tx) => tx.attendanceRecord.findMany({}));
    for (const r of records) expect(r.institutionId).toBe(A.institutionId);
    expect(records.some((r: { id: string }) => r.id === B.attendanceRecordId)).toBe(false);

    const corrections = await withTenant(A.institutionId, (tx) => tx.attendanceCorrection.findMany({}));
    for (const r of corrections) expect(r.institutionId).toBe(A.institutionId);
    expect(corrections.some((r: { id: string }) => r.id === B.attendanceCorrectionId)).toBe(false);

    const aCount = await adminClient.attendanceSession.count({
      where: { institutionId: A.institutionId },
    });
    expect(sessions.length).toBe(aCount);
  }, 60_000);

  it("3jl. attendance fail-closed: unset / empty-string GUC yield zero rows for every mutable table", async () => {
    // (i) no tenant context set => GUC unset => NULL => no rows
    const unsetSessions = await appClient.attendanceSession.findMany({
      where: { institutionId: { startsWith: PREFIX } },
    });
    expect(unsetSessions.length).toBe(0);

    // (ii) empty-string GUC => nullif(...,'') => NULL => no rows (all three tables)
    const empty = await appClient.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SELECT set_config('app.current_institution_id', '', true)`);
      const s = await tx.attendanceSession.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      const r = await tx.attendanceRecord.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      const c = await tx.attendanceCorrection.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      return s.length + r.length + c.length;
    });
    expect(empty).toBe(0);

    // (iii) A's own rows ARE visible under A's GUC (the complementary direction).
    const A = seeded.A!;
    const aVisible = await withTenant(A.institutionId, (tx) => tx.attendanceSession.findMany({}));
    expect(aVisible.some((r: { id: string }) => r.id === A.attendanceSessionId)).toBe(true);
  }, 60_000);

  it("3kk. attendance_record_history APPEND-ONLY (self-contained, one tenant): insert OK, cross-tenant SELECT empty, UPDATE/DELETE denied", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    // Self-contained (mirrors the schedule_revisions case 3ff + the audit_events
    // precedent): INSERT one history row under A (a plain INSERT does NOT trip the
    // BEFORE UPDATE OR DELETE trigger, and satisfies the
    // attendance_record_history_tenant_insert policy), assert campass_app can read
    // it under A, assert B's context cannot see it (tenant isolation), then assert
    // UPDATE and DELETE are BOTH denied (REVOKE + trigger -> restrict_violation).
    // The row is removed here within THIS test's own trigger-disable scope so the
    // shared teardown is not blocked. This is the ONLY place the escape suite
    // touches attendance_record_history.
    const histId = `${PREFIX}AHIST_A`;
    await withTenant(A.institutionId, (tx) =>
      tx.attendanceRecordHistory.create({
        data: {
          id: histId,
          institutionId: A.institutionId,
          attendanceRecordId: A.attendanceRecordId,
          changeType: "MARKED",
          previousStatus: null,
          newStatus: "PRESENT",
          actorUserId: A.facultyUserId,
        },
      }),
    );

    // Readable by campass_app under A's context.
    const readBack = await withTenant(A.institutionId, (tx) =>
      tx.attendanceRecordHistory.findUnique({ where: { id: histId } }),
    );
    expect(readBack).toBeTruthy();

    // Cross-tenant SELECT from B's context returns empty (tenant isolation).
    const foreign = await withTenant(B.institutionId, (tx) =>
      tx.attendanceRecordHistory.findUnique({ where: { id: histId } }),
    );
    expect(foreign).toBeNull();

    // UPDATE denied (REVOKE UPDATE + the BEFORE UPDATE trigger).
    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.attendanceRecordHistory.update({ where: { id: histId }, data: { reason: "mutate" } }),
      ),
    ).rejects.toBeTruthy();

    // DELETE denied (REVOKE DELETE + the BEFORE DELETE trigger).
    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.attendanceRecordHistory.delete({ where: { id: histId } }),
      ),
    ).rejects.toBeTruthy();

    // The row survived both attempts.
    const still = await adminClient.attendanceRecordHistory.findUnique({ where: { id: histId } });
    expect(still).toBeTruthy();

    // Clean up this suite-local history row within a scoped trigger-disable so the
    // shared teardown's attendance_records delete is not blocked by a lingering
    // append-only row.
    await adminClient.$executeRawUnsafe(
      `ALTER TABLE "attendance_record_history" DISABLE TRIGGER "attendance_record_history_no_update_delete"`,
    );
    try {
      await adminClient.attendanceRecordHistory.deleteMany({
        where: { institutionId: { startsWith: PREFIX } },
      });
    } finally {
      await adminClient.$executeRawUnsafe(
        `ALTER TABLE "attendance_record_history" ENABLE TRIGGER "attendance_record_history_no_update_delete"`,
      );
    }
  }, 60_000);

  // ─── Phase-5 library tables (design §3) ────────────────────────────────────
  // book_titles / book_copies / library_loans / book_reservations / library_fines
  // (the five mutable tables): cross-tenant read denied, spoofed/cross-tenant
  // write denied, foreign-parent composite-FK violation, buggy-query backstop,
  // three-GUC-state fail-closed, and a report-scope check (a cross-tenant sum
  // never leaks). No append-only library table exists this phase.

  it("3ll. library read escape: tenant A cannot see tenant B's library rows", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    const title = await withTenant(A.institutionId, (tx) =>
      tx.bookTitle.findUnique({ where: { id: B.bookTitleId } }),
    );
    expect(title).toBeNull();

    const copy = await withTenant(A.institutionId, (tx) =>
      tx.bookCopy.findUnique({ where: { id: B.bookCopyId } }),
    );
    expect(copy).toBeNull();

    const loan = await withTenant(A.institutionId, (tx) =>
      tx.libraryLoan.findUnique({ where: { id: B.libraryLoanId } }),
    );
    expect(loan).toBeNull();

    const reservation = await withTenant(A.institutionId, (tx) =>
      tx.bookReservation.findUnique({ where: { id: B.bookReservationId } }),
    );
    expect(reservation).toBeNull();

    const fine = await withTenant(A.institutionId, (tx) =>
      tx.libraryFine.findUnique({ where: { id: B.libraryFineId } }),
    );
    expect(fine).toBeNull();

    // Unscoped lists under A still return only A's rows, never B's.
    const ownTitles = await withTenant(A.institutionId, (tx) => tx.bookTitle.findMany({}));
    expect(ownTitles.length).toBeGreaterThan(0);
    for (const row of ownTitles) {
      expect(row.institutionId).toBe(A.institutionId);
      expect(row.id).not.toBe(B.bookTitleId);
    }
  }, 60_000);

  it("3mm. library spoofed insert: A cannot stamp a title institutionId = B", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.bookTitle.create({
          data: {
            id: `${PREFIX}SPOOF_BTITLE`,
            institutionId: B.institutionId, // spoof: claim to belong to B
            title: `${PREFIX}SPOOF Title`,
            author: `${PREFIX}SPOOF Author`,
          },
        }),
      ),
    ).rejects.toBeTruthy();
  }, 60_000);

  it("3nn. library foreign-parent: A cannot register a copy referencing B's title", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    // The composite same-tenant FK (institutionId, bookTitleId) makes it
    // physically impossible to reference B's title under A's tenant.
    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.bookCopy.create({
          data: {
            id: `${PREFIX}FOREIGN_BCOPY`,
            institutionId: A.institutionId,
            bookTitleId: B.bookTitleId, // B's title under A's tenant
            accessionNumber: `${PREFIX}FOREIGN_ACC`,
          },
        }),
      ),
    ).rejects.toBeTruthy();
  }, 60_000);

  it("3oo. library foreign-parent: A cannot create a loan referencing B's student", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    // library_loans.(institutionId, studentId) composite FK forbids lending to
    // another tenant's student — the single-identity guarantee (design §3).
    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.libraryLoan.create({
          data: {
            id: `${PREFIX}FOREIGN_LLOAN`,
            institutionId: A.institutionId,
            bookCopyId: A.bookCopyReservedId,
            studentId: B.studentProfileId, // B's student under A's tenant
            issuedByUserId: A.userId,
            issueDate: new Date(),
            dueDate: new Date(Date.now() + 14 * 24 * 3600_000),
            status: "ACTIVE",
          },
        }),
      ),
    ).rejects.toBeTruthy();
  }, 60_000);

  it("3pp. library spoofed update: A cannot flip B's fine to A's context", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    // Updating B's fine under A's context: RLS makes B's row invisible to A, so
    // the update matches zero rows, never mutates B.
    const result = await withTenant(A.institutionId, (tx) =>
      tx.libraryFine.updateMany({
        where: { id: B.libraryFineId },
        data: { status: "WAIVED" },
      }),
    );
    expect(result.count).toBe(0);

    const bRow = await adminClient.libraryFine.findUnique({ where: { id: B.libraryFineId } });
    expect(bRow!.status).toBe("PENDING");
  }, 60_000);

  it("3qq. library buggy-query backstop: unfiltered findMany under A returns only A's rows", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    const copies = await withTenant(A.institutionId, (tx) => tx.bookCopy.findMany({}));
    for (const r of copies) expect(r.institutionId).toBe(A.institutionId);
    expect(copies.some((r: { id: string }) => r.id === B.bookCopyId)).toBe(false);

    const loans = await withTenant(A.institutionId, (tx) => tx.libraryLoan.findMany({}));
    for (const r of loans) expect(r.institutionId).toBe(A.institutionId);
    expect(loans.some((r: { id: string }) => r.id === B.libraryLoanId)).toBe(false);

    const reservations = await withTenant(A.institutionId, (tx) => tx.bookReservation.findMany({}));
    for (const r of reservations) expect(r.institutionId).toBe(A.institutionId);
    expect(reservations.some((r: { id: string }) => r.id === B.bookReservationId)).toBe(false);

    const fines = await withTenant(A.institutionId, (tx) => tx.libraryFine.findMany({}));
    for (const r of fines) expect(r.institutionId).toBe(A.institutionId);
    expect(fines.some((r: { id: string }) => r.id === B.libraryFineId)).toBe(false);

    const aCount = await adminClient.bookCopy.count({ where: { institutionId: A.institutionId } });
    expect(copies.length).toBe(aCount);
  }, 60_000);

  it("3rr. library report-scope: a PENDING-fine sum under A never includes B's fine", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    // The GET /reports/summary outstanding-fines aggregate runs inside withTenant;
    // prove the underlying RLS-scoped aggregate sums only A's PENDING fines, never
    // crossing into B's (both tenants seeded one PENDING fine of 5.00).
    const aSum = await withTenant(A.institutionId, (tx) =>
      tx.libraryFine.aggregate({ where: { status: "PENDING" }, _sum: { amount: true } }),
    );
    const total = aSum._sum.amount ? Number(aSum._sum.amount.toString()) : 0;
    expect(total).toBe(5); // exactly A's one fine, not 10 (A + B)

    // And A cannot see B's fine row directly.
    const foreign = await withTenant(A.institutionId, (tx) =>
      tx.libraryFine.findUnique({ where: { id: B.libraryFineId } }),
    );
    expect(foreign).toBeNull();
  }, 60_000);

  it("3ss. library fail-closed: unset / empty-string GUC yield zero rows for every library table", async () => {
    // (i) no tenant context set => GUC unset => NULL => no rows
    const unsetTitles = await appClient.bookTitle.findMany({
      where: { institutionId: { startsWith: PREFIX } },
    });
    expect(unsetTitles.length).toBe(0);

    // (ii) empty-string GUC => nullif(...,'') => NULL => no rows (all five tables)
    const empty = await appClient.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SELECT set_config('app.current_institution_id', '', true)`);
      const t = await tx.bookTitle.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      const c = await tx.bookCopy.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      const l = await tx.libraryLoan.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      const r = await tx.bookReservation.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      const f = await tx.libraryFine.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      return t.length + c.length + l.length + r.length + f.length;
    });
    expect(empty).toBe(0);

    // (iii) A's own rows ARE visible under A's GUC (the complementary direction).
    const A = seeded.A!;
    const aVisible = await withTenant(A.institutionId, (tx) => tx.bookTitle.findMany({}));
    expect(aVisible.some((r: { id: string }) => r.id === A.bookTitleId)).toBe(true);
  }, 60_000);

  // ─── FEAT-004 Phase-6 admissions tables (design §5) ────────────────────────
  // admission_campaigns / admission_campaign_programs / applications /
  // application_documents / admission_offers / enrollments (the six mutable
  // tables): cross-tenant read denied, spoofed/cross-tenant write denied,
  // foreign-parent composite-FK violation, buggy-query backstop, three-GUC-state
  // fail-closed. The append-only application_reviews table is covered by its own
  // self-contained case (3zz) + the policy meta-test — it is NOT seeded in the
  // shared setup (its trigger blocks the shared teardown).

  it("3tt. admissions read escape: tenant A cannot see tenant B's Phase-6 rows", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    const campaign = await withTenant(A.institutionId, (tx) =>
      tx.admissionCampaign.findUnique({ where: { id: B.admissionCampaignId } }),
    );
    expect(campaign).toBeNull();

    const join = await withTenant(A.institutionId, (tx) =>
      tx.admissionCampaignProgram.findUnique({ where: { id: B.admissionCampaignProgramId } }),
    );
    expect(join).toBeNull();

    const application = await withTenant(A.institutionId, (tx) =>
      tx.application.findUnique({ where: { id: B.applicationId } }),
    );
    expect(application).toBeNull();

    const doc = await withTenant(A.institutionId, (tx) =>
      tx.applicationDocument.findUnique({ where: { id: B.applicationDocumentId } }),
    );
    expect(doc).toBeNull();

    const offer = await withTenant(A.institutionId, (tx) =>
      tx.admissionOffer.findUnique({ where: { id: B.admissionOfferId } }),
    );
    expect(offer).toBeNull();

    const enrollment = await withTenant(A.institutionId, (tx) =>
      tx.enrollment.findUnique({ where: { id: B.enrollmentId } }),
    );
    expect(enrollment).toBeNull();

    // Unscoped lists under A still return only A's rows, never B's.
    const ownApplications = await withTenant(A.institutionId, (tx) => tx.application.findMany({}));
    expect(ownApplications.length).toBeGreaterThan(0);
    for (const row of ownApplications) {
      expect(row.institutionId).toBe(A.institutionId);
      expect(row.id).not.toBe(B.applicationId);
    }
  }, 60_000);

  it("3uu. admissions spoofed insert: A cannot stamp a campaign institutionId = B", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.admissionCampaign.create({
          data: {
            id: `${PREFIX}SPOOF_CAMP`,
            institutionId: B.institutionId, // spoof: claim to belong to B
            name: `${PREFIX}SPOOF Campaign`,
            status: "OPEN",
          },
        }),
      ),
    ).rejects.toBeTruthy();
  }, 60_000);

  it("3vv. admissions foreign-parent: A cannot create an application referencing B's campaign", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    // The composite same-tenant FK (institutionId, campaignId) makes it
    // physically impossible to reference B's campaign under A's tenant.
    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.application.create({
          data: {
            id: `${PREFIX}FOREIGN_APP`,
            institutionId: A.institutionId,
            campaignId: B.admissionCampaignId, // B's campaign under A's tenant
            applicantUserId: A.userId,
            programId: A.programId,
            status: "DRAFT",
            applicationNumber: `${PREFIX}FOREIGN_APPNO`,
          },
        }),
      ),
    ).rejects.toBeTruthy();
  }, 60_000);

  it("3ww. admissions foreign-parent: A cannot enroll B's studentProfile under A's tenant", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    // enrollments.(institutionId, studentProfileId) composite FK forbids linking
    // another tenant's student — the single-identity guarantee (design §4).
    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.enrollment.create({
          data: {
            id: `${PREFIX}FOREIGN_ENR`,
            institutionId: A.institutionId,
            applicationId: A.applicationId,
            studentProfileId: B.studentProfileId, // B's student under A's tenant
            academicSessionId: A.academicSessionId,
            enrolledByUserId: A.userId,
          },
        }),
      ),
    ).rejects.toBeTruthy();
  }, 60_000);

  it("3xx. admissions spoofed update: A cannot flip B's offer to A's context", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    // Updating B's offer under A's context: RLS makes B's row invisible to A, so
    // the update matches zero rows, never mutates B.
    const result = await withTenant(A.institutionId, (tx) =>
      tx.admissionOffer.updateMany({
        where: { id: B.admissionOfferId },
        data: { status: "DECLINED" },
      }),
    );
    expect(result.count).toBe(0);

    const bRow = await adminClient.admissionOffer.findUnique({
      where: { id: B.admissionOfferId },
    });
    expect(bRow!.status).toBe("ISSUED");
  }, 60_000);

  it("3yy. admissions buggy-query backstop: unfiltered findMany under A returns only A's rows", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    const campaigns = await withTenant(A.institutionId, (tx) => tx.admissionCampaign.findMany({}));
    for (const r of campaigns) expect(r.institutionId).toBe(A.institutionId);
    expect(campaigns.some((r: { id: string }) => r.id === B.admissionCampaignId)).toBe(false);

    const joins = await withTenant(A.institutionId, (tx) => tx.admissionCampaignProgram.findMany({}));
    for (const r of joins) expect(r.institutionId).toBe(A.institutionId);
    expect(joins.some((r: { id: string }) => r.id === B.admissionCampaignProgramId)).toBe(false);

    const applications = await withTenant(A.institutionId, (tx) => tx.application.findMany({}));
    for (const r of applications) expect(r.institutionId).toBe(A.institutionId);
    expect(applications.some((r: { id: string }) => r.id === B.applicationId)).toBe(false);

    const docs = await withTenant(A.institutionId, (tx) => tx.applicationDocument.findMany({}));
    for (const r of docs) expect(r.institutionId).toBe(A.institutionId);
    expect(docs.some((r: { id: string }) => r.id === B.applicationDocumentId)).toBe(false);

    const offers = await withTenant(A.institutionId, (tx) => tx.admissionOffer.findMany({}));
    for (const r of offers) expect(r.institutionId).toBe(A.institutionId);
    expect(offers.some((r: { id: string }) => r.id === B.admissionOfferId)).toBe(false);

    const enrollments = await withTenant(A.institutionId, (tx) => tx.enrollment.findMany({}));
    for (const r of enrollments) expect(r.institutionId).toBe(A.institutionId);
    expect(enrollments.some((r: { id: string }) => r.id === B.enrollmentId)).toBe(false);

    const aCount = await adminClient.application.count({
      where: { institutionId: A.institutionId },
    });
    expect(applications.length).toBe(aCount);
  }, 60_000);

  it("3zza. admissions fail-closed: unset / empty-string GUC yield zero rows for every mutable table", async () => {
    // (i) no tenant context set => GUC unset => NULL => no rows
    const unsetCampaigns = await appClient.admissionCampaign.findMany({
      where: { institutionId: { startsWith: PREFIX } },
    });
    expect(unsetCampaigns.length).toBe(0);
    const unsetApplications = await appClient.application.findMany({
      where: { institutionId: { startsWith: PREFIX } },
    });
    expect(unsetApplications.length).toBe(0);

    // (ii) empty-string GUC => nullif(...,'') => NULL => no rows (all six tables)
    const empty = await appClient.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SELECT set_config('app.current_institution_id', '', true)`);
      const c = await tx.admissionCampaign.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      const j = await tx.admissionCampaignProgram.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      const a = await tx.application.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      const d = await tx.applicationDocument.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      const o = await tx.admissionOffer.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      const e = await tx.enrollment.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      return c.length + j.length + a.length + d.length + o.length + e.length;
    });
    expect(empty).toBe(0);

    // (iii) A's own rows ARE visible under A's GUC (the complementary direction).
    const A = seeded.A!;
    const aVisible = await withTenant(A.institutionId, (tx) => tx.application.findMany({}));
    expect(aVisible.some((r: { id: string }) => r.id === A.applicationId)).toBe(true);
  }, 60_000);

  it("3zz. application_reviews APPEND-ONLY (self-contained, one tenant): insert OK, cross-tenant SELECT empty, UPDATE/DELETE denied", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    // Self-contained (mirrors the schedule_revisions / attendance_record_history
    // cases + the audit_events precedent): INSERT one review under A against the
    // ALREADY-seeded application (a plain INSERT does NOT trip the BEFORE UPDATE
    // OR DELETE trigger, and satisfies the application_reviews_tenant_insert
    // policy), assert campass_app can read it under A, assert B's context cannot
    // see it (tenant isolation), then assert UPDATE and DELETE are BOTH denied
    // (REVOKE + trigger -> restrict_violation). The row is removed here within
    // THIS test's own trigger-disable scope so the shared teardown is not blocked.
    // This is the ONLY place the escape suite touches application_reviews.
    const reviewId = `${PREFIX}AREV_A`;
    await withTenant(A.institutionId, (tx) =>
      tx.applicationReview.create({
        data: {
          id: reviewId,
          institutionId: A.institutionId,
          applicationId: A.applicationId,
          reviewerUserId: A.userId,
          decision: "RECOMMEND_ELIGIBLE",
          notes: `${PREFIX}note`,
        },
      }),
    );

    // Readable by campass_app under A's context.
    const readBack = await withTenant(A.institutionId, (tx) =>
      tx.applicationReview.findUnique({ where: { id: reviewId } }),
    );
    expect(readBack).toBeTruthy();

    // Cross-tenant SELECT from B's context returns empty (tenant isolation).
    const foreign = await withTenant(B.institutionId, (tx) =>
      tx.applicationReview.findUnique({ where: { id: reviewId } }),
    );
    expect(foreign).toBeNull();

    // UPDATE denied (REVOKE UPDATE + the BEFORE UPDATE trigger).
    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.applicationReview.update({ where: { id: reviewId }, data: { notes: "mutate" } }),
      ),
    ).rejects.toBeTruthy();

    // DELETE denied (REVOKE DELETE + the BEFORE DELETE trigger).
    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.applicationReview.delete({ where: { id: reviewId } }),
      ),
    ).rejects.toBeTruthy();

    // The row survived both attempts.
    const still = await adminClient.applicationReview.findUnique({ where: { id: reviewId } });
    expect(still).toBeTruthy();

    // Clean up this suite-local review row within a scoped trigger-disable so the
    // shared teardown's applications delete is not blocked by a lingering
    // append-only row.
    await adminClient.$executeRawUnsafe(
      `ALTER TABLE "application_reviews" DISABLE TRIGGER "application_reviews_no_update_delete"`,
    );
    try {
      await adminClient.applicationReview.deleteMany({
        where: { institutionId: { startsWith: PREFIX } },
      });
    } finally {
      await adminClient.$executeRawUnsafe(
        `ALTER TABLE "application_reviews" ENABLE TRIGGER "application_reviews_no_update_delete"`,
      );
    }
  }, 60_000);

  // ─── FEAT-004 Phase-7 fees tables (design §D.2/§D.3/§D.4) ──────────────────
  // fee_structures / fee_components / student_charges / payment_transactions (the
  // four mutable/guarded tables): cross-tenant read denied, spoofed/cross-tenant
  // write denied, foreign-parent composite-FK violation, buggy-query backstop,
  // three-GUC-state fail-closed. The three fully append-only tables
  // (payment_allocations, receipts, processed_webhook_events) are covered by
  // their own self-contained cases (3fj) + the policy meta-test — they are NOT
  // seeded in the shared setup (their trigger blocks the shared teardown).

  it("3fa. fees read escape: tenant A cannot see tenant B's fee rows", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    const structure = await withTenant(A.institutionId, (tx) =>
      tx.feeStructure.findUnique({ where: { id: B.feeStructureId } }),
    );
    expect(structure).toBeNull();

    const component = await withTenant(A.institutionId, (tx) =>
      tx.feeComponent.findUnique({ where: { id: B.feeComponentId } }),
    );
    expect(component).toBeNull();

    const charge = await withTenant(A.institutionId, (tx) =>
      tx.studentCharge.findUnique({ where: { id: B.studentChargeId } }),
    );
    expect(charge).toBeNull();

    const txn = await withTenant(A.institutionId, (tx) =>
      tx.paymentTransaction.findUnique({ where: { id: B.paymentTransactionId } }),
    );
    expect(txn).toBeNull();

    // Unscoped lists under A still return only A's rows, never B's.
    const ownStructures = await withTenant(A.institutionId, (tx) => tx.feeStructure.findMany({}));
    expect(ownStructures.length).toBeGreaterThan(0);
    for (const row of ownStructures) {
      expect(row.institutionId).toBe(A.institutionId);
      expect(row.id).not.toBe(B.feeStructureId);
    }
  }, 60_000);

  it("3fb. fees spoofed insert: A cannot stamp a fee structure institutionId = B", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.feeStructure.create({
          data: {
            id: `${PREFIX}SPOOF_FEESTRUCT`,
            institutionId: B.institutionId, // spoof: claim to belong to B
            name: `${PREFIX}SPOOF Structure`,
            status: "ACTIVE",
          },
        }),
      ),
    ).rejects.toBeTruthy();
  }, 60_000);

  it("3fc. fees foreign-parent: A cannot create a component referencing B's structure", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    // The composite same-tenant FK (institutionId, feeStructureId) makes it
    // physically impossible to reference B's structure under A's tenant.
    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.feeComponent.create({
          data: {
            id: `${PREFIX}FOREIGN_FEECOMP`,
            institutionId: A.institutionId,
            feeStructureId: B.feeStructureId, // B's structure under A's tenant
            category: "LAB",
            amountPaise: 100000n,
            currency: "INR",
          },
        }),
      ),
    ).rejects.toBeTruthy();
  }, 60_000);

  it("3fd. fees foreign-parent: A cannot post a charge referencing B's student", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    // student_charges.(institutionId, studentId) composite FK forbids charging
    // another tenant's student — the single-identity guarantee (design §D.2).
    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.studentCharge.create({
          data: {
            id: `${PREFIX}FOREIGN_CHARGE`,
            institutionId: A.institutionId,
            studentId: B.studentProfileId, // B's student under A's tenant
            category: "TUITION",
            amountPaise: 100000n,
            currency: "INR",
            description: `${PREFIX}foreign-parent charge`,
            status: "PENDING",
            postedByUserId: A.userId,
          },
        }),
      ),
    ).rejects.toBeTruthy();
  }, 60_000);

  it("3fe. fees spoofed update: A cannot flip B's fee structure to A's context", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    // Updating B's structure under A's context: RLS makes B's row invisible to A,
    // so the update matches zero rows, never mutates B.
    const result = await withTenant(A.institutionId, (tx) =>
      tx.feeStructure.updateMany({
        where: { id: B.feeStructureId },
        data: { status: "ARCHIVED" },
      }),
    );
    expect(result.count).toBe(0);

    const bRow = await adminClient.feeStructure.findUnique({ where: { id: B.feeStructureId } });
    expect(bRow!.status).toBe("ACTIVE");
  }, 60_000);

  it("3ff2. fees buggy-query backstop: unfiltered findMany under A returns only A's rows", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    const components = await withTenant(A.institutionId, (tx) => tx.feeComponent.findMany({}));
    for (const r of components) expect(r.institutionId).toBe(A.institutionId);
    expect(components.some((r: { id: string }) => r.id === B.feeComponentId)).toBe(false);

    const charges = await withTenant(A.institutionId, (tx) => tx.studentCharge.findMany({}));
    for (const r of charges) expect(r.institutionId).toBe(A.institutionId);
    expect(charges.some((r: { id: string }) => r.id === B.studentChargeId)).toBe(false);

    const txns = await withTenant(A.institutionId, (tx) => tx.paymentTransaction.findMany({}));
    for (const r of txns) expect(r.institutionId).toBe(A.institutionId);
    expect(txns.some((r: { id: string }) => r.id === B.paymentTransactionId)).toBe(false);

    const aCount = await adminClient.studentCharge.count({
      where: { institutionId: A.institutionId },
    });
    expect(charges.length).toBe(aCount);
  }, 60_000);

  it("3fg. fees fail-closed: unset / empty-string GUC yield zero rows for every mutable table", async () => {
    // (i) no tenant context set => GUC unset => NULL => no rows
    const unsetStructures = await appClient.feeStructure.findMany({
      where: { institutionId: { startsWith: PREFIX } },
    });
    expect(unsetStructures.length).toBe(0);
    const unsetTxns = await appClient.paymentTransaction.findMany({
      where: { institutionId: { startsWith: PREFIX } },
    });
    expect(unsetTxns.length).toBe(0);

    // (ii) empty-string GUC => nullif(...,'') => NULL => no rows (all four tables)
    const empty = await appClient.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SELECT set_config('app.current_institution_id', '', true)`);
      const s = await tx.feeStructure.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      const c = await tx.feeComponent.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      const ch = await tx.studentCharge.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      const t = await tx.paymentTransaction.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      return s.length + c.length + ch.length + t.length;
    });
    expect(empty).toBe(0);

    // (iii) A's own rows ARE visible under A's GUC (the complementary direction).
    const A = seeded.A!;
    const aVisible = await withTenant(A.institutionId, (tx) => tx.feeStructure.findMany({}));
    expect(aVisible.some((r: { id: string }) => r.id === A.feeStructureId)).toBe(true);
  }, 60_000);

  it("3fj. fees append-only tables (self-contained, one tenant): insert OK via webhook path cols, cross-tenant SELECT empty, UPDATE/DELETE denied", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    // Self-contained (mirrors the application_reviews / schedule_revisions cases +
    // the audit_events precedent): INSERT one row into EACH of the three fully
    // append-only fees tables under A (a plain INSERT does NOT trip the BEFORE
    // UPDATE OR DELETE trigger, and satisfies the <table>_tenant_insert policy),
    // assert campass_app can read each under A, assert B's context cannot see them
    // (tenant isolation), then assert UPDATE and DELETE are BOTH denied (REVOKE +
    // trigger -> restrict_violation). The rows are removed here within THIS test's
    // own trigger-disable scope so the shared teardown is not blocked. This is the
    // ONLY place the escape suite touches these three tables.
    const allocId = `${PREFIX}ALLOC_A`;
    const receiptId = `${PREFIX}RECEIPT_A`;
    const eventId = `${PREFIX}PWE_A`;

    // payment_allocations references the seeded payment_transactions + student_charge.
    await withTenant(A.institutionId, (tx) =>
      tx.paymentAllocation.create({
        data: {
          id: allocId,
          institutionId: A.institutionId,
          paymentTransactionId: A.paymentTransactionId,
          studentChargeId: A.studentChargeId,
          amountPaise: 100000n,
          currency: "INR",
        },
      }),
    );
    // receipts references the seeded payment_transactions.
    await withTenant(A.institutionId, (tx) =>
      tx.receipt.create({
        data: {
          id: receiptId,
          institutionId: A.institutionId,
          paymentTransactionId: A.paymentTransactionId,
          receiptNumber: `${PREFIX}RCPT_A`,
          sequence: 1,
          amountPaise: 100000n,
          currency: "INR",
        },
      }),
    );
    // processed_webhook_events (the idempotency ledger). razorpayEventId has a
    // GLOBAL unique, so use the PREFIX-scoped id to avoid collisions.
    await withTenant(A.institutionId, (tx) =>
      tx.processedWebhookEvent.create({
        data: {
          id: eventId,
          institutionId: A.institutionId,
          razorpayEventId: `${PREFIX}evt_A`,
          eventType: "payment.captured",
          paymentTransactionId: A.paymentTransactionId,
        },
      }),
    );

    // Readable by campass_app under A's context.
    expect(
      await withTenant(A.institutionId, (tx) =>
        tx.paymentAllocation.findUnique({ where: { id: allocId } }),
      ),
    ).toBeTruthy();
    expect(
      await withTenant(A.institutionId, (tx) => tx.receipt.findUnique({ where: { id: receiptId } })),
    ).toBeTruthy();
    expect(
      await withTenant(A.institutionId, (tx) =>
        tx.processedWebhookEvent.findUnique({ where: { id: eventId } }),
      ),
    ).toBeTruthy();

    // Cross-tenant SELECT from B's context returns empty (tenant isolation).
    expect(
      await withTenant(B.institutionId, (tx) =>
        tx.paymentAllocation.findUnique({ where: { id: allocId } }),
      ),
    ).toBeNull();
    expect(
      await withTenant(B.institutionId, (tx) => tx.receipt.findUnique({ where: { id: receiptId } })),
    ).toBeNull();
    expect(
      await withTenant(B.institutionId, (tx) =>
        tx.processedWebhookEvent.findUnique({ where: { id: eventId } }),
      ),
    ).toBeNull();

    // UPDATE + DELETE denied on all three (REVOKE + the BEFORE UPDATE OR DELETE trigger).
    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.paymentAllocation.update({ where: { id: allocId }, data: { amountPaise: 1n } }),
      ),
    ).rejects.toBeTruthy();
    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.paymentAllocation.delete({ where: { id: allocId } }),
      ),
    ).rejects.toBeTruthy();
    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.receipt.update({ where: { id: receiptId }, data: { amountPaise: 1n } }),
      ),
    ).rejects.toBeTruthy();
    await expect(
      withTenant(A.institutionId, (tx) => tx.receipt.delete({ where: { id: receiptId } })),
    ).rejects.toBeTruthy();
    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.processedWebhookEvent.update({ where: { id: eventId }, data: { eventType: "x" } }),
      ),
    ).rejects.toBeTruthy();
    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.processedWebhookEvent.delete({ where: { id: eventId } }),
      ),
    ).rejects.toBeTruthy();

    // The rows survived every attempt.
    expect(await adminClient.paymentAllocation.findUnique({ where: { id: allocId } })).toBeTruthy();
    expect(await adminClient.receipt.findUnique({ where: { id: receiptId } })).toBeTruthy();
    expect(
      await adminClient.processedWebhookEvent.findUnique({ where: { id: eventId } }),
    ).toBeTruthy();

    // Clean up these suite-local rows within a scoped trigger-disable so the
    // shared teardown's payment_transactions/student_charges deletes are not
    // blocked by a lingering append-only child row.
    for (const table of [
      "payment_allocations",
      "receipts",
      "processed_webhook_events",
    ] as const) {
      const trigger = `${table}_no_update_delete`;
      await adminClient.$executeRawUnsafe(`ALTER TABLE "${table}" DISABLE TRIGGER "${trigger}"`);
    }
    try {
      await adminClient.paymentAllocation.deleteMany({ where: { institutionId: { startsWith: PREFIX } } });
      await adminClient.receipt.deleteMany({ where: { institutionId: { startsWith: PREFIX } } });
      await adminClient.processedWebhookEvent.deleteMany({ where: { institutionId: { startsWith: PREFIX } } });
    } finally {
      for (const table of [
        "payment_allocations",
        "receipts",
        "processed_webhook_events",
      ] as const) {
        const trigger = `${table}_no_update_delete`;
        await adminClient.$executeRawUnsafe(`ALTER TABLE "${table}" ENABLE TRIGGER "${trigger}"`);
      }
    }
  }, 60_000);

  // ─── Phase-7 fees slice 7.1 tables (design §E.1/§E.2) ──────────────────────
  // concession_definitions / refunds (the two mutable/guarded tables): cross-
  // tenant read denied, spoofed/cross-tenant write denied, foreign-parent
  // composite-FK violation, buggy-query backstop, three-GUC-state fail-closed.
  // The four INSERT-only tables (student_concessions, concession_credits,
  // refund_reversals, adjustments) are covered by a self-contained case (3g2) +
  // the policy meta-test — they are NOT seeded in the shared setup (their
  // triggers block the shared teardown).

  it("3g1a. slice-7.1 read escape: A cannot see B's concession definition or refund", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    const def = await withTenant(A.institutionId, (tx) =>
      tx.concessionDefinition.findUnique({ where: { id: B.concessionDefinitionId } }),
    );
    expect(def).toBeNull();

    const refund = await withTenant(A.institutionId, (tx) =>
      tx.refund.findUnique({ where: { id: B.refundId } }),
    );
    expect(refund).toBeNull();

    const ownDefs = await withTenant(A.institutionId, (tx) => tx.concessionDefinition.findMany({}));
    expect(ownDefs.length).toBeGreaterThan(0);
    for (const row of ownDefs) {
      expect(row.institutionId).toBe(A.institutionId);
      expect(row.id).not.toBe(B.concessionDefinitionId);
    }
  }, 60_000);

  it("3g1b. slice-7.1 spoofed insert: A cannot stamp a concession definition institutionId = B", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.concessionDefinition.create({
          data: {
            id: `${PREFIX}SPOOF_CONCDEF`,
            institutionId: B.institutionId, // spoof
            name: `${PREFIX}SPOOF Concession`,
            type: "FIXED",
            amountPaise: 100000n,
            scope: "PER_STUDENT",
            status: "ACTIVE",
          },
        }),
      ),
    ).rejects.toBeTruthy();
  }, 60_000);

  it("3g1c. slice-7.1 foreign-parent: A cannot create a refund referencing B's transaction", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    // The composite same-tenant FK (institutionId, paymentTransactionId) makes
    // referencing B's transaction under A's tenant physically impossible.
    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.refund.create({
          data: {
            id: `${PREFIX}FOREIGN_REFUND`,
            institutionId: A.institutionId,
            paymentTransactionId: B.paymentTransactionId, // B's txn under A
            studentId: A.studentProfileId,
            amountPaise: 100000n,
            currency: "INR",
            status: "REQUESTED",
            reason: `${PREFIX}foreign-parent refund`,
            idempotencyKey: `${PREFIX}idem_foreign`,
            approvedByUserId: A.userId,
          },
        }),
      ),
    ).rejects.toBeTruthy();
  }, 60_000);

  it("3g1d. slice-7.1 spoofed update: A cannot flip B's concession definition to A's context", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    const result = await withTenant(A.institutionId, (tx) =>
      tx.concessionDefinition.updateMany({
        where: { id: B.concessionDefinitionId },
        data: { status: "ARCHIVED" },
      }),
    );
    expect(result.count).toBe(0);

    const bRow = await adminClient.concessionDefinition.findUnique({
      where: { id: B.concessionDefinitionId },
    });
    expect(bRow!.status).toBe("ACTIVE");
  }, 60_000);

  it("3g1e. slice-7.1 buggy-query backstop: unfiltered findMany under A returns only A's rows", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    const defs = await withTenant(A.institutionId, (tx) => tx.concessionDefinition.findMany({}));
    for (const r of defs) expect(r.institutionId).toBe(A.institutionId);
    expect(defs.some((r: { id: string }) => r.id === B.concessionDefinitionId)).toBe(false);

    const refunds = await withTenant(A.institutionId, (tx) => tx.refund.findMany({}));
    for (const r of refunds) expect(r.institutionId).toBe(A.institutionId);
    expect(refunds.some((r: { id: string }) => r.id === B.refundId)).toBe(false);
  }, 60_000);

  it("3g1f. slice-7.1 fail-closed: unset / empty-string GUC yield zero rows for concession_definitions + refunds", async () => {
    // (i) GUC unset => NULL => no rows.
    const unsetDefs = await appClient.concessionDefinition.findMany({
      where: { institutionId: { startsWith: PREFIX } },
    });
    expect(unsetDefs.length).toBe(0);
    const unsetRefunds = await appClient.refund.findMany({
      where: { institutionId: { startsWith: PREFIX } },
    });
    expect(unsetRefunds.length).toBe(0);

    // (ii) empty-string GUC => nullif(...,'') => NULL => no rows.
    const empty = await appClient.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SELECT set_config('app.current_institution_id', '', true)`);
      const d = await tx.concessionDefinition.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      const r = await tx.refund.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      return d.length + r.length;
    });
    expect(empty).toBe(0);

    // (iii) A's own rows ARE visible under A's GUC.
    const A = seeded.A!;
    const aVisible = await withTenant(A.institutionId, (tx) => tx.refund.findMany({}));
    expect(aVisible.some((r: { id: string }) => r.id === A.refundId)).toBe(true);
  }, 60_000);

  it("3g2. slice-7.1 append-only ledger tables (self-contained, one tenant): insert OK, cross-tenant SELECT empty, UPDATE/DELETE denied", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    // Self-contained (mirrors the 3fj fees append-only case): INSERT one row into
    // each of the four INSERT-only slice-7.1 tables under A, assert read under A,
    // empty under B, then UPDATE + DELETE denied (REVOKE + trigger). Rows removed
    // here within THIS test's trigger-disable scope so the shared teardown is not
    // blocked. This is the ONLY place the escape suite touches these four tables.
    const concId = `${PREFIX}STUDCONC_A`;
    const creditId = `${PREFIX}CONCCREDIT_A`;
    const reversalId = `${PREFIX}REVERSAL_A`;
    const adjId = `${PREFIX}ADJ_A`;

    await withTenant(A.institutionId, (tx) =>
      tx.studentConcession.create({
        data: {
          id: concId,
          institutionId: A.institutionId,
          concessionDefinitionId: A.concessionDefinitionId,
          studentId: A.studentProfileId,
          totalPaise: 100000n,
          approvedByUserId: A.userId,
        },
      }),
    );
    await withTenant(A.institutionId, (tx) =>
      tx.concessionCredit.create({
        data: {
          id: creditId,
          institutionId: A.institutionId,
          studentConcessionId: concId,
          studentChargeId: A.studentChargeId,
          amountPaise: 100000n,
          currency: "INR",
        },
      }),
    );
    await withTenant(A.institutionId, (tx) =>
      tx.refundReversal.create({
        data: {
          id: reversalId,
          institutionId: A.institutionId,
          refundId: A.refundId,
          studentChargeId: A.studentChargeId,
          amountPaise: 100000n,
          currency: "INR",
        },
      }),
    );
    await withTenant(A.institutionId, (tx) =>
      tx.adjustment.create({
        data: {
          id: adjId,
          institutionId: A.institutionId,
          studentId: A.studentProfileId,
          studentChargeId: A.studentChargeId,
          type: "WAIVER",
          direction: "CREDIT",
          amountPaise: 100000n,
          currency: "INR",
          reason: `${PREFIX}waiver A`,
          approvedByUserId: A.userId,
        },
      }),
    );

    // Readable under A.
    expect(await withTenant(A.institutionId, (tx) => tx.studentConcession.findUnique({ where: { id: concId } }))).toBeTruthy();
    expect(await withTenant(A.institutionId, (tx) => tx.concessionCredit.findUnique({ where: { id: creditId } }))).toBeTruthy();
    expect(await withTenant(A.institutionId, (tx) => tx.refundReversal.findUnique({ where: { id: reversalId } }))).toBeTruthy();
    expect(await withTenant(A.institutionId, (tx) => tx.adjustment.findUnique({ where: { id: adjId } }))).toBeTruthy();

    // Empty under B.
    expect(await withTenant(B.institutionId, (tx) => tx.studentConcession.findUnique({ where: { id: concId } }))).toBeNull();
    expect(await withTenant(B.institutionId, (tx) => tx.concessionCredit.findUnique({ where: { id: creditId } }))).toBeNull();
    expect(await withTenant(B.institutionId, (tx) => tx.refundReversal.findUnique({ where: { id: reversalId } }))).toBeNull();
    expect(await withTenant(B.institutionId, (tx) => tx.adjustment.findUnique({ where: { id: adjId } }))).toBeNull();

    // UPDATE + DELETE denied on all four.
    await expect(withTenant(A.institutionId, (tx) => tx.studentConcession.update({ where: { id: concId }, data: { totalPaise: 1n } }))).rejects.toBeTruthy();
    await expect(withTenant(A.institutionId, (tx) => tx.studentConcession.delete({ where: { id: concId } }))).rejects.toBeTruthy();
    await expect(withTenant(A.institutionId, (tx) => tx.concessionCredit.update({ where: { id: creditId }, data: { amountPaise: 1n } }))).rejects.toBeTruthy();
    await expect(withTenant(A.institutionId, (tx) => tx.concessionCredit.delete({ where: { id: creditId } }))).rejects.toBeTruthy();
    await expect(withTenant(A.institutionId, (tx) => tx.refundReversal.update({ where: { id: reversalId }, data: { amountPaise: 1n } }))).rejects.toBeTruthy();
    await expect(withTenant(A.institutionId, (tx) => tx.refundReversal.delete({ where: { id: reversalId } }))).rejects.toBeTruthy();
    await expect(withTenant(A.institutionId, (tx) => tx.adjustment.update({ where: { id: adjId }, data: { amountPaise: 1n } }))).rejects.toBeTruthy();
    await expect(withTenant(A.institutionId, (tx) => tx.adjustment.delete({ where: { id: adjId } }))).rejects.toBeTruthy();

    // Survived every attempt.
    expect(await adminClient.studentConcession.findUnique({ where: { id: concId } })).toBeTruthy();
    expect(await adminClient.adjustment.findUnique({ where: { id: adjId } })).toBeTruthy();

    // Clean up within a scoped trigger-disable (child -> parent), so the shared
    // teardown is not blocked.
    const tables = [
      { table: "refund_reversals", trigger: "refund_reversals_no_update_delete" },
      { table: "concession_credits", trigger: "concession_credits_no_update_delete" },
      { table: "student_concessions", trigger: "student_concessions_no_update_delete" },
      { table: "adjustments", trigger: "adjustments_no_update_delete" },
    ] as const;
    for (const { table, trigger } of tables) {
      await adminClient.$executeRawUnsafe(`ALTER TABLE "${table}" DISABLE TRIGGER "${trigger}"`);
    }
    try {
      await adminClient.refundReversal.deleteMany({ where: { institutionId: { startsWith: PREFIX } } });
      await adminClient.concessionCredit.deleteMany({ where: { institutionId: { startsWith: PREFIX } } });
      await adminClient.studentConcession.deleteMany({ where: { institutionId: { startsWith: PREFIX } } });
      await adminClient.adjustment.deleteMany({ where: { institutionId: { startsWith: PREFIX } } });
    } finally {
      for (const { table, trigger } of tables) {
        await adminClient.$executeRawUnsafe(`ALTER TABLE "${table}" ENABLE TRIGGER "${trigger}"`);
      }
    }
  }, 60_000);

  // ─── Phase-8 exams tables (design §7) ──────────────────────────────────────
  // The seven mutable/column-guard tables (examinations, grading_schemes,
  // grade_bands, exam_schedules, candidates, assessments, marks_records):
  // cross-tenant read denied, spoofed/cross-tenant write denied, foreign-parent
  // composite-FK violation, buggy-query backstop, three-GUC-state fail-closed.
  // The three INSERT-only tables (marks_record_history, result_publications,
  // result_snapshots): a self-contained append-only case.

  it("3p1. exams read escape: tenant A cannot see tenant B's exam rows", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    expect(await withTenant(A.institutionId, (tx) => tx.examination.findUnique({ where: { id: B.examinationId } }))).toBeNull();
    expect(await withTenant(A.institutionId, (tx) => tx.gradingScheme.findUnique({ where: { id: B.gradingSchemeId } }))).toBeNull();
    expect(await withTenant(A.institutionId, (tx) => tx.gradeBand.findUnique({ where: { id: B.gradeBandId } }))).toBeNull();
    expect(await withTenant(A.institutionId, (tx) => tx.examSchedule.findUnique({ where: { id: B.examScheduleId } }))).toBeNull();
    expect(await withTenant(A.institutionId, (tx) => tx.assessment.findUnique({ where: { id: B.assessmentId } }))).toBeNull();
    expect(await withTenant(A.institutionId, (tx) => tx.candidate.findUnique({ where: { id: B.candidateId } }))).toBeNull();
    expect(await withTenant(A.institutionId, (tx) => tx.marksRecord.findUnique({ where: { id: B.marksRecordId } }))).toBeNull();

    // Unscoped lists under A still return only A's rows, never B's.
    const ownExams = await withTenant(A.institutionId, (tx) => tx.examination.findMany({}));
    expect(ownExams.length).toBeGreaterThan(0);
    for (const row of ownExams) {
      expect(row.institutionId).toBe(A.institutionId);
      expect(row.id).not.toBe(B.examinationId);
    }
  }, 60_000);

  it("3p2. exams spoofed insert: A cannot stamp an examination institutionId = B", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.examination.create({
          data: {
            id: `${PREFIX}SPOOF_EXAM`,
            institutionId: B.institutionId, // spoof: claim to belong to B
            academicSessionId: B.academicSessionId,
            academicTermId: B.academicTermId,
            programId: B.programId,
            name: `${PREFIX}SPOOF Exam`,
            type: "MIDTERM",
            createdByUserId: B.userId,
          },
        }),
      ),
    ).rejects.toBeTruthy();
  }, 60_000);

  it("3p3. exams foreign-parent: A cannot schedule referencing B's exam, nor mark referencing B's candidate", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    // The composite same-tenant FK (institutionId, examId) makes it physically
    // impossible to reference B's exam under A's tenant.
    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.examSchedule.create({
          data: {
            id: `${PREFIX}FOREIGN_ESCHED`,
            institutionId: A.institutionId,
            examId: B.examinationId, // B's exam under A's tenant
            subjectId: A.subjectId,
            room: `${PREFIX}R`,
            roomCapacity: 10,
            startsAt: new Date("2026-12-02T09:00:00.000Z"),
            endsAt: new Date("2026-12-02T12:00:00.000Z"),
          },
        }),
      ),
    ).rejects.toBeTruthy();

    // And a marks_record cannot reference B's candidate under A.
    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.marksRecord.create({
          data: {
            id: `${PREFIX}FOREIGN_MARK`,
            institutionId: A.institutionId,
            examId: A.examinationId,
            assessmentId: A.assessmentId,
            candidateId: B.candidateId, // B's candidate under A's tenant
            studentId: A.studentProfileId,
            marks: 10,
            enteredByUserId: A.userId,
          },
        }),
      ),
    ).rejects.toBeTruthy();
  }, 60_000);

  it("3p4. exams buggy-query backstop: unfiltered findMany under A returns only A's rows", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    const marks = await withTenant(A.institutionId, (tx) => tx.marksRecord.findMany({}));
    for (const r of marks) expect(r.institutionId).toBe(A.institutionId);
    expect(marks.some((r: { id: string }) => r.id === B.marksRecordId)).toBe(false);

    const candidates = await withTenant(A.institutionId, (tx) => tx.candidate.findMany({}));
    for (const r of candidates) expect(r.institutionId).toBe(A.institutionId);
    expect(candidates.some((r: { id: string }) => r.id === B.candidateId)).toBe(false);

    const aCount = await adminClient.examination.count({ where: { institutionId: A.institutionId } });
    const aExams = await withTenant(A.institutionId, (tx) => tx.examination.findMany({}));
    expect(aExams.length).toBe(aCount);
  }, 60_000);

  it("3p5. exams fail-closed: unset / empty-string GUC yield zero rows for the mutable tables", async () => {
    // (i) no tenant context => GUC unset => NULL => no rows.
    const unset = await appClient.examination.findMany({ where: { institutionId: { startsWith: PREFIX } } });
    expect(unset.length).toBe(0);

    // (ii) empty-string GUC => nullif(...,'') => NULL => no rows.
    const empty = await appClient.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SELECT set_config('app.current_institution_id', '', true)`);
      const e = await tx.examination.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      const m2 = await tx.marksRecord.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      return e.length + m2.length;
    });
    expect(empty).toBe(0);

    // (iii) A's own rows ARE visible under A's GUC.
    const A = seeded.A!;
    const aVisible = await withTenant(A.institutionId, (tx) => tx.examination.findMany({}));
    expect(aVisible.some((r: { id: string }) => r.id === A.examinationId)).toBe(true);
  }, 60_000);

  it("3p6. exams column-guard: examinations DELETE and an illegal status jump both raise; marks_records DELETE raises", async () => {
    const A = seeded.A!;

    // DELETE on examinations is forbidden by examinations_guard.
    await expect(
      withTenant(A.institutionId, (tx) => tx.examination.delete({ where: { id: A.examinationId } })),
    ).rejects.toBeTruthy();

    // An illegal backward/skip transition is forbidden (seeded status MARKS_OPEN).
    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.examination.update({ where: { id: A.examinationId }, data: { status: "DRAFT" } }),
      ),
    ).rejects.toBeTruthy();

    // DELETE on marks_records is forbidden by marks_records_guard.
    await expect(
      withTenant(A.institutionId, (tx) => tx.marksRecord.delete({ where: { id: A.marksRecordId } })),
    ).rejects.toBeTruthy();

    // The rows survived.
    expect(await adminClient.examination.findUnique({ where: { id: A.examinationId } })).toBeTruthy();
    expect(await adminClient.marksRecord.findUnique({ where: { id: A.marksRecordId } })).toBeTruthy();
  }, 60_000);

  it("3p7. exams append-only + column-guard tables (self-contained, one tenant): insert OK, cross-tenant SELECT empty, mutation rules enforced", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    // Self-contained (mirrors the 3g2 fees append-only case): INSERT one row into
    // each of the three exam header/history tables under A, assert read under A,
    // empty under B, then enforce each table's mutation rule. In 8.2
    // marks_record_history + result_snapshots stay STRICTLY append-only
    // (UPDATE+DELETE denied); result_publications carries a COLUMN GUARD that
    // permits EXACTLY PUBLISHED->SUPERSEDED and forbids every other mutation + all
    // DELETEs. Rows removed here within THIS test's trigger-disable scope so the
    // shared teardown is not blocked.
    const histId = `${PREFIX}MHIST_A`;
    const pubId = `${PREFIX}PUB_A`;
    const snapId = `${PREFIX}SNAP_A`;

    await withTenant(A.institutionId, (tx) =>
      tx.marksRecordHistory.create({
        data: {
          id: histId,
          institutionId: A.institutionId,
          marksRecordId: A.marksRecordId,
          changeType: "MARKED",
          previousMarks: null,
          newMarks: 80,
          actorUserId: A.userId,
        },
      }),
    );
    await withTenant(A.institutionId, (tx) =>
      tx.resultPublication.create({
        data: {
          id: pubId,
          institutionId: A.institutionId,
          examId: A.examinationId,
          // version 2 — the harness already seeds a version-1 publication for this
          // exam (reeval_requests.sourcePublicationId provenance), so this
          // self-contained row uses the next version to avoid the
          // (institutionId, examId, version) unique collision.
          version: 2,
          status: "PUBLISHED",
          gradingSchemeId: A.gradingSchemeId,
          publishedByUserId: A.userId,
        },
      }),
    );
    await withTenant(A.institutionId, (tx) =>
      tx.resultSnapshot.create({
        data: {
          id: snapId,
          institutionId: A.institutionId,
          resultPublicationId: pubId,
          examId: A.examinationId,
          candidateId: A.candidateId,
          studentId: A.studentProfileId,
          subjectId: A.subjectId,
          percentBps: 8000,
          gradeLabel: "A",
          gradePoints: 1000,
          passed: true,
        },
      }),
    );

    // Readable under A.
    expect(await withTenant(A.institutionId, (tx) => tx.marksRecordHistory.findUnique({ where: { id: histId } }))).toBeTruthy();
    expect(await withTenant(A.institutionId, (tx) => tx.resultPublication.findUnique({ where: { id: pubId } }))).toBeTruthy();
    expect(await withTenant(A.institutionId, (tx) => tx.resultSnapshot.findUnique({ where: { id: snapId } }))).toBeTruthy();

    // Empty under B.
    expect(await withTenant(B.institutionId, (tx) => tx.marksRecordHistory.findUnique({ where: { id: histId } }))).toBeNull();
    expect(await withTenant(B.institutionId, (tx) => tx.resultPublication.findUnique({ where: { id: pubId } }))).toBeNull();
    expect(await withTenant(B.institutionId, (tx) => tx.resultSnapshot.findUnique({ where: { id: snapId } }))).toBeNull();

    // marks_record_history + result_snapshots are STRICTLY append-only: UPDATE +
    // DELETE both denied (REVOKE + append-only trigger).
    await expect(withTenant(A.institutionId, (tx) => tx.marksRecordHistory.update({ where: { id: histId }, data: { reason: "x" } }))).rejects.toBeTruthy();
    await expect(withTenant(A.institutionId, (tx) => tx.marksRecordHistory.delete({ where: { id: histId } }))).rejects.toBeTruthy();
    await expect(withTenant(A.institutionId, (tx) => tx.resultSnapshot.update({ where: { id: snapId }, data: { gradeLabel: "F" } }))).rejects.toBeTruthy();
    await expect(withTenant(A.institutionId, (tx) => tx.resultSnapshot.delete({ where: { id: snapId } }))).rejects.toBeTruthy();

    // result_publications COLUMN GUARD (slice 8.2): a non-status column mutation
    // is denied; DELETE is denied; the one legal PUBLISHED->SUPERSEDED flip
    // succeeds; and a subsequent SUPERSEDED->PUBLISHED reversal is denied.
    await expect(withTenant(A.institutionId, (tx) => tx.resultPublication.update({ where: { id: pubId }, data: { reason: "tamper" } }))).rejects.toBeTruthy();
    await expect(withTenant(A.institutionId, (tx) => tx.resultPublication.delete({ where: { id: pubId } }))).rejects.toBeTruthy();
    // The legal flip is allowed.
    await withTenant(A.institutionId, (tx) => tx.resultPublication.update({ where: { id: pubId }, data: { status: "SUPERSEDED" } }));
    expect((await adminClient.resultPublication.findUnique({ where: { id: pubId } }))!.status).toBe("SUPERSEDED");
    // Reversing it is rejected by the column guard.
    await expect(withTenant(A.institutionId, (tx) => tx.resultPublication.update({ where: { id: pubId }, data: { status: "PUBLISHED" } }))).rejects.toBeTruthy();

    // Survived every attempt (the publication is still present, now SUPERSEDED).
    expect(await adminClient.marksRecordHistory.findUnique({ where: { id: histId } })).toBeTruthy();
    expect(await adminClient.resultSnapshot.findUnique({ where: { id: snapId } })).toBeTruthy();

    // Clean up within a scoped trigger-disable (child -> parent) so the shared
    // teardown is not blocked. result_snapshots -> result_publications ->
    // marks_record_history.
    const tables = [
      { table: "result_snapshots", trigger: "result_snapshots_no_update_delete" },
      // Slice 8.2: result_publications now carries result_publications_guard (the
      // append-only trigger was swapped for a column guard).
      { table: "result_publications", trigger: "result_publications_guard" },
      { table: "marks_record_history", trigger: "marks_record_history_no_update_delete" },
    ] as const;
    for (const { table, trigger } of tables) {
      await adminClient.$executeRawUnsafe(`ALTER TABLE "${table}" DISABLE TRIGGER "${trigger}"`);
    }
    try {
      // Delete ONLY this case's self-contained rows by id — a blanket
      // startsWith(PREFIX) delete would also match the harness-seeded
      // result_publications header, which the seeded reeval_requests still
      // references (reeval_requests_publication_same_tenant_fkey RESTRICT).
      await adminClient.resultSnapshot.deleteMany({ where: { id: snapId } });
      await adminClient.resultPublication.deleteMany({ where: { id: pubId } });
      await adminClient.marksRecordHistory.deleteMany({ where: { id: histId } });
    } finally {
      for (const { table, trigger } of tables) {
        await adminClient.$executeRawUnsafe(`ALTER TABLE "${table}" ENABLE TRIGGER "${trigger}"`);
      }
    }
  }, 60_000);

  it("3p8. reeval_requests isolation + column guard (slice 8.2): cross-tenant read/spoof denied, frozen column UPDATE rejected", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    // Cross-tenant read denied.
    expect(await withTenant(A.institutionId, (tx) => tx.reevalRequest.findUnique({ where: { id: B.reevalRequestId } }))).toBeNull();

    // Unscoped list under A returns only A's rows, never B's.
    const own = await withTenant(A.institutionId, (tx) => tx.reevalRequest.findMany({}));
    expect(own.length).toBeGreaterThan(0);
    for (const r of own) {
      expect(r.institutionId).toBe(A.institutionId);
      expect(r.id).not.toBe(B.reevalRequestId);
    }

    // Spoofed insert: A cannot stamp a reeval_request institutionId = B.
    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.reevalRequest.create({
          data: {
            id: `${PREFIX}SPOOF_REEVAL`,
            institutionId: B.institutionId, // spoof
            examId: B.examinationId,
            candidateId: B.candidateId,
            studentId: B.studentProfileId,
            subjectId: B.subjectId,
            sourcePublicationId: B.resultPublicationId,
            studentReason: `${PREFIX}spoof`,
            requestedByUserId: B.userId,
          },
        }),
      ),
    ).rejects.toBeTruthy();

    // Foreign-parent: A cannot create a reeval_request referencing B's candidate.
    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.reevalRequest.create({
          data: {
            id: `${PREFIX}FOREIGN_REEVAL`,
            institutionId: A.institutionId,
            examId: A.examinationId,
            candidateId: B.candidateId, // B's candidate under A
            studentId: A.studentProfileId,
            subjectId: A.subjectId,
            sourcePublicationId: A.resultPublicationId,
            studentReason: `${PREFIX}foreign`,
            requestedByUserId: A.userId,
          },
        }),
      ),
    ).rejects.toBeTruthy();

    // Column guard (finding 8): an UPDATE of the FROZEN studentReason column is
    // rejected by reeval_requests_guard; a DELETE is rejected; the row survives.
    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.reevalRequest.update({ where: { id: A.reevalRequestId }, data: { studentReason: "tampered" } }),
      ),
    ).rejects.toBeTruthy();
    await expect(
      withTenant(A.institutionId, (tx) => tx.reevalRequest.delete({ where: { id: A.reevalRequestId } })),
    ).rejects.toBeTruthy();
    // An illegal status jump (REQUESTED -> REMARKED) is rejected; the legal
    // forward step (REQUESTED -> UNDER_REVIEW) is permitted.
    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.reevalRequest.update({ where: { id: A.reevalRequestId }, data: { status: "REMARKED" } }),
      ),
    ).rejects.toBeTruthy();
    await withTenant(A.institutionId, (tx) =>
      tx.reevalRequest.update({ where: { id: A.reevalRequestId }, data: { status: "UNDER_REVIEW" } }),
    );
    const survived = await adminClient.reevalRequest.findUnique({ where: { id: A.reevalRequestId } });
    expect(survived!.studentReason).toBe(`${PREFIX}reeval reason A`);
    expect(survived!.status).toBe("UNDER_REVIEW");
  }, 60_000);

  it("3p9. examinations.parentExaminationId self-FK is same-tenant (slice 8.2): A cannot link to B's parent exam", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    // The composite same-tenant self-FK (institutionId, parentExaminationId)->
    // examinations makes it physically impossible for A's supplementary exam to
    // reference B's exam as its parent.
    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.examination.create({
          data: {
            id: `${PREFIX}SUPP_FOREIGN_PARENT`,
            institutionId: A.institutionId,
            academicSessionId: A.academicSessionId,
            academicTermId: A.academicTermId,
            programId: A.programId,
            name: `${PREFIX}Supp foreign parent`,
            type: "SUPPLEMENTARY",
            createdByUserId: A.userId,
            parentExaminationId: B.examinationId, // B's exam as A's parent
          },
        }),
      ),
    ).rejects.toBeTruthy();

    // A SUPPLEMENTARY exam linking to A's OWN parent exam is accepted.
    const child = await withTenant(A.institutionId, (tx) =>
      tx.examination.create({
        data: {
          id: `${PREFIX}SUPP_OWN_PARENT`,
          institutionId: A.institutionId,
          academicSessionId: A.academicSessionId,
          academicTermId: A.academicTermId,
          programId: A.programId,
          name: `${PREFIX}Supp own parent`,
          type: "SUPPLEMENTARY",
          createdByUserId: A.userId,
          parentExaminationId: A.examinationId,
        },
      }),
    );
    expect(child.parentExaminationId).toBe(A.examinationId);

    // The parent link is frozen after create by the re-authored examinations_guard.
    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.examination.update({ where: { id: child.id }, data: { parentExaminationId: null } }),
      ),
    ).rejects.toBeTruthy();

    // Clean up this extra exam within the examinations_guard trigger-disable.
    await adminClient.$executeRawUnsafe(`ALTER TABLE "examinations" DISABLE TRIGGER "examinations_guard"`);
    try {
      await adminClient.examination.deleteMany({ where: { id: { startsWith: `${PREFIX}SUPP_` } } });
    } finally {
      await adminClient.$executeRawUnsafe(`ALTER TABLE "examinations" ENABLE TRIGGER "examinations_guard"`);
    }
  }, 60_000);

  // ─── Phase-9.1 Faculty Management tables (design §B.2) ──────────────────────
  // The three mutable tables (faculty_qualifications, faculty_workload_policies,
  // faculty_workloads): cross-tenant read denied, spoofed/cross-tenant write
  // denied, foreign-parent composite-FK violation, buggy-query backstop,
  // three-GUC-state fail-closed. faculty_teaching_history (STRICTLY append-only):
  // a self-contained case — insert OK, cross-tenant SELECT empty, UPDATE+DELETE
  // both denied.

  it("3q1. faculty read escape: tenant A cannot see tenant B's faculty rows", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    expect(await withTenant(A.institutionId, (tx) => tx.facultyQualification.findUnique({ where: { id: B.facultyQualificationId } }))).toBeNull();
    expect(await withTenant(A.institutionId, (tx) => tx.facultyWorkloadPolicy.findUnique({ where: { id: B.facultyWorkloadPolicyId } }))).toBeNull();
    expect(await withTenant(A.institutionId, (tx) => tx.facultyWorkload.findUnique({ where: { id: B.facultyWorkloadId } }))).toBeNull();

    // Unscoped lists under A return only A's rows, never B's.
    const ownQuals = await withTenant(A.institutionId, (tx) => tx.facultyQualification.findMany({}));
    expect(ownQuals.length).toBeGreaterThan(0);
    for (const row of ownQuals) {
      expect(row.institutionId).toBe(A.institutionId);
      expect(row.id).not.toBe(B.facultyQualificationId);
    }
  }, 60_000);

  it("3q2. faculty spoofed insert: A cannot stamp a qualification/workload institutionId = B", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.facultyQualification.create({
          data: {
            id: `${PREFIX}SPOOF_FQUAL`,
            institutionId: B.institutionId, // spoof: claim to belong to B
            facultyId: B.facultyProfileId,
            kind: "DEGREE",
            title: `${PREFIX}SPOOF`,
            createdByUserId: B.userId,
          },
        }),
      ),
    ).rejects.toBeTruthy();

    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.facultyWorkload.create({
          data: {
            id: `${PREFIX}SPOOF_FWORK`,
            institutionId: B.institutionId, // spoof
            facultyId: B.facultyProfileId,
            academicTermId: B.academicTermId,
            teachingHours: 1,
            nonTeachingHours: 0,
            totalHours: 1,
            updatedByUserId: B.userId,
          },
        }),
      ),
    ).rejects.toBeTruthy();
  }, 60_000);

  it("3q3. faculty foreign-parent: A cannot reference B's faculty profile / term", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    // The composite same-tenant FK (institutionId, facultyId) makes it physically
    // impossible to reference B's faculty profile under A's tenant.
    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.facultyQualification.create({
          data: {
            id: `${PREFIX}FOREIGN_FQUAL`,
            institutionId: A.institutionId,
            facultyId: B.facultyProfileId, // B's faculty under A's tenant
            kind: "DEGREE",
            title: `${PREFIX}foreign`,
            createdByUserId: A.userId,
          },
        }),
      ),
    ).rejects.toBeTruthy();

    // And a workload cannot reference B's academic term under A.
    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.facultyWorkload.create({
          data: {
            id: `${PREFIX}FOREIGN_FWORK`,
            institutionId: A.institutionId,
            facultyId: A.facultyProfileId,
            academicTermId: B.academicTermId, // B's term under A's tenant
            teachingHours: 1,
            nonTeachingHours: 0,
            totalHours: 1,
            updatedByUserId: A.userId,
          },
        }),
      ),
    ).rejects.toBeTruthy();
  }, 60_000);

  it("3q4. faculty buggy-query backstop + fail-closed (unset / empty-string GUC)", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    // (i) unscoped findMany under A returns only A's rows.
    const quals = await withTenant(A.institutionId, (tx) => tx.facultyQualification.findMany({}));
    for (const r of quals) expect(r.institutionId).toBe(A.institutionId);
    expect(quals.some((r: { id: string }) => r.id === B.facultyQualificationId)).toBe(false);

    const workloads = await withTenant(A.institutionId, (tx) => tx.facultyWorkload.findMany({}));
    for (const r of workloads) expect(r.institutionId).toBe(A.institutionId);
    expect(workloads.some((r: { id: string }) => r.id === B.facultyWorkloadId)).toBe(false);

    // (ii) no tenant context => GUC unset => NULL => no rows.
    const unset = await appClient.facultyQualification.findMany({ where: { institutionId: { startsWith: PREFIX } } });
    expect(unset.length).toBe(0);

    // (iii) empty-string GUC => nullif(...,'') => NULL => no rows.
    const empty = await appClient.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SELECT set_config('app.current_institution_id', '', true)`);
      const q = await tx.facultyQualification.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      const w = await tx.facultyWorkload.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      const p = await tx.facultyWorkloadPolicy.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      return q.length + w.length + p.length;
    });
    expect(empty).toBe(0);
  }, 60_000);

  it("3q5. faculty_teaching_history APPEND-ONLY (self-contained): insert OK, cross-tenant SELECT empty, UPDATE+DELETE denied", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    // Self-contained (mirrors the 3p7 exams append-only case): INSERT one ledger
    // row under A, read under A, empty under B, then prove UPDATE + DELETE are both
    // denied (REVOKE + append-only trigger). Removed here within this test's
    // trigger-disable scope so the shared teardown is not blocked.
    const histId = `${PREFIX}FTHIST_A`;

    await withTenant(A.institutionId, (tx) =>
      tx.facultyTeachingHistory.create({
        data: {
          id: histId,
          institutionId: A.institutionId,
          facultyId: A.facultyProfileId,
          subjectId: A.subjectId,
          classSectionId: A.classSectionId,
          academicTermId: A.academicTermId,
          sourceAssignmentId: A.facultyAssignmentId,
          role: "PRIMARY",
          changeType: "ASSIGNED",
          effectiveAt: new Date("2026-07-01T00:00:00.000Z"),
          recordedByUserId: A.userId,
        },
      }),
    );

    // Readable under A, empty under B.
    expect(await withTenant(A.institutionId, (tx) => tx.facultyTeachingHistory.findUnique({ where: { id: histId } }))).toBeTruthy();
    expect(await withTenant(B.institutionId, (tx) => tx.facultyTeachingHistory.findUnique({ where: { id: histId } }))).toBeNull();

    // STRICTLY append-only: UPDATE + DELETE both denied (REVOKE + trigger).
    await expect(withTenant(A.institutionId, (tx) => tx.facultyTeachingHistory.update({ where: { id: histId }, data: { role: "ASSISTANT" } }))).rejects.toBeTruthy();
    await expect(withTenant(A.institutionId, (tx) => tx.facultyTeachingHistory.delete({ where: { id: histId } }))).rejects.toBeTruthy();

    // Survived.
    expect(await adminClient.facultyTeachingHistory.findUnique({ where: { id: histId } })).toBeTruthy();

    // Clean up within a scoped trigger-disable so the shared teardown is not blocked.
    await adminClient.$executeRawUnsafe(`ALTER TABLE "faculty_teaching_history" DISABLE TRIGGER "faculty_teaching_history_no_update_delete"`);
    try {
      await adminClient.facultyTeachingHistory.deleteMany({ where: { id: histId } });
    } finally {
      await adminClient.$executeRawUnsafe(`ALTER TABLE "faculty_teaching_history" ENABLE TRIGGER "faculty_teaching_history_no_update_delete"`);
    }
  }, 60_000);

  // ─── Phase-9.2 HR Management tables (design §10) ────────────────────────────
  // The six mutable/guarded tables (hr_employees, hr_contracts,
  // hr_leave_policies, hr_leave_applications, hr_shifts, hr_employee_attendance):
  // cross-tenant read denied, spoofed/cross-tenant write denied, foreign-parent
  // composite-FK violation, buggy-query backstop, three-GUC-state fail-closed.
  // hr_employee_attendance_history (STRICTLY append-only): a self-contained
  // case — insert OK, cross-tenant SELECT empty, UPDATE+DELETE both denied.

  it("3r1. HR read escape: tenant A cannot see tenant B's HR rows", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    expect(await withTenant(A.institutionId, (tx) => tx.hrEmployee.findUnique({ where: { id: B.hrEmployeeId } }))).toBeNull();
    expect(await withTenant(A.institutionId, (tx) => tx.hrContract.findUnique({ where: { id: B.hrContractId } }))).toBeNull();
    expect(await withTenant(A.institutionId, (tx) => tx.hrLeavePolicy.findUnique({ where: { id: B.hrLeavePolicyId } }))).toBeNull();
    expect(await withTenant(A.institutionId, (tx) => tx.hrLeaveApplication.findUnique({ where: { id: B.hrLeaveApplicationId } }))).toBeNull();
    expect(await withTenant(A.institutionId, (tx) => tx.hrShift.findUnique({ where: { id: B.hrShiftId } }))).toBeNull();
    expect(await withTenant(A.institutionId, (tx) => tx.hrEmployeeAttendance.findUnique({ where: { id: B.hrEmployeeAttendanceId } }))).toBeNull();

    // Unscoped lists under A return only A's rows, never B's.
    const ownEmployees = await withTenant(A.institutionId, (tx) => tx.hrEmployee.findMany({}));
    expect(ownEmployees.length).toBeGreaterThan(0);
    for (const row of ownEmployees) {
      expect(row.institutionId).toBe(A.institutionId);
      expect(row.id).not.toBe(B.hrEmployeeId);
    }
  }, 60_000);

  it("3r2. HR spoofed insert: A cannot stamp an employee/leave-policy institutionId = B", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.hrEmployee.create({
          data: {
            id: `${PREFIX}SPOOF_HREMP`,
            institutionId: B.institutionId, // spoof: claim to belong to B
            userId: B.hrUserId,
            employeeNo: `${PREFIX}SPOOF_NO`,
            employmentType: "PERMANENT",
            joiningDate: new Date("2026-01-01T00:00:00.000Z"),
            createdByUserId: B.userId,
            updatedByUserId: B.userId,
          },
        }),
      ),
    ).rejects.toBeTruthy();

    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.hrLeavePolicy.create({
          data: {
            id: `${PREFIX}SPOOF_HRPOL`,
            institutionId: B.institutionId, // spoof
            leaveType: "SICK",
            annualQuotaDays: 5,
            updatedByUserId: B.userId,
          },
        }),
      ),
    ).rejects.toBeTruthy();
  }, 60_000);

  // ─── Phase-9.3 Hostel Management tables (design §B.2) ───────────────────────
  // The five mutable/guarded tables (hostel_buildings, hostel_rooms,
  // hostel_room_allocations, hostel_leave_applications,
  // hostel_maintenance_requests): cross-tenant read denied, spoofed/cross-tenant
  // write denied, foreign-parent composite-FK violation, buggy-query backstop,
  // three-GUC-state fail-closed. hostel_check_events (STRICTLY append-only):
  // a self-contained case — insert OK, cross-tenant SELECT empty, UPDATE+DELETE
  // both denied.

  it("3r1. hostel read escape: tenant A cannot see tenant B's hostel rows", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    expect(await withTenant(A.institutionId, (tx) => tx.hostelBuilding.findUnique({ where: { id: B.hostelBuildingId } }))).toBeNull();
    expect(await withTenant(A.institutionId, (tx) => tx.hostelRoom.findUnique({ where: { id: B.hostelRoomId } }))).toBeNull();
    expect(await withTenant(A.institutionId, (tx) => tx.hostelRoomAllocation.findUnique({ where: { id: B.hostelAllocationId } }))).toBeNull();
    expect(await withTenant(A.institutionId, (tx) => tx.hostelLeaveApplication.findUnique({ where: { id: B.hostelLeaveId } }))).toBeNull();
    expect(await withTenant(A.institutionId, (tx) => tx.hostelMaintenanceRequest.findUnique({ where: { id: B.hostelMaintenanceId } }))).toBeNull();

    // Unscoped lists under A return only A's rows, never B's.
    const ownBuildings = await withTenant(A.institutionId, (tx) => tx.hostelBuilding.findMany({}));
    expect(ownBuildings.length).toBeGreaterThan(0);
    for (const row of ownBuildings) {
      expect(row.institutionId).toBe(A.institutionId);
      expect(row.id).not.toBe(B.hostelBuildingId);
    }
  }, 60_000);

  it("3r2. hostel spoofed insert: A cannot stamp a building/allocation institutionId = B", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.hostelBuilding.create({
          data: {
            id: `${PREFIX}SPOOF_HBUILDING`,
            institutionId: B.institutionId, // spoof: claim to belong to B
            name: `${PREFIX}SPOOF Building`,
            type: "BOYS",
            createdByUserId: B.userId,
          },
        }),
      ),
    ).rejects.toBeTruthy();

    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.hostelRoomAllocation.create({
          data: {
            id: `${PREFIX}SPOOF_HALLOC`,
            institutionId: B.institutionId, // spoof
            roomId: B.hostelRoomId,
            studentId: B.studentProfileId,
            status: "ACTIVE",
            allocatedAt: new Date(),
            allocatedByUserId: B.userId,
          },
        }),
      ),
    ).rejects.toBeTruthy();
  }, 60_000);

  it("3r3. HR foreign-parent: A cannot reference B's employee / user / shift", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    // hr_employees.(institutionId, userId) composite FK forbids binding B's user
    // under A's tenant (the single-identity guarantee).
    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.hrEmployee.create({
          data: {
            id: `${PREFIX}FOREIGN_HREMP`,
            institutionId: A.institutionId,
            userId: B.hrUserId, // B's user under A's tenant
            employeeNo: `${PREFIX}FOREIGN_NO`,
            employmentType: "PERMANENT",
            joiningDate: new Date("2026-01-01T00:00:00.000Z"),
            createdByUserId: A.userId,
            updatedByUserId: A.userId,
          },
        }),
      ),
    ).rejects.toBeTruthy();

    // hr_contracts.(institutionId, employeeId) composite FK forbids referencing
    // B's employee under A's tenant.
    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.hrContract.create({
          data: {
            id: `${PREFIX}FOREIGN_HRCON`,
            institutionId: A.institutionId,
            employeeId: B.hrEmployeeId, // B's employee under A's tenant
            contractType: "PERMANENT",
            startDate: new Date("2026-01-01T00:00:00.000Z"),
            currency: "INR",
            createdByUserId: A.userId,
          },
        }),
      ),
    ).rejects.toBeTruthy();

    // hr_employee_attendance.(institutionId, shiftId) composite FK forbids
    // referencing B's shift under A's tenant.
    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.hrEmployeeAttendance.create({
          data: {
            id: `${PREFIX}FOREIGN_HRATT`,
            institutionId: A.institutionId,
            employeeId: A.hrEmployeeId,
            attendanceDate: new Date("2026-05-05T00:00:00.000Z"),
            status: "PRESENT",
            shiftId: B.hrShiftId, // B's shift under A's tenant
            recordedByUserId: A.userId,
          },
        }),
      ),
    ).rejects.toBeTruthy();
  }, 60_000);

  it("3r3. hostel foreign-parent: A cannot reference B's building / room / student", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    // The composite same-tenant FK (institutionId, buildingId) makes it physically
    // impossible to put a room under B's building while in A's tenant.
    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.hostelRoom.create({
          data: {
            id: `${PREFIX}FOREIGN_HROOM`,
            institutionId: A.institutionId,
            buildingId: B.hostelBuildingId, // B's building under A's tenant
            roomNumber: `${PREFIX}FR`,
            capacity: 2,
            createdByUserId: A.userId,
          },
        }),
      ),
    ).rejects.toBeTruthy();

    // And a leave cannot reference B's student under A (composite FK).
    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.hostelLeaveApplication.create({
          data: {
            id: `${PREFIX}FOREIGN_HLEAVE`,
            institutionId: A.institutionId,
            studentId: B.studentProfileId, // B's student under A's tenant
            fromDate: new Date("2027-01-01T00:00:00.000Z"),
            toDate: new Date("2027-01-02T00:00:00.000Z"),
            reason: `${PREFIX}foreign`,
            status: "REQUESTED",
            appliedByUserId: A.userId,
          },
        }),
      ),
    ).rejects.toBeTruthy();
  }, 60_000);

  it("3r4. HR spoofed update: A cannot flip B's shift to A's context", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    // Updating B's row under A's context: RLS makes B's row invisible to A, so
    // the update matches zero rows, never mutates B.
    const result = await withTenant(A.institutionId, (tx) =>
      tx.hrShift.updateMany({
        where: { id: B.hrShiftId },
        data: { name: `${PREFIX}HIJACK` },
      }),
    );
    expect(result.count).toBe(0);

    const bRow = await adminClient.hrShift.findUnique({ where: { id: B.hrShiftId } });
    expect(bRow!.institutionId).toBe(B.institutionId);
    expect(bRow!.name).not.toBe(`${PREFIX}HIJACK`);
  }, 60_000);

  it("3r5. HR buggy-query backstop: unfiltered findMany under A returns only A's rows", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    const employees = await withTenant(A.institutionId, (tx) => tx.hrEmployee.findMany({}));
    for (const r of employees) expect(r.institutionId).toBe(A.institutionId);
    expect(employees.some((r: { id: string }) => r.id === B.hrEmployeeId)).toBe(false);

    const contracts = await withTenant(A.institutionId, (tx) => tx.hrContract.findMany({}));
    for (const r of contracts) expect(r.institutionId).toBe(A.institutionId);
    expect(contracts.some((r: { id: string }) => r.id === B.hrContractId)).toBe(false);

    const policies = await withTenant(A.institutionId, (tx) => tx.hrLeavePolicy.findMany({}));
    for (const r of policies) expect(r.institutionId).toBe(A.institutionId);
    expect(policies.some((r: { id: string }) => r.id === B.hrLeavePolicyId)).toBe(false);

    const applications = await withTenant(A.institutionId, (tx) => tx.hrLeaveApplication.findMany({}));
    for (const r of applications) expect(r.institutionId).toBe(A.institutionId);
    expect(applications.some((r: { id: string }) => r.id === B.hrLeaveApplicationId)).toBe(false);

    const shifts = await withTenant(A.institutionId, (tx) => tx.hrShift.findMany({}));
    for (const r of shifts) expect(r.institutionId).toBe(A.institutionId);
    expect(shifts.some((r: { id: string }) => r.id === B.hrShiftId)).toBe(false);

    const attendance = await withTenant(A.institutionId, (tx) => tx.hrEmployeeAttendance.findMany({}));
    for (const r of attendance) expect(r.institutionId).toBe(A.institutionId);
    expect(attendance.some((r: { id: string }) => r.id === B.hrEmployeeAttendanceId)).toBe(false);

    const aCount = await adminClient.hrEmployee.count({ where: { institutionId: A.institutionId } });
    expect(employees.length).toBe(aCount);
  }, 60_000);

  it("3r6. HR fail-closed: unset / empty-string GUC yield zero rows for every mutable table", async () => {
    // (i) no tenant context set => GUC unset => NULL => no rows
    const unsetEmployees = await appClient.hrEmployee.findMany({ where: { institutionId: { startsWith: PREFIX } } });
    expect(unsetEmployees.length).toBe(0);

    // (ii) empty-string GUC => nullif(...,'') => NULL => no rows (all six tables)
    const empty = await appClient.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SELECT set_config('app.current_institution_id', '', true)`);
      const e = await tx.hrEmployee.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      const c = await tx.hrContract.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      const p = await tx.hrLeavePolicy.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      const l = await tx.hrLeaveApplication.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      const s = await tx.hrShift.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      const a = await tx.hrEmployeeAttendance.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      return e.length + c.length + p.length + l.length + s.length + a.length;
    });
    expect(empty).toBe(0);

    // (iii) A's own rows ARE visible under A's GUC (the complementary direction).
    const A = seeded.A!;
    const aVisible = await withTenant(A.institutionId, (tx) => tx.hrEmployee.findMany({}));
    expect(aVisible.some((r: { id: string }) => r.id === A.hrEmployeeId)).toBe(true);
  }, 60_000);

  it("3r7. hr_employee_attendance_history APPEND-ONLY (self-contained): insert OK, cross-tenant SELECT empty, UPDATE+DELETE denied", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    // Self-contained (mirrors the faculty_teaching_history case 3q5 + the
    // audit_events precedent): INSERT one ledger row under A (a plain INSERT does
    // NOT trip the BEFORE UPDATE OR DELETE trigger and satisfies the
    // hr_employee_attendance_history_tenant_insert policy), read under A, empty
    // under B, then prove UPDATE + DELETE are both denied (REVOKE + append-only
    // trigger -> restrict_violation). The row is removed here within THIS test's
    // trigger-disable scope so the shared teardown is not blocked. This is the
    // ONLY place the escape suite touches hr_employee_attendance_history.
    const histId = `${PREFIX}HRAHIST_A`;
    await withTenant(A.institutionId, (tx) =>
      tx.hrEmployeeAttendanceHistory.create({
        data: {
          id: histId,
          institutionId: A.institutionId,
          employeeAttendanceId: A.hrEmployeeAttendanceId,
          changeType: "RECORDED",
          previousStatus: null,
          newStatus: "PRESENT",
          actorUserId: A.userId,
        },
      }),
    );

    // Readable under A, empty under B (tenant isolation).
    expect(await withTenant(A.institutionId, (tx) => tx.hrEmployeeAttendanceHistory.findUnique({ where: { id: histId } }))).toBeTruthy();
    expect(await withTenant(B.institutionId, (tx) => tx.hrEmployeeAttendanceHistory.findUnique({ where: { id: histId } }))).toBeNull();

    // STRICTLY append-only: UPDATE + DELETE both denied (REVOKE + trigger).
    await expect(
      withTenant(A.institutionId, (tx) => tx.hrEmployeeAttendanceHistory.update({ where: { id: histId }, data: { reason: "mutate" } })),
    ).rejects.toBeTruthy();
    await expect(
      withTenant(A.institutionId, (tx) => tx.hrEmployeeAttendanceHistory.delete({ where: { id: histId } })),
    ).rejects.toBeTruthy();

    // Survived both attempts.
    expect(await adminClient.hrEmployeeAttendanceHistory.findUnique({ where: { id: histId } })).toBeTruthy();

    // Clean up within a scoped trigger-disable so the shared teardown is not blocked.
    await adminClient.$executeRawUnsafe(
      `ALTER TABLE "hr_employee_attendance_history" DISABLE TRIGGER "hr_employee_attendance_history_no_update_delete"`,
    );
    try {
      await adminClient.hrEmployeeAttendanceHistory.deleteMany({ where: { id: histId } });
    } finally {
      await adminClient.$executeRawUnsafe(
        `ALTER TABLE "hr_employee_attendance_history" ENABLE TRIGGER "hr_employee_attendance_history_no_update_delete"`,
      );
    }
  }, 60_000);

  it("3r4. hostel spoofed update: A cannot flip B's maintenance request", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    // Updating B's row under A's context: RLS makes B's row invisible to A, so
    // the update matches zero rows, never mutates B.
    const result = await withTenant(A.institutionId, (tx) =>
      tx.hostelMaintenanceRequest.updateMany({
        where: { id: B.hostelMaintenanceId },
        data: { status: "IN_PROGRESS" },
      }),
    );
    expect(result.count).toBe(0);

    const bRow = await adminClient.hostelMaintenanceRequest.findUnique({ where: { id: B.hostelMaintenanceId } });
    expect(bRow!.status).toBe("OPEN");
  }, 60_000);

  it("3r5. hostel buggy-query backstop + fail-closed (unset / empty-string GUC)", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    // (i) unscoped findMany under A returns only A's rows.
    const allocs = await withTenant(A.institutionId, (tx) => tx.hostelRoomAllocation.findMany({}));
    for (const r of allocs) expect(r.institutionId).toBe(A.institutionId);
    expect(allocs.some((r: { id: string }) => r.id === B.hostelAllocationId)).toBe(false);

    const rooms = await withTenant(A.institutionId, (tx) => tx.hostelRoom.findMany({}));
    for (const r of rooms) expect(r.institutionId).toBe(A.institutionId);
    expect(rooms.some((r: { id: string }) => r.id === B.hostelRoomId)).toBe(false);

    // (ii) no tenant context => GUC unset => NULL => no rows.
    const unset = await appClient.hostelRoomAllocation.findMany({ where: { institutionId: { startsWith: PREFIX } } });
    expect(unset.length).toBe(0);

    // (iii) empty-string GUC => nullif(...,'') => NULL => no rows.
    const empty = await appClient.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SELECT set_config('app.current_institution_id', '', true)`);
      const b = await tx.hostelBuilding.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      const r = await tx.hostelRoom.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      const a = await tx.hostelRoomAllocation.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      const l = await tx.hostelLeaveApplication.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      const m = await tx.hostelMaintenanceRequest.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      return b.length + r.length + a.length + l.length + m.length;
    });
    expect(empty).toBe(0);
  }, 60_000);

  it("3r6. hostel_check_events APPEND-ONLY (self-contained): insert OK, cross-tenant SELECT empty, UPDATE+DELETE denied", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    // Self-contained (mirrors the 3q5 faculty append-only case): INSERT one
    // check-event row under A against A's already-seeded ACTIVE allocation, read
    // under A, empty under B, then prove UPDATE + DELETE are both denied (REVOKE +
    // append-only trigger). Removed here within this test's trigger-disable scope
    // so the shared teardown is not blocked.
    const eventId = `${PREFIX}HCHECK_A`;

    await withTenant(A.institutionId, (tx) =>
      tx.hostelCheckEvent.create({
        data: {
          id: eventId,
          institutionId: A.institutionId,
          allocationId: A.hostelAllocationId,
          studentId: A.studentProfileId,
          eventType: "CHECK_IN",
          occurredAt: new Date("2026-11-02T08:00:00.000Z"),
          recordedByUserId: A.userId,
        },
      }),
    );

    // Readable under A, empty under B.
    expect(await withTenant(A.institutionId, (tx) => tx.hostelCheckEvent.findUnique({ where: { id: eventId } }))).toBeTruthy();
    expect(await withTenant(B.institutionId, (tx) => tx.hostelCheckEvent.findUnique({ where: { id: eventId } }))).toBeNull();

    // STRICTLY append-only: UPDATE + DELETE both denied (REVOKE + trigger).
    await expect(withTenant(A.institutionId, (tx) => tx.hostelCheckEvent.update({ where: { id: eventId }, data: { eventType: "CHECK_OUT" } }))).rejects.toBeTruthy();
    await expect(withTenant(A.institutionId, (tx) => tx.hostelCheckEvent.delete({ where: { id: eventId } }))).rejects.toBeTruthy();

    // Survived.
    expect(await adminClient.hostelCheckEvent.findUnique({ where: { id: eventId } })).toBeTruthy();

    // Clean up within a scoped trigger-disable so the shared teardown is not blocked.
    await adminClient.$executeRawUnsafe(`ALTER TABLE "hostel_check_events" DISABLE TRIGGER "hostel_check_events_no_update_delete"`);
    try {
      await adminClient.hostelCheckEvent.deleteMany({ where: { id: eventId } });
    } finally {
      await adminClient.$executeRawUnsafe(`ALTER TABLE "hostel_check_events" ENABLE TRIGGER "hostel_check_events_no_update_delete"`);
    }
  }, 60_000);

  // ─── Phase-9.4 Transport Management tables (design §B.1) ────────────────────
  // All EIGHT tables (transport_vehicles, transport_drivers, transport_routes,
  // transport_route_stops, transport_route_assignments, transport_enrollments,
  // transport_vehicle_maintenance_requests, transport_route_schedules) are
  // mutable/guarded — there is NO append-only transport table this phase, so
  // every one is seeded in the shared setup and covered here with: cross-tenant
  // read denied, spoofed/cross-tenant write denied, foreign-parent composite-FK
  // violation, buggy-query backstop, and the three-GUC-state fail-closed case.
  // The forward-only column guards on assignments/enrollments/maintenance enforce
  // immutability at the row level (a column guard, not an append-only RLS policy),
  // so they carry the standard modify pair — asserted by the policy meta-test
  // (case 6) via DEFAULT_POLICIES; there is no append-only self-contained case.

  it("3t1. transport read escape: tenant A cannot see tenant B's transport rows", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    expect(await withTenant(A.institutionId, (tx) => tx.transportVehicle.findUnique({ where: { id: B.transportVehicleId } }))).toBeNull();
    expect(await withTenant(A.institutionId, (tx) => tx.transportDriver.findUnique({ where: { id: B.transportDriverId } }))).toBeNull();
    expect(await withTenant(A.institutionId, (tx) => tx.transportRoute.findUnique({ where: { id: B.transportRouteId } }))).toBeNull();
    expect(await withTenant(A.institutionId, (tx) => tx.transportRouteStop.findUnique({ where: { id: B.transportStopId } }))).toBeNull();
    expect(await withTenant(A.institutionId, (tx) => tx.transportRouteAssignment.findUnique({ where: { id: B.transportAssignmentId } }))).toBeNull();
    expect(await withTenant(A.institutionId, (tx) => tx.transportEnrollment.findUnique({ where: { id: B.transportEnrollmentId } }))).toBeNull();
    expect(await withTenant(A.institutionId, (tx) => tx.transportVehicleMaintenanceRequest.findUnique({ where: { id: B.transportMaintenanceId } }))).toBeNull();
    expect(await withTenant(A.institutionId, (tx) => tx.transportRouteSchedule.findUnique({ where: { id: B.transportScheduleId } }))).toBeNull();

    // Unscoped lists under A return only A's rows, never B's.
    const ownVehicles = await withTenant(A.institutionId, (tx) => tx.transportVehicle.findMany({}));
    expect(ownVehicles.length).toBeGreaterThan(0);
    for (const row of ownVehicles) {
      expect(row.institutionId).toBe(A.institutionId);
      expect(row.id).not.toBe(B.transportVehicleId);
    }
  }, 60_000);

  it("3t2. transport spoofed insert: A cannot stamp a vehicle/enrollment institutionId = B", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.transportVehicle.create({
          data: {
            id: `${PREFIX}SPOOF_TVEH`,
            institutionId: B.institutionId, // spoof: claim to belong to B
            registrationNo: `${PREFIX}SPOOF_REG`,
            type: "VAN",
            seatCapacity: 10,
            createdByUserId: B.userId,
          },
        }),
      ),
    ).rejects.toBeTruthy();

    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.transportEnrollment.create({
          data: {
            id: `${PREFIX}SPOOF_TENR`,
            institutionId: B.institutionId, // spoof
            studentId: B.studentProfileId,
            routeId: B.transportRouteId,
            stopId: B.transportStopId,
            status: "ACTIVE",
            enrolledAt: new Date(),
            createdByUserId: B.userId,
          },
        }),
      ),
    ).rejects.toBeTruthy();
  }, 60_000);

  it("3t3. transport foreign-parent: A cannot reference B's route / vehicle / student", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    // transport_route_stops.(institutionId, routeId) composite FK forbids putting
    // a stop under B's route while in A's tenant.
    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.transportRouteStop.create({
          data: {
            id: `${PREFIX}FOREIGN_TSTOP`,
            institutionId: A.institutionId,
            routeId: B.transportRouteId, // B's route under A's tenant
            name: `${PREFIX}foreign stop`,
            sequence: 9,
            createdByUserId: A.userId,
          },
        }),
      ),
    ).rejects.toBeTruthy();

    // transport_route_assignments.(institutionId, vehicleId) composite FK forbids
    // referencing B's vehicle under A's tenant.
    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.transportRouteAssignment.create({
          data: {
            id: `${PREFIX}FOREIGN_TASG`,
            institutionId: A.institutionId,
            routeId: A.transportRouteId,
            vehicleId: B.transportVehicleId, // B's vehicle under A's tenant
            driverId: A.transportDriverId,
            effectiveFrom: new Date(),
            status: "ACTIVE",
            createdByUserId: A.userId,
          },
        }),
      ),
    ).rejects.toBeTruthy();

    // transport_enrollments.(institutionId, studentId) composite FK forbids
    // enrolling B's student under A's tenant (single-identity guarantee).
    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.transportEnrollment.create({
          data: {
            id: `${PREFIX}FOREIGN_TENR`,
            institutionId: A.institutionId,
            studentId: B.studentProfileId, // B's student under A's tenant
            routeId: A.transportRouteId,
            stopId: A.transportStopId,
            status: "ACTIVE",
            enrolledAt: new Date(),
            createdByUserId: A.userId,
          },
        }),
      ),
    ).rejects.toBeTruthy();
  }, 60_000);

  it("3t4. transport spoofed update: A cannot flip B's maintenance request", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    // Updating B's row under A's context: RLS makes B's row invisible to A, so
    // the update matches zero rows, never mutates B.
    const result = await withTenant(A.institutionId, (tx) =>
      tx.transportVehicleMaintenanceRequest.updateMany({
        where: { id: B.transportMaintenanceId },
        data: { status: "IN_PROGRESS" },
      }),
    );
    expect(result.count).toBe(0);

    const bRow = await adminClient.transportVehicleMaintenanceRequest.findUnique({ where: { id: B.transportMaintenanceId } });
    expect(bRow!.status).toBe("OPEN");
  }, 60_000);

  it("3t5. transport buggy-query backstop + fail-closed (unset / empty-string GUC)", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    // (i) unscoped findMany under A returns only A's rows.
    const enrollments = await withTenant(A.institutionId, (tx) => tx.transportEnrollment.findMany({}));
    for (const r of enrollments) expect(r.institutionId).toBe(A.institutionId);
    expect(enrollments.some((r: { id: string }) => r.id === B.transportEnrollmentId)).toBe(false);

    const routes = await withTenant(A.institutionId, (tx) => tx.transportRoute.findMany({}));
    for (const r of routes) expect(r.institutionId).toBe(A.institutionId);
    expect(routes.some((r: { id: string }) => r.id === B.transportRouteId)).toBe(false);

    const aCount = await adminClient.transportVehicle.count({ where: { institutionId: A.institutionId } });
    const vehicles = await withTenant(A.institutionId, (tx) => tx.transportVehicle.findMany({}));
    expect(vehicles.length).toBe(aCount);

    // (ii) no tenant context => GUC unset => NULL => no rows.
    const unset = await appClient.transportEnrollment.findMany({ where: { institutionId: { startsWith: PREFIX } } });
    expect(unset.length).toBe(0);

    // (iii) empty-string GUC => nullif(...,'') => NULL => no rows (all eight tables).
    const empty = await appClient.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SELECT set_config('app.current_institution_id', '', true)`);
      const v = await tx.transportVehicle.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      const d = await tx.transportDriver.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      const r = await tx.transportRoute.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      const s = await tx.transportRouteStop.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      const a = await tx.transportRouteAssignment.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      const e = await tx.transportEnrollment.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      const m = await tx.transportVehicleMaintenanceRequest.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      const sc = await tx.transportRouteSchedule.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      return v.length + d.length + r.length + s.length + a.length + e.length + m.length + sc.length;
    });
    expect(empty).toBe(0);

    // (iv) A's own rows ARE visible under A's GUC (the complementary direction).
    const aVisible = await withTenant(A.institutionId, (tx) => tx.transportEnrollment.findMany({}));
    expect(aVisible.some((r: { id: string }) => r.id === A.transportEnrollmentId)).toBe(true);
  }, 60_000);

  // ─── Phase-9.5 Inventory & Assets Management tables (design §B.1) ───────────
  // The FIVE mutable/guarded tables (inventory_asset_categories,
  // inventory_assets, inventory_stock_items, inventory_maintenance_requests,
  // inventory_audit_sessions) are seeded in the shared setup and covered here
  // with: cross-tenant read denied, spoofed/cross-tenant write denied,
  // foreign-parent composite-FK violation, buggy-query backstop, and the
  // three-GUC-state fail-closed case. The column guards on
  // assets/maintenance/audit_sessions enforce lifecycle immutability at the row
  // level (not an append-only RLS policy), so they carry the standard modify pair
  // (asserted by the policy meta-test via DEFAULT_POLICIES). The FOUR ledgers
  // (custody_transfers, stock_movements, audit_lines, disposals) are STRICTLY
  // append-only and each gets a self-contained INSERT-ok/UPDATE+DELETE-denied case.

  it("3i1. inventory read escape: tenant A cannot see tenant B's inventory rows", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    // Each findUnique for B's row under A's tenant returns null (RLS).
    expect(await withTenant(A.institutionId, (tx) => tx.inventoryAssetCategory.findUnique({ where: { id: B.inventoryCategoryId } }))).toBeNull();
    expect(await withTenant(A.institutionId, (tx) => tx.inventoryAsset.findUnique({ where: { id: B.inventoryAssetId } }))).toBeNull();
    expect(await withTenant(A.institutionId, (tx) => tx.inventoryStockItem.findUnique({ where: { id: B.inventoryStockItemId } }))).toBeNull();
    expect(await withTenant(A.institutionId, (tx) => tx.inventoryMaintenanceRequest.findUnique({ where: { id: B.inventoryMaintenanceId } }))).toBeNull();
    expect(await withTenant(A.institutionId, (tx) => tx.inventoryAuditSession.findUnique({ where: { id: B.inventoryAuditSessionId } }))).toBeNull();

    // A's own rows ARE visible under A (complementary direction).
    expect(await withTenant(A.institutionId, (tx) => tx.inventoryAsset.findUnique({ where: { id: A.inventoryAssetId } }))).toBeTruthy();
  }, 60_000);

  it("3i2. inventory spoofed insert: A cannot insert a row carrying B's institutionId", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    // WITH CHECK rejects a row whose institutionId != A's GUC.
    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.inventoryAssetCategory.create({
          data: {
            id: `${PREFIX}SPOOF_ICAT`,
            institutionId: B.institutionId, // spoof
            name: `${PREFIX}spoof`,
            code: `${PREFIX}SPOOFCODE`,
            kind: "FIXED_ASSET",
            createdByUserId: B.userId,
          },
        }),
      ),
    ).rejects.toBeTruthy();

    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.inventoryAsset.create({
          data: {
            id: `${PREFIX}SPOOF_IASSET`,
            institutionId: B.institutionId, // spoof
            assetTag: `${PREFIX}SPOOFTAG`,
            name: `${PREFIX}spoof`,
            categoryId: B.inventoryCategoryId,
            status: "IN_STORE",
            createdByUserId: B.userId,
          },
        }),
      ),
    ).rejects.toBeTruthy();
  }, 60_000);

  it("3i3. inventory foreign-parent: A cannot reference B's category / asset / session", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    // inventory_assets.(institutionId, categoryId) composite FK forbids an asset
    // under B's category while in A's tenant.
    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.inventoryAsset.create({
          data: {
            id: `${PREFIX}FOREIGN_IASSET`,
            institutionId: A.institutionId,
            assetTag: `${PREFIX}FOREIGNTAG`,
            name: `${PREFIX}foreign asset`,
            categoryId: B.inventoryCategoryId, // B's category under A's tenant
            status: "IN_STORE",
            createdByUserId: A.userId,
          },
        }),
      ),
    ).rejects.toBeTruthy();

    // inventory_stock_items.(institutionId, assetId) composite FK forbids a stock
    // item under B's asset.
    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.inventoryStockItem.create({
          data: {
            id: `${PREFIX}FOREIGN_ISTOCK`,
            institutionId: A.institutionId,
            assetId: B.inventoryAssetId, // B's asset under A's tenant
            onHandQuantity: 0,
            createdByUserId: A.userId,
          },
        }),
      ),
    ).rejects.toBeTruthy();

    // inventory_maintenance_requests.(institutionId, assetId) composite FK.
    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.inventoryMaintenanceRequest.create({
          data: {
            id: `${PREFIX}FOREIGN_IMNT`,
            institutionId: A.institutionId,
            assetId: B.inventoryAssetId, // B's asset under A's tenant
            issue: `${PREFIX}foreign`,
            status: "OPEN",
            priorAssetStatus: "IN_STORE",
            reportedByUserId: A.userId,
          },
        }),
      ),
    ).rejects.toBeTruthy();

    // inventory_audit_lines.(institutionId, sessionId) composite FK forbids a
    // line under B's session.
    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.inventoryAuditLine.create({
          data: {
            id: `${PREFIX}FOREIGN_ILINE`,
            institutionId: A.institutionId,
            sessionId: B.inventoryAuditSessionId, // B's session under A's tenant
            assetId: A.inventoryAssetId,
            actorUserId: A.userId,
          },
        }),
      ),
    ).rejects.toBeTruthy();

    // inventory_disposals.(institutionId, assetId) composite FK forbids a
    // disposal under B's asset.
    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.inventoryDisposal.create({
          data: {
            id: `${PREFIX}FOREIGN_IDISP`,
            institutionId: A.institutionId,
            assetId: B.inventoryAssetId, // B's asset under A's tenant
            terminalStatus: "DISPOSED",
            method: "SCRAPPED",
            disposedAt: new Date(),
            actorUserId: A.userId,
          },
        }),
      ),
    ).rejects.toBeTruthy();
  }, 60_000);

  it("3i4. inventory spoofed update: A cannot flip B's asset status", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    // Updating B's row under A's context: RLS makes B's row invisible to A, so
    // the update matches zero rows, never mutates B.
    const result = await withTenant(A.institutionId, (tx) =>
      tx.inventoryAsset.updateMany({
        where: { id: B.inventoryAssetId },
        data: { status: "ASSIGNED" },
      }),
    );
    expect(result.count).toBe(0);

    const bRow = await adminClient.inventoryAsset.findUnique({ where: { id: B.inventoryAssetId } });
    expect(bRow!.status).toBe("IN_STORE");
  }, 60_000);

  it("3i5. inventory buggy-query backstop + fail-closed (unset / empty-string GUC)", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    // (i) unscoped findMany under A returns only A's rows.
    const assets = await withTenant(A.institutionId, (tx) => tx.inventoryAsset.findMany({}));
    for (const r of assets) expect(r.institutionId).toBe(A.institutionId);
    expect(assets.some((r: { id: string }) => r.id === B.inventoryAssetId)).toBe(false);

    const categories = await withTenant(A.institutionId, (tx) => tx.inventoryAssetCategory.findMany({}));
    for (const r of categories) expect(r.institutionId).toBe(A.institutionId);
    expect(categories.some((r: { id: string }) => r.id === B.inventoryCategoryId)).toBe(false);

    const aCount = await adminClient.inventoryAsset.count({ where: { institutionId: A.institutionId } });
    const aAssets = await withTenant(A.institutionId, (tx) => tx.inventoryAsset.findMany({}));
    expect(aAssets.length).toBe(aCount);

    // (ii) no tenant context => GUC unset => NULL => no rows.
    const unset = await appClient.inventoryAsset.findMany({ where: { institutionId: { startsWith: PREFIX } } });
    expect(unset.length).toBe(0);

    // (iii) empty-string GUC => nullif(...,'') => NULL => no rows (all nine tables).
    const empty = await appClient.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SELECT set_config('app.current_institution_id', '', true)`);
      const c = await tx.inventoryAssetCategory.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      const a = await tx.inventoryAsset.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      const si = await tx.inventoryStockItem.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      const mr = await tx.inventoryMaintenanceRequest.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      const au = await tx.inventoryAuditSession.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      const ct = await tx.inventoryCustodyTransfer.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      const sm = await tx.inventoryStockMovement.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      const al = await tx.inventoryAuditLine.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      const dp = await tx.inventoryDisposal.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      return c.length + a.length + si.length + mr.length + au.length + ct.length + sm.length + al.length + dp.length;
    });
    expect(empty).toBe(0);

    // (iv) A's own asset IS visible under A's GUC.
    const aVisible = await withTenant(A.institutionId, (tx) => tx.inventoryAsset.findMany({}));
    expect(aVisible.some((r: { id: string }) => r.id === A.inventoryAssetId)).toBe(true);
  }, 60_000);

  it("3i6. inventory_custody_transfers APPEND-ONLY (self-contained)", async () => {
    const A = seeded.A!;
    const B = seeded.B!;
    const rowId = `${PREFIX}IXFER_A2`;

    await withTenant(A.institutionId, (tx) =>
      tx.inventoryCustodyTransfer.create({
        data: {
          id: rowId,
          institutionId: A.institutionId,
          assetId: A.inventoryAssetId,
          toDepartmentId: A.departmentId,
          transferredAt: new Date("2027-02-01T00:00:00.000Z"),
          actorUserId: A.userId,
        },
      }),
    );

    expect(await withTenant(A.institutionId, (tx) => tx.inventoryCustodyTransfer.findUnique({ where: { id: rowId } }))).toBeTruthy();
    expect(await withTenant(B.institutionId, (tx) => tx.inventoryCustodyTransfer.findUnique({ where: { id: rowId } }))).toBeNull();

    await expect(withTenant(A.institutionId, (tx) => tx.inventoryCustodyTransfer.update({ where: { id: rowId }, data: { reason: "x" } }))).rejects.toBeTruthy();
    await expect(withTenant(A.institutionId, (tx) => tx.inventoryCustodyTransfer.delete({ where: { id: rowId } }))).rejects.toBeTruthy();

    expect(await adminClient.inventoryCustodyTransfer.findUnique({ where: { id: rowId } })).toBeTruthy();

    await adminClient.$executeRawUnsafe(`ALTER TABLE "inventory_custody_transfers" DISABLE TRIGGER "inventory_custody_transfers_no_update_delete"`);
    try {
      await adminClient.inventoryCustodyTransfer.deleteMany({ where: { id: rowId } });
    } finally {
      await adminClient.$executeRawUnsafe(`ALTER TABLE "inventory_custody_transfers" ENABLE TRIGGER "inventory_custody_transfers_no_update_delete"`);
    }
  }, 60_000);

  it("3i7. inventory_stock_movements APPEND-ONLY (self-contained)", async () => {
    const A = seeded.A!;
    const B = seeded.B!;
    const rowId = `${PREFIX}IMOV_A2`;

    await withTenant(A.institutionId, (tx) =>
      tx.inventoryStockMovement.create({
        data: {
          id: rowId,
          institutionId: A.institutionId,
          stockItemId: A.inventoryStockItemId,
          assetId: A.inventoryAssetId,
          kind: "RECEIPT",
          quantity: 5,
          balanceAfter: 15,
          actorUserId: A.userId,
        },
      }),
    );

    expect(await withTenant(A.institutionId, (tx) => tx.inventoryStockMovement.findUnique({ where: { id: rowId } }))).toBeTruthy();
    expect(await withTenant(B.institutionId, (tx) => tx.inventoryStockMovement.findUnique({ where: { id: rowId } }))).toBeNull();

    await expect(withTenant(A.institutionId, (tx) => tx.inventoryStockMovement.update({ where: { id: rowId }, data: { reason: "x" } }))).rejects.toBeTruthy();
    await expect(withTenant(A.institutionId, (tx) => tx.inventoryStockMovement.delete({ where: { id: rowId } }))).rejects.toBeTruthy();

    expect(await adminClient.inventoryStockMovement.findUnique({ where: { id: rowId } })).toBeTruthy();

    await adminClient.$executeRawUnsafe(`ALTER TABLE "inventory_stock_movements" DISABLE TRIGGER "inventory_stock_movements_no_update_delete"`);
    try {
      await adminClient.inventoryStockMovement.deleteMany({ where: { id: rowId } });
    } finally {
      await adminClient.$executeRawUnsafe(`ALTER TABLE "inventory_stock_movements" ENABLE TRIGGER "inventory_stock_movements_no_update_delete"`);
    }
  }, 60_000);

  it("3i8. inventory_audit_lines APPEND-ONLY (self-contained)", async () => {
    const A = seeded.A!;
    const B = seeded.B!;
    const rowId = `${PREFIX}ILINE_A2`;

    await withTenant(A.institutionId, (tx) =>
      tx.inventoryAuditLine.create({
        data: {
          id: rowId,
          institutionId: A.institutionId,
          sessionId: A.inventoryAuditSessionId,
          assetId: A.inventoryAssetId,
          expectedQuantity: 1,
          foundQuantity: 1,
          discrepancy: 0,
          actorUserId: A.userId,
        },
      }),
    );

    expect(await withTenant(A.institutionId, (tx) => tx.inventoryAuditLine.findUnique({ where: { id: rowId } }))).toBeTruthy();
    expect(await withTenant(B.institutionId, (tx) => tx.inventoryAuditLine.findUnique({ where: { id: rowId } }))).toBeNull();

    await expect(withTenant(A.institutionId, (tx) => tx.inventoryAuditLine.update({ where: { id: rowId }, data: { note: "x" } }))).rejects.toBeTruthy();
    await expect(withTenant(A.institutionId, (tx) => tx.inventoryAuditLine.delete({ where: { id: rowId } }))).rejects.toBeTruthy();

    expect(await adminClient.inventoryAuditLine.findUnique({ where: { id: rowId } })).toBeTruthy();

    await adminClient.$executeRawUnsafe(`ALTER TABLE "inventory_audit_lines" DISABLE TRIGGER "inventory_audit_lines_no_update_delete"`);
    try {
      await adminClient.inventoryAuditLine.deleteMany({ where: { id: rowId } });
    } finally {
      await adminClient.$executeRawUnsafe(`ALTER TABLE "inventory_audit_lines" ENABLE TRIGGER "inventory_audit_lines_no_update_delete"`);
    }
  }, 60_000);

  it("3i9. inventory_disposals APPEND-ONLY (self-contained)", async () => {
    const A = seeded.A!;
    const B = seeded.B!;
    // Use the SEEDED disposable asset — it already carries one disposal; the
    // partial unique is one-per-asset, so insert the extra disposal fact on a
    // THIRD fresh terminal asset created here via adminClient to avoid collision.
    const freshAssetId = `${PREFIX}IDASSET3_A`;
    const rowId = `${PREFIX}IDISP_A2`;
    await adminClient.inventoryAsset.create({
      data: {
        id: freshAssetId,
        institutionId: A.institutionId,
        assetTag: `${PREFIX}ID3TAG_A`,
        name: `${PREFIX}disp3`,
        categoryId: A.inventoryCategoryId,
        status: "DISPOSED",
        createdByUserId: A.userId,
      },
    });

    await withTenant(A.institutionId, (tx) =>
      tx.inventoryDisposal.create({
        data: {
          id: rowId,
          institutionId: A.institutionId,
          assetId: freshAssetId,
          terminalStatus: "DISPOSED",
          method: "SOLD",
          disposedAt: new Date("2027-02-02T00:00:00.000Z"),
          actorUserId: A.userId,
        },
      }),
    );

    expect(await withTenant(A.institutionId, (tx) => tx.inventoryDisposal.findUnique({ where: { id: rowId } }))).toBeTruthy();
    expect(await withTenant(B.institutionId, (tx) => tx.inventoryDisposal.findUnique({ where: { id: rowId } }))).toBeNull();

    await expect(withTenant(A.institutionId, (tx) => tx.inventoryDisposal.update({ where: { id: rowId }, data: { reason: "x" } }))).rejects.toBeTruthy();
    await expect(withTenant(A.institutionId, (tx) => tx.inventoryDisposal.delete({ where: { id: rowId } }))).rejects.toBeTruthy();

    expect(await adminClient.inventoryDisposal.findUnique({ where: { id: rowId } })).toBeTruthy();

    // Clean up the disposal (append-only) + the fresh asset (guard forbids DELETE)
    // within a scoped trigger-disable.
    await adminClient.$executeRawUnsafe(`ALTER TABLE "inventory_disposals" DISABLE TRIGGER "inventory_disposals_no_update_delete"`);
    await adminClient.$executeRawUnsafe(`ALTER TABLE "inventory_assets" DISABLE TRIGGER "inventory_assets_guard"`);
    try {
      await adminClient.inventoryDisposal.deleteMany({ where: { id: rowId } });
      await adminClient.inventoryAsset.deleteMany({ where: { id: freshAssetId } });
    } finally {
      await adminClient.$executeRawUnsafe(`ALTER TABLE "inventory_disposals" ENABLE TRIGGER "inventory_disposals_no_update_delete"`);
      await adminClient.$executeRawUnsafe(`ALTER TABLE "inventory_assets" ENABLE TRIGGER "inventory_assets_guard"`);
    }
  }, 60_000);

  // ─── Phase-9.6 Service Requests Management escape cases (design §8.4) ────────

  it("3s1. service-requests cross-tenant read denied: A cannot see B's rows (RLS)", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    expect(await withTenant(A.institutionId, (tx) => tx.serviceRequestType.findUnique({ where: { id: B.serviceRequestTypeId } }))).toBeNull();
    expect(await withTenant(A.institutionId, (tx) => tx.serviceRequestFieldDefinition.findUnique({ where: { id: B.serviceRequestFieldId } }))).toBeNull();
    expect(await withTenant(A.institutionId, (tx) => tx.serviceRequest.findUnique({ where: { id: B.serviceRequestId } }))).toBeNull();
    expect(await withTenant(A.institutionId, (tx) => tx.serviceRequestActivity.findUnique({ where: { id: B.serviceRequestActivityId } }))).toBeNull();
    expect(await withTenant(A.institutionId, (tx) => tx.serviceRequestFeedback.findUnique({ where: { id: B.serviceRequestFeedbackId } }))).toBeNull();

    // A's own rows ARE visible under A (complementary direction).
    expect(await withTenant(A.institutionId, (tx) => tx.serviceRequest.findUnique({ where: { id: A.serviceRequestId } }))).toBeTruthy();
  }, 60_000);

  it("3s2. service-requests spoofed insert: A cannot insert a row carrying B's institutionId", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.serviceRequestType.create({
          data: {
            id: `${PREFIX}SPOOF_SRTYPE`,
            institutionId: B.institutionId, // spoof
            name: `${PREFIX}spoof`,
            code: `${PREFIX}SPOOFSRCODE`,
            category: "facilities",
            slaTargetHours: 24,
            createdByUserId: B.userId,
          },
        }),
      ),
    ).rejects.toBeTruthy();

    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.serviceRequest.create({
          data: {
            id: `${PREFIX}SPOOF_SRREQ`,
            institutionId: B.institutionId, // spoof
            requestTypeId: B.serviceRequestTypeId,
            requesterUserId: B.userId,
            title: `${PREFIX}spoof`,
            priority: "NORMAL",
            fieldValues: {},
            status: "OPEN",
            dueAt: new Date("2027-02-01T00:00:00.000Z"),
          },
        }),
      ),
    ).rejects.toBeTruthy();
  }, 60_000);

  it("3s3. service-requests foreign-parent: A cannot reference B's type / request / user", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    // field_definitions.(institutionId, serviceRequestTypeId) composite FK forbids
    // a field under B's type while in A's tenant.
    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.serviceRequestFieldDefinition.create({
          data: {
            id: `${PREFIX}FOREIGN_SRFIELD`,
            institutionId: A.institutionId,
            serviceRequestTypeId: B.serviceRequestTypeId, // B's type under A's tenant
            fieldKey: "foreign",
            label: `${PREFIX}foreign`,
            dataType: "TEXT",
            required: false,
            options: [],
            sortOrder: 0,
            createdByUserId: A.userId,
          },
        }),
      ),
    ).rejects.toBeTruthy();

    // service_requests.(institutionId, requestTypeId) composite FK forbids a
    // request under B's type.
    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.serviceRequest.create({
          data: {
            id: `${PREFIX}FOREIGN_SRREQ`,
            institutionId: A.institutionId,
            requestTypeId: B.serviceRequestTypeId, // B's type under A's tenant
            requesterUserId: A.userId,
            title: `${PREFIX}foreign`,
            priority: "NORMAL",
            fieldValues: {},
            status: "OPEN",
            dueAt: new Date("2027-02-01T00:00:00.000Z"),
          },
        }),
      ),
    ).rejects.toBeTruthy();

    // service_request_activities.(institutionId, serviceRequestId) composite FK
    // forbids an activity under B's request.
    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.serviceRequestActivity.create({
          data: {
            id: `${PREFIX}FOREIGN_SRACT`,
            institutionId: A.institutionId,
            serviceRequestId: B.serviceRequestId, // B's request under A's tenant
            kind: "COMMENT",
            actorUserId: A.userId,
            body: `${PREFIX}foreign`,
          },
        }),
      ),
    ).rejects.toBeTruthy();
  }, 60_000);

  it("3s4. service-requests spoofed update: A cannot flip B's request status", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    // Updating B's row under A's context: RLS makes B's row invisible to A, so
    // the update matches zero rows, never mutates B.
    const result = await withTenant(A.institutionId, (tx) =>
      tx.serviceRequest.updateMany({
        where: { id: B.serviceRequestId },
        data: { status: "CANCELLED" },
      }),
    );
    expect(result.count).toBe(0);

    const bRow = await adminClient.serviceRequest.findUnique({ where: { id: B.serviceRequestId } });
    expect(bRow!.status).toBe("OPEN");
  }, 60_000);

  it("3s5. service-requests buggy-query backstop + fail-closed (unset / empty-string GUC)", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    // (i) unscoped findMany under A returns only A's rows.
    const reqs = await withTenant(A.institutionId, (tx) => tx.serviceRequest.findMany({}));
    for (const r of reqs) expect(r.institutionId).toBe(A.institutionId);
    expect(reqs.some((r: { id: string }) => r.id === B.serviceRequestId)).toBe(false);

    const types = await withTenant(A.institutionId, (tx) => tx.serviceRequestType.findMany({}));
    for (const r of types) expect(r.institutionId).toBe(A.institutionId);
    expect(types.some((r: { id: string }) => r.id === B.serviceRequestTypeId)).toBe(false);

    // (ii) no tenant context => GUC unset => NULL => no rows.
    const unset = await appClient.serviceRequest.findMany({ where: { institutionId: { startsWith: PREFIX } } });
    expect(unset.length).toBe(0);

    // (iii) empty-string GUC => nullif(...,'') => NULL => no rows (all five tables).
    const empty = await appClient.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SELECT set_config('app.current_institution_id', '', true)`);
      const t = await tx.serviceRequestType.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      const f = await tx.serviceRequestFieldDefinition.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      const r = await tx.serviceRequest.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      const ac = await tx.serviceRequestActivity.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      const fb = await tx.serviceRequestFeedback.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      return t.length + f.length + r.length + ac.length + fb.length;
    });
    expect(empty).toBe(0);

    // (iv) A's own request IS visible under A's GUC.
    const aVisible = await withTenant(A.institutionId, (tx) => tx.serviceRequest.findMany({}));
    expect(aVisible.some((r: { id: string }) => r.id === A.serviceRequestId)).toBe(true);
  }, 60_000);

  it("3s6. service_request_activities APPEND-ONLY (self-contained)", async () => {
    const A = seeded.A!;
    const B = seeded.B!;
    const rowId = `${PREFIX}SRACT_A2`;

    await withTenant(A.institutionId, (tx) =>
      tx.serviceRequestActivity.create({
        data: {
          id: rowId,
          institutionId: A.institutionId,
          serviceRequestId: A.serviceRequestId,
          kind: "COMMENT",
          actorUserId: A.userId,
          body: `${PREFIX}note`,
        },
      }),
    );

    expect(await withTenant(A.institutionId, (tx) => tx.serviceRequestActivity.findUnique({ where: { id: rowId } }))).toBeTruthy();
    expect(await withTenant(B.institutionId, (tx) => tx.serviceRequestActivity.findUnique({ where: { id: rowId } }))).toBeNull();

    await expect(withTenant(A.institutionId, (tx) => tx.serviceRequestActivity.update({ where: { id: rowId }, data: { body: "x" } }))).rejects.toBeTruthy();
    await expect(withTenant(A.institutionId, (tx) => tx.serviceRequestActivity.delete({ where: { id: rowId } }))).rejects.toBeTruthy();

    expect(await adminClient.serviceRequestActivity.findUnique({ where: { id: rowId } })).toBeTruthy();

    await adminClient.$executeRawUnsafe(`ALTER TABLE "service_request_activities" DISABLE TRIGGER "service_request_activities_no_update_delete"`);
    try {
      await adminClient.serviceRequestActivity.deleteMany({ where: { id: rowId } });
    } finally {
      await adminClient.$executeRawUnsafe(`ALTER TABLE "service_request_activities" ENABLE TRIGGER "service_request_activities_no_update_delete"`);
    }
  }, 60_000);

  it("3s7. service_request_feedback APPEND-ONLY (self-contained)", async () => {
    const A = seeded.A!;
    const B = seeded.B!;
    // The seeded request already carries one feedback (one-per-request unique);
    // create a fresh RESOLVED-shaped request via adminClient for the extra row.
    const freshReqId = `${PREFIX}SRREQ2_A`;
    const rowId = `${PREFIX}SRFB_A2`;
    await adminClient.serviceRequest.create({
      data: {
        id: freshReqId,
        institutionId: A.institutionId,
        requestTypeId: A.serviceRequestTypeId,
        requesterUserId: A.userId,
        title: `${PREFIX}fb2`,
        priority: "NORMAL",
        fieldValues: {},
        status: "OPEN",
        dueAt: new Date("2027-02-03T00:00:00.000Z"),
        raisedAt: new Date("2027-02-02T00:00:00.000Z"),
      },
    });

    await withTenant(A.institutionId, (tx) =>
      tx.serviceRequestFeedback.create({
        data: {
          id: rowId,
          institutionId: A.institutionId,
          serviceRequestId: freshReqId,
          requesterUserId: A.userId,
          rating: 4,
          comment: `${PREFIX}ok`,
        },
      }),
    );

    expect(await withTenant(A.institutionId, (tx) => tx.serviceRequestFeedback.findUnique({ where: { id: rowId } }))).toBeTruthy();
    expect(await withTenant(B.institutionId, (tx) => tx.serviceRequestFeedback.findUnique({ where: { id: rowId } }))).toBeNull();

    await expect(withTenant(A.institutionId, (tx) => tx.serviceRequestFeedback.update({ where: { id: rowId }, data: { comment: "x" } }))).rejects.toBeTruthy();
    await expect(withTenant(A.institutionId, (tx) => tx.serviceRequestFeedback.delete({ where: { id: rowId } }))).rejects.toBeTruthy();

    expect(await adminClient.serviceRequestFeedback.findUnique({ where: { id: rowId } })).toBeTruthy();

    // Clean up the feedback (append-only) + the fresh request (guard forbids
    // DELETE) within a scoped trigger-disable.
    await adminClient.$executeRawUnsafe(`ALTER TABLE "service_request_feedback" DISABLE TRIGGER "service_request_feedback_no_update_delete"`);
    await adminClient.$executeRawUnsafe(`ALTER TABLE "service_requests" DISABLE TRIGGER "service_request_status_guard"`);
    try {
      await adminClient.serviceRequestFeedback.deleteMany({ where: { id: rowId } });
      await adminClient.serviceRequest.deleteMany({ where: { id: freshReqId } });
    } finally {
      await adminClient.$executeRawUnsafe(`ALTER TABLE "service_request_feedback" ENABLE TRIGGER "service_request_feedback_no_update_delete"`);
      await adminClient.$executeRawUnsafe(`ALTER TABLE "service_requests" ENABLE TRIGGER "service_request_status_guard"`);
    }
  }, 60_000);

  // ─── Phase-9.7 Document Management tables (design §13/§16.3) ───────────────
  // document_retention_policies / documents / document_access_grants (the three
  // mutable/guarded) + document_versions / document_access_logs (the two
  // append-only ledgers): cross-tenant read denied, spoofed/cross-tenant write
  // denied, foreign-parent composite-FK violation, three-GUC-state fail-closed,
  // and the append-only ledger immutability. The tenant-escape suite touches NO
  // object storage — the version row carries only a storageKey STRING.

  it("3d1. documents read escape: A cannot see B's policy/document/grant rows", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    expect(await withTenant(A.institutionId, (tx) => tx.documentRetentionPolicy.findUnique({ where: { id: B.documentRetentionPolicyId } }))).toBeNull();
    expect(await withTenant(A.institutionId, (tx) => tx.document.findUnique({ where: { id: B.documentId } }))).toBeNull();
    expect(await withTenant(A.institutionId, (tx) => tx.documentAccessGrant.findUnique({ where: { id: B.documentAccessGrantId } }))).toBeNull();
    expect(await withTenant(A.institutionId, (tx) => tx.documentVersion.findUnique({ where: { id: B.documentVersionId } }))).toBeNull();
    expect(await withTenant(A.institutionId, (tx) => tx.documentAccessLog.findUnique({ where: { id: B.documentAccessLogId } }))).toBeNull();

    // A's own rows ARE visible under A's GUC (the complementary direction).
    const ownDocs = await withTenant(A.institutionId, (tx) => tx.document.findMany({}));
    expect(ownDocs.some((r: { id: string }) => r.id === A.documentId)).toBe(true);
    expect(ownDocs.some((r: { id: string }) => r.id === B.documentId)).toBe(false);
    for (const r of ownDocs) expect(r.institutionId).toBe(A.institutionId);
  }, 60_000);

  it("3d2. documents spoofed-tenant insert: A cannot stamp a document/policy institutionId = B", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.documentRetentionPolicy.create({
          data: {
            id: `${PREFIX}SPOOF_DRP`,
            institutionId: B.institutionId, // spoof
            name: `${PREFIX}spoof`,
            retentionDays: 30,
            createdByUserId: B.userId,
          },
        }),
      ),
    ).rejects.toBeTruthy();

    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.document.create({
          data: {
            id: `${PREFIX}SPOOF_DOC`,
            institutionId: B.institutionId, // spoof
            title: `${PREFIX}spoof`,
            ownerUserId: B.userId,
            createdByUserId: B.userId,
          },
        }),
      ),
    ).rejects.toBeTruthy();
  }, 60_000);

  it("3d3. documents foreign-parent: A cannot reference B's document from a child row", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    // document_versions.(institutionId, documentId) composite FK forbids a
    // version under B's document while in A's tenant.
    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.documentVersion.create({
          data: {
            id: `${PREFIX}FOREIGN_DVER`,
            institutionId: A.institutionId,
            documentId: B.documentId, // B's document under A's tenant
            version: 99,
            filename: `${PREFIX}foreign.txt`,
            contentType: "text/plain",
            sizeBytes: 1n,
            checksumSha256: "b".repeat(64),
            storageKey: `${A.institutionId}/foreign/ver`,
            uploadedByUserId: A.userId,
          },
        }),
      ),
    ).rejects.toBeTruthy();

    // document_access_grants.(institutionId, documentId) composite FK forbids a
    // grant under B's document.
    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.documentAccessGrant.create({
          data: {
            id: `${PREFIX}FOREIGN_DGRANT`,
            institutionId: A.institutionId,
            documentId: B.documentId, // B's document under A's tenant
            granteeUserId: A.userId,
            accessLevel: "READ",
            grantedByUserId: A.userId,
          },
        }),
      ),
    ).rejects.toBeTruthy();
  }, 60_000);

  it("3d4. documents fail-closed: unset / empty-string GUC yield zero rows", async () => {
    const A = seeded.A!;

    // (i) no tenant context => GUC unset => NULL => no rows.
    const unset = await appClient.document.findMany({ where: { institutionId: { startsWith: PREFIX } } });
    expect(unset.length).toBe(0);

    // (ii) empty-string GUC also fails closed.
    const empty = await appClient.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SELECT set_config('app.current_institution_id', '', true)`);
      const p = await tx.documentRetentionPolicy.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      const d = await tx.document.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      const v = await tx.documentVersion.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      const g = await tx.documentAccessGrant.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      const l = await tx.documentAccessLog.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      return p.length + d.length + v.length + g.length + l.length;
    });
    expect(empty).toBe(0);

    // (iii) A's own rows ARE visible under A's GUC.
    const aVisible = await withTenant(A.institutionId, (tx) => tx.documentVersion.findMany({}));
    expect(aVisible.some((r: { id: string }) => r.id === A.documentVersionId)).toBe(true);
  }, 60_000);

  it("3d5. document_versions APPEND-ONLY (self-contained)", async () => {
    const A = seeded.A!;
    const B = seeded.B!;
    const rowId = `${PREFIX}DVER_A2`;

    await withTenant(A.institutionId, (tx) =>
      tx.documentVersion.create({
        data: {
          id: rowId,
          institutionId: A.institutionId,
          documentId: A.documentId,
          version: 2,
          filename: `${PREFIX}v2.txt`,
          contentType: "text/plain",
          sizeBytes: 2n,
          checksumSha256: "c".repeat(64),
          storageKey: `${A.institutionId}/${A.documentId}/${rowId}`,
          uploadedByUserId: A.userId,
        },
      }),
    );

    expect(await withTenant(A.institutionId, (tx) => tx.documentVersion.findUnique({ where: { id: rowId } }))).toBeTruthy();
    expect(await withTenant(B.institutionId, (tx) => tx.documentVersion.findUnique({ where: { id: rowId } }))).toBeNull();

    await expect(withTenant(A.institutionId, (tx) => tx.documentVersion.update({ where: { id: rowId }, data: { filename: "x" } }))).rejects.toBeTruthy();
    await expect(withTenant(A.institutionId, (tx) => tx.documentVersion.delete({ where: { id: rowId } }))).rejects.toBeTruthy();

    expect(await adminClient.documentVersion.findUnique({ where: { id: rowId } })).toBeTruthy();

    await adminClient.$executeRawUnsafe(`ALTER TABLE "document_versions" DISABLE TRIGGER "document_versions_no_update_delete"`);
    try {
      await adminClient.documentVersion.deleteMany({ where: { id: rowId } });
    } finally {
      await adminClient.$executeRawUnsafe(`ALTER TABLE "document_versions" ENABLE TRIGGER "document_versions_no_update_delete"`);
    }
  }, 60_000);

  it("3d6. document_access_logs APPEND-ONLY (self-contained)", async () => {
    const A = seeded.A!;
    const B = seeded.B!;
    const rowId = `${PREFIX}DLOG_A2`;

    await withTenant(A.institutionId, (tx) =>
      tx.documentAccessLog.create({
        data: {
          id: rowId,
          institutionId: A.institutionId,
          documentId: A.documentId,
          versionId: A.documentVersionId,
          userId: A.userId,
          action: "DOWNLOAD_URL_MINTED",
        },
      }),
    );

    expect(await withTenant(A.institutionId, (tx) => tx.documentAccessLog.findUnique({ where: { id: rowId } }))).toBeTruthy();
    expect(await withTenant(B.institutionId, (tx) => tx.documentAccessLog.findUnique({ where: { id: rowId } }))).toBeNull();

    await expect(withTenant(A.institutionId, (tx) => tx.documentAccessLog.update({ where: { id: rowId }, data: { action: "DOWNLOAD_URL_MINTED" } }))).rejects.toBeTruthy();
    await expect(withTenant(A.institutionId, (tx) => tx.documentAccessLog.delete({ where: { id: rowId } }))).rejects.toBeTruthy();

    expect(await adminClient.documentAccessLog.findUnique({ where: { id: rowId } })).toBeTruthy();

    await adminClient.$executeRawUnsafe(`ALTER TABLE "document_access_logs" DISABLE TRIGGER "document_access_logs_no_update_delete"`);
    try {
      await adminClient.documentAccessLog.deleteMany({ where: { id: rowId } });
    } finally {
      await adminClient.$executeRawUnsafe(`ALTER TABLE "document_access_logs" ENABLE TRIGGER "document_access_logs_no_update_delete"`);
    }
  }, 60_000);

  // ─── Notice board tables (notices / notice_recipients / notice_attachments) ───
  // Standard RLS pair + composite same-tenant FKs + guard triggers (no DELETE,
  // frozen columns, receipt columns set once). No object storage is touched: the
  // attachment row carries only a storageKey STRING.
  it("3n1. notices read escape: A cannot see B's notice, recipient or attachment rows", async () => {
    const A = seeded.A!;
    const B = seeded.B!;
    expect(await withTenant(A.institutionId, (tx) => tx.notice.findUnique({ where: { id: B.noticeId } }))).toBeNull();
    expect(await withTenant(A.institutionId, (tx) => tx.noticeRecipient.findUnique({ where: { id: B.noticeRecipientId } }))).toBeNull();
    expect(await withTenant(A.institutionId, (tx) => tx.noticeAttachment.findUnique({ where: { id: B.noticeAttachmentId } }))).toBeNull();
    const own = await withTenant(A.institutionId, (tx) => tx.notice.findMany({}));
    expect(own.some((r: { id: string }) => r.id === A.noticeId)).toBe(true);
    expect(own.some((r: { id: string }) => r.id === B.noticeId)).toBe(false);
    for (const r of own) expect(r.institutionId).toBe(A.institutionId);
  }, 60_000);
  it("3n2. notices spoofed-tenant insert: A cannot stamp institutionId = B", async () => {
    const A = seeded.A!;
    const B = seeded.B!;
    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.notice.create({
          data: {
            id: `${PREFIX}SPOOF_NOTICE`,
            institutionId: B.institutionId, // spoof
            title: `${PREFIX}spoof`,
            body: "x",
            audience: { clauses: [{ type: "INSTITUTION" }] },
            posterScope: "INSTITUTION",
            postedByUserId: B.userId,
            posterRoleKey: "ADMIN",
          },
        }),
      ),
    ).rejects.toBeTruthy();
    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.noticeRecipient.create({
          data: { id: `${PREFIX}SPOOF_NREC`, institutionId: B.institutionId, noticeId: B.noticeId, userId: B.userId },
        }),
      ),
    ).rejects.toBeTruthy();
  }, 60_000);
  it("3n3. notices foreign-parent: A cannot hang a recipient or attachment on B's notice or user", async () => {
    const A = seeded.A!;
    const B = seeded.B!;
    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.noticeRecipient.create({
          data: { id: `${PREFIX}FOREIGN_NREC`, institutionId: A.institutionId, noticeId: B.noticeId, userId: A.userId },
        }),
      ),
    ).rejects.toBeTruthy();
    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.noticeRecipient.create({
          data: { id: `${PREFIX}FOREIGN_NREC2`, institutionId: A.institutionId, noticeId: A.noticeId, userId: B.userId },
        }),
      ),
    ).rejects.toBeTruthy();
    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.noticeAttachment.create({
          data: {
            id: `${PREFIX}FOREIGN_NATT`,
            institutionId: A.institutionId,
            noticeId: B.noticeId,
            filename: "f.pdf",
            contentType: "application/pdf",
            sizeBytes: 1,
            checksumSha256: "c".repeat(64),
            storageKey: `notices/${A.institutionId}/foreign/att`,
            uploadedByUserId: A.userId,
          },
        }),
      ),
    ).rejects.toBeTruthy();
    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.notice.create({
          data: {
            id: `${PREFIX}FOREIGN_NOTICE`,
            institutionId: A.institutionId,
            title: `${PREFIX}foreign`,
            body: "x",
            audience: { clauses: [{ type: "INSTITUTION" }] },
            posterScope: "INSTITUTION",
            postedByUserId: B.userId, // B's user under A's tenant
            posterRoleKey: "ADMIN",
          },
        }),
      ),
    ).rejects.toBeTruthy();
  }, 60_000);
  it("3n4. notices fail-closed: unset / empty-string GUC yield zero rows", async () => {
    const A = seeded.A!;
    const unset = await appClient.notice.findMany({ where: { institutionId: { startsWith: PREFIX } } });
    expect(unset.length).toBe(0);
    const empty = await appClient.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SELECT set_config('app.current_institution_id', '', true)`);
      const n = await tx.notice.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      const r = await tx.noticeRecipient.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      const a = await tx.noticeAttachment.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      return n.length + r.length + a.length;
    });
    expect(empty).toBe(0);
    const aVisible = await withTenant(A.institutionId, (tx) => tx.noticeRecipient.findMany({}));
    expect(aVisible.some((r: { id: string }) => r.id === A.noticeRecipientId)).toBe(true);
  }, 60_000);
  it("3n5. notice guards: no DELETE, receipt columns set once, frozen identity, illegal transitions refused", async () => {
    const A = seeded.A!;
    // DELETE is forbidden on all three tables (even for the owner role).
    await expect(adminClient.notice.delete({ where: { id: A.noticeId } })).rejects.toBeTruthy();
    await expect(withTenant(A.institutionId, (tx) => tx.noticeRecipient.delete({ where: { id: A.noticeRecipientId } }))).rejects.toBeTruthy();
    await expect(withTenant(A.institutionId, (tx) => tx.noticeAttachment.delete({ where: { id: A.noticeAttachmentId } }))).rejects.toBeTruthy();
    // receipt columns: NULL -> value is fine, value -> other value is refused.
    const first = new Date("2030-01-01T00:00:00Z");
    await withTenant(A.institutionId, (tx) => tx.noticeRecipient.update({ where: { id: A.noticeRecipientId }, data: { readAt: first } }));
    await expect(
      withTenant(A.institutionId, (tx) => tx.noticeRecipient.update({ where: { id: A.noticeRecipientId }, data: { readAt: new Date("2031-01-01T00:00:00Z") } })),
    ).rejects.toBeTruthy();
    // identity columns are frozen.
    await expect(
      withTenant(A.institutionId, (tx) => tx.notice.update({ where: { id: A.noticeId }, data: { postedByUserId: A.userId, posterRoleKey: "HOD" } })),
    ).rejects.toBeTruthy();
    // PUBLISHED -> DRAFT is not a legal transition; audience is frozen once published.
    await expect(withTenant(A.institutionId, (tx) => tx.notice.update({ where: { id: A.noticeId }, data: { status: "DRAFT" } }))).rejects.toBeTruthy();
    await expect(
      withTenant(A.institutionId, (tx) => tx.notice.update({ where: { id: A.noticeId }, data: { priority: "EMERGENCY" } })),
    ).rejects.toBeTruthy();
    // attachments: only removedAt may be set, once.
    await expect(
      withTenant(A.institutionId, (tx) => tx.noticeAttachment.update({ where: { id: A.noticeAttachmentId }, data: { filename: "renamed.pdf" } })),
    ).rejects.toBeTruthy();
  }, 60_000);

  // ─── Guardians tables (guardian_profiles / guardian_links / guardian_settings /
  // guardian_overdue_alerts) ───
  // Standard RLS pair + composite same-tenant FKs + guard triggers (no DELETE,
  // frozen identity, ACTIVE -> REVOKED once) + the partial unique active-link index.
  it("3g1. guardians read escape: A cannot see B's profile, link, settings or overdue-alert rows", async () => {
    const A = seeded.A!;
    const B = seeded.B!;
    expect(await withTenant(A.institutionId, (tx) => tx.guardianProfile.findUnique({ where: { id: B.guardianProfileId } }))).toBeNull();
    expect(await withTenant(A.institutionId, (tx) => tx.guardianLink.findUnique({ where: { id: B.guardianLinkId } }))).toBeNull();
    expect(await withTenant(A.institutionId, (tx) => tx.guardianSettings.findUnique({ where: { id: B.guardianSettingsId } }))).toBeNull();
    expect(await withTenant(A.institutionId, (tx) => tx.guardianOverdueAlert.findUnique({ where: { id: B.guardianOverdueAlertId } }))).toBeNull();
    const own = await withTenant(A.institutionId, (tx) => tx.guardianLink.findMany({}));
    expect(own.some((r: { id: string }) => r.id === A.guardianLinkId)).toBe(true);
    expect(own.some((r: { id: string }) => r.id === B.guardianLinkId)).toBe(false);
    for (const r of own) expect(r.institutionId).toBe(A.institutionId);
  }, 60_000);
  it("3g2. guardians spoofed-tenant insert: A cannot stamp institutionId = B", async () => {
    const A = seeded.A!;
    const B = seeded.B!;
    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.guardianLink.create({
          data: {
            id: `${PREFIX}SPOOF_GLINK`,
            institutionId: B.institutionId, // spoof
            guardianUserId: B.guardianUserId,
            studentId: B.studentProfileId,
            relationship: "FATHER",
            createdByUserId: B.userId,
          },
        }),
      ),
    ).rejects.toBeTruthy();
    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.guardianProfile.create({
          data: { id: `${PREFIX}SPOOF_GPROF`, institutionId: B.institutionId, userId: B.guardianUserId, name: "x" },
        }),
      ),
    ).rejects.toBeTruthy();
  }, 60_000);
  it("3g3. guardians foreign-parent: A cannot link B's student or user, or claim B's pass", async () => {
    const A = seeded.A!;
    const B = seeded.B!;
    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.guardianLink.create({
          data: {
            id: `${PREFIX}FOREIGN_GLINK`,
            institutionId: A.institutionId,
            guardianUserId: A.guardianUserId,
            studentId: B.studentProfileId, // B's student under A's tenant
            relationship: "FATHER",
            createdByUserId: A.userId,
          },
        }),
      ),
    ).rejects.toBeTruthy();
    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.guardianLink.create({
          data: {
            id: `${PREFIX}FOREIGN_GLINK2`,
            institutionId: A.institutionId,
            guardianUserId: B.guardianUserId, // B's user under A's tenant
            studentId: A.studentProfileId,
            relationship: "FATHER",
            createdByUserId: A.userId,
          },
        }),
      ),
    ).rejects.toBeTruthy();
    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.guardianOverdueAlert.create({
          data: { id: `${PREFIX}FOREIGN_GALERT`, institutionId: A.institutionId, passId: B.gatePassId },
        }),
      ),
    ).rejects.toBeTruthy();
    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.guardianProfile.create({
          data: { id: `${PREFIX}FOREIGN_GPROF`, institutionId: A.institutionId, userId: B.guardianUserId, name: "x" },
        }),
      ),
    ).rejects.toBeTruthy();
  }, 60_000);
  it("3g4. guardians fail-closed: unset / empty-string GUC yield zero rows", async () => {
    const A = seeded.A!;
    const unset = await appClient.guardianLink.findMany({ where: { institutionId: { startsWith: PREFIX } } });
    expect(unset.length).toBe(0);
    const empty = await appClient.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SELECT set_config('app.current_institution_id', '', true)`);
      const p = await tx.guardianProfile.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      const l = await tx.guardianLink.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      const s = await tx.guardianSettings.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      const o = await tx.guardianOverdueAlert.findMany({ where: { institutionId: { startsWith: PREFIX } } });
      return p.length + l.length + s.length + o.length;
    });
    expect(empty).toBe(0);
    const aVisible = await withTenant(A.institutionId, (tx) => tx.guardianSettings.findMany({}));
    expect(aVisible.some((r: { id: string }) => r.id === A.guardianSettingsId)).toBe(true);
  }, 60_000);
  it("3g5. guardian guards: no DELETE, frozen identity, one active link per pair, ACTIVE -> REVOKED once", async () => {
    const A = seeded.A!;
    // DELETE is forbidden on links / settings / overdue alerts (even for the owner role).
    await expect(adminClient.guardianLink.delete({ where: { id: A.guardianLinkId } })).rejects.toBeTruthy();
    await expect(adminClient.guardianSettings.delete({ where: { id: A.guardianSettingsId } })).rejects.toBeTruthy();
    await expect(adminClient.guardianOverdueAlert.delete({ where: { id: A.guardianOverdueAlertId } })).rejects.toBeTruthy();
    // campass_app holds no DELETE grant on any of the four tables.
    await expect(withTenant(A.institutionId, (tx) => tx.guardianProfile.delete({ where: { id: A.guardianProfileId } }))).rejects.toBeTruthy();
    // identity columns are frozen.
    await expect(
      withTenant(A.institutionId, (tx) => tx.guardianLink.update({ where: { id: A.guardianLinkId }, data: { relationship: "FATHER" } })),
    ).rejects.toBeTruthy();
    await expect(
      withTenant(A.institutionId, (tx) => tx.guardianSettings.update({ where: { id: A.guardianSettingsId }, data: { institutionId: seeded.B!.institutionId } })),
    ).rejects.toBeTruthy();
    // a second ACTIVE link for the same (guardian, student) pair is refused (partial unique).
    await expect(
      withTenant(A.institutionId, (tx) =>
        tx.guardianLink.create({
          data: {
            id: `${PREFIX}DUP_GLINK`,
            institutionId: A.institutionId,
            guardianUserId: A.guardianUserId,
            studentId: A.studentProfileId,
            relationship: "FATHER",
            createdByUserId: A.userId,
          },
        }),
      ),
    ).rejects.toBeTruthy();
    // a REVOKED state must carry revokedAt + revokedByUserId (CHECKs).
    await expect(
      withTenant(A.institutionId, (tx) => tx.guardianLink.update({ where: { id: A.guardianLinkId }, data: { status: "REVOKED" } })),
    ).rejects.toBeTruthy();
    // overdue-alert completion columns are set once.
    await withTenant(A.institutionId, (tx) =>
      tx.guardianOverdueAlert.update({ where: { id: A.guardianOverdueAlertId }, data: { completedAt: new Date("2030-01-01T00:00:00Z"), recipientCount: 1 } }),
    );
    await expect(
      withTenant(A.institutionId, (tx) => tx.guardianOverdueAlert.update({ where: { id: A.guardianOverdueAlertId }, data: { recipientCount: 2 } })),
    ).rejects.toBeTruthy();
    // ACTIVE -> REVOKED works once and the revoked row is then frozen.
    await withTenant(A.institutionId, (tx) =>
      tx.guardianLink.update({
        where: { id: A.guardianLinkId },
        data: { status: "REVOKED", revokedAt: new Date("2030-01-01T00:00:00Z"), revokedByUserId: A.userId, revokeReason: "test" },
      }),
    );
    await expect(
      withTenant(A.institutionId, (tx) => tx.guardianLink.update({ where: { id: A.guardianLinkId }, data: { revokeReason: "changed" } })),
    ).rejects.toBeTruthy();
    await expect(
      withTenant(A.institutionId, (tx) => tx.guardianLink.update({ where: { id: A.guardianLinkId }, data: { status: "ACTIVE", revokedAt: null, revokedByUserId: null } })),
    ).rejects.toBeTruthy();
  }, 60_000);

  it("4. HEADLINE: a deliberately buggy query that forgets the tenant filter still returns only A's rows", async () => {
    const A = seeded.A!;
    const B = seeded.B!;

    // No where clause at all — the app "forgot" to scope. RLS is the backstop.
    const rows = await withTenant(A.institutionId, (tx) =>
      tx.gatePass.findMany({}),
    );

    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row.institutionId).toBe(A.institutionId);
    }
    // None of B's rows leaked.
    expect(rows.some((r: { id: string }) => r.id === B.gatePassId)).toBe(false);

    // And it matches exactly A's seeded count (verified independently via admin).
    const aCount = await adminClient.gatePass.count({
      where: { institutionId: A.institutionId },
    });
    expect(rows.length).toBe(aCount);
  }, 60_000);

  it("5. fail-closed: a query with no tenant context set returns zero rows", async () => {
    // appClient outside withTenant => app.current_institution_id unset => NULL => no rows.
    const rows = await appClient.gatePass.findMany({
      where: { institutionId: { startsWith: PREFIX } },
    });
    expect(rows.length).toBe(0);
  }, 60_000);

  it("6. meta: every tenant-owned table has RLS enabled + forced and both policies", async () => {
    const rls = await adminClient.$queryRawUnsafe<
      { relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }[]
    >(
      `SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relname = ANY($1::text[])`,
      RLS_TABLES as unknown as string[],
    );

    const byName = new Map(rls.map((r) => [r.relname, r]));
    for (const table of RLS_TABLES) {
      const row = byName.get(table);
      expect(row, `table ${table} missing from pg_class`).toBeTruthy();
      expect(row!.relrowsecurity, `RLS not ENABLED on ${table}`).toBe(true);
      expect(row!.relforcerowsecurity, `RLS not FORCED on ${table}`).toBe(true);
    }

    const policies = await adminClient.$queryRawUnsafe<
      { tablename: string; policyname: string }[]
    >(
      `SELECT tablename, policyname
         FROM pg_policies
        WHERE schemaname = 'public' AND tablename = ANY($1::text[])`,
      RLS_TABLES as unknown as string[],
    );

    // Per-table expected-policy map (design §9.3): the two FEAT-003 tables carry
    // their own load-bearing policies, everything else the standard pair. No
    // inert *_platform_all policy is asserted (none is created).
    for (const table of RLS_TABLES) {
      const names = policies.filter((p) => p.tablename === table).map((p) => p.policyname);
      const expected = EXPECTED_POLICIES[table] ?? DEFAULT_POLICIES;
      for (const policy of expected) {
        expect(names, `${table} missing ${policy}`).toContain(policy);
      }
    }

    // Append-only tables must NOT carry a FOR-ALL modify policy (design §4.3):
    // their immutability is the INSERT-only policy + REVOKE + trigger. Assert the
    // revision table (and the audit_events precedent) have no tenant_isolation_modify.
    // FEAT-003: student_profile_history joins the append-only set (no modify
    // policy); student_documents is the standard pair (asserted via the
    // EXPECTED_POLICIES/DEFAULT_POLICIES loop above, so it IS expected to carry
    // tenant_isolation_modify).
    for (const table of [
      "academic_calendar_day_revisions",
      "audit_events",
      "student_profile_history",
      // FEAT-004: schedule_revisions joins the append-only set (design §6.9) —
      // INSERT-only policy + REVOKE + trigger, NO modify policy.
      "schedule_revisions",
      // Phase-4: attendance_record_history joins the append-only set (design §10).
      "attendance_record_history",
      // FEAT-004: application_reviews joins the append-only set (design §5) —
      // INSERT-only policy + REVOKE + trigger, NO modify policy.
      "application_reviews",
      // FEAT-004 Phase-7 fees: the three fully INSERT-only tables join the
      // append-only set (design §D.3) — INSERT-only policy + REVOKE + trigger, NO
      // modify policy. The four mutable/guarded fees tables (fee_structures,
      // fee_components, student_charges, payment_transactions) are NOT here — they
      // carry the standard modify pair (the column-guard triggers enforce
      // immutability at the row level, not via RLS), asserted by the
      // EXPECTED_POLICIES/DEFAULT_POLICIES loop above.
      "payment_allocations",
      "receipts",
      "processed_webhook_events",
      // Phase-7 fees slice 7.1: the four INSERT-only ledger tables join the
      // append-only set (design §E.2.g) — INSERT-only policy + REVOKE + trigger,
      // NO modify policy. concession_definitions + refunds are NOT here — they
      // carry the standard modify pair (refunds's immutability is a column guard,
      // not an RLS policy — the payment_transactions precedent).
      "student_concessions",
      "concession_credits",
      "refund_reversals",
      "adjustments",
      // Phase-8 exams: marks_record_history + result_snapshots stay strictly
      // append-only (design §7.4) — INSERT-only policy + REVOKE + trigger, NO
      // modify policy. The seven mutable/column-guard exam tables + reeval_requests
      // are NOT here — they carry the standard modify pair. Slice 8.2 moves
      // result_publications to the standard modify pair too (its immutability is
      // now the result_publications_guard column guard, not an RLS policy — the
      // payment_transactions precedent), so it is NOT here.
      "marks_record_history",
      "result_snapshots",
      // Phase-9.1: faculty_teaching_history is STRICTLY append-only (design
      // §B.2.4) — INSERT-only policy + REVOKE + trigger, NO modify policy. The
      // three mutable faculty tables carry the standard modify pair (asserted by
      // the EXPECTED_POLICIES/DEFAULT_POLICIES loop above).
      "faculty_teaching_history",
      // Phase-9.2: hr_employee_attendance_history is STRICTLY append-only (design
      // §10) — INSERT-only policy + REVOKE + trigger, NO modify policy. The six
      // mutable/guarded HR tables carry the standard modify pair (the
      // hr_contracts/hr_leave_applications column-guard triggers enforce
      // immutability at the row level, not via RLS — asserted by the
      // EXPECTED_POLICIES/DEFAULT_POLICIES loop above).
      "hr_employee_attendance_history",
      // Phase-9.3: hostel_check_events is STRICTLY append-only (design §B.2) —
      // INSERT-only policy + REVOKE + trigger, NO modify policy. The five
      // mutable/guarded hostel tables carry the standard modify pair (their
      // lifecycle immutability is a column guard, not an RLS policy — the
      // examinations / marks_records precedent), asserted by the
      // EXPECTED_POLICIES/DEFAULT_POLICIES loop above.
      "hostel_check_events",
      // Phase-9.5: the four inventory ledgers are STRICTLY append-only (design
      // §B.3) — INSERT-only policy + REVOKE + trigger, NO modify policy. The five
      // mutable/guarded inventory tables carry the standard modify pair (their
      // lifecycle immutability is a column guard, not an RLS policy — the
      // transport / examinations precedent), asserted by the
      // EXPECTED_POLICIES/DEFAULT_POLICIES loop above.
      "inventory_custody_transfers",
      "inventory_stock_movements",
      "inventory_audit_lines",
      "inventory_disposals",
      // Phase-9.6: the two service-requests ledgers are STRICTLY append-only
      // (design §8.4) — INSERT-only policy + REVOKE + trigger, NO modify policy.
      // The three mutable/guarded service-requests tables carry the standard
      // modify pair (the status-guard trigger enforces immutability at the row
      // level, not via RLS), asserted by the EXPECTED_POLICIES/DEFAULT_POLICIES
      // loop above.
      "service_request_activities",
      "service_request_feedback",
      // Phase-9.7: the two document ledgers are STRICTLY append-only (design
      // §13.g) — INSERT-only policy + REVOKE + trigger, NO modify policy. The
      // three mutable/guarded document tables carry the standard modify pair
      // (documents's lifecycle immutability is a column guard, not an RLS policy —
      // the service-requests / inventory precedent), asserted by the
      // EXPECTED_POLICIES/DEFAULT_POLICIES loop above.
      "document_versions",
      "document_access_logs",
    ]) {
      const names = policies.filter((p) => p.tablename === table).map((p) => p.policyname);
      expect(names, `${table} must NOT have a modify policy`).not.toContain(
        "tenant_isolation_modify",
      );
    }

    // And student_documents MUST carry the standard modify policy (it is a
    // normal mutable tenant-owned table, not append-only).
    const docPolicies = policies
      .filter((p) => p.tablename === "student_documents")
      .map((p) => p.policyname);
    expect(docPolicies, "student_documents must have the standard modify policy").toContain(
      "tenant_isolation_modify",
    );
  }, 60_000);
});
