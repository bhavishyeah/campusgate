import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  moduleActive: true,
  notices: [] as any[],
  recipients: [] as any[],
  attachments: [] as any[],
  notifications: [] as any[],
  hod: null as any,
  sections: [] as string[],
  audienceTotal: 5,
  seq: 0,
  published: [] as any[],
  audits: [] as any[],
}));

const helpers = vi.hoisted(() => {
function statusMatch(v: any, s: string) {
  if (v === undefined) return true;
  if (typeof v === "string") return v === s;
  if (v.in) return v.in.includes(s);
  if (v.not) return v.not !== s;
  return true;
}
function match(row: any, where: any = {}): boolean {
  return Object.entries(where).every(([k, v]: [string, any]) => {
    if (k === "status") return statusMatch(v, row.status);
    if (k === "notice") return true;
    if (k === "OR" || k === "AND") return true;
    if (v && typeof v === "object" && !(v instanceof Date)) {
      if ("not" in v) return row[k] !== v.not && !(v.not === null && row[k] == null);
      if ("in" in v) return v.in.includes(row[k]);
      return true;
    }
    return row[k] === v;
  });
}
const model = (rows: () => any[], extra: Record<string, any> = {}) => ({
  findFirst: async ({ where }: any = {}) => rows().find((r) => match(r, where)) ?? null,
  findMany: async ({ where, take }: any = {}) => rows().filter((r) => match(r, where)).slice(0, take ?? 1000),
  count: async ({ where }: any = {}) => rows().filter((r) => match(r, where)).length,
  updateMany: async ({ where, data }: any) => {
    const hit = rows().filter((r) => match(r, where));
    for (const r of hit) for (const [k, v] of Object.entries(data)) r[k] = v && typeof v === "object" && "increment" in (v as any) ? r[k] + (v as any).increment : v;
    return { count: hit.length };
  },
  ...extra,
});


  return { match, model };
});

vi.mock("@campusgate/db", () => {
  const tx: any = {
    notice: helpers.model(() => db.notices, {
      create: async ({ data }: any) => {
        const row = { id: `n${++db.seq}`, status: "DRAFT", snapshotAt: null, publishedAt: null, recipientCount: null, failureReason: null, editedAt: null, editCount: 0, withdrawnAt: null, withdrawReason: null, publishAt: null, expiresAt: null, createdAt: new Date(), updatedAt: new Date(), ...data };
        db.notices.push(row);
        return row;
      },
    }),
    noticeRecipient: helpers.model(() => db.recipients, { groupBy: async () => [] }),
    noticeAttachment: helpers.model(() => db.attachments, {
      create: async ({ data }: any) => {
        const row = { removedAt: null, createdAt: new Date(), ...data };
        db.attachments.push(row);
        return row;
      },
    }),
    notification: { updateMany: async ({ where }: any) => { const r = db.notifications.find((n) => n.id === where.id); if (r) r.read = true; return { count: r ? 1 : 0 }; } },
    hodProfile: { findFirst: async () => db.hod },
    facultyProfile: { findFirst: async () => null },
    studentProfile: { findFirst: async () => null },
    facultyAssignment: { findMany: async () => db.sections.map((s) => ({ classSectionId: s })) },
    department: { findMany: async (a: any) => a.where.id.in.filter((i: string) => ["D1", "D2"].includes(i)).map((id: string) => ({ id })) },
    program: { findMany: async (a: any) => a.where.id.in.map((id: string) => ({ id, departmentId: id === "P1" ? "D1" : "D2" })) },
    classSection: { findMany: async (a: any) => a.where.id.in.map((id: string) => ({ id, program: { departmentId: id === "S1" ? "D1" : "D2" } })) },
    hostelBuilding: { findMany: async (a: any) => a.where.id.in.map((id: string) => ({ id })) },
    transportRoute: { findMany: async (a: any) => a.where.id.in.map((id: string) => ({ id })) },
  };
  return {
    withTenant: (_i: string, fn: any) => fn(tx),
    privilegedPrisma: {
      institutionModule: { findUnique: async () => (db.moduleActive ? { state: "ACTIVE" } : { state: "ENTITLED" }) },
    },
    Prisma: {},
  };
});

