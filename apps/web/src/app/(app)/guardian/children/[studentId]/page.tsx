"use client";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ErrorBlock, TableSkeleton } from "@/components/ui-ext/ErrorBlock";
import { NoAccess } from "@/components/ui-ext/NoAccess";
import { useMyChild } from "@/features/guardians/hooks";
import { formatWhen, NOT_SHARED_TEXT, RELATIONSHIP_LABEL, STATE_CLASS, STATE_LABEL } from "@/features/guardians/labels";
import { useAuthStore } from "@/stores/auth";
import { canAny } from "@/lib/authz";

export default function GuardianChildPage() {
  const params = useParams<{ studentId: string }>();
  const studentId = typeof params?.studentId === "string" ? params.studentId : "";
  const perms = useAuthStore((s) => s.permissions);
  const allowed = canAny(["guardians.view_own"], perms);
  const q = useMyChild(studentId);
  if (!allowed) return <NoAccess what="linked children" />;
  const d = q.data;
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <Link href="/guardian" className="text-sm text-primary-600 hover:underline">
        ← My Children
      </Link>
      {q.isLoading ? (
        <TableSkeleton />
      ) : q.isError ? (
        <ErrorBlock error={q.error} onRetry={() => void q.refetch()} />
      ) : d ? (
        <>
          <div>
            <h1 className="text-2xl font-semibold text-gray-900 break-words">{d.child.firstName}</h1>
            <p className="text-sm text-gray-500">{RELATIONSHIP_LABEL[d.child.relationship] ?? d.child.relationship}</p>
          </div>
          {!d.child.shared ? (
            <div className="rounded-lg border border-gray-200 bg-white p-4 text-sm text-gray-700">
              <p className="font-medium text-gray-900">Not shared</p>
              <p className="mt-1">
                {d.child.notSharedReason ? NOT_SHARED_TEXT[d.child.notSharedReason] : "Movements are not shared for this student."}
              </p>
            </div>
          ) : (
            <>
              <div className="space-y-2 rounded-lg border border-gray-200 bg-white p-4">
                {d.state ? (
                  <span className={`inline-block rounded-full px-3 py-1 text-sm font-medium ${STATE_CLASS[d.state]}`}>
                    {STATE_LABEL[d.state]}
                  </span>
                ) : null}
                {d.expectedReturn ? (
                  <p className="text-sm text-gray-700">Expected back: {formatWhen(d.expectedReturn)}</p>
                ) : null}
                {d.permittedWindow ? (
                  <p className="text-sm text-gray-700">
                    Permitted to leave: {formatWhen(d.permittedWindow.from)} to {formatWhen(d.permittedWindow.to)}
                  </p>
                ) : null}
              </div>
              <div className="rounded-lg border border-gray-200 bg-white p-4">
                <h2 className="text-base font-semibold text-gray-900">Recent movements (last 30 days)</h2>
                {!d.movements || d.movements.length === 0 ? (
                  <p className="mt-2 text-sm text-gray-500">No movements in the last 30 days.</p>
                ) : (
                  <ul className="mt-2 divide-y divide-gray-100">
                    {d.movements.map((m) => (
                      <li key={m.exitAt} className="py-3 text-sm">
                        <p className="text-gray-900">Left: {formatWhen(m.exitAt)}</p>
                        <p className="text-gray-700">
                          {m.returnAt ? `Returned: ${formatWhen(m.returnAt)}` : "Not back yet"}
                        </p>
                        {m.minutesLate > 0 ? <p className="text-red-700">{m.minutesLate} min late</p> : null}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </>
          )}
        </>
      ) : null}
    </div>
  );
}
