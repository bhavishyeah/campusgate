import { describe, expect, it, vi } from "vitest";
vi.mock("@campusgate/db", () => ({ privilegedPrisma: {}, prisma: {}, withTenant: vi.fn() }));
import { notifyUser } from "../notifications.js";
import { setPushSender, InMemoryPushSender } from "../push/index.js";

const payload = { title: "T", body: "B", type: "GATE_EXIT", data: { passId: "p1" } };
function fakeDb(known = true) {
  return {
    user: { findUnique: vi.fn(async () => (known ? { institutionId: "inst-looked-up" } : null)) },
    notification: {
      create: vi.fn(async ({ data }: any) => ({ id: "n1", read: false, createdAt: new Date(), ...data })),
    },
  } as any;
}

describe("notifyUser institutionId option", () => {
  setPushSender(new InMemoryPushSender());

  it("without the option looks the user up and uses the looked-up institution (1 + 1 statements)", async () => {
    const db = fakeDb();
    const n = await notifyUser("u1", payload, db, { push: false });
    expect(db.user.findUnique).toHaveBeenCalledTimes(1);
    expect(db.notification.create.mock.calls[0][0].data.institutionId).toBe("inst-looked-up");
    expect(n.institutionId).toBe("inst-looked-up");
  });

  it("without the option still throws when the user does not exist, and writes nothing", async () => {
    const db = fakeDb(false);
    await expect(notifyUser("ghost", payload, db, { push: false })).rejects.toThrow(/user ghost not found/);
    expect(db.notification.create).not.toHaveBeenCalled();
  });

  it("with the option skips the lookup and writes the given institution (1 statement)", async () => {
    const db = fakeDb();
    const n = await notifyUser("u1", payload, db, { push: false, institutionId: "inst-1" });
    expect(db.user.findUnique).not.toHaveBeenCalled();
    expect(db.notification.create).toHaveBeenCalledTimes(1);
    expect(db.notification.create.mock.calls[0][0].data).toMatchObject({ userId: "u1", institutionId: "inst-1" });
    expect(n.institutionId).toBe("inst-1");
  });
});