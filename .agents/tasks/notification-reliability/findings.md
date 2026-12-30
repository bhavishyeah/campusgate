# Notification reliability: findings

Scope: notices reached phones after about 2 minutes, the in-app test push failed, the standalone (system) notification did not appear when the phone was off or locked, and mark-as-read misbehaved. Fixes are in commits d2e4a03 (API) and addc633 (web).

## Latency: before and after

No live measurements exist yet. No production run of `scripts/push-latency-check.mjs --run` has been made, and no phone receipt log has been read. At the time of writing, the default URL `https://campusgate.up.railway.app` answers `404 Application not found` for `/api/health`, so the script must be run with `API=<current Railway URL>`.

Expected from the code (not measured):

| Stage | Before | After |
|---|---|---|
| Push enqueued relative to fan-out commit | before commit; rows invisible, retries at 3, 6, 12, 24, 48 s | after commit (`runAfterCommit`); safety-net retries 0.25, 0.5, 1, 2, 4, 8, 15 s |
| Urgency for NORMAL/fees/exams/library/system | `normal` (batched by Doze) | `high` for everything |
| TLS to FCM | new handshake per send | shared keep-alive agent (64 sockets) |
| Transient failure (network, timeout, 5xx) | counted toward 15-minute back-off, no retry | one retry after 300 ms |
| Fan-out concurrency | lock-step batches of 16 | rolling pool of 32 |

To get real numbers: run `API=<url> node scripts/push-latency-check.mjs --run`, then read the "Recent pushes on this device" list in Settings > Push. Server accept time (`sendMs`) small and phone receipt late means the remainder is device-side.

## Root causes (code side)

| ID | Cause | Evidence |
|---|---|---|
| R1 | Push enqueued before the fan-out transaction committed. The job could not see the rows and requeued at 3, 6, 12, 24, 48 s (about 2 minutes in total), then dropped with `push.job.rows_missing`. WebSocket sends also fired before commit. | `services/notifications.ts` `afterInsert` called inside the caller's `withTenant`; `dispatcher.ts` `VIS_DELAYS_MS`; Supabase query times of 100 to 1300 ms |
| R2 | NORMAL priority mapped to urgency `normal`; Android Doze/MIUI batches those. Test push was high, which is why it arrived in about 3 s. | `categories.ts` `urgencyFor` |
| R3 | No keep-alive agent, no retry; transient failures counted toward device back-off (3 failures = 15 min silent). | `webpush.ts`, `dispatcher.ts` |
| R4 | Fan-out in lock-step batches of 16; one 10 s endpoint stalled a batch. | `dispatcher.ts` `SEND_BATCH` |
| R5 | `POST /push/test` was sequential, swallowed every error and reported 401/403 as a generic failure. | `routes/notification-push.ts` |
| R6 | Service worker: `event.data.text()` outside the fallback could skip `showNotification`; click did not carry the notification id; `navigate()` had no fallback; no device-side receipt. | `apps/web/worker/index.ts` |
| R7 | Subscription health: no key comparison, no re-register button, resync once per session. | `lib/push.ts`, `PushSettings.tsx` |

Checked and fine: VAPID keys validated at startup; handler already used `waitUntil`; `sw.js` imports `worker-*.js`; the NetworkOnly rules in 58f626c affect GET fetches only; payload under 2048 bytes; rows written before push; HTTP responses never wait on push.

## Mark-as-read defects

| ID | Defect | Status |
|---|---|---|
| M1 | `read-all` returned a hard-coded `unreadCount: 0` | Fixed: real count |
| M2 | Bell WebSocket handler incremented on duplicates and already-read rows | Fixed: dedupe by id |
| M3 | Count fetched only on mount; no refresh on focus, visibility, pageshow, reconnect; no cross-tab sync | Fixed: those triggers, 60 s visible poll, BroadcastChannel |
| M4 | Optimistic decrement was unconditional; out-of-order responses overwrote state | Fixed: only unread items, in-flight set, sequence guard, exact rollback |
| M5 | Only page 1 (20 items) reachable | Fixed: Load more with id de-dup |
| M6 | Unstable pagination (equal `createdAt` in a batch) | Fixed: order by `createdAt desc, id desc` |
| M7 | Rows without a link did nothing when clicked | Fixed: every row click marks read |
| M8 | Tapping a push did not mark the item read | Fixed: `nid` query parameter and `notification-click` message, consumed once (test- ids and 404 ignored), system notification closed by tag |
| M9 | Notice read path did not tell the bell | Covered by M3 refresh |
| M10 | OPEN: "mark all read" does not set `NoticeRecipient.readAt`, so the notice board keeps its own unread count | Not changed. Needs a product decision. |
| M11 | OPEN, not built: Android app-icon badge (`navigator.setAppBadge`) | Not built (YAGNI) |

Deviation recorded in FEAT-002: `nid` consumption lives in `lib/useNotificationTap.ts` called from the bell, not in `AppShell`, because several role layouts render the bell without `AppShell`.

## Device-side causes (cannot be fixed from code)

- Xiaomi/MIUI/HyperOS kill or freeze Chrome and the installed PWA when the screen is off, so FCM wakes nothing.
- Android Doze delays normal-priority messages; high priority (now used) mitigates this but does not override an aggressive vendor battery policy.
- Chrome removes permissions of apps it considers unused.
- Data saver and Do Not Disturb can suppress or hide notifications.
- Phone clocks differ from the server; the end-to-end time shown in Settings is only as accurate as the phone clock.

## MIUI / HyperOS checklist for the user

1. Autostart: on for Chrome and for CampusGate (if installed).
2. Battery saver: "No restrictions" for Chrome and CampusGate.
3. Lock Chrome in the recent apps list.
4. Lock-screen notifications: allowed.
5. Chrome notification category importance: Urgent or High.
6. Disable "Pause app activity if unused" and Chrome "Remove permissions if unused".
7. Data saver: off or unrestricted for Chrome.
8. Do Not Disturb: off.
9. Install the PWA (Add to Home screen).
10. In CampusGate Settings > Push, run the test and use "Re-register this device" if it shows expired, key mismatch or unknown.

## Open points for the user

- M10: should "mark all read" also mark notices read on the notice board?
- M11: do you want an app-icon badge?
- Confirm the current production API URL (the script's default returns 404) and run the latency script so real before/after numbers can be recorded.

## Verification status

API: `tsc` clean, `npm run build` clean, 1368 tests (7 timeouts under heavy machine load; the affected files pass alone, 78/78). Web: `tsc` clean, 95 files / 785 tests pass, `npm run build` clean, built worker contains `push` and `notificationclick`. No live push or device test has been run.
