import { describe, expect, it } from "vitest";
import {
  MODULE_KEYS,
  PERMISSIONS,
  ROLE_PERMISSIONS,
  boundedEditDistance,
  buildNoticeSnippet,
  checkNoticeDates,
  createNoticeSchema,
  isTypoLevelEdit,
  noticeAudienceSchema,
  noticeEffectiveStatus,
  publishNoticeSchema,
  stripNoticeMarkup,
  tokenizeNoticeBody,
} from "@campusgate/shared";

describe("notice catalogue", () => {
  it("registers the module and six permissions", () => {
    expect(MODULE_KEYS).toContain("notice_board");
    const keys = PERMISSIONS.filter((p) => p.module === "notice_board").map((p) => p.key);
    expect(keys.sort()).toEqual(
      ["notices.manage", "notices.post.department", "notices.post.institution", "notices.post.section", "notices.stats.view", "notices.view_own"].sort(),
    );
  });
  it("gives view to every non-applicant tenant role and posting per the user decision", () => {
    for (const [role, perms] of Object.entries(ROLE_PERMISSIONS)) {
      const has = perms.includes("notices.view_own");
      // GUARDIAN is deliberately excluded: no notice can target a guardian in the guardians phase.
      expect(has, role).toBe(role !== "APPLICANT" && role !== "SUPER_ADMIN" && role !== "GUARDIAN");
    }
    expect(ROLE_PERMISSIONS.ADMIN).toContain("notices.post.institution");
    expect(ROLE_PERMISSIONS.HOD).toContain("notices.post.department");
    expect(ROLE_PERMISSIONS.FACULTY).toContain("notices.post.section");
    expect(ROLE_PERMISSIONS.STUDENT.some((k) => k.startsWith("notices.post"))).toBe(false);
    expect(ROLE_PERMISSIONS.HOD).not.toContain("notices.post.institution");
    expect(ROLE_PERMISSIONS.FACULTY).not.toContain("notices.post.department");
  });
});

describe("tokenizer", () => {
  it("handles bold, italic, bullets and paragraphs", () => {
    const t = tokenizeNoticeBody("Hello **world** and *you*\n\n- one\n- two");
    expect(t).toHaveLength(2);
    expect(t[0]).toEqual({
      t: "p",
      inline: [
        { t: "text", v: "Hello " },
        { t: "bold", v: "world" },
        { t: "text", v: " and " },
        { t: "italic", v: "you" },
      ],
    });
    expect(t[1]).toMatchObject({ t: "ul" });
    expect((t[1] as any).items).toHaveLength(2);
  });
  it("auto-links https URLs only and trims trailing punctuation", () => {
    const t = tokenizeNoticeBody("See https://example.com/a?b=1.");
    const link = (t[0] as any).inline.find((x: any) => x.t === "link");
    expect(link.href).toBe("https://example.com/a?b=1");
    expect(link.v).toBe("https://example.com/a?b=1");
  });
  it("never produces HTML or javascript links", () => {
    const t = tokenizeNoticeBody('<script>alert(1)</script> javascript:alert(1) [x](javascript:alert(1)) http://plain.test');
    const flat = JSON.stringify(t);
    expect(flat).not.toContain('"t":"link"');
    // tags remain inert text tokens
    expect((t[0] as any).inline.every((x: any) => x.t === "text")).toBe(true);
  });
  it("strips markup for snippets and bounds length", () => {
    expect(stripNoticeMarkup("**Bold** - not bullet\n- item")).toBe("Bold - not bullet item");
    const long = "a".repeat(300);
    const s = buildNoticeSnippet(long);
    expect(s.length).toBe(100);
    expect(s.endsWith("…")).toBe(true);
    expect(buildNoticeSnippet("short")).toBe("short");
  });
});

describe("typo-level edit", () => {
  it("accepts a one-character fix and rejects a same-length rewrite", () => {
    const a = "x".repeat(300);
    expect(isTypoLevelEdit(a, a.slice(0, 150) + "y" + a.slice(151))).toBe(true);
    expect(isTypoLevelEdit(a, "y".repeat(300))).toBe(false);
  });
  it("computes exact distance inside the band", () => {
    expect(boundedEditDistance("kitten", "sitting", 5)).toBe(3);
    expect(boundedEditDistance("kitten", "sitting", 2)).toBe(3);
    expect(boundedEditDistance("", "abc", 5)).toBe(3);
    expect(boundedEditDistance("abc", "abc", 0)).toBe(0);
  });
});

describe("schemas", () => {
  const audience = { clauses: [{ type: "INSTITUTION" }] };
  it("rejects unknown clause keys, unknown roles and bad bodies", () => {
    expect(noticeAudienceSchema.safeParse({ clauses: [{ type: "INSTITUTION", x: 1 }] }).success).toBe(false);
    expect(noticeAudienceSchema.safeParse({ clauses: [{ type: "INSTITUTION", roles: ["SUPER_ADMIN"] }] }).success).toBe(false);
    expect(noticeAudienceSchema.safeParse({ clauses: [{ type: "INSTITUTION", roles: ["STUDENT"] }] }).success).toBe(true);
    expect(noticeAudienceSchema.safeParse({ clauses: [] }).success).toBe(false);
    expect(createNoticeSchema.safeParse({ title: "t", body: "b\u0000", audience }).success).toBe(false);
    const ok = createNoticeSchema.parse({ title: " t ", body: "b", audience });
    expect(ok.title).toBe("t");
    expect(ok.priority).toBe("NORMAL");
  });
  it("publish body accepts only an optional ISO publishAt", () => {
    expect(publishNoticeSchema.safeParse({}).success).toBe(true);
    expect(publishNoticeSchema.safeParse({ publishAt: "2030-01-01T00:00:00.000Z" }).success).toBe(true);
    expect(publishNoticeSchema.safeParse({ publishAt: "tomorrow" }).success).toBe(false);
    expect(publishNoticeSchema.safeParse({ other: 1 }).success).toBe(false);
  });
});

describe("date rules", () => {
  const now = new Date("2030-01-01T00:00:00Z");
  const at = (ms: number) => new Date(now.getTime() + ms);
  it("publishes now when absent or within 60 s, schedules beyond", () => {
    expect(checkNoticeDates(now, null, null)).toEqual({ ok: true, mode: "now" });
    expect(checkNoticeDates(now, at(-30_000), null)).toEqual({ ok: true, mode: "now" });
    expect(checkNoticeDates(now, at(30_000), null)).toEqual({ ok: true, mode: "now" });
    expect(checkNoticeDates(now, at(120_000), null)).toEqual({ ok: true, mode: "schedule" });
  });
  it("rejects past publishAt with 400 and near expiry with 409", () => {
    expect(checkNoticeDates(now, at(-120_000), null)).toMatchObject({ ok: false, status: 400 });
    expect(checkNoticeDates(now, null, at(60_000))).toMatchObject({ ok: false, status: 409 });
    expect(checkNoticeDates(now, at(3_600_000), at(3_600_000 + 60_000))).toMatchObject({ ok: false, status: 409 });
    expect(checkNoticeDates(now, at(3_600_000), at(3_600_000 + 600_000))).toMatchObject({ ok: true });
  });
  it("derives EXPIRED", () => {
    expect(noticeEffectiveStatus("PUBLISHED", at(-1), now)).toBe("EXPIRED");
    expect(noticeEffectiveStatus("PUBLISHED", at(1000), now)).toBe("PUBLISHED");
    expect(noticeEffectiveStatus("WITHDRAWN", at(-1), now)).toBe("WITHDRAWN");
  });
});
