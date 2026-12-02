/**
 * The single sharing rule for guardians (reads and alerts).
 * Under 18 on the evaluation date: always shared. 18 or over: shared only when the
 * college setting is ON. DOB missing or unreadable: treated as an adult.
 * Pure: no database, no clock (the caller passes `now`).
 */

export type SharingBasis =
  | "MINOR"
  | "ADULT_SETTING_ON"
  | "ADULT_SETTING_OFF"
  | "UNKNOWN_SETTING_ON"
  | "UNKNOWN_SETTING_OFF";

export const ADULT_AGE = 18;
const MIN_PLAUSIBLE_AGE = 5;
const MAX_PLAUSIBLE_AGE = 100;
export const DEFAULT_TIMEZONE = "Asia/Kolkata";

export interface YMD {
  y: number;
  m: number;
  d: number;
}

function validYmd(y: number, m: number, d: number): YMD | null {
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return null;
  if (y < 1800 || y > 2200 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return { y, m, d };
}

/**
 * Accepts YYYY-MM-DD (also the leading date of a longer ISO string), and day-first
 * DD/MM/YYYY, DD-MM-YYYY, DD.MM.YYYY. Anything else, or a calendar-invalid date, is null.
 */
export function parseDob(dob: string | null | undefined): YMD | null {
  if (typeof dob !== "string") return null;
  const s = dob.trim();
  if (!s) return null;
  const iso = /^(\d{4})-(\d{2})-(\d{2})(?:$|[T ])/.exec(s);
  if (iso) return validYmd(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  const dmy = /^(\d{1,2})([/.-])(\d{1,2})\2(\d{4})$/.exec(s);
  if (dmy) return validYmd(Number(dmy[4]), Number(dmy[3]), Number(dmy[1]));
  return null;
}

/** Today's calendar date in the given IANA timezone (falls back to Asia/Kolkata on a bad zone). */
export function todayIn(now: Date, tz: string): YMD {
  const fmt = (zone: string) =>
    new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(
      now,
    );
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = fmt(tz);
  } catch {
    parts = fmt(DEFAULT_TIMEZONE);
  }
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  return { y: get("year"), m: get("month"), d: get("day") };
}

/** Completed years on the evaluation date, or null when unknown (unreadable, future, or implausible). */
export function ageOn(dob: string | null | undefined, now: Date, tz: string = DEFAULT_TIMEZONE): number | null {
  const b = parseDob(dob);
  if (!b) return null;
  const t = todayIn(now, tz);
  let age = t.y - b.y;
  if (t.m < b.m || (t.m === b.m && t.d < b.d)) age -= 1;
  if (age < MIN_PLAUSIBLE_AGE || age > MAX_PLAUSIBLE_AGE) return null;
  return age;
}

export function decideSharing(input: {
  dob: string | null | undefined;
  now: Date;
  tz?: string;
  shareAdultMovements: boolean;
}): { share: boolean; basis: SharingBasis } {
  const age = ageOn(input.dob, input.now, input.tz ?? DEFAULT_TIMEZONE);
  if (age !== null && age < ADULT_AGE) return { share: true, basis: "MINOR" };
  const on = input.shareAdultMovements === true;
  if (age === null) return { share: on, basis: on ? "UNKNOWN_SETTING_ON" : "UNKNOWN_SETTING_OFF" };
  return { share: on, basis: on ? "ADULT_SETTING_ON" : "ADULT_SETTING_OFF" };
}

/** First whitespace-separated token of the name, max 30 chars; "Your child" if empty. */
export function guardianFirstName(name: string | null | undefined): string {
  const first = (name ?? "").trim().split(/\s+/)[0] ?? "";
  return first ? first.slice(0, 30) : "Your child";
}

/** a***@domain; no single "@" gives "***". */
export function maskEmail(email: string): string {
  const parts = email.split("@");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return "***";
  return `${parts[0][0]}***@${parts[1]}`;
}
