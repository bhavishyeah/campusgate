import { GUARDIAN_RELATIONSHIPS } from "@campusgate/shared";
import type { ChildState, NotSharedReason, SharingBasis } from "./types";

export const RELATIONSHIP_LABEL: Record<string, string> = {
  MOTHER: "Mother",
  FATHER: "Father",
  LEGAL_GUARDIAN: "Legal guardian",
  SPOUSE: "Spouse",
  SIBLING: "Sibling",
  OTHER: "Other",
};
export const RELATIONSHIP_OPTIONS = GUARDIAN_RELATIONSHIPS.map((value) => ({
  value,
  label: RELATIONSHIP_LABEL[value] ?? value,
}));

export const STATE_LABEL: Record<ChildState, string> = {
  ON_CAMPUS: "On campus",
  OUTSIDE: "Outside campus",
  OVERDUE: "Overdue",
};
export const STATE_CLASS: Record<ChildState, string> = {
  ON_CAMPUS: "bg-green-50 text-green-700",
  OUTSIDE: "bg-yellow-50 text-yellow-800",
  OVERDUE: "bg-red-50 text-red-700",
};

export const NOT_SHARED_TEXT: Record<NotSharedReason, string> = {
  ADULT_NOT_SHARED: "Your college does not share movements of students aged 18 and over.",
  NOT_ENROLLED: "This student is not currently enrolled, so nothing is shown.",
};

export const BASIS_TEXT: Record<SharingBasis, string> = {
  MINOR: "You are under 18, so your guardians always see your gate movements.",
  ADULT_SETTING_ON: "Your college shares gate movements of adult students with linked guardians.",
  ADULT_SETTING_OFF: "Your college does not share gate movements of adult students. Your guardians see nothing.",
  UNKNOWN_SETTING_ON:
    "Your date of birth is missing or unreadable, so you are treated as an adult. Your college shares adult movements, so your guardians see them.",
  UNKNOWN_SETTING_OFF:
    "Your date of birth is missing or unreadable, so you are treated as an adult. Your college does not share adult movements, so your guardians see nothing.",
};

/**
 * Client-side hint only (the API decides sharing). True when the DOB is blank or
 * matches none of YYYY-MM-DD, DD/MM/YYYY, DD-MM-YYYY, DD.MM.YYYY with a real date.
 */
export function dobLooksUnknown(dob: string | null | undefined): boolean {
  const s = (dob ?? "").trim();
  if (!s) return true;
  let y: number, m: number, d: number;
  let match = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);
  if (match) {
    [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  } else {
    match = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s);
    if (!match) return true;
    [d, m, y] = [Number(match[1]), Number(match[2]), Number(match[3])];
  }
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d;
}

export function formatWhen(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleString();
}

/** Copy for the settings card. Facts required by design E5 and B7. */
export const SETTING_COPY = {
  rule: "Students under 18 are always shared with their linked guardians. This setting only controls students aged 18 and over.",
  shared: "What guardians see: the exit time, the return time, an overdue alert, and whether the student is on or off campus right now.",
  neverShared: "What guardians never see: the reason, the destination, or the pass number.",
  immediate: "A change takes effect immediately. Every change is recorded. Students can see on their own profile whether sharing applies to them.",
  unknownDob: "Students with no readable date of birth are treated as adults.",
} as const;
