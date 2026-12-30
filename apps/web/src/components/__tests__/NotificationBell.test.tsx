import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
const socket = vi.hoisted(() => ({
  messageHandlers: [] as Array<(d: any) => void>,
  openHandlers: [] as Array<() => void>,
}));
vi.mock("@/lib/api", () => ({ api, ApiError: class ApiError extends Error { status = 0; } }));
vi.mock("@/lib/socket", () => ({
  onMessage: (_type: string, fn: (d: any) => void) => {
    socket.messageHandlers.push(fn);
    return () => {};
  },
  onOpen: (fn: () => void) => {
    socket.openHandlers.push(fn);
    return () => {};
  },
}));
vi.mock("next/link", () => ({ default: ({ children, href, onClick }: any) => <a href={href} onClick={onClick}>{children}</a> }));

import { NotificationBell } from "@/components/NotificationBell";
import { broadcastNotificationChange, resetNotificationSyncForTests } from "@/lib/notificationSync";

const item = (id: string, read = false) => ({
  id, title: `T${id}`, body: "b", type: "X", data: null, read, createdAt: new Date().toISOString(),
});

const list = (unread: number, items = [item("1"), item("2")], page = 1, totalPages = 1) => ({
  notifications: items,
  unreadCount: unread,
  pagination: { page, limit: 20, total: items.length, totalPages },
});

let serverCount = 2;

beforeEach(() => {
  vi.clearAllMocks();
  socket.messageHandlers.length = 0;
  socket.openHandlers.length = 0;
  resetNotificationSyncForTests();
  serverCount = 2;
  api.get.mockImplementation(async (url: string) =>
    url.includes("unread-count") ? { unreadCount: serverCount } : list(serverCount),
  );
});

afterEach(cleanup);

async function open() {
  render(<NotificationBell />);
  await screen.findByLabelText("Notifications, 2 unread");
  fireEvent.click(screen.getByLabelText("Notifications, 2 unread"));
  await screen.findByText("T1");
}

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("NotificationBell notice rows", () => {
  it("links notice.* rows to the notice and marks them read on click", async () => {
    const notice: any = { ...item("9"), type: "notice.posted", data: { noticeId: "n-77" } };
    api.get.mockImplementation(async (url: string) =>
      url.includes("unread-count") ? { unreadCount: 1 } : list(1, [notice, item("2", true)]),
    );
    api.post.mockResolvedValue({ unreadCount: 0 });
    render(<NotificationBell />);
    fireEvent.click(await screen.findByLabelText("Notifications, 1 unread"));
    const link = (await screen.findByText("T9")).closest("a")!;
    expect(link.getAttribute("href")).toBe("/notices/n-77");
    expect(screen.getByText("T2").closest("a")).toBeNull();
    fireEvent.click(link);
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/api/notifications/9/read"));
  });

  it("clicking a row without a link marks it read", async () => {
    api.post.mockResolvedValue({ unreadCount: 1 });
    await open();
    fireEvent.click(screen.getByText("T2"));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/api/notifications/2/read"));
    await screen.findByLabelText("Notifications, 1 unread");
  });
});

