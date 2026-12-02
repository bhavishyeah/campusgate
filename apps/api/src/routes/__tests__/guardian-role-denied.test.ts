import Fastify from "fastify";
import { describe, expect, it, vi } from "vitest";
import { ROLE_PERMISSIONS, createUserSchema } from "@campusgate/shared";

// Any database touch means a request got past the permission gate: fail loudly.
vi.mock("@campusgate/db", () => {
  const boom = () => {
    throw new Error("database touched by a GUARDIAN request");
  };
  const deep: any = new Proxy(boom, { get: () => deep, apply: boom });
  return { withTenant: boom, privilegedPrisma: deep, prisma: deep, Prisma: {} };
});
vi.mock("../../middleware/auth.js", () => ({
  authenticate: async (request: any) => {
    request.user = { userId: "guardian-1", institutionId: "inst-1", role: "GUARDIAN" };
    request.auth = {
      userId: "guardian-1",
      institutionId: "inst-1",
      roles: ["GUARDIAN"],
      permissions: [...ROLE_PERMISSIONS.GUARDIAN],
      membershipId: "m",
      permissionsVersion: 1,
      departmentScope: null,
    };
    request.tenant = { institutionId: "inst-1" };
  },
}));

import { studentRoutes } from "../student.js";
import { hodRoutes } from "../hod.js";
import { guardRoutes } from "../guard.js";
import { adminRoutes } from "../admin.js";
import { accountInviteRoutes } from "../account-invites.js";

async function build() {
  const app = Fastify();
  await app.register(studentRoutes, { prefix: "/api/student" });
  await app.register(hodRoutes, { prefix: "/api/hod" });
  await app.register(guardRoutes, { prefix: "/api/guard" });
  await app.register(adminRoutes, { prefix: "/api/admin" });
  await app.register(accountInviteRoutes, { prefix: "/api/account-invites" });
  return app;
}

describe("a GUARDIAN token is denied on staff, student and guard routes", () => {
  const cases: Array<[string, string]> = [
    ["GET", "/api/student/dashboard"],
    ["POST", "/api/student/gate-pass"],
    ["GET", "/api/student/me/profile"],
    ["GET", "/api/hod/requests"],
    ["POST", "/api/hod/approve"],
    ["POST", "/api/guard/verify"],
    ["POST", "/api/guard/mark-exit"],
    ["POST", "/api/guard/mark-return"],
    ["GET", "/api/admin/emergency"],
    ["POST", "/api/admin/emergency/declare"],
    ["POST", "/api/account-invites/users/some-user"],
    ["POST", "/api/account-invites/students/some-user"],
  ];
  it.each(cases)("%s %s gives 403", async (method, url) => {
    const app = await build();
    const r = await app.inject({ method: method as any, url, payload: {} });
    expect(r.statusCode, `${method} ${url}`).toBe(403);
    await app.close();
  });

  it("holds exactly the guardian permission and no staff or student key", () => {
    expect([...ROLE_PERMISSIONS.GUARDIAN]).toEqual(["guardians.view_own"]);
  });

  it("the admin create-user schema cannot mint a GUARDIAN", () => {
    const base = { email: "a@b.com", name: "Parent One" };
    expect(createUserSchema.safeParse({ ...base, role: "GUARDIAN" }).success).toBe(false);
    expect(createUserSchema.safeParse({ ...base, role: "STUDENT" }).success).toBe(true);
  });
});
