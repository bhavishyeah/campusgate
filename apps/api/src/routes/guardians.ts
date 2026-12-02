import type { FastifyInstance, FastifyRequest } from "fastify";
import { withTenant } from "@campusgate/db";
import { addGuardianLinkSchema, guardianSettingsSchema, revokeGuardianLinkSchema } from "@campusgate/shared";
import { authenticate } from "../middleware/auth.js";
import { requireModuleActive, requirePermission } from "../services/authz-engine.js";
import { recordAuditEvent } from "../services/audit.js";
import { getStudentInTenant } from "../services/authz.js";
import { enforce, limiters } from "../services/rate-limit.js";
import { RECIPIENT_STUDENT_STATUSES } from "../services/notices/audience.js";
import { GUARDIAN_NOT_FOUND, loadChildForGuardian, loadSharingConfig, isEnrolledStatus } from "../services/guardians/access.js";
import {
  addGuardianLink,
  revokeGuardianLink,
  sendGuardianInvite,
  updateGuardianSettings,
  type GuardianActor,
} from "../services/guardians/links.js";
import { ageOn, decideSharing, guardianFirstName, maskEmail } from "../services/guardians/sharing.js";
import {
  deriveChildState,
  loadGraceMinutes,
  loadMovements,
  loadStatePasses,
} from "../services/guardians/state.js";

const MODULE_KEY = "guardians" as const;
const UNKNOWN_DOB_READ_CAP = 50_000;
const SUMMARY_TTL_MS = 60_000;

interface UnknownDobCounts {
  studentsWithUnknownDob: number;
  linkedStudentsWithUnknownDob: number;
  capped: boolean;
  at: number;
}
const summaryCache = new Map<string, UnknownDobCounts>();
/** Test hook. */
export function resetGuardianSummaryCache(): void {
  summaryCache.clear();
}

function paging(query: unknown): { q: string | undefined; page: number; pageSize: number } {
  const raw = (query ?? {}) as Record<string, unknown>;
  const num = (v: unknown, d: number) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.floor(n) : d;
  };
  const q = typeof raw.q === "string" && raw.q.trim() ? raw.q.trim().slice(0, 100) : undefined;
  return {
    q,
    page: Math.max(1, num(raw.page, 1)),
    pageSize: Math.min(100, Math.max(1, num(raw.pageSize, 25))),
  };
}

function childCore(
  a: { student: { id: string; name: string }; relationship: string; enrolled: boolean; share: boolean },
): {
  studentId: string;
  firstName: string;
  relationship: string;
  shared: boolean;
  notSharedReason?: "ADULT_NOT_SHARED" | "NOT_ENROLLED";
  enrolled: boolean;
} {
  const child: ReturnType<typeof childCore> = {
    studentId: a.student.id,
    firstName: guardianFirstName(a.student.name),
    relationship: a.relationship,
    shared: a.share,
    enrolled: a.enrolled,
  };
  if (!a.enrolled) child.notSharedReason = "NOT_ENROLLED";
  else if (!a.share) child.notSharedReason = "ADULT_NOT_SHARED";
  return child;
}

