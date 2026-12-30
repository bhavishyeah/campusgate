import https from "node:https";
import webpush from "web-push";
import type { PushMessage, PushOutcome, PushSender, PushTarget } from "./sender.js";

const SEND_TIMEOUT_MS = 10_000;
const MAX_RETRY_AFTER_SEC = 60;
const RETRY_DELAY_MS = 300;
/** One shared keep-alive agent: avoids a fresh TLS handshake to the push service per send. */
const keepAliveAgent = new https.Agent({ keepAlive: true, maxSockets: 64 });

export interface VapidDetails {
  subject: string;
  publicKey: string;
  privateKey: string;
}

function parseRetryAfter(headers: unknown): number | undefined {
  if (!headers || typeof headers !== "object") return undefined;
  const h = headers as Record<string, unknown>;
  const raw = h["retry-after"] ?? h["Retry-After"];
  if (typeof raw !== "string" && typeof raw !== "number") return undefined;
  const n = Number.parseInt(String(raw), 10);
  if (!Number.isFinite(n) || n < 0) return undefined;
  return Math.min(n, MAX_RETRY_AFTER_SEC);
}

/**
 * Map a web-push failure to an outcome. The WebPushError carries the endpoint and
 * headers, so only the status code and a short code are kept; the error itself is
 * discarded.
 */
export function mapWebPushError(err: unknown): PushOutcome {
  const e = err as { statusCode?: unknown; headers?: unknown; code?: unknown } | null;
  const status = typeof e?.statusCode === "number" ? e.statusCode : undefined;
  if (status === undefined) {
    const code = typeof e?.code === "string" ? e.code : "";
    if (code === "ETIMEDOUT" || code === "ESOCKETTIMEDOUT") return { status: "retry", reason: "timeout" };
    return { status: "retry", reason: "network" };
  }
  if (status === 404 || status === 410) return { status: "gone" };
  if (status === 429) {
    const retryAfterSec = parseRetryAfter(e?.headers);
    return retryAfterSec === undefined
      ? { status: "retry", reason: "status_429" }
      : { status: "retry", retryAfterSec, reason: "status_429" };
  }
  if (status >= 500) return { status: "retry", reason: `status_${status}` };
  if (status === 413) return { status: "rejected", reason: "payload_too_large" };
  if (status === 401 || status === 403) return { status: "unauthorized", reason: `status_${status}` };
  return { status: "rejected", reason: `status_${status}` };
}

/** Pure builder for the web-push request options (tested). */
export function buildSendOptions(vapid: VapidDetails, message: PushMessage) {
  return {
    vapidDetails: vapid,
    TTL: message.ttlSeconds,
    urgency: message.urgency,
    timeout: SEND_TIMEOUT_MS,
    agent: keepAliveAgent,
  };
}

function hostOf(endpoint: string): string | null {
  try {
    return new URL(endpoint).hostname;
  } catch {
    return null;
  }
}

function isTransient(o: PushOutcome): boolean {
  return (
    o.status === "retry" &&
    o.retryAfterSec === undefined &&
    (o.reason === "network" || o.reason === "timeout" || /^status_5\d\d$/.test(o.reason))
  );
}

export class WebPushSender implements PushSender {
  readonly kind = "webpush" as const;
  constructor(private readonly vapid: VapidDetails) {}
  isConfigured(): boolean {
    return true;
  }
  publicKey(): string | null {
    return this.vapid.publicKey;
  }
  private async attempt(target: PushTarget, message: PushMessage): Promise<PushOutcome> {
    const started = performance.now();
    const host = hostOf(target.endpoint);
    try {
      const res = await webpush.sendNotification(
        { endpoint: target.endpoint, keys: { p256dh: target.p256dh, auth: target.auth } },
        message.body,
        buildSendOptions(this.vapid, message),
      );
      const statusCode = typeof res?.statusCode === "number" ? res.statusCode : undefined;
      return { status: "sent", timing: { ms: Math.round(performance.now() - started), host, statusCode } };
    } catch (err) {
      const e = err as { statusCode?: unknown } | null;
      const statusCode = typeof e?.statusCode === "number" ? e.statusCode : undefined;
      return { ...mapWebPushError(err), timing: { ms: Math.round(performance.now() - started), host, statusCode } };
    }
  }
  /** Retries once after 300 ms for network, timeout and 5xx only. */
  async send(target: PushTarget, message: PushMessage): Promise<PushOutcome> {
    const first = await this.attempt(target, message);
    if (!isTransient(first)) return first;
    await new Promise((r) => setTimeout(r, RETRY_DELAY_MS));
    return this.attempt(target, message);
  }
}