describe("NotificationBell mark as read", () => {
  it("markRead posts to the item endpoint and takes the unread count from the server", async () => {
    api.post.mockResolvedValue({ unreadCount: 1 });
    await open();
    fireEvent.click(screen.getByLabelText('Mark "T1" as read'));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/api/notifications/1/read"));
    await screen.findByLabelText("Notifications, 1 unread");
  });

  it("a double click sends one request and decrements once", async () => {
    const d = deferred<{ unreadCount: number }>();
    api.post.mockReturnValue(d.promise);
    await open();
    fireEvent.click(screen.getByText("T2"));
    fireEvent.click(screen.getByText("T2"));
    await screen.findByLabelText("Notifications, 1 unread");
    expect(api.post).toHaveBeenCalledTimes(1);
    await act(async () => d.resolve({ unreadCount: 1 }));
    expect(screen.getByLabelText("Notifications, 1 unread")).toBeTruthy();
  });

  it("an already read item never changes the count", async () => {
    api.get.mockImplementation(async (url: string) =>
      url.includes("unread-count") ? { unreadCount: 1 } : list(1, [item("1"), item("2", true)]),
    );
    render(<NotificationBell />);
    fireEvent.click(await screen.findByLabelText("Notifications, 1 unread"));
    fireEvent.click(await screen.findByText("T2"));
    expect(api.post).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Notifications, 1 unread")).toBeTruthy();
  });

  it("markRead rolls back exactly when the server fails", async () => {
    api.post.mockRejectedValue(new Error("400"));
    await open();
    fireEvent.click(screen.getByLabelText('Mark "T1" as read'));
    await waitFor(() => expect(api.post).toHaveBeenCalled());
    await screen.findByLabelText("Notifications, 2 unread");
    expect(screen.getByLabelText('Mark "T1" as read')).toBeTruthy();
  });

  it("markAllRead posts to read-all and the badge takes the server count", async () => {
    api.post.mockResolvedValue({ success: true, updated: 2, unreadCount: 0 });
    await open();
    fireEvent.click(screen.getByText("Mark all read"));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/api/notifications/read-all"));
    await waitFor(() => expect(screen.getByRole("button", { name: "Notifications" })).toBeTruthy());
  });

  it("markAllRead keeps a notification that arrived meanwhile (server count wins)", async () => {
    const d = deferred<{ unreadCount: number }>();
    api.post.mockReturnValue(d.promise);
    await open();
    fireEvent.click(screen.getByText("Mark all read"));
    act(() => socket.messageHandlers.forEach((h) => h(item("3"))));
    await screen.findByLabelText("Notifications, 1 unread");
    await act(async () => d.resolve({ unreadCount: 1 }));
    expect(screen.getByLabelText("Notifications, 1 unread")).toBeTruthy();
  });

  it("markAllRead rolls back when the server fails", async () => {
    api.post.mockRejectedValue(new Error("500"));
    await open();
    fireEvent.click(screen.getByText("Mark all read"));
    await waitFor(() => expect(api.post).toHaveBeenCalled());
    await screen.findByLabelText("Notifications, 2 unread");
    expect(screen.getByLabelText('Mark "T1" as read')).toBeTruthy();
  });
});

describe("NotificationBell live count", () => {
  it("a duplicate WebSocket message is counted once and read rows not at all", async () => {
    render(<NotificationBell />);
    await screen.findByLabelText("Notifications, 2 unread");
    act(() => {
      socket.messageHandlers.forEach((h) => h(item("5")));
      socket.messageHandlers.forEach((h) => h(item("5")));
      socket.messageHandlers.forEach((h) => h(item("6", true)));
    });
    expect(screen.getByLabelText("Notifications, 3 unread")).toBeTruthy();
  });

  it("refreshes the count when the tab becomes visible, on focus and on reconnect", async () => {
    render(<NotificationBell />);
    await screen.findByLabelText("Notifications, 2 unread");
    serverCount = 4;
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await screen.findByLabelText("Notifications, 4 unread");
    serverCount = 5;
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await screen.findByLabelText("Notifications, 5 unread");
    serverCount = 1;
    act(() => socket.openHandlers.forEach((h) => h()));
    await screen.findByLabelText("Notifications, 1 unread");
  });

  it("a read in another tab updates the list and the count", async () => {
    await open();
    serverCount = 1;
    act(() => broadcastNotificationChange({ type: "read", id: "1" }));
    await screen.findByLabelText("Notifications, 1 unread");
    expect(screen.queryByLabelText('Mark "T1" as read')).toBeNull();
  });
});

describe("NotificationBell paging", () => {
  it("load more appends the next page without duplicates", async () => {
    api.get.mockImplementation(async (url: string) => {
      if (url.includes("unread-count")) return { unreadCount: 2 };
      if (url.includes("page=2")) return list(2, [item("2"), item("3")], 2, 2);
      return list(2, [item("1"), item("2")], 1, 2);
    });
    await open();
    fireEvent.click(screen.getByText("Load more"));
    await screen.findByText("T3");
    expect(screen.getAllByText("T2")).toHaveLength(1);
    expect(screen.queryByText("Load more")).toBeNull();
  });
});
