import { AsyncLocalStorage } from "node:async_hooks";
import { PrismaClient, Prisma } from "@prisma/client";

/**
 * Opt-in per-request DB timing (DB_QUERY_TIMING=1, off by default; when off
 * the clients are constructed exactly as before and nothing below runs).
 *
 * Nothing sensitive is read: no SQL text, params, target, model args or
 * results. Two measures are kept, because Prisma emits "query" events from the
 * engine outside the caller's async context (measured on TEST: 0 of 4 events
 * saw the AsyncLocalStorage store), so wire statements cannot be attributed to
 * a request under concurrency:
 *   - operations / opMs: Prisma operations (model calls and raw queries) run
 *     inside the request's AsyncLocalStorage store, counted with a
 *     `$extends({ query: { $allOperations } })` wrapper. Exact per request.
 *     opMs is wall-clock around each operation (includes pool wait).
 *   - txCount / txWaitMs: `withTenant` transactions and the time each waited
 *     for a pool connection + BEGIN before its callback ran. Exact per request.
 *   - statements / dbMs: process-wide wire statements (and engine-reported
 *     durations, from the "query" event) seen between request start and end.
 *     Exact only when `overlapped` is false (no other timed request in flight).
 */
export interface DbTimingStore {
  operations: number;
  opMs: number;
  txCount: number;
  txWaitMs: number;
  startStatements: number;
  startDbMs: number;
  overlapped: boolean;
}
export interface DbTimingSummary {
  operations: number;
  opMs: number;
  txCount: number;
  txWaitMs: number;
  statements: number;
  dbMs: number;
  overlapped: boolean;
}
const dbTimingStorage = new AsyncLocalStorage<DbTimingStore>();
const DB_TIMING_ENABLED = process.env.DB_QUERY_TIMING === "1";
let wireStatements = 0;
let wireDbMs = 0;
const activeTimings = new Set<DbTimingStore>();

export function isDbTimingEnabled(): boolean {
  return DB_TIMING_ENABLED;
}

function newTimingStore(): DbTimingStore {
  const store: DbTimingStore = {
    operations: 0,
    opMs: 0,
    txCount: 0,
    txWaitMs: 0,
    startStatements: wireStatements,
    startDbMs: wireDbMs,
    overlapped: activeTimings.size > 0,
  };
  for (const other of activeTimings) other.overlapped = true;
  activeTimings.add(store);
  return store;
}

/**
 * Start a counter and run `next` inside it (callback-style Fastify hook:
 * `onRequest: (req, _res, done) => { req.dbTiming = startDbTiming(done); }`).
 * Everything `next` continues into, including the route handler, sees the store.
 */
export function startDbTiming(next: () => void): DbTimingStore {
  const store = newTimingStore();
  dbTimingStorage.run(store, next);
  return store;
}

/** Close a store opened by `startDbTiming` and return its totals. */
export function finishDbTiming(store: DbTimingStore): DbTimingSummary {
  activeTimings.delete(store);
  return {
    operations: store.operations,
    opMs: store.opMs,
    txCount: store.txCount,
    txWaitMs: store.txWaitMs,
    statements: wireStatements - store.startStatements,
    dbMs: wireDbMs - store.startDbMs,
    overlapped: store.overlapped,
  };
}

/** Run `fn` with a fresh counter; returns the result plus the totals. */
export async function runWithDbTiming<T>(
  fn: () => Promise<T>,
): Promise<DbTimingSummary & { result: T }> {
  const store = newTimingStore();
  try {
    const result = await dbTimingStorage.run(store, fn);
    return { result, ...finishDbTiming(store) };
  } finally {
    activeTimings.delete(store);
  }
}

/** Record one Prisma operation into the current store (exported for tests). */
export function recordDbOperation(durationMs: number): void {
  const store = dbTimingStorage.getStore();
  if (!store) return;
  store.operations += 1;
  store.opMs += durationMs;
}

/**
 * Record the time from calling `withTenant` to its callback starting: pool
 * connection acquire + BEGIN (+ DEALLOCATE ALL under pgbouncer=true). This is
 * the request's pool wait for its tenant transaction. Exported for tests.
 */
export function recordTxWait(waitMs: number): void {
  const store = dbTimingStorage.getStore();
  if (!store) return;
  store.txCount += 1;
  store.txWaitMs += waitMs;
}

