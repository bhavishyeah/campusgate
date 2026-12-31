import { withTenant, type Prisma } from "@campusgate/db";
import {
  NOTICE_MAX_AUDIENCE,
  buildNoticeSnippet,
  noticeAudienceSchema,
  type NoticePriority,
} from "@campusgate/shared";
import { recordAuditEvent } from "../audit.js";
import { notifyUsers, type DeliveryEvent, type NotifyOptions } from "../notifications.js";
import { resolveAudience } from "./audience.js";
import { assertAudienceInScope, loadPosterPermissions, loadPosterScope } from "./scope.js";

/** Recipients written per createMany call in the snapshot. */
export const SNAPSHOT_CHUNK = 2000;
/** Recipients notified per fan-out transaction. */
export const FANOUT_CHUNK = 1000;
/** A claim older than this without renewal is considered abandoned. */
export const LEASE_MS = 2 * 60_000;

export interface PublishDeps {
  withTenant: typeof withTenant;
  notifyUsers: typeof notifyUsers;
  loadPosterPermissions: typeof loadPosterPermissions;
  audit: typeof recordAuditEvent;
  now: () => Date;
  log: { warn: (o: unknown, m?: string) => void; error: (o: unknown, m?: string) => void; debug?: (o: unknown, m?: string) => void };
}

const defaultDeps: PublishDeps = {
  withTenant,
  notifyUsers,
  loadPosterPermissions,
  audit: recordAuditEvent,
  now: () => new Date(),
  log: {
    warn: (o, m) => console.warn(m ?? "notices.publish", o),
    error: (o, m) => console.error(m ?? "notices.publish", o),
  },
};

export type PublishOutcome = "published" | "returned_to_draft" | "lost_lease" | "nothing";

/** Renew the lease. Zero rows: another worker reclaimed it, or the notice was withdrawn. */
export async function holdLease(
  tx: Prisma.TransactionClient,
  noticeId: string,
  token: string,
  now: Date = new Date(),
): Promise<boolean> {
  const r = await tx.notice.updateMany({
    where: { id: noticeId, publishClaimToken: token, status: "PUBLISHING" },
    data: { publishClaimedAt: now },
  });
  return r.count === 1;
}

export function noticePushText(priority: NoticePriority, title: string, body: string) {
  const prefix = priority === "EMERGENCY" ? "EMERGENCY: " : priority === "IMPORTANT" ? "Important: " : "";
  return { title: `${prefix}${title}`, body: buildNoticeSnippet(body) };
}

export function noticeNotifyOptions(
  noticeId: string,
  priority: NoticePriority,
  title: string,
  body: string,
  onDelivery?: NotifyOptions["onDelivery"],
): { type: string; opts: NotifyOptions } {
  const emergency = priority === "EMERGENCY";
  return {
    type: emergency ? "notice.emergency" : priority === "IMPORTANT" ? "notice.important" : "notice.posted",
    opts: {
      category: emergency ? "EMERGENCY" : "ANNOUNCEMENTS",
      priority: emergency ? "EMERGENCY" : priority === "IMPORTANT" ? "HIGH" : "NORMAL",
      url: `/notices/${noticeId}`,
      push: noticePushText(priority, title, body),
      onDelivery,
    },
  };
}

/**
 * Publish a notice: snapshot the audience once, then fan out. Idempotent and
 * resumable. The lease token is the only authority to write progress: the
 * route or the scheduler claims (status PUBLISHING + a fresh token) and passes
 * the token in. A worker that loses its lease stops silently.
 */
