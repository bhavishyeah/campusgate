import type { Prisma } from "@campusgate/db";

/**
 * Guardian portal state of a child (G2). Only the fields below are ever read from
 * a pass: never reason, pass number, QR token, HOD or gate.
 */
export type ChildState = "ON_CAMPUS" | "OUTSIDE" | "OVERDUE";

export interface StatePass {
  status: string;
  requestedExit: Date;
  expectedReturn: Date;
  actualExit: Date | null;
  qrExpiresAt: Date | null;
}

export interface DerivedState {
  state: ChildState;
  expectedReturn?: string;
  permittedWindow?: { from: string; to: string };
}

export const DEFAULT_GRACE_MINUTES = 10;
const MOVEMENT_DAYS = 30;
const MOVEMENT_LIMIT = 20;

/**
 * (1) Any OUTSIDE pass decides the state (most recent actualExit if several).
 * (2) Otherwise ON_CAMPUS, with permittedWindow from the most recent (requestedExit desc)
 *     APPROVED/ACTIVE pass whose QR and expected return are still in the future.
 */
export function deriveChildState(passes: StatePass[], now: Date, graceMinutes: number): DerivedState {
  const outside = passes
    .filter((p) => p.status === "OUTSIDE")
    .sort((a, b) => (b.actualExit?.getTime() ?? 0) - (a.actualExit?.getTime() ?? 0))[0];
  if (outside) {
    const limit = outside.expectedReturn.getTime() + graceMinutes * 60_000;
    return {
      state: now.getTime() <= limit ? "OUTSIDE" : "OVERDUE",
      expectedReturn: outside.expectedReturn.toISOString(),
    };
  }
  const permitted = passes
    .filter(
      (p) =>
        (p.status === "APPROVED" || p.status === "ACTIVE") &&
        p.qrExpiresAt != null &&
        p.qrExpiresAt.getTime() > now.getTime() &&
        p.expectedReturn.getTime() > now.getTime(),
    )
    .sort((a, b) => b.requestedExit.getTime() - a.requestedExit.getTime())[0];
  if (permitted) {
    return {
      state: "ON_CAMPUS",
      permittedWindow: { from: permitted.requestedExit.toISOString(), to: permitted.expectedReturn.toISOString() },
    };
  }
  return { state: "ON_CAMPUS" };
}

export async function loadGraceMinutes(tx: Prisma.TransactionClient, institutionId: string): Promise<number> {
  const policy = await tx.allowancePolicy.findUnique({ where: { institutionId }, select: { gracePeriod: true } });
  return policy?.gracePeriod ?? DEFAULT_GRACE_MINUTES;
}

/** One query for many children: only the passes that can affect state. */
export async function loadStatePasses(
  tx: Prisma.TransactionClient,
  institutionId: string,
  studentIds: string[],
  now: Date,
): Promise<Map<string, StatePass[]>> {
  const out = new Map<string, StatePass[]>();
  if (studentIds.length === 0) return out;
  const rows = await tx.gatePass.findMany({
    where: {
      institutionId,
      studentId: { in: studentIds },
      OR: [
        { status: "OUTSIDE" },
        { status: { in: ["APPROVED", "ACTIVE"] }, qrExpiresAt: { gt: now }, expectedReturn: { gt: now } },
      ],
    },
    select: { studentId: true, status: true, requestedExit: true, expectedReturn: true, actualExit: true, qrExpiresAt: true },
  });
  for (const r of rows) {
    const list = out.get(r.studentId) ?? [];
    list.push(r);
    out.set(r.studentId, list);
  }
  return out;
}

export interface Movement {
  exitAt: string;
  returnAt: string | null;
  minutesLate: number;
}

/** Passes with actualExit in the last 30 days and status OUTSIDE or COMPLETED, newest first, max 20. */
export async function loadMovements(
  tx: Prisma.TransactionClient,
  institutionId: string,
  studentId: string,
  now: Date,
): Promise<Movement[]> {
  const since = new Date(now.getTime() - MOVEMENT_DAYS * 86_400_000);
  const rows = await tx.gatePass.findMany({
    where: { institutionId, studentId, status: { in: ["OUTSIDE", "COMPLETED"] }, actualExit: { gte: since } },
    orderBy: { actualExit: "desc" },
    take: MOVEMENT_LIMIT,
    select: { actualExit: true, actualReturn: true, overdueMinutes: true },
  });
  return rows
    .filter((r) => r.actualExit)
    .map((r) => ({
      exitAt: r.actualExit!.toISOString(),
      returnAt: r.actualReturn ? r.actualReturn.toISOString() : null,
      minutesLate: r.overdueMinutes ?? 0,
    }));
}