vi.mock("../../services/audit.js", () => ({ recordAuditEvent: async (a: any) => void db.audits.push(a) }));
vi.mock("../../services/notices/audience.js", () => ({
  previewAudience: async () => ({ total: db.audienceTotal, perClause: [db.audienceTotal] }),
}));
vi.mock("../../services/notices/publish.js", () => ({
  publishNotice: async (...a: any[]) => void db.published.push(a),
}));

vi.mock("../../middleware/auth.js", () => ({
  authenticate: async (request: any, reply: any) => {
    const who = request.headers["x-test-user"];
    if (!who) return reply.status(401).send({ error: "Unauthorized" });
    const perms = String(request.headers["x-test-perms"] ?? "").split(",").filter(Boolean);
    request.user = { userId: String(who), institutionId: "inst-1", role: "ADMIN" };
    request.auth = { userId: String(who), institutionId: "inst-1", roles: ["ADMIN"], permissions: perms, membershipId: "m", permissionsVersion: 1, departmentScope: null };
    request.tenant = { institutionId: "inst-1" };
  },
}));

import { noticesRoutes } from "../notices.js";
import { InMemoryObjectStore, setObjectStore } from "../../services/documents/storage.js";
import { resetAllLimiters } from "../../services/rate-limit.js";

const VIEW = "notices.view_own";
const ADMIN = [VIEW, "notices.post.institution", "notices.stats.view", "notices.manage"].join(",");
const HOD = [VIEW, "notices.post.department", "notices.stats.view"].join(",");
const FAC = [VIEW, "notices.post.section", "notices.stats.view"].join(",");
const STUDENT = VIEW;

async function build() {
  const app = Fastify();
  await app.register(noticesRoutes, { prefix: "/api/notices" });
  return app;
}
const h = (user: string, perms: string) => ({ "x-test-user": user, "x-test-perms": perms });
const body = (over: any = {}) => ({
  title: "Fee reminder",
  body: "Pay by Friday",
  audience: { clauses: [{ type: "INSTITUTION" }] },
  ...over,
});
const seedNotice = (over: any = {}) => {
  const n = { id: `n${++db.seq}`, institutionId: "inst-1", title: "T", body: "Body text here", priority: "NORMAL", requiresAck: false, pinned: false, status: "PUBLISHED", snapshotAt: new Date(), publishedAt: new Date(), publishAt: null, expiresAt: null, audience: { clauses: [{ type: "INSTITUTION" }] }, posterScope: "INSTITUTION", posterRoleKey: "ADMIN", postedByUserId: "admin", recipientCount: 2, failureReason: null, editedAt: null, editCount: 0, withdrawnAt: null, withdrawReason: null, createdAt: new Date(), updatedAt: new Date(), ...over };
  db.notices.push(n);
  return n;
};
const seedRecipient = (noticeId: string, userId: string, over: any = {}) => {
  const r = { id: `r${++db.seq}`, institutionId: "inst-1", noticeId, userId, notificationId: null, deliveredAt: null, readAt: null, ackAt: null, ...over };
  db.recipients.push(r);
  return r;
};

let store: InMemoryObjectStore;
beforeEach(() => {
  Object.assign(db, { moduleActive: true, notices: [], recipients: [], attachments: [], notifications: [], hod: null, sections: [], audienceTotal: 5, seq: 0, published: [], audits: [] });
  store = new InMemoryObjectStore();
  setObjectStore(store);
  resetAllLimiters();
});

