import { privilegedPrisma, withTenant } from "@campusgate/db";
import { recordAuditEvent } from "../audit.js";
import { runInBackground } from "../account-invites.js";
import { notifyUsers } from "../notifications.js";
import { publishNotice } from "./publish.js";

export interface ClaimedNotice {
  id: string;
  institutionId: string;
  publishClaimToken: string;
}

export interface StalledNotice {
  id: string;
  institutionId: string;
  postedByUserId: string;
  posterRoleKey: string;
  title: string;
  returnedToDraft: boolean;
}

interface SchedulerLog {
  info: (o: unknown, m?: string) => void;
  warn: (o: unknown, m?: string) => void;
  error: (o: unknown, m?: string) => void;
}

/**
 * Atomically claim due notices on the DATABASE clock (DECIDE-17): SCHEDULED
 * notices that are due, plus PUBLISHING notices whose lease expired (reclaimed
 * with a new token, which fences off the old worker). SKIP LOCKED plus the
 * status change means two ticks or two instances never claim the same row.
 * Suspended institutions and inactive modules leave the notice SCHEDULED.
 */
export async function claimDueNotices(client: Pick<typeof privilegedPrisma, "$queryRaw"> = privilegedPrisma): Promise<ClaimedNotice[]> {
  return client.$queryRaw<ClaimedNotice[]>`
    UPDATE "notices" SET
      "status" = 'PUBLISHING',
      "publishClaimedAt" = (now() AT TIME ZONE 'UTC'),
      "publishClaimToken" = gen_random_uuid(),
      "publishAttempts" = "publishAttempts" + CASE WHEN "status" = 'PUBLISHING' THEN 1 ELSE 0 END
    WHERE "id" IN (
      SELECT n."id" FROM "notices" n
      JOIN "institutions" i ON i."id" = n."institutionId" AND i."status" = 'ACTIVE'
      JOIN "institution_modules" m ON m."institutionId" = n."institutionId"
        AND m."moduleKey" = 'notice_board' AND m."state" = 'ACTIVE'
      WHERE (
            (n."status" = 'SCHEDULED' AND n."publishAt" <= (now() AT TIME ZONE 'UTC'))
         OR (n."status" = 'PUBLISHING' AND n."publishAttempts" < 5
             AND n."publishClaimedAt" < (now() AT TIME ZONE 'UTC') - interval '2 minutes'
             AND n."fanoutDoneAt" IS NULL))
      ORDER BY n."publishAt" NULLS LAST
      LIMIT 5
      FOR UPDATE OF n SKIP LOCKED)
    RETURNING "id", "institutionId", "publishClaimToken"::text AS "publishClaimToken"`;
}

/**
 * Notices whose attempts are exhausted and whose lease expired. Without a
 * snapshot nothing was delivered, so they return to DRAFT (F6). With a snapshot
 * they stay PUBLISHING, flagged by failureReason ("Delivery incomplete").
 */
export async function sweepStalledNotices(client: Pick<typeof privilegedPrisma, "$queryRaw"> = privilegedPrisma): Promise<StalledNotice[]> {
  const draft = await client.$queryRaw<Omit<StalledNotice, "returnedToDraft">[]>`
    UPDATE "notices" SET "status" = 'DRAFT', "failureReason" = 'Publishing stalled',
      "publishClaimToken" = NULL, "publishClaimedAt" = NULL
    WHERE "status" = 'PUBLISHING' AND "snapshotAt" IS NULL AND "publishAttempts" >= 5
      AND "publishClaimedAt" < (now() AT TIME ZONE 'UTC') - interval '2 minutes'
    RETURNING "id", "institutionId", "postedByUserId", "posterRoleKey", "title"`;
  const flagged = await client.$queryRaw<Omit<StalledNotice, "returnedToDraft">[]>`
    UPDATE "notices" SET "failureReason" = 'Publishing stalled'
    WHERE "status" = 'PUBLISHING' AND "snapshotAt" IS NOT NULL AND "publishAttempts" >= 5
      AND "failureReason" IS NULL
      AND "publishClaimedAt" < (now() AT TIME ZONE 'UTC') - interval '2 minutes'
    RETURNING "id", "institutionId", "postedByUserId", "posterRoleKey", "title"`;
  return [
    ...draft.map((r) => ({ ...r, returnedToDraft: true })),
    ...flagged.map((r) => ({ ...r, returnedToDraft: false })),
  ];
}

