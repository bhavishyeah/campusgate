import { privilegedPrisma, type Prisma } from "@campusgate/db";
import type { NoticeAudience, NoticePosterScope, NoticePriority } from "@campusgate/shared";
import { resolvePermissions } from "../authz-engine.js";

/**
 * Poster scope (design 2.7). The ONLY place scope is decided: routes and the
 * publisher both call it, and a client-supplied audience is just a request.
 */
export interface PosterScope {
  /** Holds notices.post.institution. */
  institution: boolean;
  /** HodProfile.departmentId when the caller holds notices.post.department, else null. */
  departmentId: string | null;
  /** Actively assigned sections when the caller holds notices.post.section, else null. */
  sectionIds: Set<string> | null;
}

export type ScopeResult = { ok: true } | { ok: false; status: 400 | 403; message: string };

export const POST_PERMISSION_KEYS = [
  "notices.post.institution",
  "notices.post.department",
  "notices.post.section",
] as const;

export function hasAnyPostPermission(permissions: readonly string[]): boolean {
  return POST_PERMISSION_KEYS.some((k) => permissions.includes(k));
}

export async function loadPosterScope(
  tx: Prisma.TransactionClient,
  input: { userId: string; institutionId: string; permissions: readonly string[] },
): Promise<PosterScope> {
  const { userId, institutionId, permissions } = input;
  const institution = permissions.includes("notices.post.institution");
  let departmentId: string | null = null;
  if (permissions.includes("notices.post.department")) {
    const hod = await tx.hodProfile.findFirst({
      where: { userId, institutionId },
      select: { departmentId: true },
    });
    departmentId = hod?.departmentId ?? null;
  }
  let sectionIds: Set<string> | null = null;
  if (permissions.includes("notices.post.section")) {
    const rows = await tx.facultyAssignment.findMany({
      where: {
        institutionId,
        status: "ACTIVE",
        classSectionId: { not: null },
        faculty: { userId, status: "ACTIVE" },
        classSection: { status: { in: ["PLANNED", "ACTIVE"] } },
      },
      select: { classSectionId: true },
    });
    sectionIds = new Set(rows.map((r) => r.classSectionId).filter((x): x is string => !!x));
  }
  return { institution, departmentId, sectionIds };
}

/** Highest grant used, and the role key that grant stands for. */
export function posterGrant(scope: PosterScope): { posterScope: NoticePosterScope; posterRoleKey: string } | null {
  if (scope.institution) return { posterScope: "INSTITUTION", posterRoleKey: "ADMIN" };
  if (scope.departmentId) return { posterScope: "DEPARTMENT", posterRoleKey: "HOD" };
  if (scope.sectionIds) return { posterScope: "SECTION", posterRoleKey: "FACULTY" };
  return null;
}

/**
 * Permission keys of a poster read from their ACTIVE membership (used where no
 * request exists: the scheduler and the publisher). null when the account or
 * membership is not ACTIVE.
 */
export async function loadPosterPermissions(userId: string, institutionId: string): Promise<string[] | null> {
  const m = await privilegedPrisma.institutionMembership.findFirst({
    where: { userId, institutionId, membershipStatus: "ACTIVE", user: { accountStatus: "ACTIVE" } },
    select: {
      roles: { select: { role: { select: { permissions: { select: { permission: { select: { key: true } } } } } } } },
    },
  });
  if (!m) return null;
  return resolvePermissions(m.roles);
}

function collectRefs(audience: NoticeAudience) {
  const departments = new Set<string>();
  const programs = new Set<string>();
  const sections = new Set<string>();
  const buildings = new Set<string>();
  const routes = new Set<string>();
  for (const c of audience.clauses) {
    if (c.type === "DEPARTMENT") departments.add(c.departmentId);
    else if (c.type === "PROGRAM") programs.add(c.programId);
    else if (c.type === "SECTION") sections.add(c.sectionId);
    else if (c.type === "HOSTEL" && c.buildingId) buildings.add(c.buildingId);
    else if (c.type === "TRANSPORT" && c.routeId) routes.add(c.routeId);
  }
  return { departments, programs, sections, buildings, routes };
}

/**
 * Check an audience against the poster's scope. Unknown references are 400,
 * scope violations are 403. Priority EMERGENCY needs the institution grant.
 */
export async function assertAudienceInScope(
  tx: Prisma.TransactionClient,
  institutionId: string,
  scope: PosterScope,
  audience: NoticeAudience,
  priority: NoticePriority,
): Promise<ScopeResult> {
  if (!scope.institution && !scope.departmentId && scope.sectionIds === null) {
    return { ok: false, status: 403, message: "No posting scope" };
  }
  if (priority === "EMERGENCY" && !scope.institution) {
    return { ok: false, status: 403, message: "Only administrators can send EMERGENCY notices" };
  }
  const refs = collectRefs(audience);
  const unknown: ScopeResult = { ok: false, status: 400, message: "Unknown audience reference" };

  if (refs.departments.size > 0) {
    const ids = [...refs.departments];
    const found = await tx.department.findMany({ where: { id: { in: ids }, institutionId }, select: { id: true } });
    if (found.length !== ids.length) return unknown;
  }
  const programDept = new Map<string, string>();
  if (refs.programs.size > 0) {
    const ids = [...refs.programs];
    const found = await tx.program.findMany({
      where: { id: { in: ids }, institutionId },
      select: { id: true, departmentId: true },
    });
    if (found.length !== ids.length) return unknown;
    for (const p of found) programDept.set(p.id, p.departmentId);
  }
  const sectionDept = new Map<string, string>();
  if (refs.sections.size > 0) {
    const ids = [...refs.sections];
    const found = await tx.classSection.findMany({
      where: { id: { in: ids }, institutionId },
      select: { id: true, program: { select: { departmentId: true } } },
    });
    if (found.length !== ids.length) return unknown;
    for (const s of found) sectionDept.set(s.id, s.program.departmentId);
  }
  if (refs.buildings.size > 0) {
    const ids = [...refs.buildings];
    const found = await tx.hostelBuilding.findMany({ where: { id: { in: ids }, institutionId }, select: { id: true } });
    if (found.length !== ids.length) return unknown;
  }
  if (refs.routes.size > 0) {
    const ids = [...refs.routes];
    const found = await tx.transportRoute.findMany({ where: { id: { in: ids }, institutionId }, select: { id: true } });
    if (found.length !== ids.length) return unknown;
  }

  if (scope.institution) return { ok: true };

  const refused: ScopeResult = { ok: false, status: 403, message: "Not permitted to target this audience" };
  for (const c of audience.clauses) {
    let allowed = false;
    if (c.type === "DEPARTMENT") {
      allowed = scope.departmentId !== null && c.departmentId === scope.departmentId;
    } else if (c.type === "PROGRAM") {
      allowed = scope.departmentId !== null && programDept.get(c.programId) === scope.departmentId;
    } else if (c.type === "SECTION") {
      if (!c.includeFaculty) {
        allowed =
          (scope.departmentId !== null && sectionDept.get(c.sectionId) === scope.departmentId) ||
          (scope.sectionIds?.has(c.sectionId) ?? false);
      }
    }
    // INSTITUTION, HOSTEL and TRANSPORT clauses are ADMIN only.
    if (!allowed) return refused;
  }
  return { ok: true };
}