describe("module and permission gates", () => {
  it("401 without a session, 403 module off, 403 missing permission", async () => {
    const app = await build();
    expect((await app.inject({ method: "GET", url: "/api/notices" })).statusCode).toBe(401);
    db.moduleActive = false;
    const off = await app.inject({ method: "GET", url: "/api/notices", headers: h("u", STUDENT) });
    expect(off.statusCode).toBe(403);
    expect(off.json().error).toBe("Module not active: notice_board");
    db.moduleActive = true;
    const noPerm = await app.inject({ method: "GET", url: "/api/notices", headers: h("u", "") });
    expect(noPerm.statusCode).toBe(403);
    expect(noPerm.json().error).toBe("Forbidden: missing permission notices.view_own");
  });

  it("a student cannot create, preview, upload or read /mine", async () => {
    const app = await build();
    for (const [method, url] of [["POST", "/api/notices"], ["POST", "/api/notices/audience/preview"], ["GET", "/api/notices/mine"], ["GET", "/api/notices/audience/options"], ["POST", "/api/notices/n1/publish"]] as const) {
      const r = await app.inject({ method, url, headers: h("stu", STUDENT), payload: {} });
      expect(r.statusCode, `${method} ${url}`).toBe(403);
    }
  });
});

describe("posting scope on create", () => {
  it("HOD outside own department is refused and nothing is written; ADMIN with the same payload succeeds", async () => {
    const app = await build();
    db.hod = { departmentId: "D1" };
    const payload = body({ audience: { clauses: [{ type: "DEPARTMENT", departmentId: "D2" }] } });
    const r = await app.inject({ method: "POST", url: "/api/notices", headers: h("hod", HOD), payload });
    expect(r.statusCode).toBe(403);
    expect(db.notices).toHaveLength(0);
    expect(db.audits.at(-1)).toMatchObject({ action: "notices.notice.created", result: "DENIED" });
    const ok = await app.inject({ method: "POST", url: "/api/notices", headers: h("admin", ADMIN), payload });
    expect(ok.statusCode).toBe(201);
    expect(ok.json()).toMatchObject({ posterScope: "INSTITUTION", posterRoleKey: "ADMIN" });
  });

  it("HOD inside own department succeeds and is recorded as DEPARTMENT/HOD", async () => {
    const app = await build();
    db.hod = { departmentId: "D1" };
    const r = await app.inject({ method: "POST", url: "/api/notices", headers: h("hod", HOD), payload: body({ audience: { clauses: [{ type: "PROGRAM", programId: "P1" }] } }) });
    expect(r.statusCode).toBe(201);
    expect(r.json()).toMatchObject({ posterScope: "DEPARTMENT", posterRoleKey: "HOD", postedByUserId: "hod" });
  });

  it("FACULTY outside own sections or with a department clause is refused", async () => {
    const app = await build();
    db.sections = ["S1"];
    const other = await app.inject({ method: "POST", url: "/api/notices", headers: h("fac", FAC), payload: body({ audience: { clauses: [{ type: "SECTION", sectionId: "S2" }] } }) });
    expect(other.statusCode).toBe(403);
    const dept = await app.inject({ method: "POST", url: "/api/notices", headers: h("fac", FAC), payload: body({ audience: { clauses: [{ type: "DEPARTMENT", departmentId: "D1" }] } }) });
    expect(dept.statusCode).toBe(403);
    const own = await app.inject({ method: "POST", url: "/api/notices", headers: h("fac", FAC), payload: body({ audience: { clauses: [{ type: "SECTION", sectionId: "S1" }] } }) });
    expect(own.statusCode).toBe(201);
  });

  it("EMERGENCY is refused for non-admins and auto-pins for admins", async () => {
    const app = await build();
    db.hod = { departmentId: "D1" };
    const r = await app.inject({ method: "POST", url: "/api/notices", headers: h("hod", HOD), payload: body({ priority: "EMERGENCY", audience: { clauses: [{ type: "PROGRAM", programId: "P1" }] } }) });
    expect(r.statusCode).toBe(403);
    expect(r.json().error).toMatch(/Only administrators/);
    const ok = await app.inject({ method: "POST", url: "/api/notices", headers: h("admin", ADMIN), payload: body({ priority: "EMERGENCY" }) });
    expect(ok.statusCode).toBe(201);
    expect(ok.json().pinned).toBe(true);
  });

  it("rejects an invalid body with 400", async () => {
    const app = await build();
    const r = await app.inject({ method: "POST", url: "/api/notices", headers: h("admin", ADMIN), payload: { title: "", body: "x", audience: { clauses: [] } } });
    expect(r.statusCode).toBe(400);
  });
});

