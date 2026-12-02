import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("@campusgate/db", () => ({ privilegedPrisma: {}, prisma: {}, withTenant: vi.fn() }));
import { resolveAudience } from "../notices/audience.js";
import { broadcastToInstitution, notifyInstitution } from "../notifications.js";
import { registerSocket, sendToUser, wsConnections } from "../../routes/ws.js";
import { InMemoryPushSender, setPushSender } from "../push/index.js";
import { PushDispatcher, setPushDispatcher } from "../push/dispatcher.js";

describe("notice audience never reaches GUARDIAN", () => {
  function capture() {
    const calls: any[] = [];
    const tx: any = {
      institutionMembership: {
        findMany: async (a: any) => {
          calls.push(a.where.roles.some.role.key);
          return [];
        },
      },
    };
    return { tx, calls };
  }
  it("an INSTITUTION clause without roles excludes the GUARDIAN role key", async () => {
    const { tx, calls } = capture();
    await resolveAudience(tx, "i", { clauses: [{ type: "INSTITUTION" }] } as any);
    expect(calls[0].notIn).toEqual(expect.arrayContaining(["GUARDIAN", "APPLICANT", "SUPER_ADMIN"]));
  });
  it("an explicit roles: [GUARDIAN] clause resolves to nobody", async () => {
    const { tx, calls } = capture();
    await resolveAudience(tx, "i", { clauses: [{ type: "INSTITUTION", roles: ["GUARDIAN"] }] } as any);
    expect(calls[0]).toEqual({ in: [] });
    const mixed = capture();
    await resolveAudience(mixed.tx, "i", { clauses: [{ type: "INSTITUTION", roles: ["GUARDIAN", "HOD"] }] } as any);
    expect(mixed.calls[0]).toEqual({ in: ["HOD"] });
  });
});

describe("emergency fan-out", () => {
  beforeEach(() => {
    wsConnections.clear();
    setPushSender(new InMemoryPushSender());
    const d = new PushDispatcher({ sender: () => new InMemoryPushSender() });
    (d as any).enqueue = vi.fn();
    setPushDispatcher(d);
  });

  it("notifyInstitution queries users with role not GUARDIAN, so no row or push is made for one", async () => {
    const users = [
      { id: "stu", role: "STUDENT" },
      { id: "guard1", role: "GUARDIAN" },
    ];
    const created: string[] = [];
    let whereSeen: any;
    const db: any = {
      user: {
        findMany: async ({ where }: any) => {
          if (where.id?.in) return where.id.in.map((id: string) => ({ id }));
          whereSeen = where;
          return users.filter((u) => (where.role?.not ? u.role !== where.role.not : true)).map((u) => ({ id: u.id }));
        },
      },
      notification: {
        createManyAndReturn: async ({ data }: any) => {
          for (const d of data) created.push(d.userId);
          return data.map((d: any, i: number) => ({ id: `n${i}`, read: false, createdAt: new Date(), ...d }));
        },
      },
    };
    await notifyInstitution("inst-1", { title: "T", body: "B", type: "emergency.declared" }, db);
    expect(whereSeen.role).toEqual({ not: "GUARDIAN" });
    expect(created).toEqual(["stu"]);
  });

  it("a GUARDIAN socket gets no institution broadcast, a STUDENT socket does, and the guardian still gets per-user messages", () => {
    const sock = () => ({ readyState: 1, send: vi.fn(), close: vi.fn() }) as any;
    const g = sock();
    const s = sock();
    registerSocket("guardian", { socket: g, institutionId: "i1", isGuardian: true });
    registerSocket("student", { socket: s, institutionId: "i1" });
    broadcastToInstitution("i1", { type: "emergency_declared", data: { id: "e1" } });
    expect(g.send).not.toHaveBeenCalled();
    expect(s.send).toHaveBeenCalledTimes(1);
    expect(sendToUser("guardian", "hello")).toBe(1);
    expect(g.send).toHaveBeenCalledWith("hello");
  });
});