/** Record one wire statement (exported for tests). Reads only the duration. */
export function recordDbStatement(durationMs: number): void {
  wireStatements += 1;
  wireDbMs += durationMs;
}

function prismaLog() {
  const dev = process.env.NODE_ENV === "development";
  const off = dev ? ["query", "error", "warn"] : ["error"];
  if (!DB_TIMING_ENABLED) return off;
  return [{ emit: "event", level: "query" }, ...off];
}

function withTiming(client: PrismaClient): PrismaClient {
  if (!DB_TIMING_ENABLED) return client;
  (client as unknown as {
    $on: (e: "query", cb: (ev: { duration: number }) => void) => void;
  }).$on("query", (ev) => recordDbStatement(ev.duration));
  // The extended client has the same delegates, $transaction and raw methods;
  // only $on/$use are absent, and nothing in the repo calls them.
  return client.$extends({
    query: {
      async $allOperations({ args, query }) {
        const start = performance.now();
        try {
          return await query(args);
        } finally {
          recordDbOperation(performance.now() - start);
        }
      },
    },
  }) as unknown as PrismaClient;
}
/*
 * Connection pools. Each client below owns its own pool of `connection_limit`
 * connections (Prisma's default is num_cpus*2+1, so set it explicitly in the URL):
 * `prisma` (DATABASE_URL), `privilegedPrisma` (PRIVILEGED_DATABASE_URL), and
 * `breakGlassPrisma` (DATABASE_URL, connects lazily on first break-glass use).
 * Recommended production setting: the Supabase SESSION pooler, port 5432, no
 * `pgbouncer` flag, e.g. `?connection_limit=4&pool_timeout=20`. Session mode
 * holds a pooler connection per pool slot and the free-tier session pool is
 * small, so keep (sum of connection_limit over the clients) x (instances that
 * overlap during a deploy) under the pool size. Transaction mode (port 6543)
 * also works but needs `?pgbouncer=true` (no prepared statements there).
 */
const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
  privilegedPrisma: PrismaClient | undefined;
  breakGlassPrisma: PrismaClient | undefined;
};

export const prisma =
  globalForPrisma.prisma ??
  withTiming(new PrismaClient({
    log: prismaLog() as Prisma.PrismaClientOptions["log"],
  }));

if (process.env.NODE_ENV !== "production") globalForPrisma.prisma = prisma;

/**
 * Privileged Prisma client that connects as the Postgres owner/`postgres` role
 * and therefore BYPASSES the Row-Level-Security policies enforced on the
 * `campass_app` runtime role (see the `tenancy_isolation_rls` migration).
 *
 * Use this client ONLY for queries that legitimately run OUTSIDE a tenant
 * context and must not fail closed under RLS:
 *   - Auth-bootstrap / pre-token lookups (login, register, the public
 *     `/departments` list, the session + user+institution reads in the
 *     `authenticate` middleware and the WebSocket `/connect` handshake).
 *   - Platform / SUPER_ADMIN routes that are cross-tenant by design.
 * Every tenant-scoped read/write MUST still go through `withTenant` on the
 * base `prisma` client â€” never through `privilegedPrisma`.
 *
 * Connection-string selection + fallback (documented in apps/api/.env.example):
 *   1. PRIVILEGED_DATABASE_URL  â€” preferred; the dedicated privileged URL.
 *   2. DIRECT_URL               â€” fallback; the postgres session-pooler URL
 *                                 (same shape/role as the privileged URL), so
 *                                 the app keeps working without a new secret.
 *   3. DATABASE_URL             â€” last-resort fallback so that tests which only
 *                                 set DATABASE_URL (mocked suites, the escape
 *                                 harness) can import this module without
 *                                 crashing. NOTE: if this falls back to the
 *                                 `campass_app` URL it will NOT bypass RLS â€” the
 *                                 privileged URL/`DIRECT_URL` MUST point at the
 *                                 postgres/owner role in any real deployment,
 *                                 never at `campass_app`.
 */
const privilegedDatabaseUrl =
  process.env.PRIVILEGED_DATABASE_URL ??
  process.env.DIRECT_URL ??
  process.env.DATABASE_URL;

export const privilegedPrisma =
  globalForPrisma.privilegedPrisma ??
  withTiming(new PrismaClient({
    datasources: privilegedDatabaseUrl
      ? { db: { url: privilegedDatabaseUrl } }
      : undefined,
    log: prismaLog() as Prisma.PrismaClientOptions["log"],
  }));

