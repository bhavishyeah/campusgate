import { z } from "zod";
import { ROLE_PERMISSIONS } from "./permissions.js";

/**
 * Notice board and circulars: wire schemas, limits and the pure text helpers
 * shared by the API and the web. Nothing here touches a database or the DOM.
 */

// ---------------------------------------------------------------------------
// Enumerations and limits
// ---------------------------------------------------------------------------

export const NOTICE_PRIORITIES = ["NORMAL", "IMPORTANT", "EMERGENCY"] as const;
export type NoticePriority = (typeof NOTICE_PRIORITIES)[number];

/** EXPIRED is derived at read time (expiresAt <= now) and never stored. */
export const NOTICE_STATUSES = ["DRAFT", "SCHEDULED", "PUBLISHING", "PUBLISHED", "WITHDRAWN"] as const;
export type NoticeStatus = (typeof NOTICE_STATUSES)[number];
export type NoticeEffectiveStatus = NoticeStatus | "EXPIRED";

export const NOTICE_POSTER_SCOPES = ["INSTITUTION", "DEPARTMENT", "SECTION"] as const;
export type NoticePosterScope = (typeof NOTICE_POSTER_SCOPES)[number];

export const NOTICE_TITLE_MAX = 200;
export const NOTICE_BODY_MAX = 5000;
export const NOTICE_REASON_MAX = 500;
export const NOTICE_MAX_CLAUSES = 50;
/** An audience above this many recipients is refused (withTenant keeps its 30 s limit). */
export const NOTICE_MAX_AUDIENCE = 20000;
/** Minimum distance into the future for a publishAt to count as "schedule". */
export const NOTICE_SCHEDULE_MIN_LEAD_MS = 60_000;
export const NOTICE_PUBLISH_AT_MAX_DAYS = 365;
export const NOTICE_EXPIRY_MAX_DAYS = 730;
/** expiresAt must be at least this far after max(now, publishAt). */
export const NOTICE_EXPIRY_MIN_LEAD_MS = 5 * 60_000;
export const NOTICE_SNIPPET_MAX = 100;

export const NOTICE_ATTACHMENT_MAX_COUNT = 5;
export const NOTICE_ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024;
export const NOTICE_ATTACHMENT_CONTENT_TYPES = ["application/pdf", "image/png", "image/jpeg"] as const;
export type NoticeAttachmentContentType = (typeof NOTICE_ATTACHMENT_CONTENT_TYPES)[number];

/** Role keys a notice may address: every tenant role except APPLICANT and SUPER_ADMIN. */
export const NOTICE_ADDRESSABLE_ROLE_KEYS: readonly string[] = Object.keys(ROLE_PERMISSIONS).filter(
  (k) => k !== "APPLICANT" && k !== "SUPER_ADMIN",
);
const ADDRESSABLE_SET: ReadonlySet<string> = new Set(NOTICE_ADDRESSABLE_ROLE_KEYS);

export const NOTICE_DEPARTMENT_ROLES = ["STUDENT", "FACULTY", "HOD"] as const;
export type NoticeDepartmentRole = (typeof NOTICE_DEPARTMENT_ROLES)[number];

// ---------------------------------------------------------------------------
// Audience
// ---------------------------------------------------------------------------

const idString = z.string().min(1).max(64);

export const noticeAudienceClauseSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("INSTITUTION"),
      roles: z
        .array(z.string().refine((r) => ADDRESSABLE_SET.has(r), "Unknown role"))
        .min(1)
        .max(30)
        .optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("DEPARTMENT"),
      departmentId: idString,
      roles: z.array(z.enum(NOTICE_DEPARTMENT_ROLES)).min(1).max(3).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("PROGRAM"),
      programId: idString,
      semester: z.number().int().min(1).max(20).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("SECTION"),
      sectionId: idString,
      includeFaculty: z.boolean().optional(),
    })
    .strict(),
  z.object({ type: z.literal("HOSTEL"), buildingId: idString.optional() }).strict(),
  z.object({ type: z.literal("TRANSPORT"), routeId: idString.optional() }).strict(),
]);
export type NoticeAudienceClause = z.infer<typeof noticeAudienceClauseSchema>;

export const noticeAudienceSchema = z
  .object({ clauses: z.array(noticeAudienceClauseSchema).min(1).max(NOTICE_MAX_CLAUSES) })
  .strict();
