"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { EmptyState } from "@/components/ui-ext/EmptyState";
import { ErrorBlock, TableSkeleton } from "@/components/ui-ext/ErrorBlock";
import { NoAccess } from "@/components/ui-ext/NoAccess";
import { ComposeForm } from "@/components/notices/ComposeForm";
import { useCanManage, useCanPost, useNotice } from "@/features/notices/hooks";
import { isWithdrawnStub } from "@/features/notices/types";
import { FileQuestion } from "lucide-react";

export default function EditNoticePage() {
  const params = useParams<{ id: string }>();
  const canPost = useCanPost();
  const canManage = useCanManage();
  const q = useNotice(params?.id);

  if (!canPost && !canManage) return <NoAccess what="the notice composer" />;
  if (q.isLoading) return <TableSkeleton />;
  if (q.notFound) return <EmptyState icon={FileQuestion} label="Notice not found." />;
  if (q.isError || !q.data) return <ErrorBlock error={q.error} onRetry={() => void q.refetch()} />;
  const n = q.data;
  if (isWithdrawnStub(n) || n.status === "WITHDRAWN") {
    return <EmptyState icon={FileQuestion} label="This notice was withdrawn and can no longer be edited." />;
  }
  if (!n.canEdit || n.status === "PUBLISHING") {
    return <EmptyState icon={FileQuestion} label="This notice cannot be edited right now." />;
  }
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <div>
        <Link href={`/notices/${n.id}`} className="text-sm text-primary-600 underline">
          Back to notice
        </Link>
        <h1 className="text-2xl font-semibold text-gray-900">{n.status === "PUBLISHED" ? "Fix a typo" : "Edit notice"}</h1>
        {n.status === "PUBLISHED" ? (
          <p className="text-sm text-gray-500">
            Published notices accept small corrections to the title and message, plus pin and expiry changes. Recipients are not notified again.
          </p>
        ) : null}
      </div>
      <ComposeForm existing={n} />
    </div>
  );
}