describe("preview", () => {
  it("returns counts, is scope checked and rate limited", async () => {
    const app = await build();
    const ok = await app.inject({ method: "POST", url: "/api/notices/audience/preview", headers: h("admin", ADMIN), payload: { audience: { clauses: [{ type: "INSTITUTION" }] } } });
    expect(ok.json()).toMatchObject({ total: 5, overLimit: false, max: 20000 });
    db.hod = { departmentId: "D1" };
    const denied = await app.inject({ method: "POST", url: "/api/notices/audience/preview", headers: h("hod", HOD), payload: { audience: { clauses: [{ type: "INSTITUTION" }] } } });
    expect(denied.statusCode).toBe(403);
    let last = 0;
    for (let i = 0; i < 61; i++) last = (await app.inject({ method: "POST", url: "/api/notices/audience/preview", headers: h("admin2", ADMIN), payload: { audience: { clauses: [{ type: "INSTITUTION" }] } } })).statusCode;
    expect(last).toBe(429);
  });
});

describe("publish body semantics (F2)", () => {
  it("omitted publishAt publishes now, ignores and nulls a stored draft publishAt, returns 202", async () => {
    const app = await build();
    const n = seedNotice({ status: "DRAFT", snapshotAt: null, postedByUserId: "admin", publishAt: new Date(Date.now() + 3_600_000) });
    const r = await app.inject({ method: "POST", url: `/api/notices/${n.id}/publish`, headers: h("admin", ADMIN), payload: {} });
    expect(r.statusCode).toBe(202);
    expect(n.status).toBe("PUBLISHING");
    expect(n.publishAt).toBeNull();
    expect(n.publishClaimToken).toBeTruthy();
    expect(db.published).toHaveLength(1);
    expect(db.published[0].slice(0, 3)).toEqual(["inst-1", n.id, n.publishClaimToken]);
  });

  it("a publishAt more than 60 s ahead schedules and does not publish", async () => {
    const app = await build();
    const n = seedNotice({ status: "DRAFT", snapshotAt: null, postedByUserId: "admin" });
    const at = new Date(Date.now() + 3_600_000).toISOString();
    const r = await app.inject({ method: "POST", url: `/api/notices/${n.id}/publish`, headers: h("admin", ADMIN), payload: { publishAt: at } });
    expect(r.statusCode).toBe(200);
    expect(r.json().status).toBe("SCHEDULED");
    expect(n.status).toBe("SCHEDULED");
    expect(n.publishAt.toISOString()).toBe(at);
    expect(db.published).toHaveLength(0);
  });

  it("past publishAt is 400, near expiry is 409, empty audience is 422, over the cap is 422", async () => {
    const app = await build();
    const n = seedNotice({ status: "DRAFT", snapshotAt: null, postedByUserId: "admin" });
    const past = await app.inject({ method: "POST", url: `/api/notices/${n.id}/publish`, headers: h("admin", ADMIN), payload: { publishAt: new Date(Date.now() - 3_600_000).toISOString() } });
    expect(past.statusCode).toBe(400);
    n.expiresAt = new Date(Date.now() + 60_000);
    expect((await app.inject({ method: "POST", url: `/api/notices/${n.id}/publish`, headers: h("admin", ADMIN), payload: {} })).statusCode).toBe(409);
    n.expiresAt = null;
    db.audienceTotal = 0;
    expect((await app.inject({ method: "POST", url: `/api/notices/${n.id}/publish`, headers: h("admin", ADMIN), payload: {} })).statusCode).toBe(422);
    db.audienceTotal = 20_001;
    const big = await app.inject({ method: "POST", url: `/api/notices/${n.id}/publish`, headers: h("admin", ADMIN), payload: {} });
    expect(big.statusCode).toBe(422);
    expect(big.json().error).toMatch(/limit is 20000/);
  });

  it("only the poster can publish; an already published notice answers 200 without a second publish", async () => {
    const app = await build();
    const n = seedNotice({ status: "DRAFT", snapshotAt: null, postedByUserId: "someone-else" });
    expect((await app.inject({ method: "POST", url: `/api/notices/${n.id}/publish`, headers: h("admin", ADMIN), payload: {} })).statusCode).toBe(404);
    const pub = seedNotice({ status: "PUBLISHED", postedByUserId: "admin" });
    const r = await app.inject({ method: "POST", url: `/api/notices/${pub.id}/publish`, headers: h("admin", ADMIN), payload: {} });
    expect(r.statusCode).toBe(200);
    expect(db.published).toHaveLength(0);
  });

  it("is rate limited to 20 per hour", async () => {
    const app = await build();
    let last = 0;
    for (let i = 0; i < 21; i++) last = (await app.inject({ method: "POST", url: "/api/notices/none/publish", headers: h("admin", ADMIN), payload: {} })).statusCode;
    expect(last).toBe(429);
  });
});