if (process.env.NODE_ENV !== "production")
  globalForPrisma.privilegedPrisma = privilegedPrisma;

/**
 * A client capable of running model-delegate queries. Satisfied by both the
 * base `PrismaClient` (and `privilegedPrisma`) and the interactive-transaction
 * client (`Prisma.TransactionClient`) handed to `withTenant` callbacks. Service
 * functions accept this so they can run inside a tenant transaction (`tx`) or,
 * by default, on the module-level `prisma`.
 */
export type DbClient = PrismaClient | Prisma.TransactionClient;

export * from "@prisma/client";
export type { PrismaClient } from "@prisma/client";

/**
 * Run `fn` inside a transaction whose first statement pins the tenant context.
 *
 * The RLS policies (see the `tenancy_isolation_rls` migration) read
 * `current_setting('app.current_institution_id', true)`. Setting it with
 * `set_config(..., true)` makes the value transaction-local, so it cannot leak
 * to the next request that reuses a pooled connection. This holds in both
 * Supabase pooler modes: session mode (port 5432, no `pgbouncer` flag, the
 * recommended production setting for this persistent server) and transaction
 * mode (port 6543, which REQUIRES `?pgbouncer=true`). RLS isolation is the same
 * in both because the GUC never outlives the transaction.
 *
 * Every tenant-scoped read/write MUST go through this helper. A query run on the
 * base client outside a transaction has no tenant GUC set and, under the RLS
 * policies, returns zero rows / rejects writes (fail-closed).
 *
 * `institutionId` must come from the authenticated request context (the verified
 * JWT/membership), never from a client-supplied body, param, or route value.
 *
 * NOTE: route wiring is deferred to B-2; this helper is exported but not yet used
 * by any route.
 */
export async function withTenant<T>(
  institutionId: string,
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  let committedTx: object | null = null;
  const txStart = DB_TIMING_ENABLED ? performance.now() : 0;
  const result = await prisma.$transaction(
    async (tx) => {
      if (DB_TIMING_ENABLED) recordTxWait(performance.now() - txStart);
      registerTransaction(tx);
      committedTx = tx;
      try {
        await tx.$executeRawUnsafe(
          `SELECT set_config('app.current_institution_id', $1, true)`,
          institutionId,
        );
        return await fn(tx);
      } catch (err) {
        discardAfterCommit(tx);
        throw err;
      }
    },
    {
      // A whole tenant request runs inside this interactive transaction. The
      // Prisma default (5s) is too tight for handlers that issue several queries
      // over the remote Supabase pooler (e.g. dashboards doing ~9 counts) on a
      // cold connection. Widen the window; this does not change RLS semantics,
      // only how long the tenant-scoped transaction may run before Prisma aborts.
      maxWait: 15000,
      timeout: 30000,
    },
  ).catch((err) => {
    // Commit itself can fail after fn resolved: never fire hooks then.
    if (committedTx) discardAfterCommit(committedTx);
    throw err;
  });
  if (committedTx) flushAfterCommit(committedTx);
  return result;
}

/**
 * A dedicated `campass_app`-backed Prisma client used ONLY for grant-authorized
 * break-glass reads (`withSupportGrant`, design Â§6.2). It is the SAME
 * NOSUPERUSER/NOBYPASSRLS role as the runtime tenant client, so the tenant GUC
 * is a REAL enforcing layer for a break-glass access (unlike `privilegedPrisma`,
 * which bypasses RLS). It is NOT a standing session: a connection is used only
 * inside `withSupportGrant`, per access, and only after the service layer has
 * validated an ACTIVE grant.
 *
 * URL: this MUST be the `campass_app` (NOBYPASSRLS) URL â€” i.e.
 * DATABASE_URL (session pooler 5432 or transaction pooler 6543 + pgbouncer=true),
 * the same role the runtime tenant client uses. The entire Â§6.2
 * safety argument rests on it. A misconfigured env that points DATABASE_URL at a
 * BYPASSRLS role would silently defeat break-glass scoping; the probe below
 * (`assertBreakGlassRoleIsRlsSubject`) makes that fail CLOSED on first use.
 */
