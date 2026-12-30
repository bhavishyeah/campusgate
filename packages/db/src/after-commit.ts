/**
 * Post-commit hooks for tenant transactions. `withTenant` registers its
 * transaction client here; callbacks queued with `runAfterCommit` run after the
 * transaction commits and are dropped if it rolls back. For any other client
 * (the base `prisma`, a test double) the callback runs immediately.
 */
const pending = new WeakMap<object, Array<() => void>>();

export function registerTransaction(tx: object): void {
  pending.set(tx, []);
}

export function flushAfterCommit(tx: object): void {
  const fns = pending.get(tx);
  pending.delete(tx);
  if (!fns) return;
  for (const fn of fns) {
    try {
      fn();
    } catch (err) {
      console.warn("after-commit hook failed", err instanceof Error ? err.message : "unknown");
    }
  }
}

export function discardAfterCommit(tx: object): void {
  pending.delete(tx);
}

export function runAfterCommit(db: unknown, fn: () => void): void {
  const list = db && typeof db === "object" ? pending.get(db as object) : undefined;
  if (list) list.push(fn);
  else fn();
}
