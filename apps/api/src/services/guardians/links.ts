import { privilegedPrisma, withTenant, type Prisma } from "@campusgate/db";
import {
  GUARDIAN_MAX_CHILDREN,
  GUARDIAN_MAX_PER_STUDENT,
  type AddGuardianLinkInput,
} from "@campusgate/shared";
import { recordAuditEvent } from "../audit.js";
import { ensureMembership } from "../account-tokens.js";
import { inviteCeiling, issueAndSend } from "../account-invites.js";
import { getEmailSender } from "../email/index.js";
import { loadSharingConfig } from "./access.js";
import { decideSharing } from "./sharing.js";

export interface GuardianActor {
  userId: string;
  roleKey: string;
  membershipId?: string | null;
  requestRef?: string | null;
}

export type Failure = { ok: false; status: number; code: string; error: string };
const fail = (status: number, code: string, error: string): Failure => ({ ok: false, status, code, error });

const INELIGIBLE_STUDENT_STATUSES = ["APPLICANT", "GRADUATED", "WITHDRAWN"];
const MAX_P2002_RETRIES = 1;

function p2002(err: unknown): string | null {
  const e = err as { code?: string; meta?: { target?: unknown } } | null;
  if (!e || e.code !== "P2002") return null;
  const t = e.meta?.target;
  return Array.isArray(t) ? t.join(",") : String(t ?? "");
}

const auditBase = (actor: GuardianActor, institutionId: string) => ({
  actorUserId: actor.userId,
  actorRoleKey: actor.roleKey,
  actorMembershipId: actor.membershipId ?? null,
  institutionId,
  requestRef: actor.requestRef ?? null,
});

/** D19: remove one guardian's stored alerts about one child. Runs in the caller's transaction. */
async function deleteGuardianAlerts(
  tx: Prisma.TransactionClient,
  institutionId: string,
  pairs: Array<{ guardianUserId: string; studentId: string }>,
): Promise<void> {
  const CHUNK = 500;
  for (let i = 0; i < pairs.length; i += CHUNK) {
    const part = pairs.slice(i, i + CHUNK);
    await tx.$executeRaw`
      DELETE FROM "notifications" n
      USING unnest(${part.map((p) => p.guardianUserId)}::text[], ${part.map((p) => p.studentId)}::text[]) AS p(g, s)
      WHERE n."institutionId" = ${institutionId}
        AND n."userId" = p.g
        AND n."type" LIKE 'guardian.%'
        AND n."data"->>'studentId' = p.s`;
  }
}

// ─── add ────────────────────────────────────────────────────────────────────
export interface AddLinkSuccess {
  ok: true;
  link: {
    id: string;
    studentId: string;
    guardianUserId: string;
    relationship: string;
    status: string;
    createdAt: Date;
  };
  guardian: { userId: string; email: string; name: string; needsActivation: boolean; created: boolean };
}

class RetryOnce extends Error {}

