import type { NoticeAudience, NoticeAudienceClause } from "@campusgate/shared";
import { noticeAudienceSchema } from "@campusgate/shared";
import type { AudienceOptions } from "./types";

export type ClauseType = NoticeAudienceClause["type"];

/**
 * Clause types a poster may add. The server's /audience/options response decides
 * which values are offered; the permission set decides which kinds exist at all
 * (HOD and FACULTY never get institution, hostel or transport clauses).
 */
export function allowedClauseTypes(options: AudienceOptions | undefined, perms: readonly string[]): ClauseType[] {
  if (!options) return [];
  const institution = perms.includes("notices.post.institution") && options.institution;
  const department = institution || perms.includes("notices.post.department");
  const out: ClauseType[] = [];
  if (institution) out.push("INSTITUTION");
  if (department && options.departments.length > 0) out.push("DEPARTMENT");
  if (department && options.programs.length > 0) out.push("PROGRAM");
  if (options.sections.length > 0) out.push("SECTION");
  if (institution) out.push("HOSTEL");
  if (institution) out.push("TRANSPORT");
  return out;
}

/** A fresh clause with required ids defaulted to the first available option. */
export function emptyClause(type: ClauseType, options: AudienceOptions): NoticeAudienceClause {
  switch (type) {
    case "INSTITUTION":
      return { type };
    case "DEPARTMENT":
      return { type, departmentId: options.departments[0]?.id ?? "" };
    case "PROGRAM":
      return { type, programId: options.programs[0]?.id ?? "" };
    case "SECTION":
      return { type, sectionId: options.sections[0]?.id ?? "" };
    case "HOSTEL":
      return { type };
    case "TRANSPORT":
      return { type };
  }
}

/** Does every clause carry the ids it needs and pass the shared schema? */
export function audienceIsValid(clauses: NoticeAudienceClause[]): boolean {
  if (clauses.length === 0) return false;
  return noticeAudienceSchema.safeParse({ clauses }).success;
}

export function toAudience(clauses: NoticeAudienceClause[]): NoticeAudience {
  return { clauses };
}

export function describeClause(c: NoticeAudienceClause, options?: AudienceOptions): string {
  const name = (list: { id: string; name: string }[] | undefined, id: string) =>
    list?.find((x) => x.id === id)?.name ?? "selected";
  switch (c.type) {
    case "INSTITUTION":
      return c.roles && c.roles.length > 0 ? `Institution: ${c.roles.join(", ")}` : "Whole institution";
    case "DEPARTMENT":
      return `Department ${name(options?.departments, c.departmentId)}${c.roles ? ` (${c.roles.join(", ")})` : ""}`;
    case "PROGRAM":
      return `Program ${name(options?.programs, c.programId)}${c.semester ? `, semester ${c.semester}` : ""}`;
    case "SECTION": {
      const s = options?.sections.find((x) => x.id === c.sectionId);
      const label = s ? `${s.programName}${s.label ? ` ${s.label}` : ""}` : "selected";
      return `Section ${label}${c.includeFaculty ? " + faculty" : ""}`;
    }
    case "HOSTEL":
      return c.buildingId ? `Hostel ${name(options?.hostelBuildings, c.buildingId)}` : "All hostel residents";
    case "TRANSPORT":
      return c.routeId ? `Route ${name(options?.transportRoutes, c.routeId)}` : "All transport riders";
  }
}
