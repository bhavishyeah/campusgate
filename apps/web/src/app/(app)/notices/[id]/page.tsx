"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { CheckCircle2, FileQuestion, Pin } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui-ext/EmptyState";
import { ConfirmDialog } from "@/components/ui-ext/ConfirmDialog";
import { ErrorBlock, TableSkeleton } from "@/components/ui-ext/ErrorBlock";
import { NoAccess } from "@/components/ui-ext/NoAccess";
import { AttachmentList } from "@/components/notices/AttachmentList";
import { NoticeBody } from "@/components/notices/NoticeBody";
import { PriorityBadge } from "@/components/notices/PriorityBadge";
import { StatsPanel } from "@/components/notices/StatsPanel";
import {
  useAcknowledge,
  useMarkNoticeRead,
  useNotice,
  useSaveNotice,
  useUnschedule,
  useWithdraw,
} from "@/features/notices/hooks";
import { STATUS_LABEL } from "@/features/notices/labels";
import { formatDateTime } from "@/features/notices/time";
import { isWithdrawnStub } from "@/features/notices/types";
import { describeApiError } from "@/lib/apiErrors";
import { can } from "@/lib/authz";
import { useAuthStore } from "@/stores/auth";

export default function NoticeDetailPage() {
  const params = useParams<{ id: string }>();
  const perms = useAuthStore((s) => s.permissions);
  const q = useNotice(params?.id);
  const markRead = useMarkNoticeRead();
  const ack = useAcknowledge();
  const save = useSaveNotice();
  const withdraw = useWithdraw();
  const unschedule = useUnschedule();
  const [confirmWithdraw, setConfirmWithdraw] = useState(false);
  const [reason, setReason] = useState("");

  // Opening the notice marks it read once (recipients only; fire and forget).
  const readSent = useRef<string | null>(null);
  const data = q.data && !isWithdrawnStub(q.data) ? q.data : null;
  useEffect(() => {
    if (!data || !data.myState || data.myState.readAt || readSent.current === data.id) return;
    readSent.current = data.id;
    markRead.mutate(data.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data?.id, data?.myState?.readAt]);

  if (!can("notices.view_own", perms)) return <NoAccess what="notices" />;
  if (q.isLoading) return <TableSkeleton />;
  if (q.notFound) return <EmptyState icon={FileQuestion} label="Notice not found." />;
  if (q.isError || !q.data) return <ErrorBlock error={q.error} onRetry={() => void q.refetch()} />;
  if (isWithdrawnStub(q.data)) {
    return (
      <div className="mx-auto max-w-3xl space-y-4">
        <Link href="/notices" className="text-sm text-primary-600 underline">
          Back to notices
        </Link>
        <EmptyState icon={FileQuestion} label="This notice was withdrawn." />
      </div>
    );
  }
  const n = q.data;
  const needsAck = n.requiresAck && n.myState !== null && n.myState.ackAt === null && n.status !== "WITHDRAWN";
  const acked = n.requiresAck && n.myState?.ackAt;
  const canWithdraw = n.canEdit && n.status !== "WITHDRAWN";
  const canEdit = n.canEdit && ["DRAFT", "SCHEDULED", "PUBLISHED"].includes(n.status);
  const showStats = n.canViewStats && n.status !== "DRAFT" && n.status !== "SCHEDULED";

  return (
    <div className="mx-auto max-w-3xl space-y-5 pb-28">
      <Link href="/notices" className="text-sm text-primary-600 underline">
        Back to notices
      </Link>

      <header className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          {n.pinned ? <Pin className="h-4 w-4 text-gray-500" aria-label="Pinned" /> : null}
          <PriorityBadge priority={n.priority} />
          {n.effectiveStatus !== "PUBLISHED" ? (
            <span className="rounded-full bg-gray-100 px-2 py-0.5 text-xs text-gray-700">{STATUS_LABEL[n.effectiveStatus]}</span>
          ) : null}
        </div>
        <h1 className="text-2xl font-semibold text-gray-900 break-words">{n.title}</h1>
        <p className="text-xs text-gray-500">
          {n.postedBy.displayName}, {n.postedBy.roleLabel}
          {n.publishedAt ? ` · ${formatDateTime(n.publishedAt)}` : ""}
          {n.editedAt ? " · edited" : ""}
          {n.expiresAt ? ` · expires ${formatDateTime(n.expiresAt)}` : ""}
        </p>
        {n.status === "SCHEDULED" && n.publishAt ? (
          <p className="text-sm text-amber-800">Scheduled for {formatDateTime(n.publishAt)}.</p>
        ) : null}
        {n.failureReason ? <p className="text-sm text-danger-700">{n.failureReason}</p> : null}
      </header>

      <NoticeBody body={n.body} />

      {n.attachments.length > 0 ? (
        <section className="space-y-2">
          <h2 className="text-sm font-medium text-gray-900">Attachments</h2>
          <AttachmentList noticeId={n.id} attachments={n.attachments} />
        </section>
      ) : null}

      {acked ? (
        <p className="flex items-center gap-2 text-sm text-green-700">
          <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
          You acknowledged this notice on {formatDateTime(n.myState?.ackAt)}.
        </p>
      ) : null}

      {n.canEdit ? (
        <div className="flex flex-wrap gap-2">
          {canEdit ? (
            <Button asChild variant="outline" className="min-h-[44px]">
              <Link href={`/notices/${n.id}/edit`}>{n.status === "PUBLISHED" ? "Fix a typo" : "Edit"}</Link>
            </Button>
          ) : null}
          {n.status === "PUBLISHED" ? (
            <Button
              variant="outline"
              className="min-h-[44px]"
              disabled={save.isPending}
              onClick={() =>
                save.mutate(
                  { id: n.id, body: { pinned: !n.pinned } },
                  { onError: (e) => toast.error(describeApiError(e)) },
                )
              }
            >
              {n.pinned ? "Unpin" : "Pin"}
            </Button>
          ) : null}
          {n.status === "SCHEDULED" ? (
            <Button variant="outline" className="min-h-[44px]" disabled={unschedule.isPending} onClick={() => unschedule.mutate(n.id)}>
              Unschedule
            </Button>
          ) : null}
          {canWithdraw ? (
            <Button variant="destructive" className="min-h-[44px]" onClick={() => setConfirmWithdraw(true)}>
              Withdraw
            </Button>
          ) : null}
        </div>
      ) : null}

      {showStats ? <StatsPanel noticeId={n.id} /> : null}

      {needsAck ? (
        <div className="fixed inset-x-0 bottom-0 z-20 border-t border-gray-200 bg-white p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          <div className="mx-auto max-w-3xl">
            <Button className="min-h-[44px] w-full" disabled={ack.isPending} onClick={() => ack.mutate(n.id)}>
              I acknowledge
            </Button>
          </div>
        </div>
      ) : null}

      <ConfirmDialog
        open={confirmWithdraw}
        onOpenChange={setConfirmWithdraw}
        title="Withdraw this notice?"
        description="It disappears from every board. Nobody is notified, and people who already read it keep what they saw."
        confirmLabel="Withdraw"
        destructive
        pending={withdraw.isPending}
        onConfirm={() =>
          withdraw.mutate(
            { id: n.id, reason: reason.trim() || undefined },
            { onSuccess: () => setConfirmWithdraw(false) },
          )
        }
      >
        <label className="block space-y-1 text-sm">
          Reason (optional)
          <input
            className="h-11 w-full rounded-md border border-input px-3 text-sm"
            maxLength={500}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </label>
      </ConfirmDialog>
    </div>
  );
}
