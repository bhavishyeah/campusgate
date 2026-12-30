import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Evaluates worker/index.ts against a fake service worker global and drives
// its push and notificationclick listeners directly.
const origin = "https://campusgate.example";

type Listener = (event: any) => void;

function makeSelf(windows: any[] = []) {
  const listeners = new Map<string, Listener>();
  const fake = {
    location: { origin },
    addEventListener: (type: string, fn: Listener) => listeners.set(type, fn),
    registration: { showNotification: vi.fn(async () => {}) },
    clients: {
      matchAll: vi.fn(async () => windows),
      openWindow: vi.fn(async () => null),
    },
  };
  return { fake, listeners };
}

async function load(windows: any[] = []) {
  const { fake, listeners } = makeSelf(windows);
  vi.stubGlobal("self", fake);
  vi.resetModules();
  await import("../../../worker/index");
  return { fake, listeners };
}

function pushEvent(data: any) {
  const pending: Promise<unknown>[] = [];
  return { event: { data, waitUntil: (p: Promise<unknown>) => pending.push(p) }, pending };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("worker push handler", () => {
  const cases: Array<[string, any]> = [
    ["valid JSON", { text: () => JSON.stringify({ v: 1, id: "n1", t: "Hello", b: "World", u: "/x", p: "h", ts: 5 }) }],
    ["invalid JSON", { text: () => "{nope" }],
    ["null data", null],
    ["text() throwing", { text: () => { throw new Error("boom"); } }],
  ];
  for (const [name, data] of cases) {
    it(`shows exactly one notification inside waitUntil for ${name}`, async () => {
      const { fake, listeners } = await load();
      const { event, pending } = pushEvent(data);
      listeners.get("push")!(event);
      expect(pending).toHaveLength(1);
      await Promise.all(pending);
      expect(fake.registration.showNotification).toHaveBeenCalledTimes(1);
    });
  }

  it("passes tag, data and vibration for high priority and tells open windows", async () => {
    const win = { url: `${origin}/`, postMessage: vi.fn() };
    const { fake, listeners } = await load([win]);
    const { event, pending } = pushEvent({ text: () => JSON.stringify({ v: 1, id: "n1", t: "Hi", b: "B", u: "/x", p: "h", ts: 5 }) });
    listeners.get("push")!(event);
    await Promise.all(pending);
    const calls = fake.registration.showNotification.mock.calls as unknown as Array<[string, any]>;
    const [title, opts] = calls[0];
    expect(title).toBe("Hi");
    expect(opts).toMatchObject({ tag: "n1", data: { url: "/x", id: "n1" }, renotify: false, vibrate: [200, 100, 200] });
    expect(win.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: "push-received", id: "n1", serverTs: 5 }));
  });
});

describe("worker notificationclick handler", () => {
  function clickEvent(data: any) {
    const pending: Promise<unknown>[] = [];
    const notification = { data, close: vi.fn() };
    return { event: { notification, waitUntil: (p: Promise<unknown>) => pending.push(p) }, pending, notification };
  }

  beforeEach(() => vi.clearAllMocks());

  it("focuses and navigates an open window to the target with nid, then posts the id", async () => {
    const win: any = { url: `${origin}/`, focus: vi.fn(async () => win), navigate: vi.fn(async () => win), postMessage: vi.fn() };
    const { fake, listeners } = await load([win]);
    const { event, pending, notification } = clickEvent({ url: "/notices/a", id: "n9" });
    listeners.get("notificationclick")!(event);
    await Promise.all(pending);
    expect(notification.close).toHaveBeenCalled();
    expect(win.focus).toHaveBeenCalled();
    expect(win.navigate).toHaveBeenCalledWith(`${origin}/notices/a?nid=n9`);
    expect(win.postMessage).toHaveBeenCalledWith({ type: "notification-click", id: "n9" });
    expect(fake.clients.openWindow).not.toHaveBeenCalled();
  });

  it("falls back to openWindow when navigate fails", async () => {
    const win: any = { url: `${origin}/`, focus: vi.fn(async () => win), navigate: vi.fn(async () => { throw new Error("x"); }), postMessage: vi.fn() };
    const { fake, listeners } = await load([win]);
    const { event, pending } = clickEvent({ url: "/notices/a", id: "n9" });
    listeners.get("notificationclick")!(event);
    await Promise.all(pending);
    expect(fake.clients.openWindow).toHaveBeenCalledWith(`${origin}/notices/a?nid=n9`);
  });

  it("opens a window when none is open and never adds nid for test ids", async () => {
    const { fake, listeners } = await load([]);
    const { event, pending } = clickEvent({ url: "/", id: "test-1" });
    listeners.get("notificationclick")!(event);
    await Promise.all(pending);
    expect(fake.clients.openWindow).toHaveBeenCalledWith(`${origin}/`);
  });
});