export const breakGlassPrisma =
  globalForPrisma.breakGlassPrisma ??
  withTiming(new PrismaClient({
    datasources: process.env.DATABASE_URL
      ? { db: { url: process.env.DATABASE_URL } }
      : undefined,
    log: prismaLog() as Prisma.PrismaClientOptions["log"],
  }));

if (process.env.NODE_ENV !== "production")
  globalForPrisma.breakGlassPrisma = breakGlassPrisma;

/**
 * Fail-closed NOBYPASSRLS invariant. The break-glass client's safety depends on
 * its connected role NOT bypassing RLS. Probe it on first use and refuse to run
 * if the role bypasses RLS, so a misconfigured DATABASE_URL throws instead of
 * silently leaking cross-tenant rows. Cached after the first successful check.
 */
let breakGlassRoleVerified = false;
async function assertBreakGlassRoleIsRlsSubject(
  tx: Prisma.TransactionClient,
): Promise<void> {
  if (breakGlassRoleVerified) return;
  const rows = await tx.$queryRawUnsafe<Array<{ rolbypassrls: boolean }>>(
    `SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user`,
  );
  const bypasses = rows[0]?.rolbypassrls ?? true; // unknown => treat as unsafe
  if (bypasses) {
    throw new Error(
      "breakGlassPrisma connected as a BYPASSRLS role; refusing break-glass access. " +
        "DATABASE_URL must point at campass_app (NOBYPASSRLS).",
    );
  }
  breakGlassRoleVerified = true;
}

/**
 * Run `fn` as `campass_app` with the tenant GUC pinned to ONE institution, for a
 * validated break-glass grant (design Â§6.2). RLS enforces the scope (campass_app
 * is NOBYPASSRLS); the service layer still adds explicit `where institutionId`
 * filters (defense in depth that is genuine because the GUC layer is real).
 *
 * READ-ONLY BY CONSTRUCTION â€” the transaction's FIRST statement is
 * `SET TRANSACTION READ ONLY`, so Postgres itself rejects any write DML inside
 * `fn` (campass_app otherwise holds INSERT/UPDATE/DELETE on tenant tables via the
 * B-1 grants). Break-glass can never mutate tenant data, by mechanism.
 *
 * Statement order inside the tx: (1) SET TRANSACTION READ ONLY (FIRST, before
 * set_config), (2) the NOBYPASSRLS role probe, (3) set_config the tenant GUC,
 * (4) `fn(tx)`.
 *
 * NOTE: audit writes for each break-glass access CANNOT run inside this
 * read-only transaction â€” they are written by a SEPARATE privileged
 * `recordAuditEvent` call (on `privilegedPrisma`) AFTER this returns (Â§6.3).
 *
 * `institutionId` must be a validated institution cuid from the authz/grant
 * layer, never caller-supplied text, and never the empty string.
 */
export async function withSupportGrant<T>(
  institutionId: string,
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  return breakGlassPrisma.$transaction(
    async (tx) => {
      // FIRST statement: make the whole tx read-only so any write by `fn` is
      // rejected by Postgres. Must precede set_config.
      await tx.$executeRawUnsafe(`SET TRANSACTION READ ONLY`);
      await assertBreakGlassRoleIsRlsSubject(tx); // fail-closed if role bypasses RLS
      await tx.$executeRawUnsafe(
        `SELECT set_config('app.current_institution_id', $1, true)`,
        institutionId,
      );
      return fn(tx);
    },
    { maxWait: 15000, timeout: 30000 },
  );
}

// ─── Post-commit hooks (inlined: the API runs this package as raw .ts under Node, which cannot resolve a relative './x.js' import to a .ts file) ───
/**
 * Post-commit hooks for tenant transactions. `withTenant` registers its
 * transaction client here; callbacks queued with `runAfterCommit` run after the
 * transaction commits and are dropped if it rolls back. For any other client
 * (the base `prisma`, a test double) the callback runs immediately.
 */
const pending = new WeakMap<object, Array<() => void>>();

function registerTransaction(tx: object): void {
  pending.set(tx, []);
}

function flushAfterCommit(tx: object): void {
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

function discardAfterCommit(tx: object): void {
  pending.delete(tx);
}

export function runAfterCommit(db: unknown, fn: () => void): void {
  const list = db && typeof db === "object" ? pending.get(db as object) : undefined;
  if (list) list.push(fn);
  else fn();
}
