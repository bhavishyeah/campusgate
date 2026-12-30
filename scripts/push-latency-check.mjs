/**
 * CampusGate push latency check.
 *
 * Default is a DRY RUN: only GET /api/health is called and the plan is printed.
 * With --run it logs in, reads /api/notifications/push/config and calls the existing
 * POST /api/notifications/push/test ONCE (the only write; it creates no data and sends
 * one test push to the logged-in user's registered devices).
 *
 * Usage:
 *   node scripts/push-latency-check.mjs                     # dry run
 *   node scripts/push-latency-check.mjs --run               # admin@demo.edu
 *   node scripts/push-latency-check.mjs --run --email faculty.cs@demo.edu
 *   API=https://your-api.example node scripts/push-latency-check.mjs --run
 *
 * Credentials come from scripts/.seed-credentials.local.json (git-ignored) or the
 * SMOKE_PUSH_PASSWORD env var. Passwords and tokens are never printed.
 * The test endpoint is rate limited to 5 per 10 minutes: this script calls it once.
 * Exit code is non-zero only when login or an API call fails; a dead device is reported, not failed.
 */
import { readFileSync } from "node:fs";
const API = (process.env.API ?? "https://campusgate-production-2a37459d.up.railway.app").replace(/\/$/, "");
const args = process.argv.slice(2);
const RUN = args.includes("--run");
const emailIdx = args.indexOf("--email");
const EMAIL = emailIdx >= 0 && args[emailIdx + 1] ? args[emailIdx + 1] : "admin@demo.edu";

let rotated = {};
try {
  rotated = JSON.parse(readFileSync(new URL("./.seed-credentials.local.json", import.meta.url), "utf8"));
} catch { /* no rotated-credentials file */ }

async function api(path, { method = "GET", token, body } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  let payload;
  if (body !== undefined) { headers["content-type"] = "application/json"; payload = JSON.stringify(body); }
  const t0 = performance.now();
  const res = await fetch(`${API}${path}`, { method, headers, body: payload });
  const text = await res.text();
  const ms = Math.round(performance.now() - t0);
  let json; try { json = text ? JSON.parse(text) : null; } catch { json = null; }
  return { status: res.status, json, ms };
}

function fail(msg) { console.error(`FAIL  ${msg}`); process.exit(1); }

console.log(`CampusGate push latency check -> ${API}`);
const health = await api("/api/health");
console.log(`health: ${health.status} in ${health.ms} ms`);
if (RUN && health.status !== 200) fail("API health check failed");

if (!RUN) {
  if (health.status !== 200) console.log("WARNING: health check did not return 200. Check the API env var (the default URL may be stale).");
  console.log("\nDRY RUN (no write request made). With --run this script would:");
  console.log(`  1. POST /api/auth/login as ${EMAIL}`);
  console.log("  2. GET  /api/notifications/push/config");
  console.log("  3. POST /api/notifications/push/test once (sends one test push to that user's devices)");
  console.log("Pass --run to do it.");
  process.exit(0);
}

const password = process.env.SMOKE_PUSH_PASSWORD ?? rotated[EMAIL];
if (!password) fail(`no password for ${EMAIL} (scripts/.seed-credentials.local.json or SMOKE_PUSH_PASSWORD)`);

const login = await api("/api/auth/login", { method: "POST", body: { email: EMAIL, password } });
const token = login.json?.token ?? login.json?.accessToken ?? login.json?.access_token;
if (login.status !== 200 || !token) fail(`login ${EMAIL} -> ${login.status}`);
console.log(`login: ${login.ms} ms`);

const config = await api("/api/notifications/push/config", { token });
if (config.status !== 200) fail(`push/config -> ${config.status}`);
console.log(`config: ${config.ms} ms, enabled=${config.json?.enabled} keyId=${config.json?.keyId ?? "n/a"}`);

const test = await api("/api/notifications/push/test", { method: "POST", token, body: {} });
console.log(`test round trip: ${test.ms} ms (HTTP ${test.status})`);
if (test.status === 503) { console.log("Push is not configured on the server (VAPID keys missing)."); process.exit(0); }
if (test.status !== 200) fail(`push/test -> ${test.status}`);

const r = test.json ?? {};
if (r.stages) {
  const s = r.stages;
  console.log(`server stages: subsQuery ${s.subsQueryMs} ms, send ${s.sendMs} ms, write ${s.writeMs} ms, total ${s.totalMs} ms`);
}
console.log(`urgency=${r.urgency} ttl=${r.ttlSeconds}s payload=${r.payloadBytes} bytes sent=${r.sent} failed=${r.failed}`);
const devices = Array.isArray(r.devices) ? r.devices : [];
if (devices.length === 0 || r.hint === "no_device") {
  console.log("Verdict: no device registered for this user. Enable notifications on a phone first.");
} else {
  for (const d of devices) {
    console.log(`  device "${d.deviceLabel ?? d.id}": ${d.status} code=${d.statusCode ?? "-"} host=${d.host ?? "-"} sendMs=${d.sendMs ?? "-"}`);
    if (d.message) console.log(`    ${d.message}`);
  }
}
