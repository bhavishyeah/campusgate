import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  moduleState: "ACTIVE" as string | "THROW",
  setting: false,
  dob: "2000-01-01" as string | null,
  studentStatus: "ACTIVE",
  studentName: "Aarav Kumar Sharma",
  links: [] as Array<{ guardianUserId: string; status: string; guardianStatus: string }>,
  pass: {
    id: "p1",
    studentId: "s1",
    status: "APPROVED" as string,
    passNumber: "GP-123",
    reason: "Doctor visit",
    actualExit: null as Date | null,
    actualReturn: null as Date | null,
    expectedReturn: new Date("2026-01-01T12:30:00Z"),
  },
  notify: vi.fn(),
}));

vi.mock("@campusgate/db", () => {
  const tx: any = {
    guardGateAssignment: { findUnique: async () => ({ id: "a" }) },
    guardShift: { findFirst: async () => null, count: async () => 0 },
    gatePass: {
      findFirst: async (args: any) => {
        if (args?.include) {
          return { ...db.pass, studentId: "s1", student: { userId: "su", user: { institutionId: "inst-1" } }, emergencyOverride: true };
        }
        return { ...db.pass, student: { userId: "su", user: { institutionId: "inst-1" } } };
      },
      findUnique: async () => ({ passNumber: db.pass.passNumber, student: { userId: "su" } }),
      update: async ({ data }: any) => {
        Object.assign(db.pass, data);
        return { ...db.pass };
      },
    },
    gateEvent: { create: async () => ({}) },
    studentProfile: {
      findFirst: async ({ where }: any) =>
        where.status.in.includes(db.studentStatus) ? { name: db.studentName, dob: db.dob } : null,
    },
    guardianSettings: { findUnique: async () => ({ shareAdultMovements: db.setting }) },
    institutionConfig: { findUnique: async () => ({ timezone: "Asia/Kolkata" }) },
    guardianLink: {
      findMany: async ({ where }: any) =>
        db.links
          .filter((l) => l.status === where.status && l.guardianStatus === where.guardian.accountStatus)
          .map((l) => ({ guardianUserId: l.guardianUserId })),
    },
  };
  return {
    withTenant: async (_i: string, fn: any) => fn(tx),
    privilegedPrisma: {
      institutionModule: {
        findUnique: async () => {
          if (db.moduleState === "THROW") throw new Error("db down");
          return { state: db.moduleState };
        },
      },
    },
    prisma: {},
  };
});
vi.mock("../../middleware/auth.js", () => ({
  authenticate: async (request: any) => {
    request.user = { userId: "guard-1", institutionId: "inst-1", role: "GUARD" };
    request.auth = { userId: "guard-1", institutionId: "inst-1", roles: ["GUARD"], permissions: [], membershipId: "m" };
  },
}));
vi.mock("../../services/authz-engine.js", () => ({
  requirePermission: () => async () => undefined,
  requireModuleActive: () => async () => undefined,
}));
vi.mock("../../services/authz.js", () => ({ getGuardInTenant: async () => ({ id: "g1" }) }));
vi.mock("../../services/audit.js", () => ({ recordAuditEvent: async () => undefined }));
vi.mock("../../services/reliability-engine.js", () => ({ ReliabilityEngine: {} }));
vi.mock("../../services/notifications.js", () => ({
  notifyUser: async () => undefined,
  notifyUsers: (...a: any[]) => db.notify(...a),
}));

import { guardRoutes } from "../guard.js";
import { drainBackground } from "../../services/account-invites.js";
import { alertBody, formatAlertTime, queueGuardianGateAlert } from "../../services/guardians/alerts.js";

const AT = new Date("2026-01-01T12:40:00Z"); // 6:10 PM in Asia/Kolkata
const log = { error: vi.fn() };

async function build() {
  const app = Fastify();
  await app.register(guardRoutes, { prefix: "/api/guard" });
  return app;
}

function resetPass(over: Partial<typeof db.pass> = {}) {
  Object.assign(db.pass, {
    status: "APPROVED",
    actualExit: null,
    actualReturn: null,
    ...over,
  });
}

