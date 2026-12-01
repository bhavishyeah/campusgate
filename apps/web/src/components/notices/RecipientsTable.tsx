"use client";

import { useState } from "react";
import { ErrorBlock } from "@/components/ui-ext/ErrorBlock";
import { Pagination } from "@/components/ui-ext/Pagination";
import { RECIPIENTS_PAGE_SIZE, useNoticeRecipients } from "@/features/notices/hooks";
import { formatDateTime } from "@/features/notices/time";

export function RecipientsTable({ noticeId, status }: { noticeId: string; status: "all" | "unread" | "unacked" }) {
  const [page, setPage] = useState(1);
  const q = useNoticeRecipients(noticeId, status, page, true);

  if (q.isLoading) return <p className="text-sm text-gray-500">Loading...</p>;
  if (q.isError || !q.data) return <ErrorBlock error={q.error} onRetry={() => void q.refetch()} />;
  if (q.data.items.length === 0) return <p className="text-sm text-gray-600">Nobody in this list.</p>;
  return (
    <div className="space-y-2">
      <ul className="divide-y divide-gray-100 rounded-lg border border-gray-200 bg-white">
        {q.data.items.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
            <span className="min-w-0">
              <span className="block truncate text-gray-900">{r.displayName}</span>
              {r.email ? <span className="block truncate text-xs text-gray-500">{r.email}</span> : null}
            </span>
            <span className="text-xs text-gray-500">{r.readAt ? `Read ${formatDateTime(r.readAt)}` : "Not read"}</span>
          </li>
        ))}
      </ul>
      <Pagination page={q.data.page} pageSize={RECIPIENTS_PAGE_SIZE} total={q.data.total} onPage={setPage} />
    </div>
  );
}
