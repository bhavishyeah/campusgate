import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { DISMISS_KEY, DISMISS_MS, isIosDevice, isInstallDismissed, rememberInstallDismissal } from "../install";
import { useInstallPrompt } from "../useInstallPrompt";

function setUa(ua: string, touch = 0) {
  Object.defineProperty(navigator, "userAgent", { value: ua, configurable: true });
  Object.defineProperty(navigator, "maxTouchPoints", { value: touch, configurable: true });
}
function mockStandalone(on: boolean) {
  window.matchMedia = vi.fn().mockReturnValue({ matches: on }) as unknown as typeof window.matchMedia;
}
function fireBeforeInstall(outcome: "accepted" | "dismissed" = "accepted") {
  const ev = Object.assign(new Event("beforeinstallprompt", { cancelable: true }), {
    prompt: vi.fn().mockResolvedValue(undefined),
    userChoice: Promise.resolve({ outcome }),
  });
  act(() => {
    window.dispatchEvent(ev);
  });
  return ev;
}

beforeEach(() => {
  localStorage.clear();
  mockStandalone(false);
  setUa("Mozilla/5.0 (Linux; Android 14) Chrome/120");
});
afterEach(() => vi.restoreAllMocks());

describe("install helpers", () => {
  it("detects iPhone and iPadOS", () => {
    setUa("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Safari");
    expect(isIosDevice()).toBe(true);
    setUa("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari", 5);
    expect(isIosDevice()).toBe(true);
    setUa("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari", 0);
    expect(isIosDevice()).toBe(false);
  });
  it("remembers a dismissal for 14 days", () => {
    const now = 1_000_000_000_000;
    expect(isInstallDismissed(now)).toBe(false);
    rememberInstallDismissal(now);
    expect(isInstallDismissed(now + DISMISS_MS - 1)).toBe(true);
    expect(isInstallDismissed(now + DISMISS_MS + 1)).toBe(false);
  });
});

describe("useInstallPrompt", () => {
  it("offers the native prompt and calls prompt() on install", async () => {
    const { result } = renderHook(() => useInstallPrompt());
    const ev = fireBeforeInstall();
    expect(result.current.mode).toBe("prompt");
    await act(async () => {
      await result.current.install();
    });
    expect(ev.prompt).toHaveBeenCalled();
    expect(result.current.mode).toBe("none");
  });
  it("is hidden when already standalone", () => {
    mockStandalone(true);
    const { result } = renderHook(() => useInstallPrompt());
    fireBeforeInstall();
    expect(result.current.mode).toBe("none");
  });
  it("persists a dismissal and stays hidden on the next mount", () => {
    const first = renderHook(() => useInstallPrompt());
    fireBeforeInstall();
    act(() => first.result.current.dismiss());
    expect(first.result.current.mode).toBe("none");
    expect(localStorage.getItem(DISMISS_KEY)).not.toBeNull();
    first.unmount();
    const second = renderHook(() => useInstallPrompt());
    fireBeforeInstall();
    expect(second.result.current.mode).toBe("none");
  });
  it("shows the Add to Home Screen guide on iOS", () => {
    setUa("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Safari");
    const { result } = renderHook(() => useInstallPrompt());
    expect(result.current.mode).toBe("ios");
  });
});