import { describe, expect, it, vi } from "vitest";

vi.mock("@campusgate/db", () => ({ withTenant: vi.fn(), privilegedPrisma: {} }));
vi.mock("../notifications.js", () => ({ notifyUsers: vi.fn() }));

import {
  claimOverduePasses,
  createGuardianOverdueScheduler,
  guardianOverdueIntervalMs,
  type ClaimedOverdue,
} from "../guardians/overdue-scheduler.js";

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
const c = (passId: string): ClaimedOverdue => ({ id: `c-${passId}`, institutionId: "i", passId });

describe("guardian overdue scheduler", () => {
  it("an overlapping tick is skipped while one is running", async () => {
    let release!: () => void;
    const claim = vi
      .fn<() => Promise<ClaimedOverdue[]>>()
      .mockImplementationOnce(() => new Promise<ClaimedOverdue[]>((r) => (release = () => r([]))))
      .mockResolvedValue([]);
    const s = createGuardianOverdueScheduler({ claim, deliver: vi.fn(), intervalMs: 60_000, log });
    const first = s.tick();
    await s.tick();
    expect(claim).toHaveBeenCalledTimes(1);
    release();
    await first;
    await s.tick();
    expect(claim).toHaveBeenCalledTimes(2);
  });

  it("delivers every claimed pass once, in order", async () => {
    const deliver = vi.fn(async () => 1);
    const s = createGuardianOverdueScheduler({ claim: async () => [c("a"), c("b")], deliver, intervalMs: 60_000, log });
    await s.tick();
    expect(deliver.mock.calls.map((x: any) => x[0].passId)).toEqual(["a", "b"]);
  });

  it("two concurrent ticks sharing one claim table deliver a pass once", async () => {
    const claimed = new Set<string>();
    const claim = async () => {
      if (claimed.has("a")) return [];
      claimed.add("a");
      return [c("a")];
    };
    const deliver = vi.fn(async () => 1);
    const s1 = createGuardianOverdueScheduler({ claim, deliver, intervalMs: 60_000, log });
    const s2 = createGuardianOverdueScheduler({ claim, deliver, intervalMs: 60_000, log });
    await Promise.all([s1.tick(), s2.tick()]);
    expect(deliver).toHaveBeenCalledTimes(1);
  });

  it("a stale pass (delivery returns 0) does not stop the rest", async () => {
    const deliver = vi.fn(async (x: ClaimedOverdue) => (x.passId === "stale" ? 0 : 2));
    const s = createGuardianOverdueScheduler({ claim: async () => [c("stale"), c("live")], deliver, intervalMs: 60_000, log });
    await s.tick();
    expect(deliver).toHaveBeenCalledTimes(2);
    expect(log.error).not.toHaveBeenCalled();
  });

  it("one failing delivery is logged with ids only and the others still run", async () => {
    log.error.mockClear();
    const deliver = vi.fn(async (x: ClaimedOverdue) => {
      if (x.passId === "bad") throw new Error("boom");
      return 1;
    });
    const s = createGuardianOverdueScheduler({ claim: async () => [c("bad"), c("good")], deliver, intervalMs: 60_000, log });
    await s.tick();
    expect(deliver).toHaveBeenCalledTimes(2);
    expect(log.error).toHaveBeenCalledTimes(1);
    expect(Object.keys(log.error.mock.calls[0][0]).sort()).toEqual(["err", "institutionId", "passId"]);
  });

  it("a claim error is logged, the tick ends, and the next tick retries", async () => {
    log.error.mockClear();
    const claim = vi.fn().mockRejectedValueOnce(new Error("db")).mockResolvedValueOnce([c("a")]);
    const deliver = vi.fn(async () => 1);
    const s = createGuardianOverdueScheduler({ claim, deliver, intervalMs: 60_000, log });
    await s.tick();
    expect(log.error).toHaveBeenCalledTimes(1);
    expect(deliver).not.toHaveBeenCalled();
    await s.tick();
    expect(deliver).toHaveBeenCalledTimes(1);
  });

  it("interval defaults to 60s with a 15s floor", () => {
    expect(guardianOverdueIntervalMs({})).toBe(60_000);
    expect(guardianOverdueIntervalMs({ GUARDIAN_OVERDUE_INTERVAL_MS: "1000" })).toBe(15_000);
    expect(guardianOverdueIntervalMs({ GUARDIAN_OVERDUE_INTERVAL_MS: "120000" })).toBe(120_000);
  });

  it("the claim statement keeps its guards", async () => {
    const $queryRaw = vi.fn(async (..._a: any[]) => []);
    await claimOverduePasses({ $queryRaw } as any);
    const sql = ($queryRaw.mock.calls[0][0] as string[]).join("?");
    for (const part of ["NOT EXISTS", "ON CONFLICT (\"passId\") DO NOTHING", "LIMIT 50", "interval '12 hours'", "COALESCE(a.\"gracePeriod\", 10)", "'guardians'", "'OUTSIDE'"]) {
      expect(sql).toContain(part);
    }
    expect(sql.indexOf("NOT EXISTS")).toBeLessThan(sql.indexOf("LIMIT 50"));
  });
});
