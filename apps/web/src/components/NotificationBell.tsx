"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Bell, Check, CheckCheck } from "lucide-react";
import { api } from "@/lib/api";
import { onMessage, onOpen } from "@/lib/socket";
import { broadcastNotificationChange, createSequence, onNotificationChange } from "@/lib/notificationSync";
import { useNotificationTap } from "@/lib/useNotificationTap";
import { noticeLinkFor } from "@/features/notices/labels";

interface Notification {
  id: string;
  title: string;
  body: string;
  type: string;
  data: Record<string, unknown> | null;
  read: boolean;
  createdAt: string;
}

interface NotificationsResponse {
  notifications: Notification[];
  unreadCount: number;
  pagination: { page: number; limit: number; total: number; totalPages: number };
}

/** Dark variant matches the guard/admin dark chrome; light suits student/HOD. */
type Variant = "light" | "dark";

const PAGE_SIZE = 20;
const POLL_MS = 60_000;

function relativeTime(iso: string) {
  const diffMs = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diffMs / 60000);
  if (mins < 1) return "Just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(iso).toLocaleDateString();
}

function typeAccent(type: string) {
  if (type.includes("APPROVED")) return "bg-success-500";
  if (type.includes("REJECTED")) return "bg-danger-500";
  if (type.includes("OVERDUE")) return "bg-warning-500";
  return "bg-primary-500";
}

