import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  audience: [] as string[],
  scopeOk: true,
  permissions: ["notices.post.institution"] as string[] | null,
}));

vi.mock("@campusgate/db", () => ({ withTenant: vi.fn(), privilegedPrisma: {} }));
vi.mock("../notifications.js", () => ({ notifyUsers: vi.fn() }));
vi.mock("../audit.js", () => ({ recordAuditEvent: vi.fn() }));
vi.mock("../notices/audience.js", () => ({ resolveAudience: async () => m.audience }));
vi.mock("../notices/scope.js", () => ({
  loadPosterPermissions: async () => m.permissions,
  loadPosterScope: async () => ({ institution: true, departmentId: null, sectionIds: null }),
  assertAudienceInScope: async () =>
    m.scopeOk ? { ok: true } : { ok: false, status: 403, message: "Not permitted to target this audience" },
}));

import { FANOUT_CHUNK, publishNotice, type PublishDeps } from "../notices/publish.js";

const TOKEN = "11111111-1111-1111-1111-111111111111";

interface State {
  notice: any;
  recipients: any[];
  notifications: Map<string, { userId: string; read: boolean; category?: string }>;
  calls: number;
  notified: string[][];
  optsSeen: any[];
  payloadsSeen: any[];
  audits: any[];
  deliveryUpdates: any[];
  nSeq: number;
}

function makeState(over: Partial<any> = {}): State {
  return {
    notice: {
      id: "n1", institutionId: "i", title: "Hostel closed", body: "Body **text**", priority: "NORMAL",
      status: "PUBLISHING", publishClaimToken: TOKEN, publishClaimedAt: null, snapshotAt: null,
      publishedAt: null, recipientCount: null, fanoutDoneAt: null, failureReason: null,
      postedByUserId: "poster", posterRoleKey: "ADMIN", expiresAt: null,
      audience: { clauses: [{ type: "INSTITUTION" }] },
      ...over,
    },
    recipients: [],
    notifications: new Map(),
    calls: 0,
    notified: [],
    optsSeen: [],
    payloadsSeen: [],
    audits: [],
    deliveryUpdates: [],
    nSeq: 0,
  };
}

function matches(row: any, where: any) {
  return Object.entries(where).every(([k, v]) => row[k] === v);
}

