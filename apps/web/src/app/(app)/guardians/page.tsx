"use client";
import { useState } from "react";
import { ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { GUARDIAN_NAME_MAX } from "@campusgate/shared";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { ConfirmDialog } from "@/components/ui-ext/ConfirmDialog";
import { EmptyState } from "@/components/ui-ext/EmptyState";
import { ErrorBlock, TableSkeleton } from "@/components/ui-ext/ErrorBlock";
import { NoAccess } from "@/components/ui-ext/NoAccess";
import { Pagination } from "@/components/ui-ext/Pagination";
import { SimpleSelect } from "@/components/ui-ext/SimpleSelect";
import {
  LINKS_PAGE_SIZE,
  useAddLink,
  useCanChangeSetting,
  useCanManageGuardians,
  useGuardianLinks,
  useGuardianSettings,
  useGuardiansSummary,
  useResendInvite,
  useRevokeLink,
  useStudentSearch,
  useUpdateSetting,
} from "@/features/guardians/hooks";
import { dobLooksUnknown, RELATIONSHIP_LABEL, RELATIONSHIP_OPTIONS, SETTING_COPY } from "@/features/guardians/labels";
import type { GuardianLinkRow } from "@/features/guardians/types";
import type { StudentProfile } from "@/features/sis/types";
import { describeApiError } from "@/lib/apiErrors";

function SummaryAndSetting() {
  const canSetting = useCanChangeSetting();
  const summary = useGuardiansSummary();
  const settings = useGuardianSettings(canSetting);
  const update = useUpdateSetting();
  const s = summary.data;
  const current = settings.data?.shareAdultMovements ?? s?.shareAdultMovements ?? false;
  return (
    <div className="space-y-4">
      {summary.isError ? <ErrorBlock error={summary.error} onRetry={() => void summary.refetch()} /> : null}
      {s ? (
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {[
            ["Active links", s.activeLinks],
            ["Not yet activated", s.unactivatedGuardians],
            ["Linked students, DOB unknown", s.linkedStudentsWithUnknownDob],
            [s.capped ? "All students, DOB unknown (partial count)" : "All students, DOB unknown", s.studentsWithUnknownDob],
          ].map(([label, value]) => (
            <div key={String(label)} className="rounded-lg border border-gray-200 bg-white p-3">
              <dt className="text-xs text-gray-500">{label}</dt>
              <dd className="text-xl font-semibold text-gray-900">{value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      <div className="space-y-2 rounded-lg border border-gray-200 bg-white p-4">
        <h2 className="text-base font-semibold text-gray-900">Share movements of adult students</h2>
        <p className="text-sm font-medium text-gray-900">{SETTING_COPY.rule}</p>
        <p className="text-sm text-gray-700">{SETTING_COPY.shared}</p>
        <p className="text-sm text-gray-700">{SETTING_COPY.neverShared}</p>
        <p className="text-sm text-gray-700">{SETTING_COPY.immediate}</p>
        <p className="text-sm text-gray-700">
          {SETTING_COPY.unknownDob}
          {s ? ` Right now ${s.studentsWithUnknownDob} student(s) have no readable date of birth${s.capped ? " (count covers the first 50,000 students)" : ""}.` : ""}
        </p>
        {canSetting ? (
          <label className="flex min-h-[44px] items-center gap-3 text-sm text-gray-900">
            <input
              type="checkbox"
              className="h-5 w-5"
              checked={current}
              disabled={settings.isLoading || update.isPending}
              onChange={(e) => update.mutate(e.target.checked)}
            />
            {current ? "On: guardians of adult students see their movements" : "Off: guardians of adult students see nothing"}
          </label>
        ) : (
          <p className="text-sm text-gray-500">
            Currently {current ? "on" : "off"}. You do not have permission to change this setting.
          </p>
        )}
      </div>
    </div>
  );
}

function AddGuardianDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const [search, setSearch] = useState("");
  const [student, setStudent] = useState<StudentProfile | null>(null);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [relationship, setRelationship] = useState("MOTHER");
  const [error, setError] = useState<string | null>(null);
  const results = useStudentSearch(student ? "" : search);
  const add = useAddLink();

  function reset() {
    setSearch("");
    setStudent(null);
    setName("");
    setEmail("");
    setRelationship("MOTHER");
    setError(null);
  }
  function submit() {
    if (!student) return;
    setError(null);
    add.mutate(
      { studentId: student.id, name: name.trim(), email: email.trim(), relationship: relationship as never },
      {
        onSuccess: (r) => {
          const parts = ["Guardian linked."];
          if (r.invite.status === "SENT") parts.push("Activation invite sent.");
          else if (r.invite.status === "NOT_SENT") parts.push("Invite not sent. Use Resend invite on the row.");
          if (r.guardian.nameKept) parts.push(`This email already has an account; the name on file (${r.guardian.name}) is kept.`);
          toast.success(parts.join(" "));
          reset();
          onOpenChange(false);
        },
        onError: (err) => setError(describeApiError(err)),
      },
    );
  }
  const canSubmit = !!student && name.trim().length > 0 && email.trim().length > 0 && !add.isPending;
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) reset();
        onOpenChange(o);
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Add guardian</DialogTitle>
          <DialogDescription>Link a parent or guardian to a student. They get an email to set a password.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          {student ? (
            <div className="flex items-center justify-between rounded-md border border-gray-200 p-2 text-sm">
              <span className="break-words">
                {student.name} ({student.enrollmentNo})
              </span>
              <Button type="button" variant="outline" size="sm" onClick={() => setStudent(null)}>
                Change
              </Button>
            </div>
          ) : (
            <div className="space-y-1">
              <label className="text-sm text-gray-700" htmlFor="g-student">
                Student (name or enrollment number)
              </label>
              <Input id="g-student" value={search} onChange={(e) => setSearch(e.target.value)} autoComplete="off" />
              {results.isError ? <p className="text-xs text-red-600">{describeApiError(results.error)}</p> : null}
              <ul className="max-h-40 overflow-auto">
                {(results.data?.students ?? []).map((st) => (
                  <li key={st.id}>
                    <button
                      type="button"
                      className="min-h-[44px] w-full rounded px-2 text-left text-sm hover:bg-gray-50"
                      onClick={() => setStudent(st)}
                    >
                      {st.name} <span className="text-gray-500">({st.enrollmentNo})</span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {student && dobLooksUnknown(student.dob) ? (
            <p role="alert" className="rounded-md bg-yellow-50 p-2 text-sm text-yellow-800">
              Date of birth missing: this student is treated as an adult, so alerts follow the college setting.
            </p>
          ) : null}
          <div className="space-y-1">
            <label className="text-sm text-gray-700" htmlFor="g-name">
              Guardian name
            </label>
            <Input id="g-name" value={name} maxLength={GUARDIAN_NAME_MAX} onChange={(e) => setName(e.target.value)} />
            <p className="text-xs text-gray-500">If this email already belongs to a guardian, the name already on file is kept.</p>
          </div>
          <div className="space-y-1">
            <label className="text-sm text-gray-700" htmlFor="g-email">
              Guardian email
            </label>
            <Input id="g-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
          </div>
          <div className="space-y-1">
            <span className="text-sm text-gray-700">Relationship</span>
            <SimpleSelect value={relationship} onChange={setRelationship} options={RELATIONSHIP_OPTIONS} ariaLabel="Relationship" />
          </div>
          {error ? (
            <p role="alert" className="text-sm text-red-600">
              {error}
            </p>
          ) : null}
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="button" disabled={!canSubmit} onClick={submit}>
            {add.isPending ? "Adding…" : "Add guardian"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default function GuardiansAdminPage() {
  const canManage = useCanManageGuardians();
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState<"ACTIVE" | "REVOKED" | "">("ACTIVE");
  const [adding, setAdding] = useState(false);
  const [revoking, setRevoking] = useState<GuardianLinkRow | null>(null);
  const [reason, setReason] = useState("");
  const links = useGuardianLinks(page, status);
  const revoke = useRevokeLink();
  const resend = useResendInvite();
  if (!canManage) return <NoAccess what="guardians" />;
  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold text-gray-900">Guardians</h1>
        <Button className="min-h-[44px]" onClick={() => setAdding(true)}>
          Add guardian
        </Button>
      </div>
      <SummaryAndSetting />
      <div className="flex gap-2" role="group" aria-label="Link status">
        {([["ACTIVE", "Active"], ["REVOKED", "Revoked"], ["", "All"]] as const).map(([v, label]) => (
          <button
            key={label}
            type="button"
            aria-pressed={status === v}
            onClick={() => {
              setStatus(v);
              setPage(1);
            }}
            className={`min-h-[44px] rounded-full border px-4 text-sm ${
              status === v ? "border-primary-600 bg-primary-600 text-white" : "border-gray-300 bg-white text-gray-700"
            }`}
          >
            {label}
          </button>
        ))}
      </div>
      {links.isLoading ? (
        <TableSkeleton />
      ) : links.isError ? (
        <ErrorBlock error={links.error} onRetry={() => void links.refetch()} />
      ) : !links.data || links.data.items.length === 0 ? (
        <EmptyState icon={ShieldCheck} label="No guardian links." description="Use Add guardian to link a parent to a student." />
      ) : (
        <>
          <ul className="space-y-2">
            {links.data.items.map((l) => (
              <li key={l.id} className="rounded-lg border border-gray-200 bg-white p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-gray-900 break-words">
                      {l.guardianName ?? "Guardian"} · {RELATIONSHIP_LABEL[l.relationship] ?? l.relationship}
                    </p>
                    <p className="text-xs text-gray-600 break-all">{l.guardianEmail}</p>
                    <p className="mt-1 text-xs text-gray-600 break-words">
                      Student: {l.studentName} ({l.enrollmentNo})
                      {l.studentDobUnknown ? " · DOB unknown, treated as adult" : ""}
                    </p>
                    <p className="mt-1 text-xs text-gray-500">
                      {l.status === "REVOKED" ? "Revoked" : l.activated ? "Active, account activated" : "Active, not yet activated"}
                    </p>
                  </div>
                  {l.status === "ACTIVE" ? (
                    <div className="flex gap-2">
                      {!l.activated ? (
                        <Button
                          variant="outline"
                          className="min-h-[44px]"
                          disabled={resend.isPending}
                          onClick={() => resend.mutate(l.id)}
                        >
                          Resend invite
                        </Button>
                      ) : null}
                      <Button variant="outline" className="min-h-[44px]" onClick={() => setRevoking(l)}>
                        Revoke
                      </Button>
                    </div>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
          <Pagination page={page} pageSize={LINKS_PAGE_SIZE} total={links.data.total} onPage={setPage} />
        </>
      )}
      <AddGuardianDialog open={adding} onOpenChange={setAdding} />
      <ConfirmDialog
        open={revoking !== null}
        title="Revoke guardian link"
        description="This guardian stops seeing this student immediately, and their alerts about this student are removed from their notifications."
        confirmLabel="Revoke"
        destructive
        pending={revoke.isPending}
        onOpenChange={(o) => {
          if (!o) {
            setRevoking(null);
            setReason("");
          }
        }}
        onConfirm={() => {
          if (!revoking) return;
          revoke.mutate(
            { id: revoking.id, reason: reason.trim() || undefined },
            {
              onSuccess: () => {
                setRevoking(null);
                setReason("");
              },
            },
          );
        }}
      >
        <Input
          aria-label="Reason (optional)"
          placeholder="Reason (optional)"
          value={reason}
          maxLength={200}
          onChange={(e) => setReason(e.target.value)}
        />
      </ConfirmDialog>
    </div>
  );
}
