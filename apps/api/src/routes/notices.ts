import { createHash, randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { withTenant, type Prisma } from "@campusgate/db";
import {
  NOTICE_ADDRESSABLE_ROLE_KEYS,
  NOTICE_ATTACHMENT_CONTENT_TYPES,
  NOTICE_ATTACHMENT_MAX_BYTES,
  NOTICE_ATTACHMENT_MAX_COUNT,
  NOTICE_MAX_AUDIENCE,
  buildNoticeSnippet,
  checkNoticeDates,
  createNoticeSchema,
  isTypoLevelEdit,
  noticeAudienceOptionsQuerySchema,
  noticeAudienceSchema,
  noticeBoardQuerySchema,
  noticeEffectiveStatus,
  noticeMineQuerySchema,
  noticeRecipientsQuerySchema,
  previewAudienceSchema,
  publishNoticeSchema,
  sanitizeNoticeFilename,
  updateNoticeSchema,
  withdrawNoticeSchema,
  type NoticeAudience,
  type NoticePriority,
  type PermissionKey,
} from "@campusgate/shared";
import { authenticate } from "../middleware/auth.js";
import { can, requireModuleActive, requirePermission } from "../services/authz-engine.js";
import { recordAuditEvent } from "../services/audit.js";
import { runInBackground } from "../services/account-invites.js";
import { getObjectStore, ObjectStoreError } from "../services/documents/storage.js";
import { enforce, limiters } from "../services/rate-limit.js";
import { previewAudience } from "../services/notices/audience.js";
import { publishNotice } from "../services/notices/publish.js";
import {
  assertAudienceInScope,
  hasAnyPostPermission,
  loadPosterScope,
  posterGrant,
  POST_PERMISSION_KEYS,
} from "../services/notices/scope.js";
import { buildNoticeAttachmentKey } from "../services/notices/storage-keys.js";

const MODULE_KEY = "notice_board" as const;
export const NOTICE_URL_TTL_SECONDS = 120;
const VISIBLE_STATUSES = ["PUBLISHING", "PUBLISHED"] as const;

const ROLE_LABELS: Record<string, string> = { ADMIN: "Administration", HOD: "Head of Department", FACULTY: "Faculty" };

type AuditAction =
  | "notices.notice.created"
  | "notices.notice.updated"
  | "notices.notice.scheduled"
  | "notices.notice.unscheduled"
  | "notices.notice.publish_requested"
  | "notices.notice.withdrawn"
  | "notices.attachment.added"
  | "notices.attachment.removed";

function hasMagic(contentType: string, b: Buffer): boolean {
  if (contentType === "application/pdf") return b.subarray(0, 5).toString("latin1") === "%PDF-";
  if (contentType === "image/png")
    return b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  if (contentType === "image/jpeg") return b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
  return false;
}

function storageErr(err: unknown): Record<string, unknown> {
  if (err instanceof ObjectStoreError) return { op: err.op, status: err.status };
  return { message: String((err as Error)?.message ?? err) };
}

function requireAnyPermission(keys: readonly PermissionKey[]) {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    if (!request.auth) return reply.status(401).send({ error: "Unauthorized" });
    if (!keys.some((k) => can(request.auth!, k))) {
      return reply.status(403).send({ error: `Forbidden: missing permission ${keys.join(" or ")}` });
    }
  };
}

const POSTER_OR_MANAGER: readonly PermissionKey[] = [...POST_PERMISSION_KEYS, "notices.manage"];

/** Wire shape of a notice for posters and managers (no lease internals). */
function serializeNotice(n: any, now: Date) {
  return {
    id: n.id,
    title: n.title,
    body: n.body,
    priority: n.priority,
    requiresAck: n.requiresAck,
    pinned: n.pinned,
    status: n.status,
    effectiveStatus: noticeEffectiveStatus(n.status, n.expiresAt, now),
    publishAt: n.publishAt,
    expiresAt: n.expiresAt,
    audience: n.audience,
    posterScope: n.posterScope,
    posterRoleKey: n.posterRoleKey,
    postedByUserId: n.postedByUserId,
    publishedAt: n.publishedAt,
    recipientCount: n.recipientCount,
    failureReason: n.failureReason,
    deliveryIncomplete: n.failureReason !== null && n.status === "PUBLISHING",
    editedAt: n.editedAt,
    editCount: n.editCount,
    withdrawnAt: n.withdrawnAt,
    withdrawReason: n.withdrawReason,
    createdAt: n.createdAt,
    updatedAt: n.updatedAt,
  };
}

