import { describe, expect, it, vi } from "vitest";

vi.mock("@campusgate/db", () => ({ withTenant: vi.fn(), privilegedPrisma: {} }));
vi.mock("../notifications.js", () => ({ notifyUsers: vi.fn() }));
vi.mock("../audit.js", () => ({ recordAuditEvent: vi.fn() }));
vi.mock("../notices/publish.js", () => ({ publishNotice: vi.fn(async () => "published") }));

import {
  claimDueNotices,
  createNoticeScheduler,
  noticeSchedulerIntervalMs,
  sweepStalledNotices,
  type ClaimedNotice,
} from "../notices/scheduler.js";
import { noticeEffectiveStatus } from "@campusgate/shared";

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

/** In-memory table behind a mutex: a claim is atomic, like UPDATE ... FOR UPDATE SKIP LOCKED. */
function makeTable(rows: Array<{ id: string; status: string; dueAt: number; claimedAt?: number; attempts: number }>, clock: { now: number }) {
  let n = 0;
  return {
    claim: async (): Promise<ClaimedNotice[]> => {
      const out: ClaimedNotice[] = [];
      for (const r of rows) {
        const due = r.status === "SCHEDULED" && r.dueAt <= clock.now;
        const stale = r.status === "PUBLISHING" && r.attempts < 5 && (r.claimedAt ?? 0) < clock.now - 120_000;
        if (!due && !stale) continue;
        if (r.status === "PUBLISHING") r.attempts++;
        r.status = "PUBLISHING";
        r.claimedAt = clock.now;
        out.push({ id: r.id, institutionId: "i", publishClaimToken: `tok-${++n}` });
      }
      return out;
    },
  };
}

function scheduler(claim: () => Promise<ClaimedNotice[]>, published: ClaimedNotice[], over: Partial<Parameters<typeof createNoticeScheduler>[0]> = {}) {
  return createNoticeScheduler({
    claim,
    sweep: async () => [],
    publish: (c) => void published.push(c),
    reportStalled: async () => undefined,
    intervalMs: 30_000,
    log,
    ...over,
  });
}

