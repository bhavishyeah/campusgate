export const IOS_INSTALL_STEPS =
  "Tap the Share button, then choose Add to Home Screen. On iPhone, notifications only work after you install the app (iOS 16.4 or later).";
export const DISMISS_MS = 14 * 24 * 60 * 60 * 1000;
export const DISMISS_KEY = "cg.install.dismissed";

export function isStandaloneDisplay(): boolean {
  if (typeof window === "undefined") return false;
  if ((navigator as Navigator & { standalone?: boolean }).standalone === true) return true;
  return typeof window.matchMedia === "function" && window.matchMedia("(display-mode: standalone)").matches;
}

export function isIosDevice(): boolean {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent || "";
  if (/iPad|iPhone|iPod/.test(ua)) return true;
  // iPadOS 13+ reports itself as a Mac with touch support.
  return /Macintosh/.test(ua) && navigator.maxTouchPoints > 1;
}

export function isInstallDismissed(now = Date.now()): boolean {
  try {
    const at = Number(localStorage.getItem(DISMISS_KEY));
    return Number.isFinite(at) && at > 0 && now - at < DISMISS_MS;
  } catch {
    return false;
  }
}

export function rememberInstallDismissal(now = Date.now()): void {
  try {
    localStorage.setItem(DISMISS_KEY, String(now));
  } catch {
    // ignore storage failures
  }
}