export async function guardiansRoutes(app: FastifyInstance) {
  app.addHook("preHandler", authenticate);
  const gate = requireModuleActive(MODULE_KEY);

  function actor(request: FastifyRequest): GuardianActor {
    return {
      userId: request.user.userId,
      roleKey: request.auth?.roles[0] ?? request.user.role,
      membershipId: request.auth?.membershipId ?? null,
      requestRef: request.id,
    };
  }

  async function inviteAudit(request: FastifyRequest, userId: string, resend: boolean) {
    try {
      await withTenant(request.user.institutionId, (tx) =>
        recordAuditEvent(
          {
            action: "guardians.invite.sent",
            result: "SUCCESS",
            actorUserId: request.user.userId,
            actorRoleKey: actor(request).roleKey,
            actorMembershipId: request.auth?.membershipId ?? null,
            institutionId: request.user.institutionId,
            resourceType: "User",
            resourceId: userId,
            requestRef: request.id,
            metadata: { resend },
          },
          tx,
        ),
      );
    } catch (err) {
      request.log.error({ errClass: err instanceof Error ? err.name : "unknown" }, "guardian invite audit write failed after send");
    }
  }

  // ─── ADMIN: summary ─────────────────────────────────────────────────────────
  app.get("/summary", { preHandler: [requirePermission("guardians.links.manage"), gate] }, async (request, reply) => {
    const { institutionId } = request.user;
    try {
      const now = new Date();
      const base = await withTenant(institutionId, async (tx) => {
        const [settings, activeLinks, unactivatedGuardians] = await Promise.all([
          tx.guardianSettings.findUnique({ where: { institutionId }, select: { shareAdultMovements: true } }),
          tx.guardianLink.count({ where: { institutionId, status: "ACTIVE" } }),
          tx.user.count({
            where: {
              institutionId,
              role: "GUARDIAN",
              accountStatus: "ACTIVE",
              passwordHash: null,
              guardianLinksAsGuardian: { some: { status: "ACTIVE" } },
            },
          }),
        ]);
        let counts = summaryCache.get(institutionId);
        if (!counts || now.getTime() - counts.at > SUMMARY_TTL_MS) {
          const cfg = await loadSharingConfig(tx, institutionId);
          const students = await tx.studentProfile.findMany({
            where: { institutionId, status: { in: [...RECIPIENT_STUDENT_STATUSES] } },
            select: { id: true, dob: true },
            take: UNKNOWN_DOB_READ_CAP + 1,
          });
          const capped = students.length > UNKNOWN_DOB_READ_CAP;
          const read = capped ? students.slice(0, UNKNOWN_DOB_READ_CAP) : students;
          const unknown = new Set(read.filter((s) => ageOn(s.dob, now, cfg.tz) === null).map((s) => s.id));
          const linked = await tx.guardianLink.findMany({
            where: { institutionId, status: "ACTIVE" },
            select: { studentId: true },
            distinct: ["studentId"],
          });
          counts = {
            studentsWithUnknownDob: unknown.size,
            linkedStudentsWithUnknownDob: linked.filter((l) => unknown.has(l.studentId)).length,
            capped,
            at: now.getTime(),
          };
          summaryCache.set(institutionId, counts);
        }
        return {
          shareAdultMovements: settings?.shareAdultMovements === true,
          activeLinks,
          unactivatedGuardians,
          linkedStudentsWithUnknownDob: counts.linkedStudentsWithUnknownDob,
          studentsWithUnknownDob: counts.studentsWithUnknownDob,
          capped: counts.capped,
        };
      });
      return reply.send(base);
    } catch (err) {
      request.log.error({ errClass: err instanceof Error ? err.name : "unknown" }, "guardians summary failed");
      return reply.status(500).send({ error: "Failed to load" });
    }
  });

  // ─── ADMIN: guardian accounts ───────────────────────────────────────────────
  app.get("/", { preHandler: [requirePermission("guardians.links.manage"), gate] }, async (request, reply) => {
    const { institutionId } = request.user;
    const { q, page, pageSize } = paging(request.query);
    try {
      const where = {
        institutionId,
        ...(q
          ? {
              OR: [
                { name: { contains: q, mode: "insensitive" as const } },
                { user: { email: { contains: q, mode: "insensitive" as const } } },
              ],
            }
          : {}),
      };
      const out = await withTenant(institutionId, async (tx) => {
        const [total, rows] = await Promise.all([
          tx.guardianProfile.count({ where }),
          tx.guardianProfile.findMany({
            where,
            orderBy: [{ name: "asc" }, { id: "asc" }],
            skip: (page - 1) * pageSize,
            take: pageSize,
            select: {
              userId: true,
              name: true,
              user: {
                select: {
                  email: true,
                  passwordHash: true,
                  accountStatus: true,
                  _count: { select: { guardianLinksAsGuardian: { where: { status: "ACTIVE" } } } },
                },
              },
            },
          }),
        ]);
        return {
          total,
          page,
          pageSize,
          items: rows.map((r) => ({
            userId: r.userId,
            name: r.name,
            email: r.user.email,
            activated: r.user.passwordHash != null,
            accountStatus: r.user.accountStatus,
            activeChildren: r.user._count.guardianLinksAsGuardian,
          })),
        };
      });
      return reply.send(out);
    } catch (err) {
      request.log.error({ errClass: err instanceof Error ? err.name : "unknown" }, "guardians list failed");
      return reply.status(500).send({ error: "Failed to load" });
    }
  });

  // ─── ADMIN: links ───────────────────────────────────────────────────────────
  app.get("/links", { preHandler: [requirePermission("guardians.links.manage"), gate] }, async (request, reply) => {
    const { institutionId } = request.user;
    const { page, pageSize } = paging(request.query);
    const raw = request.query as Record<string, unknown>;
    const studentId = typeof raw.studentId === "string" && raw.studentId.length <= 64 ? raw.studentId : undefined;
    const status: "ACTIVE" | "REVOKED" | undefined =
      raw.status === "ACTIVE" || raw.status === "REVOKED" ? raw.status : undefined;
    try {
      const where = { institutionId, ...(studentId ? { studentId } : {}), ...(status ? { status } : {}) };
      const out = await withTenant(institutionId, async (tx) => {
        const [total, rows] = await Promise.all([
          tx.guardianLink.count({ where }),
          tx.guardianLink.findMany({
            where,
            orderBy: [{ createdAt: "desc" }, { id: "asc" }],
            skip: (page - 1) * pageSize,
            take: pageSize,
            select: {
              id: true,
              status: true,
              relationship: true,
              studentId: true,
              guardianUserId: true,
              createdAt: true,
              revokedAt: true,
              revokeReason: true,
              student: { select: { name: true, enrollmentNo: true, dob: true } },
              guardian: { select: { email: true, passwordHash: true, guardianProfile: { select: { name: true } } } },
            },
          }),
        ]);
        const now = new Date();
        return {
          total,
          page,
          pageSize,
          items: rows.map((r) => ({
            id: r.id,
            status: r.status,
            relationship: r.relationship,
            studentId: r.studentId,
            studentName: r.student.name,
            enrollmentNo: r.student.enrollmentNo,
            studentDobUnknown: ageOn(r.student.dob, now) === null,
            guardianUserId: r.guardianUserId,
            guardianName: r.guardian.guardianProfile?.name ?? null,
            guardianEmail: r.guardian.email,
            activated: r.guardian.passwordHash != null,
            createdAt: r.createdAt,
            revokedAt: r.revokedAt,
            revokeReason: r.revokeReason,
          })),
        };
      });
      return reply.send(out);
    } catch (err) {
      request.log.error({ errClass: err instanceof Error ? err.name : "unknown" }, "guardian links list failed");
      return reply.status(500).send({ error: "Failed to load" });
    }
  });

  app.post("/links", { preHandler: [requirePermission("guardians.links.manage"), gate] }, async (request, reply) => {
    const parsed = addGuardianLinkSchema.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ error: parsed.error.flatten() });
    const { institutionId, userId: actorId } = request.user;
    if (!enforce(limiters.inviteAdmin, actorId, reply)) return reply;

    let result;
    try {
      result = await addGuardianLink(institutionId, actor(request), parsed.data);
    } catch (err) {
      request.log.error({ errClass: err instanceof Error ? err.name : "unknown" }, "add guardian failed");
      return reply.status(500).send({ error: "Failed to add guardian" });
    }
    if (!result.ok) return reply.status(result.status).send({ code: result.code, error: result.error });

    // After commit: the link stays regardless of what happens to the email.
    let invite: { status: "SENT" | "NOT_SENT" | "NOT_NEEDED"; code?: string } = { status: "NOT_NEEDED" };
    if (result.guardian.needsActivation) {
      try {
        const sent = await sendGuardianInvite({
          institutionId,
          userId: result.guardian.userId,
          email: result.guardian.email,
          actorUserId: actorId,
        });
        if (sent.status === "SENT") {
          invite = { status: "SENT" };
          await inviteAudit(request, result.guardian.userId, false);
        } else {
          invite = { status: "NOT_SENT", code: sent.code };
          request.log.warn({ code: sent.code }, "guardian invite not sent");
        }
      } catch (err) {
        invite = { status: "NOT_SENT", code: "EMAIL_SEND_FAILED" };
        request.log.warn({ errClass: err instanceof Error ? err.name : "unknown" }, "guardian invite failed");
      }
    }
    return reply.status(201).send({
      link: result.link,
      guardian: {
        userId: result.guardian.userId,
        name: result.guardian.name,
        email: result.guardian.email,
        reusedExisting: !result.guardian.created,
        // An existing guardian keeps the name already on file; the submitted name is ignored.
        nameKept: !result.guardian.created,
      },
      invite,
    });
  });

  app.post(
    "/links/:id/revoke",
    { preHandler: [requirePermission("guardians.links.manage"), gate] },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      if (typeof id !== "string" || id.length < 1 || id.length > 64) {
        return reply.status(404).send({ error: "Link not found" });
      }
      const parsed = revokeGuardianLinkSchema.safeParse(request.body ?? {});
      if (!parsed.success) return reply.status(400).send({ error: parsed.error.flatten() });
      try {
        const r = await revokeGuardianLink(request.user.institutionId, actor(request), id, parsed.data.reason);
        if (!r.ok) return reply.status(r.status).send({ error: r.error });
        return reply.send(r.alreadyRevoked ? { revoked: true, alreadyRevoked: true } : { revoked: true });
      } catch (err) {
        request.log.error({ errClass: err instanceof Error ? err.name : "unknown" }, "revoke guardian link failed");
        return reply.status(500).send({ error: "Failed to revoke" });
      }
    },
  );

  app.post(
    "/links/:id/resend-invite",
    { preHandler: [requirePermission("guardians.links.manage"), gate] },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const { institutionId, userId: actorId } = request.user;
      if (typeof id !== "string" || id.length < 1 || id.length > 64) {
        return reply.status(404).send({ error: "Link not found" });
      }
      if (!enforce(limiters.inviteAdmin, actorId, reply)) return reply;
      try {
        const link = await withTenant(institutionId, (tx) =>
          tx.guardianLink.findFirst({
            where: { id, institutionId },
            select: {
              status: true,
              guardianUserId: true,
              guardian: { select: { email: true, passwordHash: true, accountStatus: true } },
            },
          }),
        );
        if (!link) return reply.status(404).send({ error: "Link not found" });
        if (link.status !== "ACTIVE") {
          return reply.status(409).send({ code: "LINK_NOT_ACTIVE", error: "This link is no longer active." });
        }
        if (link.guardian.passwordHash != null) {
          return reply.status(409).send({
            code: "ALREADY_ACTIVATED",
            error: "This account already has a password. The user can use Forgot password.",
          });
        }
        if (link.guardian.accountStatus !== "ACTIVE") {
          return reply.status(409).send({ code: "ACCOUNT_NOT_ACTIVE", error: "This account is not active." });
        }
        const sent = await sendGuardianInvite({
          institutionId,
          userId: link.guardianUserId,
          email: link.guardian.email,
          actorUserId: actorId,
        });
        if (sent.status !== "SENT") {
          request.log.warn({ code: sent.code }, "guardian invite resend not sent");
          if (sent.code === "INELIGIBLE") return reply.status(404).send({ error: "User not found" });
          return reply.status(sent.httpStatus).send({ code: sent.code, error: sent.error });
        }
        await inviteAudit(request, link.guardianUserId, true);
        return reply.send({ sent: true, expiresAt: sent.expiresAt });
      } catch (err) {
        request.log.error({ errClass: err instanceof Error ? err.name : "unknown" }, "guardian invite resend failed");
        return reply.status(500).send({ error: "Failed to send invite" });
      }
    },
  );

  // ─── ADMIN: settings ────────────────────────────────────────────────────────
  app.get("/settings", { preHandler: [requirePermission("guardians.settings.manage"), gate] }, async (request, reply) => {
    const { institutionId } = request.user;
    try {
      const row = await withTenant(institutionId, (tx) =>
        tx.guardianSettings.findUnique({ where: { institutionId }, select: { shareAdultMovements: true, updatedAt: true } }),
      );
      return reply.send({ shareAdultMovements: row?.shareAdultMovements === true, updatedAt: row?.updatedAt ?? null });
    } catch (err) {
      request.log.error({ errClass: err instanceof Error ? err.name : "unknown" }, "guardian settings read failed");
      return reply.status(500).send({ error: "Failed to load" });
    }
  });

  app.put("/settings", { preHandler: [requirePermission("guardians.settings.manage"), gate] }, async (request, reply) => {
    const parsed = guardianSettingsSchema.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ error: parsed.error.flatten() });
    try {
      const r = await updateGuardianSettings(request.user.institutionId, actor(request), parsed.data.shareAdultMovements);
      summaryCache.delete(request.user.institutionId);
      return reply.send(r);
    } catch (err) {
      request.log.error({ errClass: err instanceof Error ? err.name : "unknown" }, "guardian settings update failed");
      return reply.status(500).send({ error: "Failed to update settings" });
    }
  });

  // ─── STUDENT: who is linked to me ───────────────────────────────────────────
  app.get("/me/guardians", { preHandler: [requirePermission("guardians.links.view_own"), gate] }, async (request, reply) => {
    const { institutionId, userId } = request.user;
    try {
      const out = await withTenant(institutionId, async (tx) => {
        const student = await getStudentInTenant(userId, institutionId, tx);
        if (!student) return null;
        const cfg = await loadSharingConfig(tx, institutionId);
        const decision = decideSharing({
          dob: student.dob,
          now: new Date(),
          tz: cfg.tz,
          shareAdultMovements: cfg.shareAdultMovements,
        });
        const links = await tx.guardianLink.findMany({
          where: { institutionId, studentId: student.id, status: "ACTIVE" },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          select: {
            relationship: true,
            guardian: { select: { email: true, passwordHash: true, guardianProfile: { select: { name: true } } } },
          },
        });
        return {
          shared: decision.share,
          basis: decision.basis,
          guardians: links.map((l) => ({
            name: l.guardian.guardianProfile?.name ?? "Guardian",
            relationship: l.relationship,
            maskedEmail: maskEmail(l.guardian.email),
            activated: l.guardian.passwordHash != null,
          })),
        };
      });
      if (!out) return reply.status(404).send({ error: "Student profile not found" });
      return reply.send(out);
    } catch (err) {
      request.log.error({ errClass: err instanceof Error ? err.name : "unknown" }, "student guardians read failed");
      return reply.status(500).send({ error: "Failed to load" });
    }
  });

  // ─── GUARDIAN: portal reads ─────────────────────────────────────────────────
  app.get("/me/children", { preHandler: [requirePermission("guardians.view_own"), gate] }, async (request, reply) => {
    const { institutionId, userId } = request.user;
    try {
      const out = await withTenant(institutionId, async (tx) => {
        const now = new Date();
        const links = await tx.guardianLink.findMany({
          where: { institutionId, guardianUserId: userId, status: "ACTIVE", guardian: { accountStatus: "ACTIVE" } },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          select: {
            relationship: true,
            student: { select: { id: true, name: true, dob: true, status: true, institutionId: true } },
          },
        });
        const cfg = await loadSharingConfig(tx, institutionId);
        const rows = links
          .filter((l) => l.student.institutionId === institutionId)
          .map((l) => {
            const enrolled = isEnrolledStatus(l.student.status);
            const decision = decideSharing({
              dob: l.student.dob,
              now,
              tz: cfg.tz,
              shareAdultMovements: cfg.shareAdultMovements,
            });
            return {
              student: { id: l.student.id, name: l.student.name },
              relationship: l.relationship,
              enrolled,
              share: enrolled && decision.share,
            };
          });
        const visible = rows.filter((r) => r.share).map((r) => r.student.id);
        const [passes, grace] = visible.length
          ? await Promise.all([loadStatePasses(tx, institutionId, visible, now), loadGraceMinutes(tx, institutionId)])
          : [new Map(), 0];
        return rows.map((r) => {
          const item: ReturnType<typeof childCore> & { state?: string } = childCore(r);
          if (r.share) item.state = deriveChildState(passes.get(r.student.id) ?? [], now, grace).state;
          return item;
        });
      });
      return reply.send(out);
    } catch (err) {
      request.log.error({ errClass: err instanceof Error ? err.name : "unknown" }, "guardian children read failed");
      return reply.status(500).send({ error: "Failed to load" });
    }
  });

  app.get(
    "/me/children/:studentId",
    { preHandler: [requirePermission("guardians.view_own"), gate] },
    async (request, reply) => {
      const { institutionId, userId } = request.user;
      const { studentId } = request.params as { studentId: string };
      if (typeof studentId !== "string" || studentId.length < 1 || studentId.length > 64) {
        return reply.status(404).send({ error: GUARDIAN_NOT_FOUND });
      }
      try {
        const out = await withTenant(institutionId, async (tx) => {
          const access = await loadChildForGuardian(tx, { guardianUserId: userId, institutionId, studentId });
          if (!access) return null;
          const child = childCore(access);
          if (!access.share) return { child };
          const [passes, grace, movements] = await Promise.all([
            loadStatePasses(tx, institutionId, [studentId], access.now),
            loadGraceMinutes(tx, institutionId),
            loadMovements(tx, institutionId, studentId, access.now),
          ]);
          const derived = deriveChildState(passes.get(studentId) ?? [], access.now, grace);
          return { child, ...derived, movements };
        });
        if (!out) return reply.status(404).send({ error: GUARDIAN_NOT_FOUND });
        return reply.send(out);
      } catch (err) {
        request.log.error({ errClass: err instanceof Error ? err.name : "unknown" }, "guardian child read failed");
        return reply.status(500).send({ error: "Failed to load" });
      }
    },
  );
}