async function addLinkOnce(
  institutionId: string,
  actor: GuardianActor,
  input: AddGuardianLinkInput,
): Promise<AddLinkSuccess | Failure> {
  return withTenant(institutionId, async (tx) => {
    // Serialise concurrent adds for this student so the 5-guardian cap is race-safe.
    const locked = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id" FROM "student_profiles"
      WHERE "id" = ${input.studentId} AND "institutionId" = ${institutionId} FOR UPDATE`;
    if (locked.length === 0) return fail(404, "STUDENT_NOT_FOUND", "Student not found");
    const student = await tx.studentProfile.findFirst({
      where: { id: input.studentId, institutionId },
      select: { id: true, status: true, user: { select: { email: true } } },
    });
    if (!student) return fail(404, "STUDENT_NOT_FOUND", "Student not found");
    if (INELIGIBLE_STUDENT_STATUSES.includes(student.status)) {
      return fail(409, "STUDENT_NOT_ELIGIBLE", "This student is not eligible for guardian links.");
    }
    if (student.user.email.toLowerCase() === input.email) {
      return fail(422, "EMAIL_IS_STUDENT", "The guardian email cannot be the student's own email.");
    }

    const existing = await tx.user.findFirst({
      where: { email: { equals: input.email, mode: "insensitive" } },
      select: { id: true, email: true, role: true, institutionId: true, passwordHash: true, accountStatus: true },
    });
    if (existing && (existing.role !== "GUARDIAN" || existing.institutionId !== institutionId)) {
      return fail(409, "EMAIL_IN_USE", "This email address cannot be used for a guardian.");
    }

    const activeForStudent = await tx.guardianLink.count({
      where: { institutionId, studentId: input.studentId, status: "ACTIVE" },
    });
    if (existing) {
      const dup = await tx.guardianLink.findFirst({
        where: { institutionId, guardianUserId: existing.id, studentId: input.studentId, status: "ACTIVE" },
        select: { id: true },
      });
      if (dup) return fail(409, "LINK_EXISTS", "This guardian is already linked to this student.");
    }
    if (activeForStudent >= GUARDIAN_MAX_PER_STUDENT) {
      return fail(409, "STUDENT_GUARDIAN_LIMIT", `A student can have at most ${GUARDIAN_MAX_PER_STUDENT} guardians.`);
    }
    if (existing) {
      const children = await tx.guardianLink.count({
        where: { institutionId, guardianUserId: existing.id, status: "ACTIVE" },
      });
      if (children >= GUARDIAN_MAX_CHILDREN) {
        return fail(409, "GUARDIAN_CHILD_LIMIT", `A guardian can be linked to at most ${GUARDIAN_MAX_CHILDREN} students.`);
      }
    }

    let userId: string;
    let created = false;
    let needsActivation: boolean;
    let name: string;
    if (existing) {
      userId = existing.id;
      needsActivation = existing.passwordHash == null;
      // The existing profile name is kept; the submitted name is ignored (G4).
      const profile = await tx.guardianProfile.findUnique({ where: { userId }, select: { name: true } });
      name = profile?.name ?? input.name;
      if (!profile) {
        await tx.guardianProfile.create({ data: { institutionId, userId, name: input.name } });
        name = input.name;
      }
    } else {
      try {
        const user = await tx.user.create({
          data: { email: input.email, role: "GUARDIAN", accountStatus: "ACTIVE", passwordHash: null, institutionId },
          select: { id: true },
        });
        userId = user.id;
      } catch (err) {
        if (p2002(err) !== null) throw new RetryOnce();
        throw err;
      }
      created = true;
      needsActivation = true;
      name = input.name;
      await tx.guardianProfile.create({ data: { institutionId, userId, name } });
    }

    let link;
    try {
      link = await tx.guardianLink.create({
        data: {
          institutionId,
          guardianUserId: userId,
          studentId: input.studentId,
          relationship: input.relationship,
          status: "ACTIVE",
          createdByUserId: actor.userId,
        },
        select: { id: true, studentId: true, guardianUserId: true, relationship: true, status: true, createdAt: true },
      });
    } catch (err) {
      if (p2002(err) !== null) return fail(409, "LINK_EXISTS", "This guardian is already linked to this student.");
      throw err;
    }

    await ensureMembership(tx, { userId, institutionId, legacyRole: "GUARDIAN" });
    if (created) {
      await recordAuditEvent(
        {
          action: "guardians.account.created",
          result: "SUCCESS",
          ...auditBase(actor, institutionId),
          resourceType: "User",
          resourceId: userId,
        },
        tx,
      );
    }
    await recordAuditEvent(
      {
        action: "guardians.link.created",
        result: "SUCCESS",
        ...auditBase(actor, institutionId),
        resourceType: "GuardianLink",
        resourceId: link.id,
        metadata: { studentId: input.studentId, relationship: input.relationship, accountCreated: created },
      },
      tx,
    );
    return { ok: true as const, link, guardian: { userId, email: input.email, name, needsActivation, created } };
  });
}

/**
 * Creates or reuses the guardian user and profile, inserts the link, ensures the
 * membership and audits, in one tenant transaction. A P2002 on user creation (a
 * concurrent add of the same new email) re-runs the transaction once, which then
 * takes the reuse path; a second one is EMAIL_IN_USE.
 */
export async function addGuardianLink(
  institutionId: string,
  actor: GuardianActor,
  input: AddGuardianLinkInput,
): Promise<AddLinkSuccess | Failure> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await addLinkOnce(institutionId, actor, input);
    } catch (err) {
      const retryable = err instanceof RetryOnce || p2002(err) !== null;
      if (!retryable) throw err;
      if (attempt >= MAX_P2002_RETRIES) return fail(409, "EMAIL_IN_USE", "This email address cannot be used for a guardian.");
    }
  }
}

// ─── invite ─────────────────────────────────────────────────────────────────
export type InviteOutcome =
  | { status: "SENT"; expiresAt: Date }
  | { status: "NOT_SENT"; code: string; httpStatus: number; error: string; reason?: string };

/** Activation invite through the shared token and email budget. Never throws on provider problems. */
export async function sendGuardianInvite(input: {
  institutionId: string;
  userId: string;
  email: string;
  actorUserId: string;
}): Promise<InviteOutcome> {
  if (!getEmailSender().isConfigured()) {
    return { status: "NOT_SENT", code: "EMAIL_NOT_CONFIGURED", httpStatus: 503, error: "Email delivery is not configured." };
  }
  const institution = await privilegedPrisma.institution.findUnique({
    where: { id: input.institutionId },
    select: { name: true },
  });
  const r = await issueAndSend({
    userId: input.userId,
    institutionId: input.institutionId,
    institutionName: institution?.name ?? "your institution",
    email: input.email,
    purpose: "ACCOUNT_ACTIVATION",
    createdByUserId: input.actorUserId,
    budgetCeiling: inviteCeiling(),
  });
  switch (r.status) {
    case "SENT":
      return { status: "SENT", expiresAt: r.expiresAt };
    case "THROTTLED":
      return { status: "NOT_SENT", code: "INVITE_THROTTLED", httpStatus: 429, error: "Too many invites for this user. Try again later." };
    case "BUDGET":
    case "ANON_HOURLY":
    case "ANON_DAILY":
      return { status: "NOT_SENT", code: "EMAIL_DAILY_LIMIT", httpStatus: 429, error: "Daily email limit reached." };
    case "PROVIDER_LIMIT":
      return { status: "NOT_SENT", code: "EMAIL_PROVIDER_LIMIT", httpStatus: 429, error: "Email provider limit reached." };
    case "INELIGIBLE":
      return { status: "NOT_SENT", code: "INELIGIBLE", httpStatus: 404, error: "User not found" };
    case "NOT_CONFIGURED":
      return { status: "NOT_SENT", code: "EMAIL_NOT_CONFIGURED", httpStatus: 503, error: "Email delivery is not configured." };
    default:
      return {
        status: "NOT_SENT",
        code: "EMAIL_SEND_FAILED",
        httpStatus: 502,
        error: "The email could not be sent. Try again.",
        reason: "reason" in r ? r.reason : undefined,
      };
  }
}

// ─── revoke ─────────────────────────────────────────────────────────────────
export async function revokeGuardianLink(
  institutionId: string,
  actor: GuardianActor,
  linkId: string,
  reason: string | undefined,
): Promise<{ ok: true; alreadyRevoked: boolean } | Failure> {
  return withTenant(institutionId, async (tx) => {
    const link = await tx.guardianLink.findFirst({
      where: { id: linkId, institutionId },
      select: { id: true, status: true, guardianUserId: true, studentId: true },
    });
    if (!link) return fail(404, "LINK_NOT_FOUND", "Link not found");
    if (link.status === "REVOKED") return { ok: true as const, alreadyRevoked: true };
    const res = await tx.guardianLink.updateMany({
      where: { id: linkId, institutionId, status: "ACTIVE" },
      data: {
        status: "REVOKED",
        revokedAt: new Date(),
        revokedByUserId: actor.userId,
        revokeReason: reason?.trim() ? reason.trim() : null,
      },
    });
    if (res.count !== 1) return { ok: true as const, alreadyRevoked: true };
    await deleteGuardianAlerts(tx, institutionId, [{ guardianUserId: link.guardianUserId, studentId: link.studentId }]);
    await recordAuditEvent(
      {
        action: "guardians.link.revoked",
        result: "SUCCESS",
        ...auditBase(actor, institutionId),
        resourceType: "GuardianLink",
        resourceId: link.id,
        metadata: { studentId: link.studentId },
      },
      tx,
    );
    return { ok: true as const, alreadyRevoked: false };
  });
}

// ─── settings ───────────────────────────────────────────────────────────────
export async function updateGuardianSettings(
  institutionId: string,
  actor: GuardianActor,
  shareAdultMovements: boolean,
): Promise<{ shareAdultMovements: boolean; changed: boolean }> {
  return withTenant(institutionId, async (tx) => {
    const current = await tx.guardianSettings.findUnique({
      where: { institutionId },
      select: { shareAdultMovements: true },
    });
    const from = current?.shareAdultMovements === true;
    if (from === shareAdultMovements) return { shareAdultMovements, changed: false };

    await tx.guardianSettings.upsert({
      where: { institutionId },
      create: { institutionId, shareAdultMovements, updatedByUserId: actor.userId },
      update: { shareAdultMovements, updatedByUserId: actor.userId },
    });

    if (from && !shareAdultMovements) {
      // D19b: ON to OFF. Delete stored alerts of children the rule no longer shares (adult or unknown DOB).
      const cfg = await loadSharingConfig(tx, institutionId);
      const now = new Date();
      const links = await tx.guardianLink.findMany({
        where: { institutionId, status: "ACTIVE" },
        select: { guardianUserId: true, studentId: true, student: { select: { dob: true } } },
      });
      const pairs = links
        .filter((l) => !decideSharing({ dob: l.student.dob, now, tz: cfg.tz, shareAdultMovements: false }).share)
        .map((l) => ({ guardianUserId: l.guardianUserId, studentId: l.studentId }));
      await deleteGuardianAlerts(tx, institutionId, pairs);
    }

    await recordAuditEvent(
      {
        action: "guardians.setting.changed",
        result: "SUCCESS",
        ...auditBase(actor, institutionId),
        resourceType: "GuardianSettings",
        resourceId: institutionId,
        metadata: { from, to: shareAdultMovements },
      },
      tx,
    );
    return { shareAdultMovements, changed: true };
  });
}