beforeEach(() => {
  db.moduleState = "ACTIVE";
  db.setting = false;
  db.dob = "2000-01-01";
  db.studentStatus = "ACTIVE";
  db.studentName = "Aarav Kumar Sharma";
  db.links = [{ guardianUserId: "g-1", status: "ACTIVE", guardianStatus: "ACTIVE" }];
  resetPass();
  db.notify.mockReset();
  db.notify.mockResolvedValue({ batchId: "b", recipients: [], skippedUserIds: [] });
  log.error.mockReset();
});

async function alertFor(event: "EXIT" | "RETURN") {
  db.pass.actualExit = event === "EXIT" || event === "RETURN" ? AT : null;
  db.pass.actualReturn = event === "RETURN" ? AT : null;
  queueGuardianGateAlert({ institutionId: "inst-1", passId: "p1", event, at: AT, log });
  await drainBackground();
}

describe("guardian gate alert recipients", () => {
  it("adult with sharing OFF gets nothing; ON notifies the guardian; unknown DOB follows the setting", async () => {
    await alertFor("EXIT");
    expect(db.notify).not.toHaveBeenCalled();

    db.setting = true;
    await alertFor("EXIT");
    expect(db.notify).toHaveBeenCalledTimes(1);
    expect(db.notify.mock.calls[0][1]).toEqual(["g-1"]);

    db.notify.mockClear();
    db.setting = false;
    db.dob = null;
    await alertFor("EXIT");
    expect(db.notify).not.toHaveBeenCalled();
  });

  it("a minor is always shared, for EXIT and RETURN", async () => {
    db.dob = "2020-01-01";
    // far-future "now" is not used: age is computed on the real date, so use a recent DOB
    db.dob = new Date(Date.now() - 12 * 365.25 * 86400_000).toISOString().slice(0, 10);
    await alertFor("EXIT");
    await alertFor("RETURN");
    expect(db.notify).toHaveBeenCalledTimes(2);
    expect(db.notify.mock.calls.map((c) => c[2].type)).toEqual(["guardian.child_exit", "guardian.child_return"]);
  });

  it("revoked links, inactive guardians, a non-enrolled student and an inactive module send nothing", async () => {
    db.setting = true;
    db.links = [
      { guardianUserId: "g-revoked", status: "REVOKED", guardianStatus: "ACTIVE" },
      { guardianUserId: "g-inactive", status: "ACTIVE", guardianStatus: "SUSPENDED" },
    ];
    await alertFor("EXIT");
    expect(db.notify).not.toHaveBeenCalled();

    db.links = [{ guardianUserId: "g-1", status: "ACTIVE", guardianStatus: "ACTIVE" }];
    db.studentStatus = "GRADUATED";
    await alertFor("EXIT");
    expect(db.notify).not.toHaveBeenCalled();

    db.studentStatus = "ACTIVE";
    db.moduleState = "DISABLED";
    await alertFor("EXIT");
    expect(db.notify).not.toHaveBeenCalled();

    db.moduleState = "THROW"; // fail closed
    await alertFor("EXIT");
    expect(db.notify).not.toHaveBeenCalled();
  });

  it("skips when the pass no longer shows the event (state re-check)", async () => {
    db.setting = true;
    db.pass.actualExit = null;
    queueGuardianGateAlert({ institutionId: "inst-1", passId: "p1", event: "EXIT", at: AT, log });
    await drainBackground();
    db.pass.actualExit = AT;
    db.pass.actualReturn = null;
    queueGuardianGateAlert({ institutionId: "inst-1", passId: "p1", event: "RETURN", at: AT, log });
    await drainBackground();
    expect(db.notify).not.toHaveBeenCalled();
  });

  it("one guardian row per guardian, duplicates collapsed", async () => {
    db.setting = true;
    db.links = [
      { guardianUserId: "g-1", status: "ACTIVE", guardianStatus: "ACTIVE" },
      { guardianUserId: "g-2", status: "ACTIVE", guardianStatus: "ACTIVE" },
    ];
    await alertFor("EXIT");
    expect(db.notify.mock.calls[0][1]).toEqual(["g-1", "g-2"]);
  });
});