export type NoticeAudience = z.infer<typeof noticeAudienceSchema>;

// ---------------------------------------------------------------------------
// Request bodies and queries
// ---------------------------------------------------------------------------

// Control characters other than \n, \r, \t are rejected.
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS_ANY = /[\u0000-\u001F\u007F]/;

export const noticeTitleSchema = z
  .string()
  .trim()
  .min(1)
  .max(NOTICE_TITLE_MAX)
  .refine((s) => !CONTROL_CHARS_ANY.test(s), "Control characters are not allowed");
export const noticeBodySchema = z
  .string()
  .min(1)
  .max(NOTICE_BODY_MAX)
  .refine((s) => !CONTROL_CHARS.test(s), "Control characters are not allowed")
  .refine((s) => s.trim().length > 0, "Body is required");

const isoInstant = z.string().datetime({ offset: true });

export const createNoticeSchema = z
  .object({
    title: noticeTitleSchema,
    body: noticeBodySchema,
    priority: z.enum(NOTICE_PRIORITIES).default("NORMAL"),
    requiresAck: z.boolean().default(false),
    pinned: z.boolean().default(false),
    publishAt: isoInstant.nullable().optional(),
    expiresAt: isoInstant.nullable().optional(),
    audience: noticeAudienceSchema,
  })
  .strict();
export type CreateNoticeInput = z.infer<typeof createNoticeSchema>;

export const updateNoticeSchema = z
  .object({
    title: noticeTitleSchema.optional(),
    body: noticeBodySchema.optional(),
    priority: z.enum(NOTICE_PRIORITIES).optional(),
    requiresAck: z.boolean().optional(),
    pinned: z.boolean().optional(),
    publishAt: isoInstant.nullable().optional(),
    expiresAt: isoInstant.nullable().optional(),
    audience: noticeAudienceSchema.optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, "Nothing to update");
export type UpdateNoticeInput = z.infer<typeof updateNoticeSchema>;

/** Omitted publishAt = publish now (any stored draft value is ignored). Present = schedule. */
export const publishNoticeSchema = z.object({ publishAt: isoInstant.optional() }).strict();
export type PublishNoticeInput = z.infer<typeof publishNoticeSchema>;

export const withdrawNoticeSchema = z
  .object({ reason: z.string().trim().max(NOTICE_REASON_MAX).optional() })
  .strict();

export const previewAudienceSchema = z
  .object({
    audience: noticeAudienceSchema,
    priority: z.enum(NOTICE_PRIORITIES).default("NORMAL"),
  })
  .strict();

const boolQuery = z.preprocess((v) => (v === "true" || v === true ? true : v === "false" || v === false ? false : v), z.boolean());

export const NOTICE_BOARD_FILTERS = ["all", "unread", "pinned", "ack_pending"] as const;
export const noticeBoardQuerySchema = z.object({
  filter: z.enum(NOTICE_BOARD_FILTERS).default("all"),
  includeExpired: boolQuery.default(false),
  page: z.coerce.number().int().min(1).max(10000).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(20),
});

export const noticeMineQuerySchema = z.object({
  scope: z.enum(["mine", "all"]).default("mine"),
  page: z.coerce.number().int().min(1).max(10000).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(20),
});

export const NOTICE_RECIPIENT_FILTERS = ["all", "unread", "unacked"] as const;
export const noticeRecipientsQuerySchema = z.object({
  status: z.enum(NOTICE_RECIPIENT_FILTERS).default("all"),
  page: z.coerce.number().int().min(1).max(10000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(50),
});

export const noticeAudienceOptionsQuerySchema = z.object({
  q: z.string().trim().max(100).optional(),
});

export const noticeAttachmentContentTypeSchema = z.enum(NOTICE_ATTACHMENT_CONTENT_TYPES);

/** Strip path separators and control characters from a client-supplied filename. */
export function sanitizeNoticeFilename(raw: string): string {
  return raw
    .replace(/[\\/]/g, "_")
    .replace(/[\u0000-\u001F\u007F]/g, "")
    .trim()
    .slice(0, 255);
}

// ---------------------------------------------------------------------------
// Body markup: a tiny, HTML-free subset rendered from tokens
// ---------------------------------------------------------------------------

export type NoticeInlineToken =
  | { t: "text"; v: string }
  | { t: "bold"; v: string }
  | { t: "italic"; v: string }
  | { t: "link"; v: string; href: string }
  | { t: "br" };

export type NoticeBlockToken =
  | { t: "p"; inline: NoticeInlineToken[] }
  | { t: "ul"; items: NoticeInlineToken[][] };

const INLINE_RE = /\*\*([^*\n]+?)\*\*|\*([^*\n]+?)\*|(https:\/\/[^\s<>"']+)/g;

function safeHttpsHref(raw: string): string | null {
  let candidate = raw;
  // Trailing sentence punctuation is not part of the URL.
  candidate = candidate.replace(/[.,;:!?)\]]+$/, "");
  try {
    const u = new URL(candidate);
    if (u.protocol !== "https:" || !u.hostname) return null;
    return u.toString();
  } catch {
    return null;
  }
}

function tokenizeInline(line: string): NoticeInlineToken[] {
  const out: NoticeInlineToken[] = [];
  let last = 0;
  INLINE_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  const pushText = (s: string) => {
    if (s) out.push({ t: "text", v: s });
  };
  while ((m = INLINE_RE.exec(line)) !== null) {
    if (m[1] !== undefined) {
      pushText(line.slice(last, m.index));
      out.push({ t: "bold", v: m[1] });
      last = m.index + m[0].length;
    } else if (m[2] !== undefined) {
      pushText(line.slice(last, m.index));
      out.push({ t: "italic", v: m[2] });
      last = m.index + m[0].length;
    } else if (m[3] !== undefined) {
      const href = safeHttpsHref(m[3]);
      if (!href) continue; // leave as text
      const shown = m[3].replace(/[.,;:!?)\]]+$/, "");
      pushText(line.slice(last, m.index));
      out.push({ t: "link", v: shown, href });
      last = m.index + shown.length;
      INLINE_RE.lastIndex = last;
    }
  }
  pushText(line.slice(last));
  return out;
}