function makeDeps(s: State, hooks: { onNotify?: (call: number, ids: string[]) => void } = {}): Partial<PublishDeps> {
  const tx: any = {
    notice: {
      updateMany: async ({ where, data }: any) => {
        s.calls++;
        if (!matches(s.notice, where)) return { count: 0 };
        Object.assign(s.notice, data);
        return { count: 1 };
      },
      findFirst: async () => {
        s.calls++;
        return { ...s.notice };
      },
    },
    noticeRecipient: {
      createMany: async ({ data }: any) => {
        s.calls++;
        if ((tx as any).failCreate === s.recipients.length + data.length) throw new Error("boom");
        for (const d of data) s.recipients.push({ id: `r${s.recipients.length}`.padStart(8, "0"), notificationId: null, readAt: null, ...d });
        return { count: data.length };
      },
      updateMany: async (a: any) => {
        s.calls++;
        s.deliveryUpdates.push(a);
        return { count: 0 };
      },
    },
    notification: {
      updateMany: async ({ where, data }: any) => {
        s.calls++;
        for (const id of where.id.in) if (s.notifications.has(id)) s.notifications.get(id)!.read = data.read;
        return { count: where.id.in.length };
      },
    },
    $queryRaw: async (_s: any, _noticeId: string, limit: number) => {
      s.calls++;
      return s.recipients.filter((r) => r.notificationId === null).slice(0, limit).map((r) => ({ id: r.id, userId: r.userId, readAt: r.readAt }));
    },
    $executeRaw: async (_s: any, uids: string[], nids: string[]) => {
      s.calls++;
      uids.forEach((u, i) => {
        const r = s.recipients.find((x) => x.userId === u && x.notificationId === null);
        if (r) r.notificationId = nids[i];
      });
      return uids.length;
    },
  };
  return {
    withTenant: (async (_inst: string, fn: any) => {
      const snap = JSON.stringify({ n: s.notice, r: s.recipients });
      try {
        return await fn(tx);
      } catch (e) {
        const b = JSON.parse(snap);
        s.notice = { ...b.n, expiresAt: b.n.expiresAt ? new Date(b.n.expiresAt) : null };
        s.recipients = b.r;
        throw e;
      }
    }) as any,
    notifyUsers: (async (_inst: string, ids: string[], payload: any, _tx: any, opts: any) => {
      s.calls++;
      if (ids.length > 20_000) throw new RangeError("too many");
      s.notified.push(ids);
      s.optsSeen.push(opts);
      s.payloadsSeen.push(payload);
      hooks.onNotify?.(s.notified.length, ids);
      const recipients = ids.map((userId) => {
        const notificationId = `nt${++s.nSeq}`;
        s.notifications.set(notificationId, { userId, read: false, category: opts?.category });
        return { userId, notificationId };
      });
      return { batchId: "b", recipients, skippedUserIds: [] };
    }) as any,
    loadPosterPermissions: (async () => m.permissions) as any,
    audit: (async (a: any) => void s.audits.push(a)) as any,
    now: () => new Date("2030-01-01T00:00:00Z"),
    log: { warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  };
}

const ids = (n: number) => Array.from({ length: n }, (_, i) => `u${i}`);

beforeEach(() => {
  m.audience = [];
  m.scopeOk = true;
  m.permissions = ["notices.post.institution"];
});

describe("publishNotice", () => {
  it("publishes 5,000 recipients in 1,000-user chunks with a bounded call count", async () => {
    const s = makeState();
    m.audience = ids(5000);
    const out = await publishNotice("i", "n1", TOKEN, makeDeps(s));
    expect(out).toBe("published");
    expect(s.recipients).toHaveLength(5000);
    expect(s.recipients.every((r) => r.notificationId)).toBe(true);
    expect(s.notified.map((c) => c.length)).toEqual([1000, 1000, 1000, 1000, 1000]);
    // the real notifyUsers adds ~3 queries per chunk (verify + 2 inserts); the fake counts it as 1
    expect(s.calls + s.notified.length * 3).toBeLessThanOrEqual(60);
    expect(s.notice).toMatchObject({ status: "PUBLISHED", recipientCount: 5000, publishClaimToken: null });
    expect(s.audits.map((a) => a.action)).toEqual(["notices.notice.published"]);
  });

  it("handles the 20,000 cap in 20 chunks with no RangeError and a bounded call count", async () => {
    const s = makeState();
    m.audience = ids(20_000);
    expect(await publishNotice("i", "n1", TOKEN, makeDeps(s))).toBe("published");
    expect(s.notified).toHaveLength(20);
    expect(Math.max(...s.notified.map((c) => c.length))).toBeLessThanOrEqual(FANOUT_CHUNK);
    expect(s.calls).toBeLessThan(150);
  });

  it("opens one transaction before fan-out (lease hold, read and snapshot together): 1 + (1 chunk + 1 empty check) + 1 final", async () => {
    const s = makeState();
    m.audience = ids(3);
    const deps = makeDeps(s);
    const real = deps.withTenant!;
    let txs = 0;
    deps.withTenant = (async (inst: string, fn: any) => (txs++, real(inst, fn))) as any;
    expect(await publishNotice("i", "n1", TOKEN, deps)).toBe("published");
    expect(txs).toBe(4); // was 5 before the merge
  });
  it("a resumed publish (snapshot already taken) still holds the lease in its single pre-fan-out transaction", async () => {
    const s = makeState({ snapshotAt: new Date("2029-01-01T00:00:00Z"), publishClaimedAt: null });
    m.audience = ids(3);
    s.recipients = ids(3).map((userId, i) => ({ id: `r${i}`, notificationId: null, readAt: null, institutionId: "i", noticeId: "n1", userId }));
    expect(await publishNotice("i", "n1", TOKEN, makeDeps(s))).toBe("published");
    expect(s.recipients).toHaveLength(3); // no second snapshot
  });
  it("a worker without the lease token stops before reading or snapshotting anything", async () => {
    const s = makeState({ publishClaimToken: "someone-else" });
    m.audience = ids(3);
    expect(await publishNotice("i", "n1", TOKEN, makeDeps(s))).toBe("lost_lease");
    expect(s.recipients).toHaveLength(0);
    expect(s.notified).toHaveLength(0);
  });
  it("refuses 20,001 recipients: back to DRAFT, nothing written or sent", async () => {
    const s = makeState();
    m.audience = ids(20_001);
    expect(await publishNotice("i", "n1", TOKEN, makeDeps(s))).toBe("returned_to_draft");
    expect(s.recipients).toHaveLength(0);
    expect(s.notified).toHaveLength(1); // only the poster failure notice
    expect(s.notice.status).toBe("DRAFT");
    expect(s.notice.failureReason).toMatch(/exceeds/);
  });

  it("resumes after a mid-loop failure without duplicating notifications", async () => {
    const s = makeState();
    m.audience = ids(3500);
    const failing = makeDeps(s, { onNotify: (call) => { if (call === 3) throw new Error("db dropped"); } });
    await expect(publishNotice("i", "n1", TOKEN, failing)).rejects.toThrow("db dropped");
    expect(s.notice.status).toBe("PUBLISHING");
    expect(s.notice.snapshotAt).not.toBeNull();
    // the third chunk threw before its write-back: only two chunks are linked
    expect(s.recipients.filter((r) => r.notificationId)).toHaveLength(2000);
    const before = s.notified.flat().length;
    expect(await publishNotice("i", "n1", TOKEN, makeDeps(s))).toBe("published");
    const all = s.notified.flat();
    expect(all.length - before).toBe(1500);
    // every recipient got exactly one linked notification
    expect(s.recipients.filter((r) => r.notificationId)).toHaveLength(3500);
    expect(s.notice.status).toBe("PUBLISHED");
  });

  it("a worker that lost its lease writes nothing", async () => {
    const s = makeState({ publishClaimToken: "22222222-2222-2222-2222-222222222222" });
    m.audience = ids(10);
    expect(await publishNotice("i", "n1", TOKEN, makeDeps(s))).toBe("lost_lease");
    expect(s.recipients).toHaveLength(0);
    expect(s.notified).toHaveLength(0);
  });

  it("a withdrawal during fan-out stops the loop and the finish step exits quietly", async () => {
    const s = makeState();
    m.audience = ids(3000);
    const deps = makeDeps(s, { onNotify: (call) => { if (call === 1) { s.notice.status = "WITHDRAWN"; } } });
    expect(await publishNotice("i", "n1", TOKEN, deps)).toBe("lost_lease");
    expect(s.notified).toHaveLength(1);
    expect(s.notice.status).toBe("WITHDRAWN");
    expect(s.audits).toHaveLength(0);
  });

  it("a snapshot failure leaves zero recipient rows", async () => {
    const s = makeState();
    m.audience = ids(5000);
    const deps = makeDeps(s);
    const realWith = deps.withTenant!;
    deps.withTenant = (async (inst: string, fn: any) =>
      realWith(inst, (tx: any) => {
        tx.failCreate = 4000; // the third createMany chunk (2,000 each) fails
        return fn(tx);
      })) as any;
    await expect(publishNotice("i", "n1", TOKEN, deps)).rejects.toThrow("boom");
    expect(s.recipients).toHaveLength(0);
    expect(s.notice.snapshotAt).toBeNull();
  });

  it.each([
    ["empty audience", () => { m.audience = []; }, /no recipients/],
    ["lost scope", () => { m.audience = ids(3); m.scopeOk = false; }, /scope lost/i],
    ["inactive poster", () => { m.audience = ids(3); m.permissions = null; }, /no longer active/],
    ["expired", () => { m.audience = ids(3); }, /Expired before publishing/],
  ])("%s returns to DRAFT with a SYSTEM in-app failure notice and no push", async (name, setup, reason) => {
    const s = makeState(name === "expired" ? { expiresAt: new Date("2029-12-31T00:00:00Z") } : {});
    setup();
    expect(await publishNotice("i", "n1", TOKEN, makeDeps(s))).toBe("returned_to_draft");
    expect(s.notice).toMatchObject({ status: "DRAFT", publishClaimToken: null });
    expect(s.notice.failureReason).toMatch(reason);
    expect(s.recipients).toHaveLength(0);
    expect(s.notified).toEqual([["poster"]]);
    expect(s.payloadsSeen[0].type).toBe("system.notice_publish_failed");
    expect(s.optsSeen[0]).toEqual({ category: "SYSTEM", push: false });
  });

  it("builds the right options per priority and never leaks attachment names", async () => {
    for (const [priority, type, category, prio, prefix] of [
      ["NORMAL", "notice.posted", "ANNOUNCEMENTS", "NORMAL", ""],
      ["IMPORTANT", "notice.important", "ANNOUNCEMENTS", "HIGH", "Important: "],
      ["EMERGENCY", "notice.emergency", "EMERGENCY", "EMERGENCY", "EMERGENCY: "],
    ] as const) {
      const s = makeState({ priority });
      m.audience = ids(2);
      await publishNotice("i", "n1", TOKEN, makeDeps(s));
      expect(s.payloadsSeen[0]).toMatchObject({ type, data: { noticeId: "n1", priority } });
      expect(s.optsSeen[0]).toMatchObject({ category, priority: prio, url: "/notices/n1" });
      expect(s.optsSeen[0].push).toEqual({ title: `${prefix}Hostel closed`, body: "Body text" });
    }
  });

  it("leaves the linked notification read when the recipient opened the notice before fan-out", async () => {
    const s = makeState({ snapshotAt: new Date("2030-01-01T00:00:00Z"), recipientCount: 2 });
    s.recipients = [
      { id: "r1", userId: "a", notificationId: null, readAt: new Date() },
      { id: "r2", userId: "b", notificationId: null, readAt: null },
    ];
    expect(await publishNotice("i", "n1", TOKEN, makeDeps(s))).toBe("published");
    const byUser = (u: string) => [...s.notifications.values()].find((n) => n.userId === u)!;
    expect(byUser("a").read).toBe(true);
    expect(byUser("b").read).toBe(false);
  });

  it("onDelivery stamps deliveredAt only for pushed results", async () => {
    const s = makeState();
    m.audience = ids(3);
    await publishNotice("i", "n1", TOKEN, makeDeps(s));
    const cb = s.optsSeen[0].onDelivery as (e: any[]) => Promise<void>;
    await cb([
      { notificationId: "x", userId: "u0", result: "pushed" },
      { notificationId: "y", userId: "u1", result: "no_device" },
      { notificationId: "z", userId: "u2", result: "muted" },
    ]);
    expect(s.deliveryUpdates).toHaveLength(1);
    expect(s.deliveryUpdates[0].where.userId.in).toEqual(["u0"]);
    expect(s.deliveryUpdates[0].where.deliveredAt).toBeNull();
    s.deliveryUpdates.length = 0;
    await cb([{ notificationId: "q", userId: "u1", result: "failed" }]);
    expect(s.deliveryUpdates).toHaveLength(0);
  });
});
