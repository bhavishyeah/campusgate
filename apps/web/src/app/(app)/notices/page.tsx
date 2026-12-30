"use client";

import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { Megaphone } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui-ext/EmptyState";
import { ErrorBlock, TableSkeleton } from "@/components/ui-ext/ErrorBlock";
import { NoAccess } from "@/components/ui-ext/NoAccess";
import { NoticeCard } from "@/components/notices/NoticeCard";
import { useCanManage, useCanPost, useNoticeBoard } from "@/features/notices/hooks";
import { FILTER_LABEL } from "@/features/notices/labels";
import type { BoardFilter } from "@/features/notices/types";
import { can } from "@/lib/authz";
import { noticesKeys } from "@/features/notices/keys";
import { observeNotificationChange } from "@/lib/notificationSync";
import { useAuthStore } from "@/stores/auth";

const FILTERS = Object.keys(FILTER_LABEL) as BoardFilter[];

export default function NoticesPage() {
  const perms = useAuthStore((s) => s.permissions);
  const allowed = can("notices.view_own", perms);
  const canPost = useCanPost();
  const canManage = useCanManage();
  const [filter, setFilter] = useState<BoardFilter>("all");
  const [includeExpired, setIncludeExpired] = useState(false);
  const board = useNoticeBoard(filter, includeExpired);
  const qc = useQueryClient();
  // Bell reads also set the notice read state on the server; refetch so the count follows.
  useEffect(
    () => observeNotificationChange(() => void qc.invalidateQueries({ queryKey: noticesKeys.all })),
    [qc],
  );

  if (!allowed) return <NoAccess what="notices" />;

  const items = board.data?.pages.flatMap((p) => p.items) ?? [];
  const unread = board.data?.pages[0]?.unreadCount ?? 0;
  const pinned = items.filter((i) => i.pinned);
  const rest = items.filter((i) => !i.pinned);

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-gray-900">Notices</h1>
          <p className="text-sm text-gray-500">{unread > 0 ? `${unread} unread` : "You are all caught up."}</p>
        </div>
        {canPost || canManage ? (
          <div className="flex gap-2">
            <Button asChild variant="outline" className="min-h-[44px]">
              <Link href="/notices/mine">My notices</Link>
            </Button>
            {canPost ? (
              <Button asChild className="min-h-[44px]">
                <Link href="/notices/new">Post a notice</Link>
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>

      <div className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1" role="group" aria-label="Filter notices">
        {FILTERS.map((f) => (
          <button
            key={f}
            type="button"
            aria-pressed={filter === f}
            onClick={() => setFilter(f)}
            className={`min-h-[44px] shrink-0 rounded-full border px-4 text-sm ${
              filter === f ? "border-primary-600 bg-primary-600 text-white" : "border-gray-300 bg-white text-gray-700"
            }`}
          >
            {FILTER_LABEL[f]}
          </button>
        ))}
        <button
          type="button"
          aria-pressed={includeExpired}
          onClick={() => setIncludeExpired((v) => !v)}
          className={`min-h-[44px] shrink-0 rounded-full border px-4 text-sm ${
            includeExpired ? "border-primary-600 bg-primary-50 text-primary-700" : "border-gray-300 bg-white text-gray-700"
          }`}
        >
          Include expired
        </button>
      </div>

      {board.isLoading ? (
        <TableSkeleton />
      ) : board.isError ? (
        <ErrorBlock error={board.error} onRetry={() => void board.refetch()} />
      ) : items.length === 0 ? (
        <EmptyState icon={Megaphone} label={filter === "all" ? "No notices yet." : "No notices match this filter."} />
      ) : (
        <>
          {pinned.length > 0 ? (
            <section aria-label="Pinned notices" className="space-y-2">
              <ul className="space-y-2">
                {pinned.map((i) => (
                  <NoticeCard key={i.id} item={i} />
                ))}
              </ul>
            </section>
          ) : null}
          {rest.length > 0 ? (
            <ul className="space-y-2">
              {rest.map((i) => (
                <NoticeCard key={i.id} item={i} />
              ))}
            </ul>
          ) : null}
          {board.hasNextPage ? (
            <Button
              variant="outline"
              className="min-h-[44px] w-full"
              disabled={board.isFetchingNextPage}
              onClick={() => void board.fetchNextPage()}
            >
              {board.isFetchingNextPage ? "Loading..." : "Load more"}
            </Button>
          ) : null}
        </>
      )}
    </div>
  );
}