/** Parse a notice body into block and inline tokens. No HTML is ever produced or passed through. */
export function tokenizeNoticeBody(body: string): NoticeBlockToken[] {
  const lines = body.replace(/\r\n?/g, "\n").split("\n");
  const blocks: NoticeBlockToken[] = [];
  let para: NoticeInlineToken[] | null = null;
  let list: NoticeInlineToken[][] | null = null;
  const flush = () => {
    if (para && para.length > 0) blocks.push({ t: "p", inline: para });
    if (list && list.length > 0) blocks.push({ t: "ul", items: list });
    para = null;
    list = null;
  };
  for (const raw of lines) {
    const line = raw.replace(/\s+$/, "");
    if (line.trim() === "") {
      flush();
      continue;
    }
    const bullet = /^\s*-\s+(.*)$/.exec(line);
    if (bullet) {
      if (para) {
        blocks.push({ t: "p", inline: para });
        para = null;
      }
      list = list ?? [];
      list.push(tokenizeInline(bullet[1] ?? ""));
      continue;
    }
    if (list) {
      blocks.push({ t: "ul", items: list });
      list = null;
    }
    if (para) para.push({ t: "br" });
    para = para ?? [];
    para.push(...tokenizeInline(line.trim()));
  }
  flush();
  return blocks;
}

function inlineToText(tokens: NoticeInlineToken[]): string {
  return tokens.map((t) => (t.t === "br" ? " " : t.v)).join("");
}

/** Plain text of a body with all markup removed (paragraphs separated by a space). */
export function stripNoticeMarkup(body: string): string {
  const parts: string[] = [];
  for (const b of tokenizeNoticeBody(body)) {
    if (b.t === "p") parts.push(inlineToText(b.inline));
    else for (const item of b.items) parts.push(inlineToText(item));
  }
  return parts.join(" ").replace(/\s+/g, " ").trim();
}