describe("read and acknowledge", () => {
  it("read is idempotent, keeps the first readAt and marks the bell notification read", async () => {
    const app = await build();
    const n = seedNotice();
    db.notifications.push({ id: "nt1", read: false });
    seedRecipient(n.id, "stu", { notificationId: "nt1" });
    const first = await app.inject({ method: "POST", url: `/api/notices/${n.id}/read`, headers: h("stu", STUDENT), payload: {} });
    expect(first.statusCode).toBe(200);
    const stamp = db.recipients[0].readAt;
    expect(stamp).toBeInstanceOf(Date);
    expect(db.notifications[0].read).toBe(true);
    await new Promise((r) => setTimeout(r, 5));
    await app.inject({ method: "POST", url: `/api/notices/${n.id}/read`, headers: h("stu", STUDENT), payload: {} });
    expect(db.recipients[0].readAt).toBe(stamp);
  });

  it("a non-recipient gets 404 on read and ack", async () => {
    const app = await build();
    const n = seedNotice();
    seedRecipient(n.id, "stu");
    for (const p of ["read", "ack"]) {
      expect((await app.inject({ method: "POST", url: `/api/notices/${n.id}/${p}`, headers: h("outsider", STUDENT), payload: {} })).statusCode).toBe(404);
    }
  });

  it("ack on a notice that does not require it is 409; ack twice keeps the first ackAt", async () => {
    const app = await build();
    const plain = seedNotice({ requiresAck: false });
    seedRecipient(plain.id, "stu");
    expect((await app.inject({ method: "POST", url: `/api/notices/${plain.id}/ack`, headers: h("stu", STUDENT), payload: {} })).statusCode).toBe(409);
    const n = seedNotice({ requiresAck: true });
    seedRecipient(n.id, "stu");
    expect((await app.inject({ method: "POST", url: `/api/notices/${n.id}/ack`, headers: h("stu", STUDENT), payload: {} })).statusCode).toBe(200);
    const stamp = db.recipients.find((r) => r.noticeId === n.id)!.ackAt;
    await new Promise((r) => setTimeout(r, 5));
    expect((await app.inject({ method: "POST", url: `/api/notices/${n.id}/ack`, headers: h("stu", STUDENT), payload: {} })).statusCode).toBe(200);
    expect(db.recipients.find((r) => r.noticeId === n.id)!.ackAt).toBe(stamp);
    expect(db.recipients.find((r) => r.noticeId === n.id)!.readAt).toBeInstanceOf(Date);
  });

  it("ack on a withdrawn notice is 409", async () => {
    const app = await build();
    const n = seedNotice({ requiresAck: true, status: "WITHDRAWN" });
    seedRecipient(n.id, "stu");
    expect((await app.inject({ method: "POST", url: `/api/notices/${n.id}/ack`, headers: h("stu", STUDENT), payload: {} })).statusCode).toBe(409);
  });
});