async function reportStalled(n: StalledNotice): Promise<void> {
  await withTenant(n.institutionId, async (tx) => {
    await notifyUsers(
      n.institutionId,
      [n.postedByUserId],
      {
        title: "Notice delivery stalled",
        body: n.returnedToDraft
          ? `"${n.title.slice(0, 80)}" could not be published and is back in drafts.`
          : `"${n.title.slice(0, 80)}" was only partly delivered. Withdraw it and repost.`,
        type: "system.notice_publish_failed",
        data: { noticeId: n.id },
      },
      tx,
      { category: "SYSTEM", push: false },
    );
    await recordAuditEvent(
      {
        action: "notices.notice.publish_failed",
        result: "ERROR",
        actorUserId: n.postedByUserId,
        actorRoleKey: n.posterRoleKey,
        institutionId: n.institutionId,
        resourceType: "Notice",
        resourceId: n.id,
        metadata: { reason: "Publishing stalled" },
      },
      tx,
    );
  });
}

export interface NoticeSchedulerOptions {
  claim: () => Promise<ClaimedNotice[]>;
  sweep: () => Promise<StalledNotice[]>;
  publish: (c: ClaimedNotice) => void;
  reportStalled: (n: StalledNotice) => Promise<void>;
  intervalMs: number;
  log: SchedulerLog;
}

export interface NoticeScheduler {
  tick(): Promise<void>;
  start(): void;
  stop(): void;
}

/** Injectable scheduler: tests drive `tick()` directly with fakes and a fake clock. */
export function createNoticeScheduler(o: NoticeSchedulerOptions): NoticeScheduler {
  let timer: ReturnType<typeof setInterval> | null = null;
  let running = false;
  async function tick(): Promise<void> {
    if (running) return; // a slow tick never overlaps itself
    running = true;
    try {
      const claimed = await o.claim();
      for (const c of claimed) o.publish(c);
      const stalled = await o.sweep();
      for (const n of stalled) {
        o.log.error({ noticeId: n.id, institutionId: n.institutionId }, "notices.scheduler: publishing stalled");
        try {
          await o.reportStalled(n);
        } catch (err) {
          o.log.error({ err: String((err as Error)?.message ?? err), noticeId: n.id }, "notices.scheduler: stalled report failed");
        }
      }
    } catch (err) {
      o.log.error({ err: String((err as Error)?.message ?? err) }, "notices.scheduler: tick failed");
    } finally {
      running = false;
    }
  }
  return {
    tick,
    start() {
      if (timer) return;
      void tick(); // restart catch-up
      timer = setInterval(() => void tick(), o.intervalMs);
      timer.unref();
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}

export function noticeSchedulerIntervalMs(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number.parseInt(env.NOTICE_SCHEDULER_INTERVAL_MS ?? "", 10);
  return Number.isFinite(n) ? Math.max(5000, n) : 30_000;
}

let active: NoticeScheduler | null = null;

export function startNoticeScheduler(log: SchedulerLog): NoticeScheduler {
  if (active) return active;
  active = createNoticeScheduler({
    claim: () => claimDueNotices(),
    sweep: () => sweepStalledNotices(),
    publish: (c) =>
      runInBackground(publishNotice(c.institutionId, c.id, c.publishClaimToken), (err) =>
        log.error({ err: String((err as Error)?.message ?? err), noticeId: c.id }, "notices.scheduler: publish failed"),
      ),
    reportStalled,
    intervalMs: noticeSchedulerIntervalMs(),
    log,
  });
  active.start();
  return active;
}

export function stopNoticeScheduler(): void {
  active?.stop();
  active = null;
}
