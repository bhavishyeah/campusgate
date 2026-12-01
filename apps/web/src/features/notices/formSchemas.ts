import {
  NOTICE_BODY_MAX,
  NOTICE_TITLE_MAX,
  checkNoticeDates,
  isTypoLevelEdit,
  noticeBodySchema,
  noticeTitleSchema,
  type NoticeAudienceClause,
  type NoticePriority,
} from "@campusgate/shared";
import { audienceIsValid } from "./audience";

export interface ComposeValues {
  title: string;
  body: string;
  priority: NoticePriority;
  requiresAck: boolean;
  pinned: boolean;
  /** ISO instant or null */
  publishAt: string | null;
  /** ISO instant or null */
  expiresAt: string | null;
  clauses: NoticeAudienceClause[];
}

export type ComposeErrors = Partial<Record<"title" | "body" | "audience" | "publishAt" | "expiresAt", string>>;

export const EMPTY_COMPOSE: ComposeValues = {
  title: "",
  body: "",
  priority: "NORMAL",
  requiresAck: false,
  pinned: false,
  publishAt: null,
  expiresAt: null,
  clauses: [],
};

/**
 * Client-side checks that mirror the server rules so the poster sees problems before a
 * round trip. `forPublish` adds the schedule/expiry rules that only apply on publish.
 */
export function validateCompose(v: ComposeValues, forPublish: boolean, now: Date = new Date()): ComposeErrors {
  const errors: ComposeErrors = {};
  const t = noticeTitleSchema.safeParse(v.title);
  if (!t.success) errors.title = v.title.trim() === "" ? "Title is required." : `Title must be 1 to ${NOTICE_TITLE_MAX} characters.`;
  const b = noticeBodySchema.safeParse(v.body);
  if (!b.success) errors.body = v.body.trim() === "" ? "Message is required." : `Message must be at most ${NOTICE_BODY_MAX} characters.`;
  if (!audienceIsValid(v.clauses)) errors.audience = "Choose who should receive this notice.";
  const publishAt = v.publishAt ? new Date(v.publishAt) : null;
  const expiresAt = v.expiresAt ? new Date(v.expiresAt) : null;
  if (publishAt && expiresAt && expiresAt <= publishAt) errors.expiresAt = "Expiry must be after the publish time.";
  if (forPublish && !errors.expiresAt) {
    const chk = checkNoticeDates(now, publishAt, expiresAt);
    if (!chk.ok) {
      if (/publishAt/.test(chk.message)) errors.publishAt = "Publish time cannot be in the past.";
      else errors.expiresAt = "Expiry must be at least 5 minutes after the notice goes out.";
    }
  }
  return errors;
}

/** "schedule" when publishAt is more than 60 s ahead, otherwise "now". */
export function publishMode(publishAt: string | null, now: Date = new Date()): "now" | "schedule" {
  if (!publishAt) return "now";
  const chk = checkNoticeDates(now, new Date(publishAt), null);
  return chk.ok && chk.mode === "schedule" ? "schedule" : "now";
}

/** Body of POST /:id/publish: `{ publishAt }` to schedule, `{}` to publish now. */
export function buildPublishBody(publishAt: string | null, now: Date = new Date()): { publishAt?: string } {
  return publishMode(publishAt, now) === "schedule" && publishAt ? { publishAt } : {};
}

/** Post-publish edits are typo-sized only; returns an error string or null. */
export function checkPublishedEdit(prev: { title: string; body: string }, next: { title: string; body: string }): string | null {
  if (!isTypoLevelEdit(prev.title, next.title)) return "The title change is too large. Withdraw the notice and post a new one.";
  if (!isTypoLevelEdit(prev.body, next.body)) return "The message change is too large. Withdraw the notice and post a new one.";
  return null;
}
