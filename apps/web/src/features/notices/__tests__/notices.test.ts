import { describe, expect, it } from "vitest";
import type { NoticeAudienceClause } from "@campusgate/shared";
import { allowedClauseTypes, audienceIsValid, describeClause, emptyClause } from "../audience";
import {
  EMPTY_COMPOSE,
  buildPublishBody,
  checkPublishedEdit,
  publishMode,
  validateCompose,
} from "../formSchemas";
import { noticesKeys } from "../keys";
import { formatBytes, noticeLinkFor } from "../labels";
import { fromLocalInput, toLocalInput } from "../time";
import { buildAttachmentHeaders, validateAttachment } from "../upload";
import { isWithdrawnStub } from "../types";
import type { AudienceOptions } from "../types";

const OPTIONS: AudienceOptions = {
  institution: true,
  departments: [{ id: "d1", name: "CSE" }],
  programs: [{ id: "p1", name: "BTech", departmentId: "d1" }],
  sections: [{ id: "s1", label: "A", programId: "p1", programName: "BTech" }],
  hostelBuildings: [{ id: "h1", name: "Block A" }],
  transportRoutes: [{ id: "r1", name: "Route 1" }],
  roles: ["STUDENT", "FACULTY"],
};

const NOW = new Date("2030-01-01T10:00:00.000Z");
const iso = (mins: number) => new Date(NOW.getTime() + mins * 60_000).toISOString();
const valid = { ...EMPTY_COMPOSE, title: "Exam notice", body: "Bring ID cards.", clauses: [{ type: "INSTITUTION" } as NoticeAudienceClause] };

describe("allowedClauseTypes", () => {
  it("ADMIN may use every clause type", () => {
    expect(allowedClauseTypes(OPTIONS, ["notices.post.institution"])).toEqual([
      "INSTITUTION", "DEPARTMENT", "PROGRAM", "SECTION", "HOSTEL", "TRANSPORT",
    ]);
  });
  it("HOD gets department, program and section only", () => {
    expect(allowedClauseTypes({ ...OPTIONS, institution: false }, ["notices.post.department"])).toEqual([
      "DEPARTMENT", "PROGRAM", "SECTION",
    ]);
  });
  it("FACULTY gets sections only, even if the server sent more", () => {
    expect(allowedClauseTypes(OPTIONS, ["notices.post.section"])).toEqual(["SECTION"]);
  });
  it("offers nothing before options load", () => {
    expect(allowedClauseTypes(undefined, ["notices.post.institution"])).toEqual([]);
  });
  it("emptyClause defaults required ids to the first option", () => {
    expect(emptyClause("SECTION", OPTIONS)).toEqual({ type: "SECTION", sectionId: "s1" });
    expect(emptyClause("INSTITUTION", OPTIONS)).toEqual({ type: "INSTITUTION" });
  });
  it("audienceIsValid rejects empty lists and clauses without ids", () => {
    expect(audienceIsValid([])).toBe(false);
    expect(audienceIsValid([{ type: "SECTION", sectionId: "" }])).toBe(false);
    expect(audienceIsValid([{ type: "SECTION", sectionId: "s1" }])).toBe(true);
  });
  it("describeClause names the chosen option", () => {
    expect(describeClause({ type: "DEPARTMENT", departmentId: "d1" }, OPTIONS)).toBe("Department CSE");
    expect(describeClause({ type: "HOSTEL" }, OPTIONS)).toBe("All hostel residents");
  });
});

describe("validateCompose", () => {
  it("accepts a complete form", () => {
    expect(validateCompose(valid, true, NOW)).toEqual({});
  });
  it("flags missing title, body and audience", () => {
    const e = validateCompose(EMPTY_COMPOSE, false, NOW);
    expect(Object.keys(e).sort()).toEqual(["audience", "body", "title"]);
  });
  it("rejects a publish time in the past on publish only", () => {
    const v = { ...valid, publishAt: iso(-10) };
    expect(validateCompose(v, true, NOW).publishAt).toBeTruthy();
    expect(validateCompose(v, false, NOW).publishAt).toBeUndefined();
  });
  it("rejects expiry before publish and expiry closer than 5 minutes", () => {
    expect(validateCompose({ ...valid, publishAt: iso(120), expiresAt: iso(60) }, false, NOW).expiresAt).toBeTruthy();
    expect(validateCompose({ ...valid, expiresAt: iso(2) }, true, NOW).expiresAt).toBeTruthy();
    expect(validateCompose({ ...valid, expiresAt: iso(30) }, true, NOW).expiresAt).toBeUndefined();
  });
});

