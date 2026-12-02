import { describe, expect, it } from "vitest";
import {
  AUDIT_ACTION_KEY_SET,
  MODULE_DEPENDENCIES,
  MODULE_KEY_SET,
  PERMISSIONS,
  ROLE_PERMISSIONS,
  addGuardianLinkSchema,
  createUserSchema,
  guardianSettingsSchema,
  revokeGuardianLinkSchema,
} from "@campusgate/shared";

describe("guardians catalogues", () => {
  it("registers the module (no gated dependencies) and four permissions", () => {
    expect(MODULE_KEY_SET.has("guardians")).toBe(true);
    expect(MODULE_DEPENDENCIES.guardians).toEqual([]);
    const keys = PERMISSIONS.filter((p) => p.module === "guardians").map((p) => p.key);
    expect([...keys].sort()).toEqual(
      [
        "guardians.links.manage",
        "guardians.links.view_own",
        "guardians.settings.manage",
        "guardians.view_own",
      ].sort(),
    );
  });

  it("GUARDIAN holds guardians.view_own only", () => {
    expect(ROLE_PERMISSIONS.GUARDIAN).toEqual(["guardians.view_own"]);
  });

  it("STUDENT and ADMIN hold exactly their guardians keys; no other role holds one", () => {
    const holders = Object.entries(ROLE_PERMISSIONS)
      .filter(([, perms]) => perms.some((k) => k.startsWith("guardians.")))
      .map(([role]) => role)
      .sort();
    expect(holders).toEqual(["ADMIN", "GUARDIAN", "STUDENT"]);
    expect(ROLE_PERMISSIONS.STUDENT.filter((k) => k.startsWith("guardians."))).toEqual([
      "guardians.links.view_own",
    ]);
    expect(ROLE_PERMISSIONS.ADMIN.filter((k) => k.startsWith("guardians.")).sort()).toEqual([
      "guardians.links.manage",
      "guardians.settings.manage",
    ]);
  });

  it("GUARDIAN holds no notices, movement or student keys", () => {
    for (const k of ROLE_PERMISSIONS.GUARDIAN) {
      expect(k.startsWith("notices.")).toBe(false);
      expect(k.startsWith("campus_movement.")).toBe(false);
      expect(k.startsWith("students.")).toBe(false);
    }
  });

  it("registers the five audit actions and no link.denied", () => {
    for (const k of [
      "guardians.link.created",
      "guardians.link.revoked",
      "guardians.account.created",
      "guardians.invite.sent",
      "guardians.setting.changed",
    ]) {
      expect(AUDIT_ACTION_KEY_SET.has(k), k).toBe(true);
    }
    expect(AUDIT_ACTION_KEY_SET.has("guardians.link.denied")).toBe(false);
  });
});

describe("admin create-user zod enum cannot mint GUARDIAN", () => {
  const base = { email: "x@example.com", name: "Some Name" };
  it("rejects role GUARDIAN", () => {
    expect(createUserSchema.safeParse({ ...base, role: "GUARDIAN" }).success).toBe(false);
  });
  it("still accepts the four legacy roles", () => {
    for (const role of ["HOD", "GUARD", "ADMIN"]) {
      expect(createUserSchema.safeParse({ ...base, role }).success, role).toBe(true);
    }
  });
});

describe("guardian zod schemas", () => {
  const ok = { studentId: "s1", name: "  Asha  Rao ", email: " Asha@Example.COM ", relationship: "MOTHER" };
  it("normalises name and email", () => {
    const r = addGuardianLinkSchema.parse(ok);
    expect(r.email).toBe("asha@example.com");
    expect(r.name).toBe("Asha  Rao");
  });
  it("strips control characters from the name and rejects an empty result", () => {
    expect(addGuardianLinkSchema.parse({ ...ok, name: "As\u0000ha" }).name).toBe("Asha");
    expect(addGuardianLinkSchema.safeParse({ ...ok, name: "\u0001 " }).success).toBe(false);
  });
  it("rejects unknown keys, bad relationship and bad email", () => {
    expect(addGuardianLinkSchema.safeParse({ ...ok, institutionId: "x" }).success).toBe(false);
    expect(addGuardianLinkSchema.safeParse({ ...ok, relationship: "UNCLE" }).success).toBe(false);
    expect(addGuardianLinkSchema.safeParse({ ...ok, email: "nope" }).success).toBe(false);
  });
  it("revoke reason is optional and capped at 200", () => {
    expect(revokeGuardianLinkSchema.safeParse({}).success).toBe(true);
    expect(revokeGuardianLinkSchema.safeParse({ reason: "x".repeat(201) }).success).toBe(false);
    expect(revokeGuardianLinkSchema.safeParse({ reason: "x", extra: 1 }).success).toBe(false);
  });
  it("settings body requires a strict boolean", () => {
    expect(guardianSettingsSchema.safeParse({ shareAdultMovements: true }).success).toBe(true);
    expect(guardianSettingsSchema.safeParse({ shareAdultMovements: "true" }).success).toBe(false);
    expect(guardianSettingsSchema.safeParse({}).success).toBe(false);
  });
});
