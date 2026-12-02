import type { Prisma } from "@campusgate/db";
import type { NoticeAudience, NoticeAudienceClause } from "@campusgate/shared";

/** Student statuses that receive notices (A4): APPLICANT, GRADUATED and WITHDRAWN do not. */
export const RECIPIENT_STUDENT_STATUSES = ["ENROLLED", "ACTIVE", "ON_LEAVE", "SUSPENDED"] as const;
const STUDENT_OK = [...RECIPIENT_STUDENT_STATUSES];
const EXCLUDED_ROLE_KEYS = ["APPLICANT", "SUPER_ADMIN", "GUARDIAN"];

/**
 * One relational query per clause, unioned into a Set. No id lists go into the
 * database, so audience size does not change the query count. Every query
 * requires an ACTIVE user account of the same institution.
 */
async function resolveClause(
  tx: Prisma.TransactionClient,
  institutionId: string,
  clause: NoticeAudienceClause,
): Promise<Set<string>> {
  const out = new Set<string>();
  const activeUser = { institutionId, accountStatus: "ACTIVE" as const };
  const add = (rows: Array<{ userId: string }>) => {
    for (const r of rows) out.add(r.userId);
  };

  switch (clause.type) {
    case "INSTITUTION": {
      const rows = await tx.institutionMembership.findMany({
        where: {
          institutionId,
          membershipStatus: "ACTIVE",
          user: {
            ...activeUser,
            NOT: { studentProfile: { is: { status: { notIn: STUDENT_OK } } } },
          },
          roles: {
            some: { role: { key: clause.roles ? { in: clause.roles.filter((r) => r !== "GUARDIAN") } : { notIn: EXCLUDED_ROLE_KEYS } } },
          },
        },
        select: { userId: true },
      });
      add(rows);
      break;
    }
    case "DEPARTMENT": {
      const roles = clause.roles ?? ["STUDENT", "FACULTY", "HOD"];
      if (roles.includes("STUDENT")) {
        add(
          await tx.studentProfile.findMany({
            where: { institutionId, departmentId: clause.departmentId, status: { in: STUDENT_OK }, user: activeUser },
            select: { userId: true },
          }),
        );
      }
      if (roles.includes("FACULTY")) {
        add(
          await tx.facultyProfile.findMany({
            where: { institutionId, departmentId: clause.departmentId, status: "ACTIVE", user: activeUser },
            select: { userId: true },
          }),
        );
      }
      if (roles.includes("HOD")) {
        add(
          await tx.hodProfile.findMany({
            where: { institutionId, departmentId: clause.departmentId, user: activeUser },
            select: { userId: true },
          }),
        );
      }
      break;
    }
    case "PROGRAM": {
      add(
        await tx.studentProfile.findMany({
          where: {
            institutionId,
            programId: clause.programId,
            ...(clause.semester !== undefined ? { semester: clause.semester } : {}),
            status: { in: STUDENT_OK },
            user: activeUser,
          },
          select: { userId: true },
        }),
      );
      break;
    }
    case "SECTION": {
      const enrolled = await tx.classEnrollment.findMany({
        where: {
          institutionId,
          classSectionId: clause.sectionId,
          status: "ENROLLED",
          student: { status: { in: STUDENT_OK }, user: activeUser },
        },
        select: { student: { select: { userId: true } } },
      });
      add(enrolled.map((e) => e.student));
      if (clause.includeFaculty) {
        const teachers = await tx.facultyAssignment.findMany({
          where: {
            institutionId,
            classSectionId: clause.sectionId,
            status: "ACTIVE",
            faculty: { status: "ACTIVE", user: activeUser },
          },
          select: { faculty: { select: { userId: true } } },
        });
        add(teachers.map((t) => t.faculty));
      }
      break;
    }
    case "HOSTEL": {
      const rows = await tx.hostelRoomAllocation.findMany({
        where: {
          institutionId,
          status: "ACTIVE",
          ...(clause.buildingId ? { room: { buildingId: clause.buildingId } } : {}),
          student: { status: { in: STUDENT_OK }, user: activeUser },
        },
        select: { student: { select: { userId: true } } },
      });
      add(rows.map((r) => r.student));
      break;
    }
    case "TRANSPORT": {
      const rows = await tx.transportEnrollment.findMany({
        where: {
          institutionId,
          status: "ACTIVE",
          ...(clause.routeId ? { routeId: clause.routeId } : {}),
          student: { status: { in: STUDENT_OK }, user: activeUser },
        },
        select: { student: { select: { userId: true } } },
      });
      add(rows.map((r) => r.student));
      break;
    }
  }
  return out;
}

/** Resolve an audience to a de-duplicated list of recipient user ids. */
export async function resolveAudience(
  tx: Prisma.TransactionClient,
  institutionId: string,
  audience: NoticeAudience,
): Promise<string[]> {
  const union = new Set<string>();
  for (const clause of audience.clauses) {
    for (const id of await resolveClause(tx, institutionId, clause)) union.add(id);
  }
  return [...union];
}

export interface AudiencePreview {
  total: number;
  /** Per clause, before de-duplication across clauses. */
  perClause: number[];
}

export async function previewAudience(
  tx: Prisma.TransactionClient,
  institutionId: string,
  audience: NoticeAudience,
): Promise<AudiencePreview> {
  const union = new Set<string>();
  const perClause: number[] = [];
  for (const clause of audience.clauses) {
    const set = await resolveClause(tx, institutionId, clause);
    perClause.push(set.size);
    for (const id of set) union.add(id);
  }
  return { total: union.size, perClause };
}
