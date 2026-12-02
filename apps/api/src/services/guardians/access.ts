import type { Prisma } from "@campusgate/db";
import { RECIPIENT_STUDENT_STATUSES } from "../notices/audience.js";
import { DEFAULT_TIMEZONE, decideSharing, guardianFirstName, type SharingBasis } from "./sharing.js";

/**
 * Single choke point for "may this guardian see this child" and "who gets this
 * child's alert". Errors propagate: callers fail closed (reads 500, alerts send nothing).
 */

export const GUARDIAN_NOT_FOUND = "Child not found";

export interface SharingConfig {
  shareAdultMovements: boolean;
  tz: string;
}

export async function loadSharingConfig(tx: Prisma.TransactionClient, institutionId: string): Promise<SharingConfig> {
  const [settings, cfg] = await Promise.all([
    tx.guardianSettings.findUnique({ where: { institutionId }, select: { shareAdultMovements: true } }),
    tx.institutionConfig.findUnique({ where: { institutionId }, select: { timezone: true } }),
  ]);
  return { shareAdultMovements: settings?.shareAdultMovements === true, tz: cfg?.timezone ?? DEFAULT_TIMEZONE };
}

export function isEnrolledStatus(status: string): boolean {
  return (RECIPIENT_STUDENT_STATUSES as readonly string[]).includes(status);
}

export interface ChildAccess {
  student: { id: string; name: string; dob: string | null; status: string };
  relationship: string;
  enrolled: boolean;
  /** True only when the student is enrolled and the sharing rule allows it. */
  share: boolean;
  basis: SharingBasis;
  now: Date;
  tz: string;
}

/** null unless an ACTIVE link exists to this student for this guardian in this institution. */
export async function loadChildForGuardian(
  tx: Prisma.TransactionClient,
  input: { guardianUserId: string; institutionId: string; studentId: string },
  now: Date = new Date(),
): Promise<ChildAccess | null> {
  const link = await tx.guardianLink.findFirst({
    where: {
      institutionId: input.institutionId,
      guardianUserId: input.guardianUserId,
      studentId: input.studentId,
      status: "ACTIVE",
      guardian: { accountStatus: "ACTIVE" },
    },
    select: {
      relationship: true,
      student: { select: { id: true, name: true, dob: true, status: true, institutionId: true } },
    },
  });
  if (!link || !link.student || link.student.institutionId !== input.institutionId) return null;
  const cfg = await loadSharingConfig(tx, input.institutionId);
  const decision = decideSharing({
    dob: link.student.dob,
    now,
    tz: cfg.tz,
    shareAdultMovements: cfg.shareAdultMovements,
  });
  const enrolled = isEnrolledStatus(link.student.status);
  return {
    student: { id: link.student.id, name: link.student.name, dob: link.student.dob, status: link.student.status },
    relationship: link.relationship,
    enrolled,
    share: enrolled && decision.share,
    basis: decision.basis,
    now,
    tz: cfg.tz,
  };
}

/** Guardians who should receive an alert about this student right now. */
export async function resolveGuardianRecipients(
  tx: Prisma.TransactionClient,
  input: { institutionId: string; studentId: string },
  now: Date = new Date(),
): Promise<{ firstName: string; guardianUserIds: string[] }> {
  const student = await tx.studentProfile.findFirst({
    where: { id: input.studentId, institutionId: input.institutionId, status: { in: [...RECIPIENT_STUDENT_STATUSES] } },
    select: { name: true, dob: true },
  });
  if (!student) return { firstName: guardianFirstName(null), guardianUserIds: [] };
  const cfg = await loadSharingConfig(tx, input.institutionId);
  const decision = decideSharing({ dob: student.dob, now, tz: cfg.tz, shareAdultMovements: cfg.shareAdultMovements });
  const firstName = guardianFirstName(student.name);
  if (!decision.share) return { firstName, guardianUserIds: [] };
  const links = await tx.guardianLink.findMany({
    where: {
      institutionId: input.institutionId,
      studentId: input.studentId,
      status: "ACTIVE",
      guardian: { accountStatus: "ACTIVE" },
    },
    select: { guardianUserId: true },
  });
  return { firstName, guardianUserIds: [...new Set(links.map((l) => l.guardianUserId))] };
}