/** Lock-screen snippet: stripped body cut to `max` characters (ellipsis counted). */
export function buildNoticeSnippet(body: string, max: number = NOTICE_SNIPPET_MAX): string {
  const text = stripNoticeMarkup(body);
  if (text.length <= max) return text;
  return `${text.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}

// ---------------------------------------------------------------------------
// Typo-level edit check (banded Levenshtein)
// ---------------------------------------------------------------------------

/** Allowed edit distance for a post-publish edit of a field of `oldLength` characters. */
export function noticeEditLimit(oldLength: number): number {
  return Math.max(20, Math.ceil(0.1 * oldLength));
}

/**
 * Levenshtein distance between a and b, computed inside a band of width `limit`.
 * Returns limit + 1 as soon as the distance is known to exceed `limit`.
 */
export function boundedEditDistance(a: string, b: string, limit: number): number {
  const over = limit + 1;
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > limit) return over;
  const n = a.length;
  const m = b.length;
  if (n === 0) return m <= limit ? m : over;
  if (m === 0) return n <= limit ? n : over;
  let prev = new Array<number>(m + 1).fill(over);
  let cur = new Array<number>(m + 1).fill(over);
  for (let j = 0; j <= Math.min(m, limit); j++) prev[j] = j;
  for (let i = 1; i <= n; i++) {
    const from = Math.max(1, i - limit);
    const to = Math.min(m, i + limit);
    cur.fill(over);
    if (i <= limit) cur[0] = i;
    let rowMin = cur[0] ?? over;
    for (let j = from; j <= to; j++) {
      const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1;
      const v = Math.min(
        (prev[j - 1] ?? over) + cost,
        (prev[j] ?? over) + 1,
        (cur[j - 1] ?? over) + 1,
      );
      cur[j] = v > over ? over : v;
      if ((cur[j] ?? over) < rowMin) rowMin = cur[j] ?? over;
    }
    if (rowMin > limit) return over;
    const tmp = prev;
    prev = cur;
    cur = tmp;
  }
  const d = prev[m] ?? over;
  return d > limit ? over : d;
}

/** True when `next` differs from `prev` by a typo-sized edit (see DECIDE-5). */
export function isTypoLevelEdit(prev: string, next: string): boolean {
  const limit = noticeEditLimit(prev.length);
  return boundedEditDistance(prev, next, limit) <= limit;
}

// ---------------------------------------------------------------------------
// Date helpers shared by API and web
// ---------------------------------------------------------------------------

export type NoticeDateCheck =
  | { ok: true; mode: "now" | "schedule" }
  | { ok: false; status: 400 | 409; message: string };

/**
 * Date rules for publish/schedule (design 2.8). `publishAt` null/undefined means
 * "publish now". A publishAt within 60 s of now (either side) publishes now.
 */
export function checkNoticeDates(
  now: Date,
  publishAt: Date | null | undefined,
  expiresAt: Date | null | undefined,
): NoticeDateCheck {
  let mode: "now" | "schedule" = "now";
  if (publishAt) {
    const delta = publishAt.getTime() - now.getTime();
    if (delta < -NOTICE_SCHEDULE_MIN_LEAD_MS) {
      return { ok: false, status: 400, message: "publishAt is in the past" };
    }
    if (delta > NOTICE_PUBLISH_AT_MAX_DAYS * 86_400_000) {
      return { ok: false, status: 400, message: "publishAt is too far ahead" };
    }
    if (delta > NOTICE_SCHEDULE_MIN_LEAD_MS) mode = "schedule";
  }
  if (expiresAt) {
    const base = mode === "schedule" && publishAt ? publishAt.getTime() : now.getTime();
    if (expiresAt.getTime() < base + NOTICE_EXPIRY_MIN_LEAD_MS) {
      return { ok: false, status: 409, message: "Expiry has passed or is too close" };
    }
    if (expiresAt.getTime() > base + NOTICE_EXPIRY_MAX_DAYS * 86_400_000) {
      return { ok: false, status: 400, message: "expiresAt is too far ahead" };
    }
  }
  return { ok: true, mode };
}

/** Derived status for display: PUBLISHED past expiresAt becomes EXPIRED. */
export function noticeEffectiveStatus(
  status: NoticeStatus,
  expiresAt: Date | string | null | undefined,
  now: Date = new Date(),
): NoticeEffectiveStatus {
  if ((status === "PUBLISHED" || status === "PUBLISHING") && expiresAt) {
    const t = typeof expiresAt === "string" ? Date.parse(expiresAt) : expiresAt.getTime();
    if (!Number.isNaN(t) && t <= now.getTime()) return "EXPIRED";
  }
  return status;
}