describe("notice scheduler", () => {
  it("two concurrent ticks publish a due notice exactly once", async () => {
    const clock = { now: 1000 };
    const table = makeTable([{ id: "n1", status: "SCHEDULED", dueAt: 500, attempts: 0 }], clock);
    const published: ClaimedNotice[] = [];
    const a = scheduler(table.claim, published);
    const b = scheduler(table.claim, published);
    await Promise.all([a.tick(), b.tick()]);
    expect(published.map((p) => p.id)).toEqual(["n1"]);
  });

  it("publishes a notice that came due while the API was down on the first tick", async () => {
    const clock = { now: 10_000_000 };
    const table = makeTable([{ id: "late", status: "SCHEDULED", dueAt: 1000, attempts: 0 }], clock);
    const published: ClaimedNotice[] = [];
    vi.useFakeTimers();
    try {
      const s = scheduler(table.claim, published);
      s.start();
      await vi.advanceTimersByTimeAsync(0);
      s.stop();
    } finally {
      vi.useRealTimers();
    }
    expect(published.map((p) => p.id)).toEqual(["late"]);
  });

  it("does not claim a notice that is not yet due, resumes a stale lease, and stops at 5 attempts", async () => {
    const clock = { now: 1_000_000 };
    const rows = [
      { id: "future", status: "SCHEDULED", dueAt: 2_000_000, attempts: 0 },
      { id: "stale", status: "PUBLISHING", dueAt: 0, claimedAt: 1_000_000 - 130_000, attempts: 1 },
      { id: "fresh", status: "PUBLISHING", dueAt: 0, claimedAt: 1_000_000 - 10_000, attempts: 0 },
      { id: "exhausted", status: "PUBLISHING", dueAt: 0, claimedAt: 1_000_000 - 500_000, attempts: 5 },
    ];
    const claimed = await makeTable(rows, clock).claim();
    expect(claimed.map((c) => c.id)).toEqual(["stale"]);
    expect(rows.find((r) => r.id === "stale")!.attempts).toBe(2);
  });

  it("a slow tick never overlaps itself", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const claim = vi.fn(async () => {
      await gate;
      return [] as ClaimedNotice[];
    });
    const s = scheduler(claim, []);
    const first = s.tick();
    await s.tick(); // returns immediately: still running
    expect(claim).toHaveBeenCalledTimes(1);
    release();
    await first;
    await s.tick();
    expect(claim).toHaveBeenCalledTimes(2);
  });

  it("a failing claim ends the tick and the next tick still runs", async () => {
    const claim = vi.fn().mockRejectedValueOnce(new Error("db down")).mockResolvedValue([]);
    const s = scheduler(claim, []);
    await s.tick();
    await s.tick();
    expect(claim).toHaveBeenCalledTimes(2);
    expect(log.error).toHaveBeenCalled();
  });

  it("reports each stalled notice once through the sweep", async () => {
    const reported: string[] = [];
    const sweep = vi.fn().mockResolvedValueOnce([{ id: "s1", institutionId: "i", postedByUserId: "u", posterRoleKey: "ADMIN", title: "t", returnedToDraft: false }]).mockResolvedValue([]);
    const s = scheduler(async () => [], [], { sweep, reportStalled: async (n) => void reported.push(n.id) });
    await s.tick();
    await s.tick();
    expect(reported).toEqual(["s1"]);
  });

  it("claim SQL: database clock, SKIP LOCKED, active institution and module join", async () => {
    let sql = "";
    const client: any = { $queryRaw: async (s: TemplateStringsArray) => { sql = s.join("?"); return []; } };
    await claimDueNotices(client);
    expect(sql).toMatch(/FOR UPDATE OF n SKIP LOCKED/);
    expect(sql).toMatch(/now\(\)/);
    expect(sql).toMatch(/'notice_board'/);
    expect(sql).toMatch(/"publishAttempts" < 5/);
  });

  it("stalled sweep: without a snapshot the notice returns to DRAFT and clears the token (F6); with one it is only flagged", async () => {
    const sqls: string[] = [];
    const client: any = {
      $queryRaw: async (s: TemplateStringsArray) => {
        sqls.push(s.join("?"));
        return sqls.length === 1 ? [{ id: "a", institutionId: "i", postedByUserId: "u", posterRoleKey: "ADMIN", title: "t" }] : [{ id: "b", institutionId: "i", postedByUserId: "u", posterRoleKey: "ADMIN", title: "t" }];
      },
    };
    const out = await sweepStalledNotices(client);
    expect(sqls[0]).toMatch(/"status" = 'DRAFT'[\s\S]*"publishClaimToken" = NULL[\s\S]*"snapshotAt" IS NULL/);
    expect(sqls[1]).toMatch(/"snapshotAt" IS NOT NULL/);
    expect(sqls[1]).not.toMatch(/"status" = 'DRAFT'/);
    expect(out).toEqual([
      expect.objectContaining({ id: "a", returnedToDraft: true }),
      expect.objectContaining({ id: "b", returnedToDraft: false }),
    ]);
  });

  it("interval is 30 s by default with a 5 s floor; expiry is derived", () => {
    expect(noticeSchedulerIntervalMs({} as any)).toBe(30_000);
    expect(noticeSchedulerIntervalMs({ NOTICE_SCHEDULER_INTERVAL_MS: "100" } as any)).toBe(5000);
    const now = new Date("2030-01-01T00:00:00Z");
    expect(noticeEffectiveStatus("PUBLISHED", new Date(now.getTime() - 1), now)).toBe("EXPIRED");
    expect(noticeEffectiveStatus("PUBLISHED", null, now)).toBe("PUBLISHED");
  });
});