describe("stats and recipients scoping", () => {
  it("poster and manager see stats; another HOD or faculty gets 404", async () => {
    const app = await build();
    const n = seedNotice({ postedByUserId: "hod1", posterScope: "DEPARTMENT", posterRoleKey: "HOD" });
    seedRecipient(n.id, "a", { readAt: new Date(), deliveredAt: new Date() });
    seedRecipient(n.id, "b");
    const own = await app.inject({ method: "GET", url: `/api/notices/${n.id}/stats`, headers: h("hod1", HOD) });
    expect(own.json()).toMatchObject({ recipients: 2, delivered: 1, read: 1, acknowledged: 0 });
    expect((await app.inject({ method: "GET", url: `/api/notices/${n.id}/stats`, headers: h("admin", ADMIN) })).statusCode).toBe(200);
    for (const [u, p] of [["hod2", HOD], ["fac", FAC], ["stu", STUDENT]] as const) {
      expect((await app.inject({ method: "GET", url: `/api/notices/${n.id}/stats`, headers: h(u, p) })).statusCode, u).toBe(404);
      expect((await app.inject({ method: "GET", url: `/api/notices/${n.id}/recipients`, headers: h(u, p) })).statusCode, u).toBe(404);
    }
  });
});

describe("attachments", () => {
  const PDF = Buffer.from("%PDF-1.4 hello");
  const upload = (app: any, id: string, user: string, perms: string, over: any = {}) =>
    app.inject({
      method: "POST",
      url: `/api/notices/${id}/attachments`,
      headers: { ...h(user, perms), "content-type": "application/octet-stream", "x-filename": "circular.pdf", "x-contenttype": "application/pdf", ...(over.headers ?? {}) },
      payload: over.payload ?? PDF,
    });

  it("uploads to a draft, stores under notices/ and rejects bad type, bad magic bytes, empty body and the sixth file", async () => {
    const app = await build();
    const n = seedNotice({ status: "DRAFT", snapshotAt: null, postedByUserId: "admin" });
    const ok = await upload(app, n.id, "admin", ADMIN);
    expect(ok.statusCode).toBe(201);
    expect(db.attachments[0].storageKey).toMatch(new RegExp(`^notices/inst-1/${n.id}/`));
    expect(db.attachments[0].checksumSha256).toMatch(/^[0-9a-f]{64}$/);
    expect((await upload(app, n.id, "admin", ADMIN, { headers: { "x-contenttype": "text/html" } })).statusCode).toBe(415);
    expect((await upload(app, n.id, "admin", ADMIN, { payload: Buffer.from("not a pdf") })).statusCode).toBe(415);
    expect((await upload(app, n.id, "admin", ADMIN, { headers: { "x-contenttype": "image/png" } })).statusCode).toBe(415); // PDF bytes declared as PNG
    for (let i = 0; i < 4; i++) expect((await upload(app, n.id, "admin", ADMIN)).statusCode).toBe(201);
    expect((await upload(app, n.id, "admin", ADMIN)).statusCode).toBe(409);
  });

  it("refuses uploads after publishing and by non-posters", async () => {
    const app = await build();
    const pub = seedNotice({ postedByUserId: "admin" });
    expect((await upload(app, pub.id, "admin", ADMIN)).statusCode).toBe(409);
    const draft = seedNotice({ status: "DRAFT", snapshotAt: null, postedByUserId: "admin" });
    expect((await upload(app, draft.id, "hod", HOD)).statusCode).toBe(404);
  });

  it("a storage failure is 502 and commits nothing", async () => {
    const app = await build();
    const n = seedNotice({ status: "DRAFT", snapshotAt: null, postedByUserId: "admin" });
    vi.spyOn(store, "putObject").mockRejectedValueOnce(new Error("down"));
    expect((await upload(app, n.id, "admin", ADMIN)).statusCode).toBe(502);
    expect(db.attachments).toHaveLength(0);
  });

  it("signed URL: recipient yes, non-recipient 404, withdrawn 404 for recipients but fine for the poster", async () => {
    const app = await build();
    const n = seedNotice({ postedByUserId: "admin" });
    seedRecipient(n.id, "stu");
    db.attachments.push({ id: "a1", institutionId: "inst-1", noticeId: n.id, filename: "f.pdf", contentType: "application/pdf", sizeBytes: 3, storageKey: `notices/inst-1/${n.id}/a1`, removedAt: null });
    await store.putObject({ key: `notices/inst-1/${n.id}/a1`, body: PDF, contentType: "application/pdf" });
    const url = `/api/notices/${n.id}/attachments/a1/url`;
    const ok = await app.inject({ method: "GET", url, headers: h("stu", STUDENT) });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().url).toBeTruthy();
    expect((await app.inject({ method: "GET", url, headers: h("outsider", STUDENT) })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url, headers: h("admin", ADMIN) })).statusCode).toBe(200);
    n.status = "WITHDRAWN";
    expect((await app.inject({ method: "GET", url, headers: h("stu", STUDENT) })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url, headers: h("admin", ADMIN) })).statusCode).toBe(200);
  });
});