export async function noticesRoutes(app: FastifyInstance) {
  app.addHook("preHandler", authenticate);
  const gate = requireModuleActive(MODULE_KEY);

  // Raw bytes for attachment uploads (encapsulated: other routes keep the JSON parser).
  app.addContentTypeParser(
    "application/octet-stream",
    { parseAs: "buffer", bodyLimit: NOTICE_ATTACHMENT_MAX_BYTES + 1024 },
    (_req, body, done) => done(null, body),
  );

  function actor(request: FastifyRequest) {
    return {
      actorUserId: request.user.userId,
      actorRoleKey: request.auth?.roles[0] ?? request.user.role,
      actorMembershipId: request.auth?.membershipId ?? null,
      requestRef: request.id,
    };
  }

  async function audit(
    request: FastifyRequest,
    tx: Prisma.TransactionClient,
    action: AuditAction,
    result: "SUCCESS" | "DENIED",
    noticeId: string | null,
    metadata?: Record<string, unknown>,
  ) {
    await recordAuditEvent(
      {
        action,
        result,
        ...actor(request),
        institutionId: request.user.institutionId,
        resourceType: "Notice",
        resourceId: noticeId,
        metadata,
      },
      tx,
    );
  }

  /** Load a notice with the caller's relationship to it. null means "404". */
  async function loadAccess(tx: Prisma.TransactionClient, request: FastifyRequest, noticeId: string) {
    const { institutionId, userId } = request.user;
    const notice = await tx.notice.findFirst({ where: { id: noticeId, institutionId } });
    if (!notice) return null;
    const recipient = await tx.noticeRecipient.findFirst({ where: { noticeId, userId, institutionId } });
    const isPoster = notice.postedByUserId === userId;
    const isManager = can(request.auth!, "notices.manage");
    return { notice, recipient, isPoster, isManager };
  }

  const notFound = (reply: FastifyReply) => reply.status(404).send({ error: "Notice not found" });

  async function posterName(tx: Prisma.TransactionClient, institutionId: string, userId: string, roleKey: string) {
    const [hod, fac, stu] = await Promise.all([
      tx.hodProfile.findFirst({ where: { userId, institutionId }, select: { name: true } }),
      tx.facultyProfile.findFirst({ where: { userId, institutionId }, select: { name: true } }),
      tx.studentProfile.findFirst({ where: { userId, institutionId }, select: { name: true } }),
    ]);
    return {
      displayName: hod?.name ?? fac?.name ?? stu?.name ?? "Administration",
      roleLabel: ROLE_LABELS[roleKey] ?? roleKey,
    };
  }

  async function unreadCount(tx: Prisma.TransactionClient, institutionId: string, userId: string, now: Date) {
    return tx.noticeRecipient.count({
      where: {
        institutionId,
        userId,
        readAt: null,
        notice: {
          status: { in: [...VISIBLE_STATUSES] },
          snapshotAt: { not: null },
          OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
        },
      },
    });
  }

  // ─── GET / — the board ──────────────────────────────────────────────────────
  app.get("/", { preHandler: [requirePermission("notices.view_own"), gate] }, async (request, reply) => {
    const q = noticeBoardQuerySchema.safeParse(request.query);
    if (!q.success) return reply.status(400).send({ error: q.error.flatten() });
    const { institutionId, userId } = request.user;
    const { filter, includeExpired, page, pageSize } = q.data;
    const now = new Date();
    return withTenant(institutionId, async (tx) => {
      const noticeWhere: Prisma.NoticeWhereInput = {
        status: { in: [...VISIBLE_STATUSES] },
        snapshotAt: { not: null },
        ...(includeExpired ? {} : { OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] }),
        ...(filter === "pinned" ? { pinned: true } : {}),
        ...(filter === "ack_pending" ? { requiresAck: true } : {}),
      };
      const where: Prisma.NoticeRecipientWhereInput = {
        institutionId,
        userId,
        notice: noticeWhere,
        ...(filter === "unread" ? { readAt: null } : {}),
        ...(filter === "ack_pending" ? { ackAt: null } : {}),
      };
      const [total, rows, unread] = await Promise.all([
        tx.noticeRecipient.count({ where }),
        tx.noticeRecipient.findMany({
          where,
          orderBy: [{ notice: { pinned: "desc" } }, { notice: { publishedAt: "desc" } }, { id: "asc" }],
          skip: (page - 1) * pageSize,
          take: pageSize,
          include: {
            notice: {
              select: {
                id: true,
                title: true,
                body: true,
                priority: true,
                pinned: true,
                requiresAck: true,
                status: true,
                expiresAt: true,
                publishedAt: true,
                editedAt: true,
                posterRoleKey: true,
                _count: { select: { attachments: { where: { removedAt: null } } } },
              },
            },
          },
        }),
        unreadCount(tx, institutionId, userId, now),
      ]);
      return {
        items: rows.map((r) => ({
          id: r.notice.id,
          title: r.notice.title,
          snippet: buildNoticeSnippet(r.notice.body, 160),
          priority: r.notice.priority,
          pinned: r.notice.pinned,
          requiresAck: r.notice.requiresAck,
          effectiveStatus: noticeEffectiveStatus(r.notice.status, r.notice.expiresAt, now),
          expiresAt: r.notice.expiresAt,
          publishedAt: r.notice.publishedAt,
          editedAt: r.notice.editedAt,
          posterRoleKey: r.notice.posterRoleKey,
          attachmentCount: r.notice._count.attachments,
          readAt: r.readAt,
          ackAt: r.ackAt,
        })),
        total,
        page,
        pageSize,
        unreadCount: unread,
      };
    });
  });

  // ─── GET /mine — notices the caller posted ──────────────────────────────────
  app.get("/mine", { preHandler: [requireAnyPermission(POSTER_OR_MANAGER), gate] }, async (request, reply) => {
    const q = noticeMineQuerySchema.safeParse(request.query);
    if (!q.success) return reply.status(400).send({ error: q.error.flatten() });
    const { institutionId, userId } = request.user;
    const { page, pageSize } = q.data;
    const all = q.data.scope === "all" && can(request.auth!, "notices.manage");
    const now = new Date();
    return withTenant(institutionId, async (tx) => {
      const where: Prisma.NoticeWhereInput = { institutionId, ...(all ? {} : { postedByUserId: userId }) };
      const [total, rows] = await Promise.all([
        tx.notice.count({ where }),
        tx.notice.findMany({
          where,
          orderBy: [{ createdAt: "desc" }, { id: "asc" }],
          skip: (page - 1) * pageSize,
          take: pageSize,
        }),
      ]);
      const ids = rows.map((r) => r.id);
      const [read, acked] =
        ids.length === 0
          ? [[], []]
          : await Promise.all([
              tx.noticeRecipient.groupBy({ by: ["noticeId"], where: { noticeId: { in: ids }, readAt: { not: null } }, _count: { _all: true } }),
              tx.noticeRecipient.groupBy({ by: ["noticeId"], where: { noticeId: { in: ids }, ackAt: { not: null } }, _count: { _all: true } }),
            ]);
      const readBy = new Map(read.map((g) => [g.noticeId, g._count._all]));
      const ackBy = new Map(acked.map((g) => [g.noticeId, g._count._all]));
      return {
        items: rows.map((n) => ({
          ...serializeNotice(n, now),
          body: undefined,
          readCount: readBy.get(n.id) ?? 0,
          ackCount: ackBy.get(n.id) ?? 0,
        })),
        total,
        page,
        pageSize,
      };
    });
  });

  // ─── GET /audience/options — what the caller may target ─────────────────────
  app.get("/audience/options", { preHandler: [requireAnyPermission(POST_PERMISSION_KEYS), gate] }, async (request, reply) => {
    const q = noticeAudienceOptionsQuerySchema.safeParse(request.query);
    if (!q.success) return reply.status(400).send({ error: q.error.flatten() });
    const { institutionId, userId } = request.user;
    const search = q.data.q;
    return withTenant(institutionId, async (tx) => {
      const scope = await loadPosterScope(tx, { userId, institutionId, permissions: request.auth!.permissions });
      const deptFilter: Prisma.ProgramWhereInput = scope.institution
        ? {}
        : scope.departmentId
          ? { departmentId: scope.departmentId }
          : { id: "__none__" };
      const sectionWhere: Prisma.ClassSectionWhereInput = {
        institutionId,
        status: { in: ["PLANNED", "ACTIVE"] },
        ...(scope.institution
          ? {}
          : {
              OR: [
                ...(scope.departmentId ? [{ program: { departmentId: scope.departmentId } }] : []),
                ...(scope.sectionIds ? [{ id: { in: [...scope.sectionIds] } }] : []),
              ],
            }),
        ...(search ? { AND: [{ OR: [{ label: { contains: search, mode: "insensitive" as const } }, { program: { name: { contains: search, mode: "insensitive" as const } } }] }] } : {}),
      };
      if (!scope.institution && !scope.departmentId && !scope.sectionIds) {
        return { institution: false, departments: [], programs: [], sections: [], hostelBuildings: [], transportRoutes: [], roles: [] };
      }
      const [departments, programs, sections, hostelBuildings, transportRoutes] = await Promise.all([
        scope.institution
          ? tx.department.findMany({ where: { institutionId }, select: { id: true, name: true }, orderBy: { name: "asc" } })
          : scope.departmentId
            ? tx.department.findMany({ where: { institutionId, id: scope.departmentId }, select: { id: true, name: true } })
            : Promise.resolve([]),
        scope.institution || scope.departmentId
          ? tx.program.findMany({ where: { institutionId, ...deptFilter }, select: { id: true, name: true, departmentId: true }, orderBy: { name: "asc" } })
          : Promise.resolve([]),
        tx.classSection.findMany({
          where: sectionWhere,
          select: { id: true, label: true, programId: true, program: { select: { name: true } } },
          orderBy: [{ createdAt: "desc" }],
          take: 500,
        }),
        scope.institution
          ? tx.hostelBuilding.findMany({ where: { institutionId }, select: { id: true, name: true }, orderBy: { name: "asc" } })
          : Promise.resolve([]),
        scope.institution
          ? tx.transportRoute.findMany({ where: { institutionId }, select: { id: true, name: true }, orderBy: { name: "asc" } })
          : Promise.resolve([]),
      ]);
      return {
        institution: scope.institution,
        departments,
        programs,
        sections: sections.map((s) => ({ id: s.id, label: s.label, programId: s.programId, programName: s.program.name })),
        hostelBuildings,
        transportRoutes,
        roles: scope.institution ? NOTICE_ADDRESSABLE_ROLE_KEYS : [],
      };
    });
  });

  // ─── POST /audience/preview ─────────────────────────────────────────────────
  app.post("/audience/preview", { preHandler: [requireAnyPermission(POST_PERMISSION_KEYS), gate] }, async (request, reply) => {
    const body = previewAudienceSchema.safeParse(request.body);
    if (!body.success) return reply.status(400).send({ error: body.error.flatten() });
    if (!enforce(limiters.noticePreview, request.user.userId, reply)) return;
    const { institutionId, userId } = request.user;
    const result = await withTenant(institutionId, async (tx) => {
      const scope = await loadPosterScope(tx, { userId, institutionId, permissions: request.auth!.permissions });
      const check = await assertAudienceInScope(tx, institutionId, scope, body.data.audience, body.data.priority);
      if (!check.ok) return { deny: check };
      return { preview: await previewAudience(tx, institutionId, body.data.audience) };
    });
    if ("deny" in result) return reply.status(result.deny!.status).send({ error: result.deny!.message });
    return { ...result.preview, max: NOTICE_MAX_AUDIENCE, overLimit: result.preview.total > NOTICE_MAX_AUDIENCE };
  });

  // ─── POST / — create a draft ────────────────────────────────────────────────
  app.post("/", { preHandler: [requireAnyPermission(POST_PERMISSION_KEYS), gate] }, async (request, reply) => {
    const body = createNoticeSchema.safeParse(request.body);
    if (!body.success) return reply.status(400).send({ error: body.error.flatten() });
    const input = body.data;
    const publishAt = input.publishAt ? new Date(input.publishAt) : null;
    const expiresAt = input.expiresAt ? new Date(input.expiresAt) : null;
    if (publishAt && expiresAt && expiresAt <= publishAt) {
      return reply.status(400).send({ error: "expiresAt must be after publishAt" });
    }
    const { institutionId, userId } = request.user;
    const out = await withTenant(institutionId, async (tx) => {
      const scope = await loadPosterScope(tx, { userId, institutionId, permissions: request.auth!.permissions });
      const check = await assertAudienceInScope(tx, institutionId, scope, input.audience, input.priority);
      if (!check.ok) {
        await audit(request, tx, "notices.notice.created", "DENIED", null, { reason: check.message });
        return { deny: check };
      }
      const grant = posterGrant(scope)!;
      const created = await tx.notice.create({
        data: {
          institutionId,
          title: input.title,
          body: input.body,
          priority: input.priority,
          requiresAck: input.requiresAck,
          pinned: input.priority === "EMERGENCY" ? true : input.pinned,
          publishAt,
          expiresAt,
          audience: input.audience as unknown as Prisma.InputJsonValue,
          posterScope: grant.posterScope,
          posterRoleKey: grant.posterRoleKey,
          postedByUserId: userId,
        },
      });
      await audit(request, tx, "notices.notice.created", "SUCCESS", created.id, { priority: created.priority });
      return { notice: created };
    });
    if ("deny" in out) return reply.status(out.deny!.status).send({ error: out.deny!.message });
    return reply.status(201).send(serializeNotice(out.notice, new Date()));
  });

  // ─── GET /:id — detail ──────────────────────────────────────────────────────
  app.get("/:id", { preHandler: [requirePermission("notices.view_own"), gate] }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const { institutionId } = request.user;
    const now = new Date();
    const out = await withTenant(institutionId, async (tx) => {
      const acc = await loadAccess(tx, request, id);
      if (!acc) return null;
      const { notice, recipient, isPoster, isManager } = acc;
      const privileged = isPoster || isManager;
      const recipientVisible = !!recipient && notice.snapshotAt !== null;
      if (!privileged && !recipientVisible) return null;
      if (notice.status === "WITHDRAWN" && !privileged) {
        return { stub: { id: notice.id, status: "WITHDRAWN", effectiveStatus: "WITHDRAWN", withdrawn: true } };
      }
      const [attachments, poster] = await Promise.all([
        tx.noticeAttachment.findMany({
          where: { noticeId: id, institutionId, removedAt: null },
          select: { id: true, filename: true, contentType: true, sizeBytes: true },
          orderBy: { createdAt: "asc" },
        }),
        posterName(tx, institutionId, notice.postedByUserId, notice.posterRoleKey),
      ]);
      const base = privileged
        ? serializeNotice(notice, now)
        : {
            id: notice.id,
            title: notice.title,
            body: notice.body,
            priority: notice.priority,
            requiresAck: notice.requiresAck,
            pinned: notice.pinned,
            status: notice.status,
            effectiveStatus: noticeEffectiveStatus(notice.status, notice.expiresAt, now),
            expiresAt: notice.expiresAt,
            publishedAt: notice.publishedAt,
            editedAt: notice.editedAt,
            posterRoleKey: notice.posterRoleKey,
          };
      return {
        detail: {
          ...base,
          attachments,
          postedBy: poster,
          myState: recipient ? { readAt: recipient.readAt, ackAt: recipient.ackAt } : null,
          canEdit: isPoster || isManager,
          canViewStats: (isPoster && can(request.auth!, "notices.stats.view")) || isManager,
          isPoster,
        },
      };
    });
    if (!out) return notFound(reply);
    return "stub" in out ? out.stub : out.detail;
  });

  // ─── PATCH /:id ─────────────────────────────────────────────────────────────
  app.patch("/:id", { preHandler: [requirePermission("notices.view_own"), gate] }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const body = updateNoticeSchema.safeParse(request.body);
    if (!body.success) return reply.status(400).send({ error: body.error.flatten() });
    const input = body.data;
    const { institutionId, userId } = request.user;
    const now = new Date();

    type R = { status: number; error: string } | { notice: any };
    const out = await withTenant(institutionId, async (tx): Promise<R | null> => {
      const acc = await loadAccess(tx, request, id);
      if (!acc || (!acc.isPoster && !acc.isManager)) return null;
      const { notice, isPoster } = acc;
      const posterMayEdit = isPoster && hasAnyPostPermission(request.auth!.permissions);
      const managerOnly = !posterMayEdit;
      const keys = Object.keys(input);
      if (managerOnly && keys.some((k) => k !== "pinned" && k !== "expiresAt")) {
        return { status: 403, error: "Managers may only change pinned and expiresAt" };
      }
      if (notice.status === "WITHDRAWN") return { status: 409, error: "Notice is withdrawn" };
      if (notice.status === "PUBLISHING") return { status: 409, error: "Notice is being published" };

      const nextExpires = input.expiresAt === undefined ? notice.expiresAt : input.expiresAt ? new Date(input.expiresAt) : null;
      const draftLike = notice.status === "DRAFT" || notice.status === "SCHEDULED";
      const data: Prisma.NoticeUpdateManyMutationInput = {};

      if (draftLike) {
        const nextPublishAt = input.publishAt === undefined ? notice.publishAt : input.publishAt ? new Date(input.publishAt) : null;
        if (nextPublishAt && nextExpires && nextExpires <= nextPublishAt) {
          return { status: 400, error: "expiresAt must be after publishAt" };
        }
        if (notice.status === "SCHEDULED") {
          if (input.publishAt === null) return { status: 400, error: "Use unschedule to clear the publish time" };
          if (input.publishAt !== undefined || input.expiresAt !== undefined) {
            const chk = checkNoticeDates(now, nextPublishAt, nextExpires);
            if (!chk.ok) return { status: chk.status, error: chk.message };
            if (chk.mode !== "schedule") return { status: 400, error: "publishAt must be more than 60 seconds ahead" };
          }
        }
        const nextPriority = (input.priority ?? notice.priority) as NoticePriority;
        if (posterMayEdit && (input.audience !== undefined || input.priority !== undefined)) {
          const audience = (input.audience ?? notice.audience) as NoticeAudience;
          const scope = await loadPosterScope(tx, { userId, institutionId, permissions: request.auth!.permissions });
          const check = await assertAudienceInScope(tx, institutionId, scope, audience, nextPriority);
          if (!check.ok) {
            await audit(request, tx, "notices.notice.updated", "DENIED", id, { reason: check.message });
            return { status: check.status, error: check.message };
          }
        }
        if (input.title !== undefined) data.title = input.title;
        if (input.body !== undefined) data.body = input.body;
        if (input.priority !== undefined) data.priority = input.priority;
        if (input.requiresAck !== undefined) data.requiresAck = input.requiresAck;
        if (input.pinned !== undefined) data.pinned = input.pinned;
        if (nextPriority === "EMERGENCY") data.pinned = true;
        if (input.publishAt !== undefined) data.publishAt = nextPublishAt;
        if (input.expiresAt !== undefined) data.expiresAt = nextExpires;
        if (input.audience !== undefined) data.audience = input.audience as unknown as Prisma.InputJsonValue;
        data.failureReason = null;
        const r = await tx.notice.updateMany({
          where: { id, institutionId, status: { in: ["DRAFT", "SCHEDULED"] } },
          data,
        });
        if (r.count !== 1) return { status: 409, error: "Notice changed state; reload and try again" };
      } else {
        // PUBLISHED: typo-level title/body, pin and expiry only.
        if (posterMayEdit && keys.some((k) => !["title", "body", "pinned", "expiresAt"].includes(k))) {
          return { status: 409, error: "Only title, body, pin and expiry can change after publishing; withdraw and repost" };
        }
        const contentChange =
          (input.title !== undefined && input.title !== notice.title) || (input.body !== undefined && input.body !== notice.body);
        if (contentChange) {
          if (input.title !== undefined && !isTypoLevelEdit(notice.title, input.title)) {
            return { status: 409, error: "Edit too large; withdraw and repost" };
          }
          if (input.body !== undefined && !isTypoLevelEdit(notice.body, input.body)) {
            return { status: 409, error: "Edit too large; withdraw and repost" };
          }
          const acked = await tx.noticeRecipient.count({ where: { noticeId: id, ackAt: { not: null } } });
          if (acked > 0) return { status: 409, error: "Notice already acknowledged; withdraw and repost" };
          if (input.title !== undefined) data.title = input.title;
          if (input.body !== undefined) data.body = input.body;
          data.editedAt = now;
          data.editCount = { increment: 1 };
        }
        if (input.pinned !== undefined) data.pinned = input.pinned;
        if (input.expiresAt !== undefined) data.expiresAt = nextExpires;
        const r = await tx.notice.updateMany({ where: { id, institutionId, status: "PUBLISHED" }, data });
        if (r.count !== 1) return { status: 409, error: "Notice changed state; reload and try again" };
      }
      await audit(request, tx, "notices.notice.updated", "SUCCESS", id, {
        fields: keys.join(","),
        titleLengthOld: notice.title.length,
        bodyLengthOld: notice.body.length,
        bodyLengthNew: input.body?.length ?? notice.body.length,
      });
      return { notice: await tx.notice.findFirst({ where: { id, institutionId } }) };
    });
    if (!out) return notFound(reply);
    if ("error" in out) return reply.status(out.status!).send({ error: out.error });
    return serializeNotice(out.notice, now);
  });

  // ─── POST /:id/publish ──────────────────────────────────────────────────────
  app.post("/:id/publish", { preHandler: [requireAnyPermission(POST_PERMISSION_KEYS), gate] }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const body = publishNoticeSchema.safeParse(request.body ?? {});
    if (!body.success) return reply.status(400).send({ error: body.error.flatten() });
    if (!enforce(limiters.noticePublish, request.user.userId, reply)) return;
    const { institutionId, userId } = request.user;
    const requestedAt = body.data.publishAt ? new Date(body.data.publishAt) : null;

    type R =
      | { status: number; error: string }
      | { done: { status: string }; http: 200 }
      | { claim: string };
    const out = await withTenant(institutionId, async (tx): Promise<R | null> => {
      const notice = await tx.notice.findFirst({ where: { id, institutionId, postedByUserId: userId } });
      if (!notice) return null;
      if (notice.status === "PUBLISHING" || notice.status === "PUBLISHED") return { done: { status: notice.status }, http: 200 };
      if (notice.status === "WITHDRAWN") return { status: 409, error: "Notice is withdrawn" };

      const now = new Date();
      const dates = checkNoticeDates(now, requestedAt, notice.expiresAt);
      if (!dates.ok) return { status: dates.status, error: dates.message };

      const scope = await loadPosterScope(tx, { userId, institutionId, permissions: request.auth!.permissions });
      const audience = noticeAudienceSchema.safeParse(notice.audience);
      if (!audience.success) return { status: 400, error: "Stored audience is invalid" };
      const check = await assertAudienceInScope(tx, institutionId, scope, audience.data, notice.priority);
      if (!check.ok) {
        await audit(request, tx, "notices.notice.publish_requested", "DENIED", id, { reason: check.message });
        return { status: check.status, error: check.message };
      }
      const preview = await previewAudience(tx, institutionId, audience.data);
      if (preview.total === 0) return { status: 422, error: "Audience has no recipients" };
      if (preview.total > NOTICE_MAX_AUDIENCE) {
        return { status: 422, error: `Audience has ${preview.total} recipients; the limit is ${NOTICE_MAX_AUDIENCE}. Narrow the audience.` };
      }

      if (dates.mode === "schedule" && requestedAt) {
        const r = await tx.notice.updateMany({
          where: { id, institutionId, postedByUserId: userId, status: { in: ["DRAFT", "SCHEDULED"] } },
          data: { status: "SCHEDULED", publishAt: requestedAt, failureReason: null },
        });
        if (r.count !== 1) return { status: 409, error: "Notice changed state; reload and try again" };
        await audit(request, tx, "notices.notice.scheduled", "SUCCESS", id, { recipients: preview.total });
        return { done: { status: "SCHEDULED" }, http: 200 };
      }

      const token = randomUUID();
      const r = await tx.notice.updateMany({
        where: { id, institutionId, postedByUserId: userId, status: { in: ["DRAFT", "SCHEDULED"] } },
        data: {
          status: "PUBLISHING",
          publishClaimedAt: now,
          publishClaimToken: token,
          publishAt: null, // F2: a stored draft publishAt is never used implicitly
          failureReason: null,
        },
      });
      if (r.count !== 1) {
        const cur = await tx.notice.findFirst({ where: { id, institutionId }, select: { status: true } });
        return { done: { status: cur?.status ?? "PUBLISHING" }, http: 200 };
      }
      await audit(request, tx, "notices.notice.publish_requested", "SUCCESS", id, { recipients: preview.total });
      return { claim: token };
    });
    if (!out) return notFound(reply);
    if ("error" in out) return reply.status(out.status!).send({ error: out.error });
    if ("done" in out) return reply.status(200).send(out.done);
    runInBackground(publishNotice(institutionId, id, out.claim), (err) =>
      request.log.error({ err: String((err as Error)?.message ?? err), noticeId: id }, "notices: publish failed"),
    );
    return reply.status(202).send({ status: "PUBLISHING" });
  });

  // ─── POST /:id/unschedule ───────────────────────────────────────────────────
  app.post("/:id/unschedule", { preHandler: [requireAnyPermission(POST_PERMISSION_KEYS), gate] }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const { institutionId, userId } = request.user;
    const out = await withTenant(institutionId, async (tx) => {
      const notice = await tx.notice.findFirst({ where: { id, institutionId, postedByUserId: userId }, select: { id: true } });
      if (!notice) return null;
      const r = await tx.notice.updateMany({
        where: { id, institutionId, postedByUserId: userId, status: "SCHEDULED" },
        data: { status: "DRAFT" },
      });
      if (r.count !== 1) return { conflict: true as const };
      await audit(request, tx, "notices.notice.unscheduled", "SUCCESS", id);
      return { ok: true as const };
    });
    if (!out) return notFound(reply);
    if ("conflict" in out) return reply.status(409).send({ error: "Notice is not scheduled" });
    return { status: "DRAFT" };
  });

  // ─── POST /:id/withdraw ─────────────────────────────────────────────────────
  app.post("/:id/withdraw", { preHandler: [requireAnyPermission(POSTER_OR_MANAGER), gate] }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const body = withdrawNoticeSchema.safeParse(request.body ?? {});
    if (!body.success) return reply.status(400).send({ error: body.error.flatten() });
    const { institutionId, userId } = request.user;
    const out = await withTenant(institutionId, async (tx) => {
      const acc = await loadAccess(tx, request, id);
      if (!acc || (!acc.isPoster && !acc.isManager)) return null;
      if (acc.notice.status === "WITHDRAWN") return { status: "WITHDRAWN" };
      const r = await tx.notice.updateMany({
        where: { id, institutionId, status: { not: "WITHDRAWN" } },
        data: {
          status: "WITHDRAWN",
          withdrawnAt: new Date(),
          withdrawnByUserId: userId,
          withdrawReason: body.data.reason ?? null,
          publishClaimToken: null,
        },
      });
      if (r.count === 1) await audit(request, tx, "notices.notice.withdrawn", "SUCCESS", id, { reason: body.data.reason ?? null });
      return { status: "WITHDRAWN" };
    });
    if (!out) return notFound(reply);
    return out;
  });

  // ─── POST /:id/read ─────────────────────────────────────────────────────────
  app.post("/:id/read", { preHandler: [requirePermission("notices.view_own"), gate] }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const { institutionId, userId } = request.user;
    const out = await withTenant(institutionId, async (tx) => {
      const row = await tx.noticeRecipient.findFirst({ where: { noticeId: id, userId, institutionId } });
      if (!row) return null;
      const now = new Date();
      let readAt = row.readAt;
      if (!readAt) {
        const r = await tx.noticeRecipient.updateMany({ where: { id: row.id, readAt: null }, data: { readAt: now } });
        readAt = r.count === 1 ? now : (await tx.noticeRecipient.findFirst({ where: { id: row.id }, select: { readAt: true } }))?.readAt ?? now;
      }
      if (row.notificationId) {
        await tx.notification.updateMany({
          where: { id: row.notificationId, userId, institutionId, read: false },
          data: { read: true },
        });
      }
      return { readAt, unreadCount: await unreadCount(tx, institutionId, userId, now) };
    });
    if (!out) return notFound(reply);
    return out;
  });

  // ─── POST /:id/ack ──────────────────────────────────────────────────────────
  app.post("/:id/ack", { preHandler: [requirePermission("notices.view_own"), gate] }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const { institutionId, userId } = request.user;
    const out = await withTenant(institutionId, async (tx) => {
      const row = await tx.noticeRecipient.findFirst({ where: { noticeId: id, userId, institutionId } });
      const notice = row ? await tx.notice.findFirst({ where: { id, institutionId }, select: { requiresAck: true, status: true } }) : null;
      if (!row || !notice) return null;
      if (!notice.requiresAck) return { status: 409, error: "This notice does not require acknowledgement" };
      if (notice.status === "WITHDRAWN") return { status: 409, error: "Notice is withdrawn" };
      const now = new Date();
      let ackAt = row.ackAt;
      if (!ackAt) {
        const r = await tx.noticeRecipient.updateMany({ where: { id: row.id, ackAt: null }, data: { ackAt: now } });
        ackAt = r.count === 1 ? now : (await tx.noticeRecipient.findFirst({ where: { id: row.id }, select: { ackAt: true } }))?.ackAt ?? now;
      }
      if (!row.readAt) await tx.noticeRecipient.updateMany({ where: { id: row.id, readAt: null }, data: { readAt: now } });
      if (row.notificationId) {
        await tx.notification.updateMany({
          where: { id: row.notificationId, userId, institutionId, read: false },
          data: { read: true },
        });
      }
      return { ackAt };
    });
    if (!out) return notFound(reply);
    if ("error" in out) return reply.status(out.status!).send({ error: out.error });
    return out;
  });

  // ─── stats and recipients (poster with stats.view, or manager) ──────────────
  async function loadStatsAccess(tx: Prisma.TransactionClient, request: FastifyRequest, id: string) {
    const acc = await loadAccess(tx, request, id);
    if (!acc) return null;
    const ok = (acc.isPoster && can(request.auth!, "notices.stats.view")) || acc.isManager;
    return ok ? acc : null;
  }

  app.get("/:id/stats", { preHandler: [requirePermission("notices.view_own"), gate] }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const { institutionId } = request.user;
    const out = await withTenant(institutionId, async (tx) => {
      const acc = await loadStatsAccess(tx, request, id);
      if (!acc) return null;
      const [recipients, delivered, read, acknowledged] = await Promise.all([
        tx.noticeRecipient.count({ where: { noticeId: id } }),
        tx.noticeRecipient.count({ where: { noticeId: id, deliveredAt: { not: null } } }),
        tx.noticeRecipient.count({ where: { noticeId: id, readAt: { not: null } } }),
        tx.noticeRecipient.count({ where: { noticeId: id, ackAt: { not: null } } }),
      ]);
      return { recipients, delivered, read, acknowledged, requiresAck: acc.notice.requiresAck, status: acc.notice.status };
    });
    if (!out) return notFound(reply);
    return out;
  });

  app.get("/:id/recipients", { preHandler: [requirePermission("notices.view_own"), gate] }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const q = noticeRecipientsQuerySchema.safeParse(request.query);
    if (!q.success) return reply.status(400).send({ error: q.error.flatten() });
    const { institutionId } = request.user;
    const { status, page, pageSize } = q.data;
    const showEmail = can(request.auth!, "notices.manage");
    const out = await withTenant(institutionId, async (tx) => {
      const acc = await loadStatsAccess(tx, request, id);
      if (!acc) return null;
      const where: Prisma.NoticeRecipientWhereInput = {
        noticeId: id,
        ...(status === "unread" ? { readAt: null } : {}),
        ...(status === "unacked" ? { ackAt: null } : {}),
      };
      const [total, rows] = await Promise.all([
        tx.noticeRecipient.count({ where }),
        tx.noticeRecipient.findMany({
          where,
          orderBy: { id: "asc" },
          skip: (page - 1) * pageSize,
          take: pageSize,
          select: {
            id: true,
            readAt: true,
            ackAt: true,
            deliveredAt: true,
            user: {
              select: {
                email: true,
                studentProfile: { select: { name: true } },
                hodProfile: { select: { name: true } },
                facultyProfile: { select: { name: true } },
              },
            },
          },
        }),
      ]);
      return {
        items: rows.map((r) => ({
          id: r.id,
          displayName: r.user.studentProfile?.name ?? r.user.hodProfile?.name ?? r.user.facultyProfile?.name ?? "Staff member",
          ...(showEmail ? { email: r.user.email } : {}),
          readAt: r.readAt,
          ackAt: r.ackAt,
          deliveredAt: r.deliveredAt,
        })),
        total,
        page,
        pageSize,
      };
    });
    if (!out) return notFound(reply);
    return out;
  });

  // ─── attachments ────────────────────────────────────────────────────────────
  app.post(
    "/:id/attachments",
    { preHandler: [requireAnyPermission(POST_PERMISSION_KEYS), gate], bodyLimit: NOTICE_ATTACHMENT_MAX_BYTES + 1024 },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      if (!enforce(limiters.noticeUpload, request.user.userId, reply)) return;
      const rawName = request.headers["x-filename"];
      const contentType = request.headers["x-contenttype"];
      if (typeof rawName !== "string" || !rawName) return reply.status(400).send({ error: "x-filename header is required" });
      let decoded = rawName;
      try {
        decoded = decodeURIComponent(rawName);
      } catch {
        /* keep the raw value */
      }
      const filename = sanitizeNoticeFilename(decoded);
      if (!filename) return reply.status(400).send({ error: "x-filename header is invalid" });
      if (typeof contentType !== "string" || !(NOTICE_ATTACHMENT_CONTENT_TYPES as readonly string[]).includes(contentType)) {
        return reply.status(415).send({ error: "Only PDF, PNG and JPEG attachments are allowed" });
      }
      const bytes = request.body;
      if (!Buffer.isBuffer(bytes) || bytes.length === 0) return reply.status(400).send({ error: "File bytes are required" });
      if (bytes.length > NOTICE_ATTACHMENT_MAX_BYTES) return reply.status(413).send({ error: "File too large" });
      if (!hasMagic(contentType, bytes)) return reply.status(415).send({ error: "File content does not match its type" });

      const { institutionId, userId } = request.user;
      const pre = await withTenant(institutionId, async (tx) => {
        const n = await tx.notice.findFirst({ where: { id, institutionId, postedByUserId: userId }, select: { status: true } });
        if (!n) return null;
        if (n.status !== "DRAFT" && n.status !== "SCHEDULED") return { status: 409, error: "Attachments can only change on a draft or scheduled notice" };
        const live = await tx.noticeAttachment.count({ where: { noticeId: id, institutionId, removedAt: null } });
        if (live >= NOTICE_ATTACHMENT_MAX_COUNT) return { status: 409, error: `At most ${NOTICE_ATTACHMENT_MAX_COUNT} attachments per notice` };
        return { ok: true as const };
      });
      if (!pre) return notFound(reply);
      if ("error" in pre) return reply.status(pre.status!).send({ error: pre.error });

      const attachmentId = randomUUID();
      const storageKey = buildNoticeAttachmentKey(institutionId, id, attachmentId);
      try {
        await getObjectStore().putObject({ key: storageKey, body: bytes, contentType });
      } catch (err) {
        request.log.error({ err: storageErr(err), key: storageKey }, "notices: putObject failed");
        return reply.status(502).send({ error: "Storage write failed" });
      }
      try {
        const out = await withTenant(institutionId, async (tx) => {
          const touched = await tx.notice.updateMany({
            where: { id, institutionId, postedByUserId: userId, status: { in: ["DRAFT", "SCHEDULED"] } },
            data: { updatedAt: new Date() },
          });
          if (touched.count !== 1) return { status: 409, error: "Notice changed state; reload and try again" };
          const live = await tx.noticeAttachment.count({ where: { noticeId: id, institutionId, removedAt: null } });
          if (live >= NOTICE_ATTACHMENT_MAX_COUNT) return { status: 409, error: `At most ${NOTICE_ATTACHMENT_MAX_COUNT} attachments per notice` };
          const row = await tx.noticeAttachment.create({
            data: {
              id: attachmentId,
              institutionId,
              noticeId: id,
              filename,
              contentType,
              sizeBytes: bytes.length,
              checksumSha256: createHash("sha256").update(bytes).digest("hex"),
              storageKey,
              uploadedByUserId: userId,
            },
            select: { id: true, filename: true, contentType: true, sizeBytes: true },
          });
          await audit(request, tx, "notices.attachment.added", "SUCCESS", id, { attachmentId, sizeBytes: bytes.length });
          return { row };
        });
        if ("error" in out) {
          await getObjectStore().deleteObject(storageKey).catch(() => undefined);
          return reply.status(out.status!).send({ error: out.error });
        }
        return reply.status(201).send(out.row);
      } catch (err) {
        request.log.error({ err: storageErr(err), key: storageKey }, "notices: attachment commit failed");
        await getObjectStore().deleteObject(storageKey).catch(() => undefined); // compensate the orphan blob
        return reply.status(500).send({ error: "Attachment could not be saved" });
      }
    },
  );

  app.delete("/:id/attachments/:attId", { preHandler: [requireAnyPermission(POST_PERMISSION_KEYS), gate] }, async (request, reply) => {
    const { id, attId } = request.params as { id: string; attId: string };
    const { institutionId, userId } = request.user;
    const out = await withTenant(institutionId, async (tx) => {
      const n = await tx.notice.findFirst({ where: { id, institutionId, postedByUserId: userId }, select: { id: true } });
      if (!n) return null;
      const touched = await tx.notice.updateMany({
        where: { id, institutionId, postedByUserId: userId, status: { in: ["DRAFT", "SCHEDULED"] } },
        data: { updatedAt: new Date() },
      });
      if (touched.count !== 1) return { status: 409, error: "Attachments can only change on a draft or scheduled notice" };
      const att = await tx.noticeAttachment.findFirst({ where: { id: attId, noticeId: id, institutionId, removedAt: null }, select: { storageKey: true } });
      if (!att) return null;
      await tx.noticeAttachment.updateMany({ where: { id: attId, removedAt: null }, data: { removedAt: new Date() } });
      await audit(request, tx, "notices.attachment.removed", "SUCCESS", id, { attachmentId: attId });
      return { key: att.storageKey };
    });
    if (!out) return notFound(reply);
    if ("error" in out) return reply.status(out.status!).send({ error: out.error });
    getObjectStore().deleteObject(out.key).catch(() => undefined); // best effort
    return reply.status(204).send();
  });

  app.get("/:id/attachments/:attId/url", { preHandler: [requirePermission("notices.view_own"), gate] }, async (request, reply) => {
    const { id, attId } = request.params as { id: string; attId: string };
    const { institutionId } = request.user;
    const found = await withTenant(institutionId, async (tx) => {
      const acc = await loadAccess(tx, request, id);
      if (!acc) return null;
      const privileged = acc.isPoster || acc.isManager;
      const recipientOk = !!acc.recipient && acc.notice.snapshotAt !== null && acc.notice.status !== "WITHDRAWN";
      if (!privileged && !recipientOk) return null;
      return tx.noticeAttachment.findFirst({
        where: { id: attId, noticeId: id, institutionId, removedAt: null },
        select: { storageKey: true, filename: true },
      });
    });
    if (!found) return notFound(reply);
    try {
      const signed = await getObjectStore().getSignedDownloadUrl(found.storageKey, NOTICE_URL_TTL_SECONDS);
      return { url: signed.url, expiresAt: signed.expiresAt, filename: found.filename };
    } catch (err) {
      request.log.error({ err: storageErr(err), key: found.storageKey }, "notices: signed URL failed");
      if (err instanceof ObjectStoreError && err.status === 404) return reply.status(404).send({ error: "Attachment not found" });
      return reply.status(502).send({ error: "Storage unavailable" });
    }
  });
}
