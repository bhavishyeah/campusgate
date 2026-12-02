import { privilegedPrisma } from "@campusgate/db";
import { runInBackground } from "../account-invites.js";
import { deliverGuardianOverdueAlert } from "./alerts.js";

export interface ClaimedOverdue {
  id: string;
  institutionId: string;
  passId: string;
}

interface SchedulerLog {
  info: (o: unknown, m?: string) => void;
  warn: (o: unknown, m?: string) => void;
  error: (o: unknown, m?: string) => void;
}

/**
 * Claim up to 50 newly overdue OUTSIDE passes on the DATABASE clock (design B6).
 * The anti-join runs before LIMIT so already-claimed passes never take a slot;
 * UNIQUE(passId) with ON CONFLICT DO NOTHING is the race guard, so exactly one
 * concurrent inserter gets a row back. Timestamps are timestamp(3) holding UTC,
 * written as (now() AT TIME ZONE 'UTC') like the notice scheduler.
 */
export async function claimOverduePasses(
  client: Pick<typeof privilegedPrisma, "$queryRaw"> = privilegedPrisma,
): Promise<ClaimedOverdue[]> {
  return client.$queryRaw<ClaimedOverdue[]>`
    INSERT INTO "guardian_overdue_alerts" ("id","institutionId","passId","claimedAt")
    SELECT gen_random_uuid()::text, p."institutionId", p."id", (now() AT TIME ZONE 'UTC')
    FROM "gate_passes" p
    JOIN "institutions" i ON i."id" = p."institutionId" AND i."status" = 'ACTIVE'
    JOIN "institution_modules" m ON m."institutionId" = p."institutionId"
      AND m."moduleKey" = 'guardians' AND m."state" = 'ACTIVE'
    LEFT JOIN "allowance_policies" a ON a."institutionId" = p."institutionId"
    WHERE p."status" = 'OUTSIDE'
      AND NOT EXISTS (SELECT 1 FROM "guardian_overdue_alerts" g WHERE g."passId" = p."id")
      AND p."expectedReturn" + make_interval(mins => COALESCE(a."gracePeriod", 10)) < (now() AT TIME ZONE 'UTC')
      AND p."expectedReturn" > (now() AT TIME ZONE 'UTC') - interval '12 hours'
    ORDER BY p."expectedReturn"
    LIMIT 50
    ON CONFLICT ("passId") DO NOTHING
    RETURNING "id","institutionId","passId"`;
}

export interface GuardianOverdueSchedulerOptions {
  claim: () => Promise<ClaimedOverdue[]>;
  deliver: (c: ClaimedOverdue) => Promise<unknown>;
  intervalMs: number;
  log: SchedulerLog;
}

export interface GuardianOverdueScheduler {
  tick(): Promise<void>;
  start(): void;
  stop(): void;
}

/** Injectable scheduler: tests drive `tick()` directly with fakes. */
export function createGuardianOverdueScheduler(o: GuardianOverdueSchedulerOptions): GuardianOverdueScheduler {
  let timer: ReturnType<typeof setInterval> | null = null;
  let running = false;
  async function tick(): Promise<void> {
    if (running) return; // a slow tick never overlaps itself
    running = true;
    try {
      const claimed = await o.claim();
      for (const c of claimed) {
        try {
          await o.deliver(c);
        } catch (err) {
          // One failing pass never stops the others; ids only in the log.
          o.log.error(
            { err: String((err as Error)?.message ?? err), passId: c.passId, institutionId: c.institutionId },
            "guardians.overdue: delivery failed",
          );
        }
      }
    } catch (err) {
      o.log.error({ err: String((err as Error)?.message ?? err) }, "guardians.overdue: tick failed");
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

export function guardianOverdueIntervalMs(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number.parseInt(env.GUARDIAN_OVERDUE_INTERVAL_MS ?? "", 10);
  return Number.isFinite(n) ? Math.max(15_000, n) : 60_000;
}

/** Claims older than 10 minutes that never completed (a crash between claim and send). */
async function logUnfinishedClaims(log: SchedulerLog): Promise<void> {
  const rows = await privilegedPrisma.$queryRaw<Array<{ n: bigint }>>`
    SELECT count(*)::bigint AS n FROM "guardian_overdue_alerts"
    WHERE "completedAt" IS NULL AND "claimedAt" < (now() AT TIME ZONE 'UTC') - interval '10 minutes'`;
  const n = Number(rows[0]?.n ?? 0);
  if (n > 0) log.warn({ unfinished: n }, "guardians.overdue: unfinished claims older than 10 minutes (alert lost)");
}

let active: GuardianOverdueScheduler | null = null;

export function startGuardianOverdueScheduler(log: SchedulerLog): GuardianOverdueScheduler {
  if (active) return active;
  active = createGuardianOverdueScheduler({
    claim: () => claimOverduePasses(),
    deliver: (c) => deliverGuardianOverdueAlert({ institutionId: c.institutionId, passId: c.passId }),
    intervalMs: guardianOverdueIntervalMs(),
    log,
  });
  runInBackground(logUnfinishedClaims(log), (err) =>
    log.error({ err: String((err as Error)?.message ?? err) }, "guardians.overdue: unfinished-claim check failed"),
  );
  active.start();
  return active;
}

export function stopGuardianOverdueScheduler(): void {
  active?.stop();
  active = null;
}