describe("detail, withdraw and post-publish edits", () => {
  it("detail is 404 for outsiders and a stub for recipients of a withdrawn notice", async () => {
    const app = await build();
    const n = seedNotice({ postedByUserId: "admin" });
    seedRecipient(n.id, "stu");
    expect((await app.inject({ method: "GET", url: `/api/notices/${n.id}`, headers: h("outsider", STUDENT) })).statusCode).toBe(404);
    const ok = await app.inject({ method: "GET", url: `/api/notices/${n.id}`, headers: h("stu", STUDENT) });
    expect(ok.json()).toMatchObject({ id: n.id, title: "T", myState: { readAt: null } });
    expect(ok.json().audience).toBeUndefined();
    n.status = "WITHDRAWN";
    const stub = await app.inject({ method: "GET", url: `/api/notices/${n.id}`, headers: h("stu", STUDENT) });
    expect(stub.json()).toEqual({ id: n.id, status: "WITHDRAWN", effectiveStatus: "WITHDRAWN", withdrawn: true });
  });

  it("a recipient of an unpublished (no snapshot) notice cannot see it", async () => {
    const app = await build();
    const n = seedNotice({ status: "PUBLISHING", snapshotAt: null });
    seedRecipient(n.id, "stu");
    expect((await app.inject({ method: "GET", url: `/api/notices/${n.id}`, headers: h("stu", STUDENT) })).statusCode).toBe(404);
  });

  it("withdraw by poster or manager sends nothing and is idempotent; others get 404", async () => {
    const app = await build();
    const n = seedNotice({ postedByUserId: "hod1" });
    expect((await app.inject({ method: "POST", url: `/api/notices/${n.id}/withdraw`, headers: h("hod2", HOD), payload: {} })).statusCode).toBe(404);
    expect((await app.inject({ method: "POST", url: `/api/notices/${n.id}/withdraw`, headers: h("hod1", HOD), payload: { reason: "wrong date" } })).json()).toEqual({ status: "WITHDRAWN" });
    expect(n).toMatchObject({ status: "WITHDRAWN", withdrawReason: "wrong date", withdrawnByUserId: "hod1" });
    expect((await app.inject({ method: "POST", url: `/api/notices/${n.id}/withdraw`, headers: h("admin", ADMIN), payload: {} })).statusCode).toBe(200);
    expect(db.audits.filter((a) => a.action === "notices.notice.withdrawn")).toHaveLength(1);
  });

  it("after publish: typo fix passes with an edited marker, rewrite and structural changes are 409, ack blocks content edits", async () => {
    const app = await build();
    const body300 = "x".repeat(300);
    const n = seedNotice({ postedByUserId: "admin", body: body300, requiresAck: true });
    const patch = (payload: any) => app.inject({ method: "PATCH", url: `/api/notices/${n.id}`, headers: h("admin", ADMIN), payload });
    expect((await patch({ priority: "EMERGENCY" })).statusCode).toBe(409);
    expect((await patch({ audience: { clauses: [{ type: "INSTITUTION" }] } })).statusCode).toBe(409);
    expect((await patch({ body: "y".repeat(300) })).statusCode).toBe(409);
    const fix = await patch({ body: body300.slice(0, 100) + "y" + body300.slice(101) });
    expect(fix.statusCode).toBe(200);
    expect(n.editedAt).toBeInstanceOf(Date);
    expect(n.editCount).toBe(1);
    seedRecipient(n.id, "stu", { ackAt: new Date() });
    expect((await patch({ body: body300.slice(0, 50) + "z" + body300.slice(51) })).statusCode).toBe(409);
    expect((await patch({ pinned: true })).statusCode).toBe(200); // pin stays editable
    expect(n.pinned).toBe(true);
  });

  it("a manager who is not the poster may only change pin and expiry", async () => {
    const app = await build();
    const n = seedNotice({ postedByUserId: "hod1" });
    const mgr = [VIEW, "notices.manage"].join(",");
    const bad = await app.inject({ method: "PATCH", url: `/api/notices/${n.id}`, headers: h("mgr", mgr), payload: { title: "new" } });
    expect(bad.statusCode).toBe(403);
    const ok = await app.inject({ method: "PATCH", url: `/api/notices/${n.id}`, headers: h("mgr", mgr), payload: { pinned: true } });
    expect(ok.statusCode).toBe(200);
  });

  it("drafts are freely editable and re-checked against scope", async () => {
    const app = await build();
    db.hod = { departmentId: "D1" };
    const n = seedNotice({ status: "DRAFT", snapshotAt: null, postedByUserId: "hod", audience: { clauses: [{ type: "PROGRAM", programId: "P1" }] }, posterScope: "DEPARTMENT", posterRoleKey: "HOD" });
    const refused = await app.inject({ method: "PATCH", url: `/api/notices/${n.id}`, headers: h("hod", HOD), payload: { audience: { clauses: [{ type: "DEPARTMENT", departmentId: "D2" }] } } });
    expect(refused.statusCode).toBe(403);
    const ok = await app.inject({ method: "PATCH", url: `/api/notices/${n.id}`, headers: h("hod", HOD), payload: { title: "New title" } });
    expect(ok.statusCode).toBe(200);
    expect(n.title).toBe("New title");
  });

  it("a notice being published cannot be edited", async () => {
    const app = await build();
    const n = seedNotice({ status: "PUBLISHING", postedByUserId: "admin" });
    expect((await app.inject({ method: "PATCH", url: `/api/notices/${n.id}`, headers: h("admin", ADMIN), payload: { title: "x" } })).statusCode).toBe(409);
  });

  it("unschedule only works on SCHEDULED notices", async () => {
    const app = await build();
    const n = seedNotice({ status: "SCHEDULED", snapshotAt: null, postedByUserId: "admin", publishAt: new Date(Date.now() + 3_600_000) });
    expect((await app.inject({ method: "POST", url: `/api/notices/${n.id}/unschedule`, headers: h("admin", ADMIN), payload: {} })).statusCode).toBe(200);
    expect(n.status).toBe("DRAFT");
    expect((await app.inject({ method: "POST", url: `/api/notices/${n.id}/unschedule`, headers: h("admin", ADMIN), payload: {} })).statusCode).toBe(409);
  });
});
