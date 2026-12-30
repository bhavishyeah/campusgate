import type { FastifyInstance } from "fastify";
import {
  finishDbTiming,
  isDbTimingEnabled,
  startDbTiming,
  type DbTimingStore,
} from "@campusgate/db";

declare module "fastify" {
  interface FastifyRequest {
    dbTiming?: DbTimingStore;
  }
}

const round = (ms: number) => Math.round(ms * 100) / 100;

/**
 * Opt-in (DB_QUERY_TIMING=1) per-request DB timing. Logs one line per request
 * with the route TEMPLATE, method, Prisma operations (exact per request),
 * withTenant transactions and their pool-connection wait (txWaitMs, exact),
 * process-wide wire statements during the request (exact when
 * `overlapped` is false) and their DB ms. No SQL, no params, no raw URL (ids
 * or query strings), no user data. No-op when the flag is off.
 */
export function registerDbTiming(app: FastifyInstance): boolean {
  if (!isDbTimingEnabled()) return false;
  app.addHook("onRequest", (request, _reply, done) => {
    request.dbTiming = startDbTiming(done);
  });
  app.addHook("onResponse", async (request) => {
    const store = request.dbTiming;
    if (!store) return;
    const t = finishDbTiming(store);
    request.log.info(
      {
        route: request.routeOptions?.url ?? "unmatched",
        method: request.method,
        operations: t.operations,
        opMs: round(t.opMs),
        txCount: t.txCount,
        txWaitMs: round(t.txWaitMs),
        statements: t.statements,
        dbMs: round(t.dbMs),
        overlapped: t.overlapped,
      },
      "db timing",
    );
  });
  return true;
}
