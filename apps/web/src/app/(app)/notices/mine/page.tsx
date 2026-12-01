"use client";

import { useState } from "react";
import Link from "next/link";
import { Megaphone } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui-ext/EmptyState";
import { ErrorBlock, TableSkeleton } from "@/components/ui-ext/ErrorBlock";
import { NoAccess } from "@/components/ui-ext/NoAccess";
import { Pagination } from "@/components/ui-ext/Pagination";
import { PriorityBadge } from "@/components/notices/PriorityBadge";
import { MINE_PAGE_SIZE, useCanManage, useCanPost, useMyNotices } from "@/features/notices/hooks";
import { STATUS_LABEL } from "@/features/notices/labels";
import { formatDateTime } from "@/features/notices/time";

export default function MyNoticesPage() {
  const canPost = useCanPost();
  const canManage = useCanManage();
  const [scope, setScope] = useState<"mine" | "all">("mine");
  const [page, setPage] = useState(1);
  const q = useMyNotices(scope, page);

  if (!canPost && !canManage) return <NoAccess what="posted notices" />;

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold text-gray-900">My notices</h1>
        {canPost ? (
          <Button asChild className="min-h-[44px]">
            <Link href="/notices/new">Post a notice</Link>
          </Button>
        ) : null}
      </div>

      {canManage ? (
        <div className="flex gap-2" role="group" aria-label="Whose notices">
          {(["mine", "all"] as const).map((s) => (
            <button
              key={s}
              type="button"
              aria-pressed={scope === s}
              onClick={() => {
                setScope(s);
                setPage(1);
              }}
              className={`min-h-[44px] rounded-full border px-4 text-sm ${
                scope === s ? "border-primary-600 bg-primary-600 text-white" : "border-gray-300 bg-white text-gray-700"
              }`}
            >
              {s === "mine" ? "Posted by me" : "Everyone"}
            </button>
          ))}
        </div>
      ) : null}

      {q.isLoading ? (
        <TableSkeleton />
      ) : q.isError ? (
        <ErrorBlock error={q.error} onRetry={() => void q.refetch()} />
      ) : !q.data || q.data.items.length === 0 ? (
        <EmptyState icon={Megaphone} label="You have not posted any notices yet." />
      ) : (
        <>
          <ul className="space-y-2">
            {q.data.items.map((n) => (
              <li key={n.id}>
                <Link href={`/notices/${n.id}`} className="block min-h-[44px] rounded-lg border border-gray-200 bg-white p-4 hover:bg-gray-50">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded-full bg-gray-100 px-2 py-0.5 text-xs text-gray-700">{STATUS_LABEL[n.effectiveStatus]}</span>
                    <PriorityBadge priority={n.priority} />
                  </div>
                  <p className="mt-1 text-sm font-medium text-gray-900 break-words">{n.title}</p>
                  <p className="mt-1 text-xs text-gray-500">
                    {n.status === "SCHEDULED" && n.publishAt
                      ? `Scheduled for ${formatDateTime(n.publishAt)}`
                      : n.publishedAt
                        ? `Published ${formatDateTime(n.publishedAt)}`
                        : `Created ${formatDateTime(n.createdAt)}`}
                  </p>
                  {n.recipientCount ? (
                    <p className="mt-1 text-xs text-gray-700">
                      {n.recipientCount} recipients · read {n.readCount}
                      {n.requiresAck ? ` · acknowledged ${n.ackCount}` : ""}
                    </p>
                  ) : null}
                  {n.failureReason ? <p className="mt-1 text-xs text-danger-700">{n.failureReason}</p> : null}
                </Link>
              </li>
            ))}
          </ul>
          <Pagination page={q.data.page} pageSize={MINE_PAGE_SIZE} total={q.data.total} onPage={setPage} />
        </>
      )}
    </div>
  );
}
