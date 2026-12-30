import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() }));
const push = vi.hoisted(() => ({
  fetchPushConfig: vi.fn(),
  getPushState: vi.fn(),
  getThisDeviceCheck: vi.fn(),
  enablePush: vi.fn(),
  resubscribeThisDevice: vi.fn(),
  resyncPush: vi.fn(async () => {}),
}));
const receipts = vi.hoisted(() => ({
  handlers: [] as Array<(r: any) => void>,
  readPushReceipts: vi.fn(async () => [] as any[]),
  onPushReceived: vi.fn(),
}));
vi.mock("@/lib/api", () => ({ api, ApiError: class ApiError extends Error { status = 0; } }));
vi.mock("@/lib/push", () => push);
vi.mock("@/lib/pushReceipts", () => receipts);

import { PushSettings } from "@/components/push/PushSettings";

const cfg = { enabled: true, publicKey: "AQID", keyId: "abc" };
const goodCheck = { supported: true, standalone: true, permission: "granted", hasSubscription: true, endpoint: "https://fcm.googleapis.com/x", keyMatches: true };

function setup(opts: { check?: any; status?: any; test?: any } = {}) {
  push.fetchPushConfig.mockResolvedValue(cfg);
  push.getPushState.mockResolvedValue("subscribed");
  push.getThisDeviceCheck.mockResolvedValue(opts.check ?? goodCheck);
  api.get.mockImplementation(async (url: string) =>
    url.includes("devices") ? { devices: [] } : { categories: [], emergency: { locked: true, push: true } },
  );
  api.post.mockImplementation(async (url: string) => {
    if (url.endsWith("/push/status")) return opts.status ?? { known: true, lastSuccessAt: null, failing: false };
    if (url.endsWith("/push/test")) return opts.test;
    return {};
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  receipts.handlers.length = 0;
  receipts.onPushReceived.mockImplementation((fn: (r: any) => void) => {
    receipts.handlers.push(fn);
    return () => {};
  });
});

afterEach(cleanup);

describe("PushSettings", () => {
  it("shows the key match status and no re-register button for a healthy device", async () => {
    setup();
    render(<PushSettings />);
    await screen.findByText("Subscribed with current server key");
    expect(screen.getByText("Yes", { selector: "dd:last-of-type" })).toBeTruthy();
    expect(screen.queryByText("Re-register this device")).toBeNull();
  });

  it("offers re-register when the key differs and calls resubscribe on click", async () => {
    setup({ check: { ...goodCheck, keyMatches: false } });
    push.resubscribeThisDevice.mockResolvedValue({ ok: true });
    render(<PushSettings />);
    fireEvent.click(await screen.findByText("Re-register this device"));
    await waitFor(() => expect(push.resubscribeThisDevice).toHaveBeenCalledWith("AQID"));
    await screen.findByText("This device is registered again. Send a test to check it.");
  });

  it("offers re-register when the server does not know the device", async () => {
    setup({ status: { known: false, lastSuccessAt: null, failing: false } });
    render(<PushSettings />);
    await screen.findByText("Re-register this device");
  });

  it("shows the per-device message, host and server stages from the test", async () => {
    setup({
      test: {
        sent: 0,
        failed: 1,
        devices: [{ id: "d1", deviceLabel: "Chrome on Android", result: "failed", status: "unauthorized", statusCode: 403, host: "fcm.googleapis.com", sendMs: 120, message: "push service said 403 (VAPID key or subject mismatch)" }],
        stages: { subsQueryMs: 40, sendMs: 120, writeMs: 30, totalMs: 200 },
        serverTs: 1000,
      },
    });
    render(<PushSettings />);
    await screen.findByText("Subscribed with current server key");
    fireEvent.click(screen.getByText("Send a test notification"));
    await screen.findByText(/push service said 403/);
    expect(screen.getByText(/fcm\.googleapis\.com, status 403/)).toBeTruthy();
    expect(screen.getByText(/finding devices 40 ms, sending 120 ms, saving 30 ms, total 200 ms/)).toBeTruthy();
    expect(screen.getByText("Re-register this device")).toBeTruthy();
  });

  it("shows this device's end-to-end time when the service worker reports the test push", async () => {
    setup({
      test: { sent: 1, failed: 0, devices: [{ id: "d1", deviceLabel: null, result: "sent", status: "sent", message: "sent, accepted by push service in 80 ms" }], serverTs: 1000 },
    });
    render(<PushSettings />);
    await screen.findByText("Subscribed with current server key");
    fireEvent.click(screen.getByText("Send a test notification"));
    await screen.findByText(/accepted by push service in 80 ms/);
    act(() => receipts.handlers.forEach((h) => h({ id: "test-1", serverTs: 1000, receivedAt: 2500, shownAt: 2510 })));
    await screen.findByText(/showed the test 1\.5 s after the server sent it/);
  });

  it("lists recent pushes from the receipt store", async () => {
    setup();
    receipts.readPushReceipts.mockResolvedValue([{ id: "n1", serverTs: 0, receivedAt: 300, shownAt: 310 }]);
    render(<PushSettings />);
    await screen.findByText(/notification, arrived 300 ms after sending/);
  });
});
