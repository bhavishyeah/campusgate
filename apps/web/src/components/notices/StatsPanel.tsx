"use client";

import { useState } from "react";
import { ErrorBlock } from "@/components/ui-ext/ErrorBlock";
import { useNoticeStats } from "@/features/notices/hooks";
import { RecipientsTable } from "./RecipientsTable";

function Stat({ label, value, total }: { label: string; value: number; total?: number }) {
  return (
    <div className="rounded-lg border border-gray-200 bg-white p-3">
      <p className="text-xs text-gray-500">{label}</p>
      <p className="text-xl font-semibold text-gray-900">
        {value}
        {total !== undefined ? <span className="text-sm font-normal text-gray-500"> of {total}</span> : null}
      </p>
    </div>
  );
}

export function StatsPanel({ noticeId }: { noticeId: string }) {
  const stats = useNoticeStats(noticeId, true);
  const [list, setList] = useState<"unread" | "unacked" | null>(null);

  if (stats.isLoading) return <p className="text-sm text-gray-500">Loading delivery stats...</p>;
  if (stats.isError || !stats.data) return <ErrorBlock error={stats.error} onRetry={() => void stats.refetch()} />;
  const s = stats.data;
  return (
    <section className="space-y-3" aria-label="Delivery">
      <h2 className="text-base font-semibold text-gray-900">Delivery</h2>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Stat label="Recipients" value={s.recipients} />
        <Stat label="Push sent" value={s.delivered} total={s.recipients} />
        <Stat label="Read" value={s.read} total={s.recipients} />
        {s.requiresAck ? <Stat label="Acknowledged" value={s.acknowledged} total={s.recipients} /> : null}
      </div>
      <p className="text-xs text-gray-500">
        Everyone gets the notice in the app. Push sent counts devices the push service accepted, and can miss a few after a server restart.
      </p>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className="min-h-[44px] rounded-full border border-gray-300 px-4 text-sm"
          onClick={() => setList(list === "unread" ? null : "unread")}
          aria-pressed={list === "unread"}
        >
          Not read
        </button>
        {s.requiresAck ? (
          <button
            type="button"
            className="min-h-[44px] rounded-full border border-gray-300 px-4 text-sm"
            onClick={() => setList(list === "unacked" ? null : "unacked")}
            aria-pressed={list === "unacked"}
          >
            Not acknowledged
          </button>
        ) : null}
      </div>
      {list ? <RecipientsTable noticeId={noticeId} status={list} /> : null}
    </section>
  );
}