export async function publishNotice(
  institutionId: string,
  noticeId: string,
  token: string,
  overrides: Partial<PublishDeps> = {},
): Promise<PublishOutcome> {
  const deps: PublishDeps = { ...defaultDeps, ...overrides };

  // One transaction for the lease hold, the notice read and (first run only) the audience
  // snapshot. The lease guard (updateMany on token + PUBLISHING) is the first write and
  // the snapshot write is guarded again; a lost lease rolls everything back.
  const staged = await deps.withTenant(institutionId, async (tx) => {
    if (!(await holdLease(tx, noticeId, token, deps.now()))) return { kind: "lost" as const };
    const notice = await tx.notice.findFirst({ where: { id: noticeId, institutionId } });
    if (!notice) return { kind: "lost" as const };
    if (notice.snapshotAt) return { kind: "ok" as const, notice };


    const fail = async (reason: string, result: "DENIED" | "ERROR") => {
      const r = await tx.notice.updateMany({
        where: { id: noticeId, publishClaimToken: token, status: "PUBLISHING" },
        data: { status: "DRAFT", failureReason: reason, publishClaimToken: null, publishClaimedAt: null },
      });
      if (r.count !== 1) return { kind: "lost" as const };
      await deps.notifyUsers(
        institutionId,
        [notice.postedByUserId],
        {
          title: "Notice not published",
          body: `"${notice.title.slice(0, 80)}" was returned to drafts: ${reason}`,
          type: "system.notice_publish_failed",
          data: { noticeId },
        },
        tx,
        { category: "SYSTEM", push: false },
      );
      await deps.audit(
        {
          action: "notices.notice.publish_failed",
          result,
          actorUserId: notice.postedByUserId,
          actorRoleKey: notice.posterRoleKey,
          institutionId,
          resourceType: "Notice",
          resourceId: noticeId,
          metadata: { reason },
        },
        tx,
      );
      return { kind: "draft" as const };
    };

    if (notice.expiresAt && notice.expiresAt.getTime() <= deps.now().getTime()) {
      return fail("Expired before publishing", "ERROR");
    }
    const permissions = await deps.loadPosterPermissions(notice.postedByUserId, institutionId);
    if (!permissions) return fail("The poster account is no longer active", "DENIED");
    const audience = noticeAudienceSchema.safeParse(notice.audience);
    if (!audience.success) return fail("Stored audience is invalid", "ERROR");
    const scope = await loadPosterScope(tx, { userId: notice.postedByUserId, institutionId, permissions });
    const check = await assertAudienceInScope(tx, institutionId, scope, audience.data, notice.priority);
    if (!check.ok) return fail(`Posting scope lost: ${check.message}`, "DENIED");

    const userIds = await resolveAudience(tx, institutionId, audience.data);
    if (userIds.length === 0) return fail("Audience has no recipients", "ERROR");
    if (userIds.length > NOTICE_MAX_AUDIENCE) {
      return fail(`Audience exceeds ${NOTICE_MAX_AUDIENCE.toLocaleString("en-US")} recipients`, "ERROR");
    }

    for (let i = 0; i < userIds.length; i += SNAPSHOT_CHUNK) {
      await tx.noticeRecipient.createMany({
        data: userIds.slice(i, i + SNAPSHOT_CHUNK).map((userId) => ({ institutionId, noticeId, userId })),
      });
    }
    const now = deps.now();
    const upd = await tx.notice.updateMany({
      where: { id: noticeId, publishClaimToken: token, status: "PUBLISHING" },
      data: { snapshotAt: now, publishedAt: now, recipientCount: userIds.length },
    });
    if (upd.count !== 1) throw new Error("notice lease lost during snapshot"); // rolls the snapshot back
    return { kind: "ok" as const, notice };
  });
  if (staged.kind === "lost") {
    deps.log.debug?.({ noticeId }, "notices.publish: lease not held");
    return "lost_lease";
  }
  if (staged.kind === "draft") return "returned_to_draft";
  const notice = staged.notice;

  const { type, opts } = noticeNotifyOptions(noticeId, notice.priority, notice.title, notice.body, async (events: DeliveryEvent[]) => {
    const pushed = events.filter((e) => e.result === "pushed").map((e) => e.userId);
    if (pushed.length === 0) return;
    await deps.withTenant(institutionId, (tx) =>
      tx.noticeRecipient.updateMany({
        where: { noticeId, userId: { in: pushed }, deliveredAt: null },
        data: { deliveredAt: deps.now() },
      }),
    );
  });
  const payload = {
    title: notice.title,
    body: buildNoticeSnippet(notice.body),
    type,
    data: { noticeId, priority: notice.priority },
  };

  // Defensive only: notifyUsers verifies every id against the institution and the
  // snapshot holds same-tenant users (composite FK), so skipped ids are not expected.
  const skipped = new Set<string>();
  for (;;) {
    const more = await deps.withTenant(institutionId, async (tx) => {
      if (!(await holdLease(tx, noticeId, token, deps.now()))) return "stop" as const;
      const rows = await tx.$queryRaw<Array<{ id: string; userId: string; readAt: Date | null }>>`
        SELECT "id", "userId", "readAt" FROM "notice_recipients"
        WHERE "noticeId" = ${noticeId} AND "notificationId" IS NULL
        ORDER BY "id" LIMIT ${FANOUT_CHUNK} FOR UPDATE SKIP LOCKED`;
      const batch = rows.filter((r) => !skipped.has(r.userId));
      if (batch.length === 0) return "done" as const;

      const res = await deps.notifyUsers(institutionId, batch.map((r) => r.userId), payload, tx, opts);
      if (res.skippedUserIds.length > 0) {
        deps.log.warn({ noticeId, count: res.skippedUserIds.length }, "notices.publish: recipients skipped by notifyUsers");
        for (const id of res.skippedUserIds) skipped.add(id);
      }
      if (res.recipients.length > 0) {
        const uids = res.recipients.map((r) => r.userId);
        const nids = res.recipients.map((r) => r.notificationId);
        await tx.$executeRaw`
          UPDATE "notice_recipients" r SET "notificationId" = v.nid
          FROM unnest(${uids}::text[], ${nids}::text[]) AS v(uid, nid)
          WHERE r."noticeId" = ${noticeId} AND r."userId" = v.uid AND r."notificationId" IS NULL`;
        // F5: a recipient who already opened the notice must not get an unread bell row.
        const alreadyRead = new Set(batch.filter((r) => r.readAt !== null).map((r) => r.userId));
        const readNids = res.recipients.filter((r) => alreadyRead.has(r.userId)).map((r) => r.notificationId);
        if (readNids.length > 0) {
          await tx.notification.updateMany({ where: { id: { in: readNids } }, data: { read: true } });
        }
      }
      return "more" as const;
    });
    if (more === "stop") return "lost_lease";
    if (more === "done") break;
  }

  return deps.withTenant(institutionId, async (tx) => {
    const r = await tx.notice.updateMany({
      where: { id: noticeId, publishClaimToken: token, status: "PUBLISHING" },
      data: { status: "PUBLISHED", fanoutDoneAt: deps.now(), publishClaimToken: null },
    });
    if (r.count !== 1) return "lost_lease" as const; // withdrawn mid fan-out or lease lost: normal exit
    const fresh = await tx.notice.findFirst({ where: { id: noticeId, institutionId }, select: { recipientCount: true } });
    await deps.audit(
      {
        action: "notices.notice.published",
        result: "SUCCESS",
        actorUserId: notice.postedByUserId,
        actorRoleKey: notice.posterRoleKey,
        institutionId,
        resourceType: "Notice",
        resourceId: noticeId,
        metadata: { recipientCount: fresh?.recipientCount ?? null },
      },
      tx,
    );
    return "published" as const;
  });
}
