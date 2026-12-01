import Link from "next/link";
import { Paperclip, Pin } from "lucide-react";
import type { BoardItem } from "@/features/notices/types";
import { posterRoleLabel } from "@/features/notices/labels";
import { relativeTime } from "@/features/notices/time";
import { PriorityBadge } from "./PriorityBadge";

export function NoticeCard({ item }: { item: BoardItem }) {
  const unread = item.readAt === null;
  const expired = item.effectiveStatus === "EXPIRED";
  const needsAck = item.requiresAck && item.ackAt === null;
  return (
    <li>
      <Link
        href={`/notices/${item.id}`}
        className={`block min-h-[44px] rounded-lg border p-4 transition-colors hover:bg-gray-50 ${
          item.priority === "EMERGENCY" ? "border-red-300 bg-red-50/40" : "border-gray-200 bg-white"
        }`}
      >
        <div className="flex items-start gap-3">
          <span
            className={`mt-2 h-2 w-2 shrink-0 rounded-full ${unread ? "bg-primary-600" : "bg-transparent"}`}
            aria-label={unread ? "Unread" : undefined}
          />
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              {item.pinned ? <Pin className="h-4 w-4 text-gray-500" aria-label="Pinned" /> : null}
              <PriorityBadge priority={item.priority} />
              {needsAck ? (
                <span className="rounded-full bg-blue-100 px-2 py-0.5 text-xs font-semibold text-blue-800">Ack needed</span>
              ) : null}
              {expired ? <span className="rounded-full bg-gray-200 px-2 py-0.5 text-xs text-gray-700">Expired</span> : null}
            </div>
            <p className={`text-sm text-gray-900 ${unread ? "font-semibold" : "font-medium"}`}>{item.title}</p>
            {item.snippet ? <p className="line-clamp-2 text-sm text-gray-600">{item.snippet}</p> : null}
            <p className="flex flex-wrap items-center gap-x-3 text-xs text-gray-500">
              <span>{posterRoleLabel(item.posterRoleKey)}</span>
              <span>{relativeTime(item.publishedAt)}</span>
              {item.editedAt ? <span>edited</span> : null}
              {item.attachmentCount > 0 ? (
                <span className="inline-flex items-center gap-1">
                  <Paperclip className="h-3 w-3" aria-hidden="true" />
                  {item.attachmentCount}
                </span>
              ) : null}
            </p>
          </div>
        </div>
      </Link>
    </li>
  );
}
