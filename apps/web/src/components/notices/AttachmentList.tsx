"use client";

import { FileText, Image as ImageIcon, X } from "lucide-react";
import { formatBytes } from "@/features/notices/labels";
import { openAttachment } from "@/features/notices/hooks";
import type { NoticeAttachment } from "@/features/notices/types";

export function AttachmentList({
  noticeId,
  attachments,
  onRemove,
  removing,
}: {
  noticeId: string;
  attachments: NoticeAttachment[];
  /** When given, each row shows a remove button (draft editing). */
  onRemove?: (attachmentId: string) => void;
  removing?: boolean;
}) {
  if (attachments.length === 0) return null;
  return (
    <ul className="space-y-2" aria-label="Attachments">
      {attachments.map((a) => {
        const Icon = a.contentType === "application/pdf" ? FileText : ImageIcon;
        return (
          <li key={a.id} className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void openAttachment(noticeId, a.id)}
              className="flex min-h-[44px] flex-1 items-center gap-3 rounded-lg border border-gray-200 bg-white px-3 text-left hover:bg-gray-50"
            >
              <Icon className="h-5 w-5 shrink-0 text-gray-500" aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate text-sm text-gray-900">{a.filename}</span>
              <span className="shrink-0 text-xs text-gray-500">{formatBytes(a.sizeBytes)}</span>
            </button>
            {onRemove ? (
              <button
                type="button"
                disabled={removing}
                onClick={() => onRemove(a.id)}
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-gray-500 hover:bg-gray-100"
                aria-label={`Remove ${a.filename}`}
              >
                <X className="h-4 w-4" />
              </button>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