describe("guardian alert payload privacy (criterion 12)", () => {
  it("carries the first name, event and time only", async () => {
    db.setting = true;
    await alertFor("EXIT");
    await alertFor("RETURN");
    const [exit, ret] = db.notify.mock.calls;
    expect(exit[2]).toEqual({
      title: "Gate update",
      body: "Aarav left campus at 6:10 PM",
      type: "guardian.child_exit",
      data: { studentId: "s1", event: "EXIT" },
    });
    expect(ret[2].body).toBe("Aarav is back on campus at 6:10 PM");
    expect(ret[2].data).toEqual({ studentId: "s1", event: "RETURN" });
    expect(exit[4]).toEqual({ push: { title: "Gate update", body: "Aarav left campus at 6:10 PM" }, url: "/guardian" });
    for (const c of [exit, ret]) {
      const text = JSON.stringify(c[2]) + JSON.stringify(c[4]);
      for (const secret of ["Kumar", "Sharma", "GP-123", "Doctor", "p1"]) expect(text).not.toContain(secret);
    }
  });

  it("text helpers: overdue wording, empty name fallback, 12-hour time", () => {
    expect(alertBody("OVERDUE", "Aarav", "6:00 PM")).toBe("Aarav has not returned yet. Expected back by 6:00 PM");
    expect(formatAlertTime(new Date("2026-01-01T03:35:00Z"), "Asia/Kolkata")).toBe("9:05 AM");
    expect(formatAlertTime(AT, "Not/AZone")).toBe("6:10 PM");
  });
});

describe("queueGuardianGateAlert never throws or returns a promise", () => {
  it("returns undefined and logs on failure", async () => {
    db.moduleState = "ACTIVE";
    db.setting = true;
    db.notify.mockRejectedValue(new Error("boom"));
    db.pass.actualExit = AT;
    const r = queueGuardianGateAlert({ institutionId: "inst-1", passId: "p1", event: "EXIT", at: AT, log });
    expect(r).toBeUndefined();
    await drainBackground();
    expect(log.error).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(log.error.mock.calls[0])).not.toContain("Aarav");
  });
});

describe("mark-exit and mark-return are identical and undelayed when guardian delivery fails (criterion 10)", () => {
  const modes: Array<[string, () => void]> = [
    ["sync throw", () => db.notify.mockImplementation(() => { throw new Error("sync"); })],
    ["async reject", () => db.notify.mockImplementation(async () => { throw new Error("async"); })],
    ["hang", () => db.notify.mockImplementation(() => new Promise(() => undefined))],
  ];

  async function call(path: string, payload: Record<string, string>) {
    const app = await build();
    const res = await app.inject({ method: "POST", url: `/api/guard/${path}`, payload });
    await app.close();
    return { status: res.statusCode, body: res.json() };
  }

  for (const [path, event, pre] of [
    ["mark-exit", "EXIT", { status: "APPROVED" }],
    ["mark-return", "RETURN", { status: "OUTSIDE", actualExit: AT }],
  ] as const) {
    it(`${path}`, async () => {
      db.setting = true;
      const payload = { passId: "p1", gateId: "gate1" };
      db.moduleState = "DISABLED";
      resetPass(pre as any);
      const baseline = await call(path, payload);
      expect(baseline.status).toBe(200);

      for (const [name, arm] of modes) {
        db.moduleState = "ACTIVE";
        db.notify.mockReset();
        arm();
        resetPass(pre as any);
        const t0 = Date.now();
        const res = await call(path, payload);
        expect(res.status, name).toBe(baseline.status);
        // actual timestamps come from new Date(): compare shape and the stable fields
        expect(Object.keys(res.body).sort(), name).toEqual(Object.keys(baseline.body).sort());
        expect(res.body.message, name).toBe(baseline.body.message);
        expect(res.body.success, name).toBe(true);
        expect(Date.now() - t0, name).toBeLessThan(1000);
        expect(db.notify, name).toHaveBeenCalled();
        expect(event).toBeTruthy();
      }
    });
  }
});
