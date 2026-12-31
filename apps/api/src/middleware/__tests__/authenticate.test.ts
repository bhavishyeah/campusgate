import Fastify from "fastify";
import jwt from "@fastify/jwt";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@campusgate/db", () => {
  const prisma = {
    session: { findFirst: vi.fn(), update: vi.fn() },
    user: { findUnique: vi.fn() },
    institutionMembership: { findUnique: vi.fn() },
    $queryRaw: vi.fn(),
  };
  return {
    prisma,
    privilegedPrisma: prisma,
    withTenant: (_institutionId: string, fn: (tx: typeof prisma) => unknown) => fn(prisma),
    Prisma: {},
  };
});

import { prisma } from "@campusgate/db";
import { authenticate } from "../auth.js";
import { ROLE_PERMISSIONS } from "@campusgate/shared";

type MockFn = ReturnType<typeof vi.fn>;
const mocked = prisma as unknown as {
  session: { findFirst: MockFn; update: MockFn };
  user: { findUnique: MockFn };
  institutionMembership: { findUnique: MockFn };
  $queryRaw: MockFn;
};

// Build the membership roles[].role.permissions[].permission.key shape from a
// template role key.
function membershipRoles(...roleKeys: string[]) {
  return roleKeys.map((key) => ({
    role: {
      key,
      permissions: (ROLE_PERMISSIONS[key] ?? []).map((k) => ({ permission: { key: k } })),
    },
  }));
}

const sortedPerms = (key: string) => [...new Set(ROLE_PERMISSIONS[key] ?? [])].sort();

interface UserRow {
  id: string;
  role: string;
  institutionId: string;
  accountStatus?: string;
  institutionStatus?: string;
}
interface MembershipRow {
  id: string;
  membershipStatus: string;
  permissionsVersion: number;
  departmentScope?: string | null;
  roles: ReturnType<typeof membershipRoles>;
}

// Single place that knows how the DB reads are shaped, so every test below
// pins behaviour independently of the number of statements authenticate uses.
// authenticate reads user + institution + own-institution membership + roles +
// permissions in ONE parameterised $queryRaw row (null membership columns when
// there is no membership; no row when the user does not exist).
function mockDb(
  user: UserRow | null,
  membership?: MembershipRow | null | Error,
) {
  if (membership instanceof Error) {
    mocked.$queryRaw.mockRejectedValue(membership);
    return;
  }
  mocked.$queryRaw.mockResolvedValue(
    user
      ? [
          {
            id: user.id,
            role: user.role,
            institutionId: user.institutionId,
            accountStatus: user.accountStatus ?? "ACTIVE",
            institutionStatus: user.institutionStatus ?? "ACTIVE",
            membershipId: membership?.id ?? null,
            membershipStatus: membership?.membershipStatus ?? null,
            permissionsVersion: membership?.permissionsVersion ?? null,
            departmentScope: membership?.departmentScope ?? null,
            roles: membership?.roles ?? [],
          },
        ]
      : [],
  );
}

let seen: { auth: unknown; tenant: unknown };

async function makeApp() {
  const app = Fastify();
  await app.register(jwt, { secret: "test-secret" });
  // Record what authenticate left on the request, including on failures.
  app.addHook("onResponse", async (request) => {
    seen = { auth: request.auth, tenant: request.tenant };
  });
  // Echo the resolved auth/tenant so assertions can inspect them.
  app.get("/probe", { preHandler: [authenticate] }, async (request, reply) =>
    reply.send({
      auth: request.auth,
      tenant: request.tenant ?? null,
      legacyRole: request.user.role,
      user: request.user,
    }),
  );
  return app;
}

function sign(app: Awaited<ReturnType<typeof makeApp>>, payload: Record<string, unknown>) {
  return app.jwt.sign(payload as any);
}

function claims(over: Record<string, unknown> = {}) {
  return {
    userId: "u1",
    membershipId: "m1",
    institutionId: "inst-1",
    roles: ["STUDENT"],
    permissions: sortedPerms("STUDENT"),
    permissionsVersion: 1,
    role: "STUDENT",
    ...over,
  };
}