describe("publish body", () => {
  it("sends {} to publish now and {publishAt} to schedule", () => {
    expect(buildPublishBody(null, NOW)).toEqual({});
    expect(buildPublishBody(iso(0.5), NOW)).toEqual({});
    expect(buildPublishBody(iso(30), NOW)).toEqual({ publishAt: iso(30) });
    expect(publishMode(iso(30), NOW)).toBe("schedule");
    expect(publishMode(null, NOW)).toBe("now");
  });
});

describe("checkPublishedEdit", () => {
  it("allows a typo fix and blocks a rewrite", () => {
    const prev = { title: "Exam on Monday", body: "x".repeat(300) };
    expect(checkPublishedEdit(prev, { title: "Exam on Mondey", body: prev.body })).toBeNull();
    expect(checkPublishedEdit(prev, { title: prev.title, body: "y".repeat(300) })).toMatch(/message/);
  });
});

describe("attachments", () => {
  it("builds header names in lowercase and encodes the filename", () => {
    const h = buildAttachmentHeaders({ filename: "Fee Circular é.pdf", contentType: "application/pdf" }, "tok");
    expect(h["content-type"]).toBe("application/octet-stream");
    expect(h["x-filename"]).toBe(encodeURIComponent("Fee Circular é.pdf"));
    expect(h["x-contenttype"]).toBe("application/pdf");
    expect(h.authorization).toBe("Bearer tok");
    expect(buildAttachmentHeaders({ filename: "a.pdf", contentType: "application/pdf" }, null).authorization).toBeUndefined();
  });
  it("guards type, size, emptiness and count", () => {
    expect(validateAttachment({ size: 100, type: "application/pdf" }, 0).ok).toBe(true);
    expect(validateAttachment({ size: 100, type: "text/html" }, 0).ok).toBe(false);
    expect(validateAttachment({ size: 11 * 1024 * 1024, type: "image/png" }, 0).ok).toBe(false);
    expect(validateAttachment({ size: 0, type: "image/png" }, 0).ok).toBe(false);
    expect(validateAttachment({ size: 10, type: "image/png" }, 5).ok).toBe(false);
  });
});

describe("labels and links", () => {
  it("noticeLinkFor links only notice.* rows with a clean string id", () => {
    expect(noticeLinkFor("notice.posted", { noticeId: "abc-123" })).toBe("/notices/abc-123");
    expect(noticeLinkFor("notice.emergency", { noticeId: "abc" })).toBe("/notices/abc");
    expect(noticeLinkFor("gatepass.approved", { noticeId: "abc" })).toBeNull();
    expect(noticeLinkFor("notice.posted", null)).toBeNull();
    expect(noticeLinkFor("notice.posted", { noticeId: 5 })).toBeNull();
    expect(noticeLinkFor("notice.posted", { noticeId: "../x" })).toBeNull();
  });
  it("formatBytes", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(2048)).toBe("2 KB");
    expect(formatBytes(5 * 1024 * 1024)).toBe("5.0 MB");
  });
  it("isWithdrawnStub", () => {
    expect(isWithdrawnStub({ id: "1", status: "WITHDRAWN", effectiveStatus: "WITHDRAWN", withdrawn: true })).toBe(true);
  });
});

describe("time helpers", () => {
  it("round-trips a datetime-local value", () => {
    const local = toLocalInput("2030-03-04T05:06:00.000Z");
    expect(local).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
    expect(fromLocalInput(local)).toBe("2030-03-04T05:06:00.000Z");
    expect(fromLocalInput("")).toBeNull();
    expect(toLocalInput(null)).toBe("");
  });
});

describe("query keys", () => {
  it("are stable and include every request parameter", () => {
    expect(noticesKeys.board({ filter: "unread", includeExpired: false })).toEqual(
      noticesKeys.board({ filter: "unread", includeExpired: false }),
    );
    expect(noticesKeys.board({ filter: "unread", includeExpired: true })).not.toEqual(
      noticesKeys.board({ filter: "unread", includeExpired: false }),
    );
    expect(noticesKeys.recipients("n1", "unread", 2)).toEqual(["notices", "recipients", "n1", "unread", 2]);
    expect(noticesKeys.preview("[]", "NORMAL")).not.toEqual(noticesKeys.preview("[]", "EMERGENCY"));
  });
});
