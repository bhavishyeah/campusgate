"use client";
import Link from "next/link";
import { Users } from "lucide-react";
import { EmptyState } from "@/components/ui-ext/EmptyState";
import { ErrorBlock, TableSkeleton } from "@/components/ui-ext/ErrorBlock";
import { NoAccess } from "@/components/ui-ext/NoAccess";
import { useMyChildren } from "@/features/guardians/hooks";
import { NOT_SHARED_TEXT, RELATIONSHIP_LABEL, STATE_CLASS, STATE_LABEL } from "@/features/guardians/labels";
import { useAuthStore } from "@/stores/auth";
import { canAny } from "@/lib/authz";

export default function GuardianHomePage() {
  const perms = useAuthStore((s) => s.permissions);
  const allowed = canAny(["guardians.view_own"], perms);
  const q = useMyChildren();
  if (!allowed) return <NoAccess what="linked children" />;
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <h1 className="text-2xl font-semibold text-gray-900">My Children</h1>
      {q.isLoading ? (
        <TableSkeleton />
      ) : q.isError ? (
        <ErrorBlock error={q.error} onRetry={() => void q.refetch()} />
      ) : !q.data || q.data.length === 0 ? (
        <EmptyState icon={Users} label="No children linked." description="Your college adds links; ask the college office." />
      ) : (
        <ul className="space-y-3">
          {q.data.map((c) => (
            <li key={c.studentId}>
              <Link
                href={`/guardian/children/${encodeURIComponent(c.studentId)}`}
                className="block min-h-[44px] rounded-lg border border-gray-200 bg-white p-4 hover:bg-gray-50"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-base font-medium text-gray-900 break-words">{c.firstName}</p>
                    <p className="text-xs text-gray-500">{RELATIONSHIP_LABEL[c.relationship] ?? c.relationship}</p>
                  </div>
                  {c.state ? (
                    <span className={`rounded-full px-3 py-1 text-xs font-medium ${STATE_CLASS[c.state]}`}>
                      {STATE_LABEL[c.state]}
                    </span>
                  ) : (
                    <span className="rounded-full bg-gray-100 px-3 py-1 text-xs text-gray-600">Not shared</span>
                  )}
                </div>
                {!c.shared && c.notSharedReason ? (
                  <p className="mt-2 text-xs text-gray-500">{NOT_SHARED_TEXT[c.notSharedReason]}</p>
                ) : null}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
