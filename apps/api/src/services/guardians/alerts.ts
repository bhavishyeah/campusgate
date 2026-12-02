import { privilegedPrisma, withTenant } from "@campusgate/db";
import { runInBackground } from "../account-invites.js";
import { notifyUsers } from "../notifications.js";
import { resolveGuardianRecipients, loadSharingConfig } from "./access.js";

/**
 * Guardian movement alerts (design B6, D3). Lock-screen and in-app text carry
 * the first name, the event and a time only: no reason, destination, pass
 * number, gate, HOD or last name. Everything fails closed: any error means no
 * alert, never an error for the caller.
 */

interface AlertLog {
  error: (o: unknown, m?: string) => void;
}

export type GuardianGateEvent = "EXIT" | "RETURN";

const ALERT_TITLE = "Gate update";
const GUARDIAN_URL = "/guardian";

/** `h:mm A` in the institution timezone (manual, so ICU narrow no-break spaces never leak in). */
export function formatAlertTime(at: Date, tz: string): string {
  const fmt = (zone: string) =>
    new Intl.DateTimeFormat("en-US", { timeZone: zone, hour: "numeric", minute: "2-digit", hourCycle: "h12" }).formatToParts(at);
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = fmt(tz);
  } catch {
    parts = fmt("Asia/Kolkata");
  }
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("hour")}:${get("minute")} ${get("dayPeriod").toUpperCase()}`;
}

export function alertBody(event: GuardianGateEvent | "OVERDUE", firstName: string, time: string): string {
  if (event === "EXIT") return `${firstName} left campus at ${time}`;
  if (event === "RETURN") return `${firstName} is back on campus at ${time}`;
  return `${firstName} has not returned yet. Expected back by ${time}`;
}

const TYPE: Record<GuardianGateEvent | "OVERDUE", string> = {
  EXIT: "guardian.child_exit",
  RETURN: "guardian.child_return",
  OVERDUE: "guardian.child_overdue",
};

/** Fail-closed module check: false on any error or when the module is not ACTIVE. */
async function guardiansModuleActive(institutionId: string): Promise<boolean> {
  try {
    const row = await privilegedPrisma.institutionModule.findUnique({
      where: { institutionId_moduleKey: { institutionId, moduleKey: "guardians" } },
      select: { state: true },
    });
    return row?.state === "ACTIVE";
  } catch {
    return false;
  }
}

/** Resolves to the number of guardians notified (0 when nothing qualifies). Rejects on errors. */
export async function deliverGuardianGateAlert(input: {
  institutionId: string;
  passId: string;
  event: GuardianGateEvent;
  at: Date;
}): Promise<number> {
  const { institutionId, passId, event, at } = input;
  if (!(await guardiansModuleActive(institutionId))) return 0;
  return withTenant(institutionId, async (tx) => {
    const pass = await tx.gatePass.findFirst({
      where: { id: passId, institutionId },
      select: { studentId: true, actualExit: true, actualReturn: true },
    });
    if (!pass) return 0;
    // The event may be old by the time this runs: act only if the pass still shows it.
    if (event === "EXIT" ? !pass.actualExit : !pass.actualReturn) return 0;
    const now = new Date();
    const { firstName, guardianUserIds } = await resolveGuardianRecipients(tx, { institutionId, studentId: pass.studentId }, now);
    if (guardianUserIds.length === 0) return 0;
    const { tz } = await loadSharingConfig(tx, institutionId);
    const body = alertBody(event, firstName, formatAlertTime(at, tz));
    await notifyUsers(
      institutionId,
      guardianUserIds,
      { title: ALERT_TITLE, body, type: TYPE[event], data: { studentId: pass.studentId, event } },
      tx,
      { push: { title: ALERT_TITLE, body }, url: GUARDIAN_URL },
    );
    return guardianUserIds.length;
  });
}

/**
 * Overdue delivery for one claimed pass. Returns the recipient count; 0 when the
 * pass is no longer OUTSIDE (stale) or nobody qualifies.
 */
export async function deliverGuardianOverdueAlert(input: { institutionId: string; passId: string }): Promise<number> {
  const { institutionId, passId } = input;
  return withTenant(institutionId, async (tx) => {
    const pass = await tx.gatePass.findFirst({
      where: { id: passId, institutionId },
      select: { studentId: true, status: true, expectedReturn: true },
    });
    let count = 0;
    if (pass && pass.status === "OUTSIDE" && pass.expectedReturn) {
      const { firstName, guardianUserIds } = await resolveGuardianRecipients(tx, { institutionId, studentId: pass.studentId });
      if (guardianUserIds.length > 0) {
        const { tz } = await loadSharingConfig(tx, institutionId);
        const body = alertBody("OVERDUE", firstName, formatAlertTime(pass.expectedReturn, tz));
        await notifyUsers(
          institutionId,
          guardianUserIds,
          { title: ALERT_TITLE, body, type: TYPE.OVERDUE, data: { studentId: pass.studentId, event: "OVERDUE" } },
          tx,
          { push: { title: ALERT_TITLE, body }, url: GUARDIAN_URL },
        );
        count = guardianUserIds.length;
      }
    }
    await tx.guardianOverdueAlert.updateMany({
      where: { passId, institutionId },
      data: { completedAt: new Date(), recipientCount: count },
    });
    return count;
  });
}

/**
 * Called from the guard routes after the response data is ready. Synchronous up
 * to one background registration; never throws and never returns a promise.
 */
export function queueGuardianGateAlert(input: {
  institutionId: string;
  passId: string;
  event: GuardianGateEvent;
  at: Date;
  log: AlertLog;
}): void {
  const { log, ...rest } = input;
  const report = (err: unknown) =>
    log.error({ err: String((err as Error)?.message ?? err), passId: rest.passId, event: rest.event }, "guardians.alerts: delivery failed");
  try {
    runInBackground(
      Promise.resolve().then(() => deliverGuardianGateAlert(rest)),
      report,
    );
  } catch (err) {
    try {
      report(err);
    } catch {
      /* logging must never reach the route */
    }
  }
}