export function NotificationBell({ variant = "light" }: { variant?: Variant }) {
  const [open, setOpen] = useState(false);
  const [notifications, setNotifications] = useState<Notification[]>([]);
  // Raw count may dip below zero during an optimistic update so rollbacks stay
  // exact; the badge shows it clamped.
  const [unreadCount, setUnreadCount] = useState(0);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [error, setError] = useState("");
  const containerRef = useRef<HTMLDivElement>(null);

  useNotificationTap();

  const isDark = variant === "dark";
  const badge = Math.max(0, unreadCount);

  // Mirrors for handlers that must decide synchronously.
  const listRef = useRef<Notification[]>([]);
  const countRef = useRef(0);
  countRef.current = unreadCount;
  const countedIds = useRef(new Set<string>());
  const inFlight = useRef(new Set<string>());
  const countSeq = useRef(createSequence());
  const listSeq = useRef(createSequence());

  const updateList = useCallback((fn: (prev: Notification[]) => Notification[]) => {
    listRef.current = fn(listRef.current);
    setNotifications(listRef.current);
  }, []);

  const fetchNotifications = useCallback(async () => {
    const seq = listSeq.current.next();
    const countN = countSeq.current.next();
    setLoading(true);
    setError("");
    try {
      const res = await api.get<NotificationsResponse>(`/api/notifications?limit=${PAGE_SIZE}&page=1`);
      if (!listSeq.current.isLatest(seq)) return;
      res.notifications.forEach((n) => countedIds.current.add(n.id));
      updateList(() => res.notifications);
      setPage(1);
      setTotalPages(res.pagination?.totalPages ?? 1);
      if (countSeq.current.isLatest(countN)) setUnreadCount(res.unreadCount);
    } catch (err: any) {
      if (listSeq.current.isLatest(seq)) setError(err.message || "Could not load notifications");
    } finally {
      if (listSeq.current.isLatest(seq)) setLoading(false);
    }
  }, [updateList]);

  const loadMore = async () => {
    const seq = listSeq.current.current();
    const nextPage = page + 1;
    setLoadingMore(true);
    try {
      const res = await api.get<NotificationsResponse>(`/api/notifications?limit=${PAGE_SIZE}&page=${nextPage}`);
      if (!listSeq.current.isLatest(seq)) return;
      res.notifications.forEach((n) => countedIds.current.add(n.id));
      updateList((prev) => {
        const seen = new Set(prev.map((n) => n.id));
        return [...prev, ...res.notifications.filter((n) => !seen.has(n.id))];
      });
      setPage(nextPage);
      setTotalPages(res.pagination?.totalPages ?? nextPage);
    } catch (err: any) {
      setError(err.message || "Could not load notifications");
    } finally {
      setLoadingMore(false);
    }
  };

  const refreshCount = useCallback(async () => {
    const seq = countSeq.current.next();
    try {
      const res = await api.get<{ unreadCount: number }>("/api/notifications/unread-count");
      if (countSeq.current.isLatest(seq)) setUnreadCount(res.unreadCount);
    } catch {
      // keep the current badge; the next refresh retries
    }
  }, []);

  // Initial count, then refresh whenever the app may have missed changes: tab
  // shown again, window focus, bfcache restore, WebSocket reconnect, and every
  // 60 s while visible.
  useEffect(() => {
    void refreshCount();
    const visible = () => document.visibilityState === "visible";
    const onVisibility = () => {
      if (visible()) void refreshCount();
    };
    const onFocus = () => void refreshCount();
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focus", onFocus);
    window.addEventListener("pageshow", onFocus);
    const offOpen = onOpen(onFocus);
    const timer = setInterval(() => {
      if (visible()) void refreshCount();
    }, POLL_MS);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("pageshow", onFocus);
      offOpen();
      clearInterval(timer);
    };
  }, [refreshCount]);

  // Reads done in another tab or by a push tap: reflect them and recount.
  useEffect(() => {
    return onNotificationChange((change) => {
      if (change.type === "read") {
        updateList((prev) => prev.map((n) => (n.id === change.id ? { ...n, read: true } : n)));
      } else {
        updateList((prev) => prev.map((n) => (n.read ? n : { ...n, read: true })));
      }
      void refreshCount();
    });
  }, [refreshCount, updateList]);

  // Live updates: prepend the incoming notification; count each unread id once.
  useEffect(() => {
    return onMessage("notification", (incoming: Notification) => {
      if (!incoming?.id || countedIds.current.has(incoming.id)) return;
      countedIds.current.add(incoming.id);
      if (!listRef.current.some((n) => n.id === incoming.id)) {
        updateList((prev) => [incoming, ...prev]);
      }
      if (!incoming.read) setUnreadCount((c) => c + 1);
    });
  }, [updateList]);

  // Close on outside click and on Escape
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (!containerRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const toggle = () => {
    const next = !open;
    setOpen(next);
    if (next) fetchNotifications();
  };

  const markRead = async (id: string) => {
    // Only an unread item that is not already being marked changes the count.
    const item = listRef.current.find((n) => n.id === id);
    if (!item || item.read || inFlight.current.has(id)) return;
    inFlight.current.add(id);
    updateList((prev) => prev.map((n) => (n.id === id ? { ...n, read: true } : n)));
    setUnreadCount((c) => c - 1);
    const seq = countSeq.current.next();
    try {
      const res = await api.post<{ unreadCount: number }>(`/api/notifications/${id}/read`);
      if (countSeq.current.isLatest(seq)) setUnreadCount(res.unreadCount);
      broadcastNotificationChange({ type: "read", id }, { local: false });
    } catch {
      // Undo exactly what this call changed.
      updateList((prev) => prev.map((n) => (n.id === id ? { ...n, read: false } : n)));
      setUnreadCount((c) => c + 1);
    } finally {
      inFlight.current.delete(id);
    }
  };

  const markAllRead = async () => {
    const unreadIds = new Set(listRef.current.filter((n) => !n.read).map((n) => n.id));
    const removed = countRef.current;
    updateList((prev) => prev.map((n) => (n.read ? n : { ...n, read: true })));
    setUnreadCount((c) => c - removed);
    const seq = countSeq.current.next();
    try {
      const res = await api.post<{ unreadCount: number }>("/api/notifications/read-all");
      if (countSeq.current.isLatest(seq)) setUnreadCount(res.unreadCount);
      broadcastNotificationChange({ type: "read-all" }, { local: false });
    } catch {
      updateList((prev) => prev.map((n) => (unreadIds.has(n.id) ? { ...n, read: false } : n)));
      setUnreadCount((c) => c + removed);
    }
  };

  return (
    <div className="relative" ref={containerRef}>
      <button
        onClick={toggle}
        className={`relative p-2 rounded-lg transition-colors ${
          isDark
            ? "text-gray-300 hover:text-white hover:bg-gray-700"
            : "text-gray-600 hover:text-gray-900 hover:bg-gray-100"
        }`}
        aria-label={
          badge > 0
            ? `Notifications, ${badge} unread`
            : "Notifications"
        }
        aria-expanded={open}
        aria-haspopup="true"
      >
        <Bell className="w-5 h-5" />
        {badge > 0 && (
          <span className="absolute -top-0.5 -right-0.5 min-w-[18px] h-[18px] px-1 bg-danger-600 text-white text-[10px] font-bold rounded-full flex items-center justify-center">
            {badge > 99 ? "99+" : badge}
          </span>
        )}
      </button>

      {open && (
        <div
          className="absolute right-0 mt-2 w-80 sm:w-96 bg-white rounded-xl shadow-lg border border-gray-200 z-50 max-h-[70vh] flex flex-col"
          role="dialog"
          aria-label="Notifications"
        >
          <div className="flex items-center justify-between px-4 py-3 border-b border-gray-100">
            <h2 className="font-semibold text-gray-900 text-sm">
              Notifications
              {badge > 0 && (
                <span className="ml-2 text-xs font-normal text-gray-500">
                  {badge} unread
                </span>
              )}
            </h2>
            {badge > 0 && (
              <button
                onClick={markAllRead}
                className="flex items-center gap-1 text-xs text-primary-600 hover:text-primary-700 font-medium"
              >
                <CheckCheck className="w-3.5 h-3.5" />
                Mark all read
              </button>
            )}
          </div>

          <div className="overflow-y-auto flex-1">
            {loading ? (
              <p className="text-sm text-gray-500 text-center py-8 animate-pulse">
                Loading...
              </p>
            ) : error && notifications.length === 0 ? (
              <p className="text-sm text-danger-700 text-center py-8 px-4">
                {error}
              </p>
            ) : notifications.length === 0 ? (
              <div className="text-center py-10 px-4">
                <Bell className="w-8 h-8 text-gray-300 mx-auto mb-2" />
                <p className="text-sm text-gray-500">No notifications yet</p>
              </div>
            ) : (
              <>
                <ul className="divide-y divide-gray-100">
                  {notifications.map((n) => (
                    <li
                      key={n.id}
                      className={`px-4 py-3 flex gap-3 ${
                        n.read ? "" : "bg-primary-50/40"
                      }`}
                    >
                      <span
                        className={`w-1.5 h-1.5 rounded-full mt-1.5 shrink-0 ${
                          n.read ? "bg-transparent" : typeAccent(n.type)
                        }`}
                        aria-hidden="true"
                      />
                      {(() => {
                        const content = (
                          <>
                            <p
                              className={`text-sm ${
                                n.read
                                  ? "text-gray-700"
                                  : "text-gray-900 font-medium"
                              }`}
                            >
                              {n.title}
                            </p>
                            <p className="text-xs text-gray-600 mt-0.5">{n.body}</p>
                            <p className="text-xs text-gray-400 mt-1">
                              {relativeTime(n.createdAt)}
                            </p>
                          </>
                        );
                        const href = noticeLinkFor(n.type, n.data);
                        return href ? (
                          <Link
                            href={href}
                            className="min-w-0 flex-1"
                            onClick={() => {
                              void markRead(n.id);
                              setOpen(false);
                            }}
                          >
                            {content}
                          </Link>
                        ) : (
                          <button
                            type="button"
                            className="min-w-0 flex-1 text-left"
                            onClick={() => void markRead(n.id)}
                          >
                            {content}
                          </button>
                        );
                      })()}
                      {!n.read && (
                        <button
                          onClick={() => void markRead(n.id)}
                          className="text-gray-400 hover:text-primary-600 shrink-0 self-start p-1"
                          aria-label={`Mark "${n.title}" as read`}
                          title="Mark as read"
                        >
                          <Check className="w-4 h-4" />
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
                {error && (
                  <p className="text-xs text-danger-700 text-center py-2 px-4">{error}</p>
                )}
                {page < totalPages && (
                  <div className="px-4 py-2 text-center">
                    <button
                      type="button"
                      onClick={loadMore}
                      disabled={loadingMore}
                      className="text-xs font-medium text-primary-600 hover:text-primary-700 disabled:opacity-50"
                    >
                      {loadingMore ? "Loading..." : "Load more"}
                    </button>
                  </div>
                )}
              </>
            )}
          </div>

          <div className="border-t border-gray-100 px-4 py-2">
            <Link href="/settings/notifications" onClick={() => setOpen(false)} className="text-xs font-medium text-primary-600 hover:text-primary-700">
              Notification settings
            </Link>
          </div>
        </div>
      )}
    </div>
  );
}