async function get(app: Awaited<ReturnType<typeof makeApp>>, token?: string) {
  return app.inject({
    method: "GET",
    url: "/probe",
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
}

function expectNoAuth() {
  expect(seen.auth).toBeUndefined();
  expect(seen.tenant).toBeUndefined();
}

const student: UserRow = { id: "u1", role: "STUDENT", institutionId: "inst-1" };
const activeMembership = (over: Partial<MembershipRow> = {}): MembershipRow => ({
  id: "m1",
  membershipStatus: "ACTIVE",
  permissionsVersion: 1,
  roles: membershipRoles("STUDENT"),
  ...over,
});

describe("authenticate pipeline", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocked.session.update.mockResolvedValue({});
  });

  it("SUPER_ADMIN branch: platform permissions, membershipId null, tenant undefined", async () => {
    const app = await makeApp();
    mockDb({ id: "u-super", role: "SUPER_ADMIN", institutionId: "inst-platform" }, null);
    const token = sign(
      app,
      claims({
        userId: "u-super",
        membershipId: null,
        institutionId: "inst-platform",
        roles: ["SUPER_ADMIN"],
        permissions: [],
        permissionsVersion: null,
        role: "SUPER_ADMIN",
        jti: "jti-s",
      }),
    );
    mocked.session.findFirst.mockResolvedValue({ id: "s", expiresAt: new Date(), lastActiveAt: new Date() });
    const res = await get(app, token);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.auth.membershipId).toBeNull();
    expect(body.auth.permissionsVersion).toBeNull();
    expect(body.auth.departmentScope).toBeNull();
    expect(body.auth.institutionId).toBe("inst-platform");
    expect(body.auth.roles).toEqual(["SUPER_ADMIN"]);
    expect(body.auth.permissions).toEqual(sortedPerms("SUPER_ADMIN"));
    // tenant MUST be left unset for a super admin
    expect(body.tenant).toBeNull();
    expect(body.user.role).toBe("SUPER_ADMIN");
    expect(body.user.jti).toBe("jti-s");
  });

  it("membership branch: resolves roles/permissions and sets tenant", async () => {
    const app = await makeApp();
    mockDb({ id: "u-hod", role: "HOD", institutionId: "inst-1" }, activeMembership({
      id: "mbr-1",
      permissionsVersion: 3,
      roles: membershipRoles("HOD"),
    }));
    const token = sign(
      app,
      claims({ userId: "u-hod", membershipId: "mbr-1", roles: ["HOD"], permissions: sortedPerms("HOD"), permissionsVersion: 3, role: "HOD" }),
    );
    const res = await get(app, token);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.auth.membershipId).toBe("mbr-1");
    expect(body.auth.institutionId).toBe("inst-1");
    expect(body.auth.roles).toEqual(["HOD"]);
    expect(body.auth.permissions).toEqual(sortedPerms("HOD"));
    expect(body.tenant).toEqual({ institutionId: "inst-1" });
    expect(body.legacyRole).toBe("HOD");
    expect(res.headers["x-session-stale"]).toBeUndefined();
  });

  it("missing or invalid JWT -> 401 Unauthorized, no DB read", async () => {
    const app = await makeApp();
    for (const token of [undefined, "not-a-jwt"]) {
      const res = await get(app, token);
      expect(res.statusCode).toBe(401);
      expect(res.json()).toEqual({ error: "Unauthorized" });
      expectNoAuth();
    }
    expect(mocked.session.findFirst).not.toHaveBeenCalled();
    expect(mocked.$queryRaw).not.toHaveBeenCalled();
    expect(mocked.user.findUnique).not.toHaveBeenCalled();
  });

  it("jti present and session revoked/missing -> 401, no user or membership read", async () => {
    const app = await makeApp();
    mocked.session.findFirst.mockResolvedValue(null);
    const res = await get(app, sign(app, claims({ jti: "j1" })));
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ error: "Session revoked or expired" });
    expectNoAuth();
    expect(mocked.session.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { jti: "j1", revoked: false } }),
    );
    expect(mocked.$queryRaw).not.toHaveBeenCalled();
    expect(mocked.user.findUnique).not.toHaveBeenCalled();
    expect(mocked.institutionMembership.findUnique).not.toHaveBeenCalled();
  });

  it("expiresAt is selected but not compared to now (pinned as-is)", async () => {
    const app = await makeApp();
    mockDb(student, activeMembership());
    mocked.session.findFirst.mockResolvedValue({
      id: "s",
      expiresAt: new Date(Date.now() - 86_400_000),
      lastActiveAt: new Date(),
    });
    const res = await get(app, sign(app, claims({ jti: "j1" })));
    expect(res.statusCode).toBe(200);
  });

  it("token without jti skips the session check", async () => {
    const app = await makeApp();
    mockDb(student, activeMembership());
    const res = await get(app, sign(app, claims()));
    expect(res.statusCode).toBe(200);
    expect(mocked.session.findFirst).not.toHaveBeenCalled();
    expect(mocked.session.update).not.toHaveBeenCalled();
  });

  it("user missing -> 401 Unauthorized", async () => {
    const app = await makeApp();
    mockDb(null);
    const res = await get(app, sign(app, claims()));
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ error: "Unauthorized" });
    expectNoAuth();
  });

  it("accountStatus not ACTIVE -> 401 Unauthorized", async () => {
    const app = await makeApp();
    mockDb({ ...student, accountStatus: "SUSPENDED" }, activeMembership());
    const res = await get(app, sign(app, claims()));
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ error: "Unauthorized" });
    expectNoAuth();
  });

  it("institution not ACTIVE -> 403 Institution is suspended", async () => {
    const app = await makeApp();
    mockDb({ ...student, institutionStatus: "SUSPENDED" }, activeMembership());
    const res = await get(app, sign(app, claims()));
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: "Institution is suspended" });
    expectNoAuth();
  });

  it("institution suspended also blocks SUPER_ADMIN", async () => {
    const app = await makeApp();
    mockDb({ id: "u-super", role: "SUPER_ADMIN", institutionId: "p", institutionStatus: "SUSPENDED" }, null);
    const res = await get(app, sign(app, claims({ userId: "u-super", role: "SUPER_ADMIN" })));
    expect(res.statusCode).toBe(403);
    expectNoAuth();
  });

  it("missing membership for a non-superadmin -> 401 Unauthorized", async () => {
    const app = await makeApp();
    mockDb(student, null);
    const res = await get(app, sign(app, claims()));
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ error: "Unauthorized" });
    expectNoAuth();
  });

  it("suspended membership -> 403 Membership suspended", async () => {
    const app = await makeApp();
    mockDb(student, activeMembership({ membershipStatus: "SUSPENDED" }));
    const res = await get(app, sign(app, claims()));
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: "Membership suspended" });
    expectNoAuth();
  });

  it("membership load DB error -> 500 fail-closed, no auth attached", async () => {
    const app = await makeApp();
    mockDb(student, new Error("db down"));
    const res = await get(app, sign(app, claims()));
    expect(res.statusCode).toBe(500);
    expectNoAuth();
  });

  it("permissionsVersion equal: token permissions used, no x-session-stale header", async () => {
    const app = await makeApp();
    mockDb(student, activeMembership({ permissionsVersion: 7 }));
    const res = await get(app, sign(app, claims({ permissions: ["token.only"], permissionsVersion: 7 })));
    expect(res.statusCode).toBe(200);
    expect(res.json().auth.permissions).toEqual(["token.only"]);
    expect(res.headers["x-session-stale"]).toBeUndefined();
  });

  it("permissionsVersion mismatch: header set, permissions re-resolved from DB roles", async () => {
    const app = await makeApp();
    mockDb({ id: "u1", role: "ADMIN", institutionId: "inst-1" }, activeMembership({
      permissionsVersion: 5,
      roles: membershipRoles("ADMIN"),
    }));
    const res = await get(app, sign(app, claims({ role: "ADMIN", permissions: ["stale.key"], permissionsVersion: 4 })));
    expect(res.statusCode).toBe(200);
    expect(res.headers["x-session-stale"]).toBe("1");
    const body = res.json();
    expect(body.auth.permissions).toEqual(sortedPerms("ADMIN"));
    expect(body.auth.permissions).not.toContain("stale.key");
    expect(body.auth.permissionsVersion).toBe(5);
  });

  it("stale token with null version vs numeric DB version re-resolves", async () => {
    const app = await makeApp();
    mockDb(student, activeMembership({ permissionsVersion: 0 }));
    const res = await get(app, sign(app, claims({ permissions: ["stale.key"], permissionsVersion: null })));
    expect(res.headers["x-session-stale"]).toBe("1");
    expect(res.json().auth.permissions).toEqual(sortedPerms("STUDENT"));
  });

  it("resolvePermissions throwing -> 500, never falls back to token permissions", async () => {
    const app = await makeApp();
    // A role whose permissions is not iterable makes resolvePermissions throw.
    mockDb(student, activeMembership({
      permissionsVersion: 2,
      roles: [{ role: { key: "STUDENT", permissions: null } }] as any,
    }));
    const res = await get(app, sign(app, claims({ permissions: ["token.only"], permissionsVersion: 1 })));
    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({ error: "Internal Server Error" });
    expectNoAuth();
  });

  it("role keys are de-duplicated and sorted", async () => {
    const app = await makeApp();
    mockDb(student, activeMembership({ roles: membershipRoles("STUDENT", "HOD", "STUDENT") }));
    const res = await get(app, sign(app, claims()));
    expect(res.json().auth.roles).toEqual(["HOD", "STUDENT"]);
  });

  it("departmentScope is passed through", async () => {
    const app = await makeApp();
    mockDb(student, activeMembership({ departmentScope: "dept-9" }));
    const res = await get(app, sign(app, claims()));
    expect(res.json().auth.departmentScope).toBe("dept-9");
  });

  it("request.user keeps the legacy role and jti, and takes ids from the DB", async () => {
    const app = await makeApp();
    mockDb(student, activeMembership({ id: "m-db", permissionsVersion: 1 }));
    mocked.session.findFirst.mockResolvedValue({ id: "s", expiresAt: new Date(), lastActiveAt: new Date() });
    const res = await get(app, sign(app, claims({ membershipId: "m-forged", jti: "j9" })));
    const user = res.json().user;
    expect(user.role).toBe("STUDENT");
    expect(user.jti).toBe("j9");
    expect(user.membershipId).toBe("m-db");
    expect(user.institutionId).toBe("inst-1");
  });

  it("GUARDIAN goes through the normal membership branch", async () => {
    const app = await makeApp();
    mockDb({ id: "u1", role: "GUARDIAN", institutionId: "inst-1" }, activeMembership({
      roles: membershipRoles("GUARDIAN"),
    }));
    const res = await get(app, sign(app, claims({ role: "GUARDIAN", roles: ["GUARDIAN"], permissions: sortedPerms("GUARDIAN") })));
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.legacyRole).toBe("GUARDIAN");
    expect(body.auth.membershipId).toBe("m1");
    expect(body.auth.roles).toEqual(["GUARDIAN"]);
    expect(body.tenant).toEqual({ institutionId: "inst-1" });
  });

  it("statement count: session.findFirst once, one $queryRaw, no Prisma user/membership reads", async () => {
    const app = await makeApp();
    mockDb(student, activeMembership());
    mocked.session.findFirst.mockResolvedValue({ id: "s", expiresAt: new Date(), lastActiveAt: new Date() });
    const res = await get(app, sign(app, claims({ jti: "j1" })));
    expect(res.statusCode).toBe(200);
    expect(mocked.session.findFirst).toHaveBeenCalledTimes(1);
    expect(mocked.$queryRaw).toHaveBeenCalledTimes(1);
    expect(mocked.user.findUnique).not.toHaveBeenCalled();
    expect(mocked.institutionMembership.findUnique).not.toHaveBeenCalled();
    expect(mocked.session.update).not.toHaveBeenCalled();
  });

  it("the read binds only the token userId and scopes the membership to the user's own institution", async () => {
    const app = await makeApp();
    mockDb(student, activeMembership());
    await get(app, sign(app, claims({ userId: "u1" })));
    const [strings, ...values] = mocked.$queryRaw.mock.calls[0];
    expect(values).toEqual(["u1"]);
    const sql = (strings as string[]).join("?").replace(/\s+/g, " ");
    expect(sql).toContain('m."userId" = u."id" AND m."institutionId" = u."institutionId"');
    expect(sql).toContain('WHERE u."id" = ?');
  });

  it("SUPER_ADMIN does not depend on a membership (a suspended one is ignored)", async () => {
    const app = await makeApp();
    mockDb(
      { id: "u-super", role: "SUPER_ADMIN", institutionId: "inst-platform" },
      activeMembership({ membershipStatus: "SUSPENDED" }),
    );
    const res = await get(app, sign(app, claims({ userId: "u-super", role: "SUPER_ADMIN" })));
    expect(res.statusCode).toBe(200);
    expect(res.json().auth.membershipId).toBeNull();
    expect(res.json().tenant).toBeNull();
  });

  describe("lastActiveAt throttle", () => {
    const superUser: UserRow = { id: "u-super", role: "SUPER_ADMIN", institutionId: "inst-platform" };
    const superClaims = {
      userId: "u-super",
      membershipId: null,
      institutionId: "inst-platform",
      roles: ["SUPER_ADMIN"],
      permissions: [],
      permissionsVersion: null,
      role: "SUPER_ADMIN",
      jti: "jti-1",
    };

    async function call(ageMs: number) {
      const app = await makeApp();
      mockDb(superUser, null);
      mocked.session.findFirst.mockResolvedValue({
        id: "s1",
        expiresAt: new Date(Date.now() + 3_600_000),
        lastActiveAt: new Date(Date.now() - ageMs),
      });
      return get(app, sign(app, superClaims));
    }

    it("does not write when lastActiveAt is recent (30s)", async () => {
      const res = await call(30_000);
      expect(res.statusCode).toBe(200);
      expect(mocked.session.update).not.toHaveBeenCalled();
    });

    it("writes exactly once when lastActiveAt is old (120s)", async () => {
      const res = await call(120_000);
      expect(res.statusCode).toBe(200);
      expect(mocked.session.update).toHaveBeenCalledTimes(1);
    });

    it("still returns 401 for a missing session and does not write", async () => {
      const app = await makeApp();
      mocked.session.findFirst.mockResolvedValue(null);
      const res = await get(app, sign(app, superClaims));
      expect(res.statusCode).toBe(401);
      expect(res.json()).toEqual({ error: "Session revoked or expired" });
      expect(mocked.session.update).not.toHaveBeenCalled();
    });

    it("an update rejection does not fail the request", async () => {
      mocked.session.update.mockRejectedValue(new Error("db down"));
      const res = await call(120_000);
      expect(res.statusCode).toBe(200);
    });
  });
});
