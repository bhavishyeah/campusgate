import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";

const api = vi.hoisted(() => ({ post: vi.fn() }));
vi.mock("@/lib/api", () => {
  class ApiError extends Error {
    status: number;
    constructor(status: number) {
      super(`API Error: ${status}`);
      this.status = status;
    }
  }
  return { api, ApiError };
});

import { ApiError } from "@/lib/api";
import {
  broadcastNotificationChange,
  consumeNotificationId,
  createSequence,
  onNotificationChange,
  resetNotificationSyncForTests,
} from "@/lib/notificationSync";
import { useNotificationTap } from "@/lib/useNotificationTap";

const close = vi.fn();
const getNotifications = vi.fn(async () => [{ close }]);
let swListeners: Array<(e: MessageEvent) => void> = [];

beforeEach(() => {
  vi.clearAllMocks();
  resetNotificationSyncForTests();
  swListeners = [];
  api.post.mockResolvedValue({ unreadCount: 0 });
  Object.defineProperty(navigator, "serviceWorker", {
    configurable: true,
    value: {
      getRegistration: vi.fn(async () => ({ getNotifications })),
      addEventListener: (_t: string, fn: (e: MessageEvent) => void) => swListeners.push(fn),
      removeEventListener: vi.fn(),
    },
  });
});

afterEach(() => {
  delete (navigator as any).serviceWorker;
  window.history.replaceState(null, "", "/");
});

describe("createSequence", () => {
  it("only the latest request may apply", () => {
    const s = createSequence();
    const a = s.next();
    const b = s.next();
    expect(s.isLatest(a)).toBe(false);
    expect(s.isLatest(b)).toBe(true);
  });
});

describe("broadcastNotificationChange", () => {
  it("reaches local listeners unless local is false", () => {
    const fn = vi.fn();
    onNotificationChange(fn);
    broadcastNotificationChange({ type: "read", id: "a" });
    broadcastNotificationChange({ type: "read-all" }, { local: false });
    expect(fn).toHaveBeenCalledTimes(1);
    expect(fn).toHaveBeenCalledWith({ type: "read", id: "a" });
  });
});

describe("consumeNotificationId", () => {
  it("marks read once, tells listeners and closes the system notification", async () => {
    const fn = vi.fn();
    onNotificationChange(fn);
    await consumeNotificationId("n1");
    await consumeNotificationId("n1");
    expect(api.post).toHaveBeenCalledTimes(1);
    expect(api.post).toHaveBeenCalledWith("/api/notifications/n1/read");
    expect(fn).toHaveBeenCalledWith({ type: "read", id: "n1" });
    expect(getNotifications).toHaveBeenCalledWith({ tag: "n1" });
    expect(close).toHaveBeenCalled();
  });

  it("ignores test ids and empty ids", async () => {
    await consumeNotificationId("test-1");
    await consumeNotificationId("");
    expect(api.post).not.toHaveBeenCalled();
  });

  it("treats 404 as done and retries other failures", async () => {
    api.post.mockRejectedValueOnce(new (ApiError as any)(404));
    await consumeNotificationId("gone");
    await consumeNotificationId("gone");
    expect(api.post).toHaveBeenCalledTimes(1);
    api.post.mockRejectedValueOnce(new (ApiError as any)(500));
    await consumeNotificationId("flaky");
    await consumeNotificationId("flaky");
    expect(api.post).toHaveBeenCalledTimes(3);
  });
});

describe("useNotificationTap", () => {
  it("consumes nid from the URL once and strips it", async () => {
    window.history.replaceState(null, "", "/notices/a?x=1&nid=n7");
    renderHook(() => useNotificationTap());
    await vi.waitFor(() => expect(api.post).toHaveBeenCalledWith("/api/notifications/n7/read"));
    expect(window.location.pathname + window.location.search).toBe("/notices/a?x=1");
  });

  it("consumes the id from a service worker notification-click message", async () => {
    renderHook(() => useNotificationTap());
    swListeners.forEach((l) => l({ data: { type: "notification-click", id: "n8" } } as MessageEvent));
    await vi.waitFor(() => expect(api.post).toHaveBeenCalledWith("/api/notifications/n8/read"));
  });
});
