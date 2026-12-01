import type { NoticeEffectiveStatus, NoticePriority } from "@campusgate/shared";

export const PRIORITY_LABEL: Record<NoticePriority, string> = {
  NORMAL: "Normal",
  IMPORTANT: "Important",
  EMERGENCY: "Emergency",
};

export const STATUS_LABEL: Record<NoticeEffectiveStatus, string> = {
  DRAFT: "Draft",
  SCHEDULED: "Scheduled",
  PUBLISHING: "Publishing",
  PUBLISHED: "Published",
  WITHDRAWN: "Withdrawn",
  EXPIRED: "Expired",
};

export const FILTER_LABEL = {
  all: "All",
  unread: "Unread",
  pinned: "Pinned",
  ack_pending: "Needs acknowledgement",
} as const;

export const CLAUSE_LABEL = {
  INSTITUTION: "Whole institution",
  DEPARTMENT: "A department",
  PROGRAM: "A program",
  SECTION: "A class section",
  HOSTEL: "Hostel residents",
  TRANSPORT: "Transport riders",
} as const;

const ROLE_LABELS: Record<string, string> = {
  ADMIN: "Administration",
  HOD: "Head of Department",
  FACULTY: "Faculty",
};

export function posterRoleLabel(roleKey: string): string {
  return ROLE_LABELS[roleKey] ?? roleKey;
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Bell rows of type `notice.*` carrying a string `data.noticeId` open the notice.
 * Anything else returns null (the row is not a link).
 */
export function noticeLinkFor(type: string, data: Record<string, unknown> | null | undefined): string | null {
  if (!type.startsWith("notice.")) return null;
  const id = data?.noticeId;
  if (typeof id !== "string" || id === "" || id.length > 64 || /[^A-Za-z0-9_-]/.test(id)) return null;
  return `/notices/${id}`;
}
