import * as dbModule from "@campusgate/db";

/**
 * Run `fn` after the tenant transaction behind `db` commits (dropped on rollback).
 * Runs immediately for non-transaction clients. Many API tests mock
 * `@campusgate/db` with partial factories where reading a missing export throws,
 * so the lookup is guarded and falls back to immediate execution.
 */
export function runAfterCommit(db: unknown, fn: () => void): void {
  let hook: ((db: unknown, fn: () => void) => void) | undefined;
  try {
    hook = (dbModule as { runAfterCommit?: (db: unknown, fn: () => void) => void }).runAfterCommit;
  } catch {
    hook = undefined;
  }
  if (typeof hook === "function") hook(db, fn);
  else fn();
}
