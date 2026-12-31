import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  pass: null as any,
  student: null as any,
  activePass: null as any,
  findFirst: vi.fn(),
  updateMany: vi.fn(),
  notifyUser: vi.fn(),
  audit: vi.fn(),
}));
vi.mock("@campusgate/db", () => {
  const deep: any = new Proxy(() => undefined, { get: () => deep, apply: () => undefined });
  return {
    privilegedPrisma: deep,
    prisma: deep,
    Prisma: {},
    withTenant: (_i: string, fn: any) =>
      fn({ gatePass: { findFirst: h.findFirst, updateMany: h.updateMany } }),
  };
});
vi.mock("../../middleware/auth.js", () => ({
  authenticate: async (request: any) => {
    request.user = { userId: "u-1", institutionId: "inst-1", role: "GUARD" };
    request.tenant = { institutionId: "inst-1" };
  },
}));
vi.mock("../../services/authz-engine.js", () => ({
  requirePermission: () => async () => undefined,
  requireModuleActive: () => async () => undefined,
}));
vi.mock("../../services/authz.js", async (orig) => ({
  ...(await orig<any>()),
  getStudentInTenant: async () => h.student,
}));
vi.mock("../../services/notifications.js", () => ({ notifyUser: h.notifyUser }));
vi.mock("../../services/audit.js", () => ({ recordAuditEvent: h.audit }));
import { guardRoutes } from "../guard.js";
import { studentRoutes } from "../student.js";

const future = new Date(Date.now() + 3_600_000);
const past = new Date(Date.now() - 3_600_000);
const mkPass = (over: any = {}) => ({
  id: "p1",
  passNumber: "GP-1",
  status: "APPROVED",
  qrExpiresAt: future,
  customReason: null,
  approvedAt: null,
  requestedExit: new Date(),
  expectedReturn: future,
  actualExit: null,
  actualReturn: null,
  student: { userId: "stu-user", name: "Stu", enrollmentNo: "E1", program: "BTech", department: { name: "CSE" } },
  reason: { label: "Medical" },
  approvedBy: { name: "Dr H" },
  ...over,
});
async function verify() {
  const app = Fastify();
  await app.register(guardRoutes, { prefix: "/api/guard" });
  const res = await app.inject({ method: "POST", url: "/api/guard/verify", payload: { qrToken: "tok-1" } });
  return res.json();
}

beforeEach(() => {
  h.findFirst.mockReset();
  h.updateMany.mockReset();
  h.notifyUser.mockReset();
  h.audit.mockReset();
  h.student = null;
});

describe("POST /api/guard/verify", () => {
  it("scopes the single read to the institution and no longer loads gate events", async () => {
    h.findFirst.mockResolvedValue(mkPass());
    await verify();
    expect(h.findFirst).toHaveBeenCalledTimes(1);
    const arg = h.findFirst.mock.calls[0][0];
    expect(arg.where).toEqual({ qrToken: "tok-1", student: { user: { institutionId: "inst-1" } } });
    expect(arg.include).toEqual({ student: { include: { department: true } }, reason: true, approvedBy: true });
  });

  it.each([
    [null, "INVALID", "Pass not found"],
    [{ status: "REVOKED" }, "REVOKED", "This pass has been revoked"],
    [{ status: "COMPLETED" }, "COMPLETED", "This pass has already been completed"],
    [{ status: "CANCELLED" }, "CANCELLED", "This pass was cancelled"],
    [{ status: "REJECTED" }, "REJECTED", "This pass was rejected"],
    [{ status: "PENDING" }, "PENDING", "This pass has not been approved yet"],
  ])("status branch %j", async (over, status, message) => {
    h.findFirst.mockResolvedValue(over === null ? null : mkPass(over));
    expect(await verify()).toEqual({ valid: false, status, message });
  });

  it("APPROVED -> MARK_EXIT with the same pass payload", async () => {
    h.findFirst.mockResolvedValue(mkPass());
    const body = await verify();
    expect(body).toMatchObject({ valid: true, status: "APPROVED", action: "MARK_EXIT", message: "Pass verified successfully" });
    expect(body.pass).toMatchObject({
      id: "p1",
      passNumber: "GP-1",
      student: { name: "Stu", enrollmentNo: "E1", department: "CSE", program: "BTech" },
      reason: "Medical",
      approvedBy: "Dr H",
    });
  });

  it("OUTSIDE -> MARK_RETURN, and OVERDUE when past expectedReturn", async () => {
    h.findFirst.mockResolvedValue(mkPass({ status: "OUTSIDE" }));
    expect(await verify()).toMatchObject({ status: "OUTSIDE", action: "MARK_RETURN" });
    h.findFirst.mockResolvedValue(mkPass({ status: "OUTSIDE", expectedReturn: past }));
    expect(await verify()).toMatchObject({ status: "OVERDUE", action: "MARK_RETURN", message: "Student is overdue for return" });
  });

  it("timed-out QR: expires the pass, audits, and notifies with the scoped institutionId", async () => {
    h.findFirst.mockResolvedValue(mkPass({ qrExpiresAt: past }));
    h.updateMany.mockResolvedValue({ count: 1 });
    expect(await verify()).toEqual({ valid: false, status: "EXPIRED", message: "This pass has expired" });
    expect(h.updateMany).toHaveBeenCalledTimes(1);
    expect(h.audit).toHaveBeenCalledTimes(1);
    expect(h.notifyUser).toHaveBeenCalledTimes(1);
    const [userId, payload, , opts] = h.notifyUser.mock.calls[0];
    expect(userId).toBe("stu-user");
    expect(payload.type).toBe("PASS_EXPIRED");
    expect(opts).toEqual({ institutionId: "inst-1" });
  });

  it("timed-out QR lost the race: no audit, no notification", async () => {
    h.findFirst.mockResolvedValue(mkPass({ qrExpiresAt: past }));
    h.updateMany.mockResolvedValue({ count: 0 });
    expect((await verify()).status).toBe("EXPIRED");
    expect(h.audit).not.toHaveBeenCalled();
    expect(h.notifyUser).not.toHaveBeenCalled();
  });
});

describe("GET /api/student/dashboard", () => {
  async function dash() {
    const app = Fastify();
    await app.register(studentRoutes, { prefix: "/api/student" });
    return app.inject({ method: "GET", url: "/api/student/dashboard" });
  }
  it("404 when there is no student profile", async () => {
    expect((await dash()).statusCode).toBe(404);
    expect(h.findFirst).not.toHaveBeenCalled();
  });
  it.each([
    [null, "NO_ACTIVE_REQUEST"],
    [{ status: "PENDING" }, "PENDING_APPROVAL"],
    [{ status: "APPROVED" }, "GATE_PASS_APPROVED"],
    [{ status: "ACTIVE" }, "GATE_PASS_APPROVED"],
    [{ status: "OUTSIDE", expectedReturn: future }, "CURRENTLY_OUTSIDE"],
    [{ status: "OUTSIDE", expectedReturn: past }, "OVERDUE"],
  ])("movement state for %j", async (pass, state) => {
    h.student = { id: "sp-1", name: "Stu", enrollmentNo: "E1" };
    h.findFirst.mockResolvedValue(pass);
    const res = await dash();
    expect(res.json()).toMatchObject({ movementState: state, student: { id: "sp-1", name: "Stu", enrollmentNo: "E1" } });
    expect(h.findFirst.mock.calls[0][0].where.studentId).toBe("sp-1");
  });
});