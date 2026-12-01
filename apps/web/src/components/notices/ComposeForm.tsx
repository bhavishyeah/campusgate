"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { buildNoticeSnippet, NOTICE_BODY_MAX, NOTICE_TITLE_MAX, type NoticePriority } from "@campusgate/shared";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { InlineError } from "@/components/ui-ext/InlineError";
import { ErrorBlock } from "@/components/ui-ext/ErrorBlock";
import { describeApiError } from "@/lib/apiErrors";
import { useAuthStore } from "@/stores/auth";
import {
  useAudienceOptions,
  useAudiencePreview,
  usePublishNotice,
  useRemoveAttachment,
  useSaveNotice,
  useUploadAttachment,
} from "@/features/notices/hooks";
import {
  EMPTY_COMPOSE,
  buildPublishBody,
  checkPublishedEdit,
  publishMode,
  validateCompose,
  type ComposeErrors,
  type ComposeValues,
} from "@/features/notices/formSchemas";
import { PRIORITY_LABEL } from "@/features/notices/labels";
import { fromLocalInput, toLocalInput } from "@/features/notices/time";
import type { NoticeAttachment, NoticeDetail } from "@/features/notices/types";
import { useDebouncedValue } from "@/features/library/useDebouncedValue";
import { AttachmentList } from "./AttachmentList";
import { AttachmentPicker } from "./AttachmentPicker";
import { AudienceBuilder } from "./AudienceBuilder";

function initialValues(n?: NoticeDetail): ComposeValues {
  if (!n) return EMPTY_COMPOSE;
  return {
    title: n.title,
    body: n.body,
    priority: n.priority,
    requiresAck: n.requiresAck,
    pinned: n.pinned,
    publishAt: n.publishAt ?? null,
    expiresAt: n.expiresAt,
    clauses: n.audience?.clauses ?? [],
  };
}

const FIELD_ERR = "text-sm text-danger-700";

function FieldError({ message }: { message?: string }) {
  return message ? (
    <p role="alert" className={FIELD_ERR}>
      {message}
    </p>
  ) : null;
}

/**
 * Compose and edit. `existing` undefined = new notice. A PUBLISHED notice is edited in
 * limited mode (typo-level title/body, pin, expiry); everything else is a draft form.
 */
export function ComposeForm({ existing }: { existing?: NoticeDetail }) {
  const router = useRouter();
  const perms = useAuthStore((s) => s.permissions);
  const published = existing?.status === "PUBLISHED";
  const [values, setValues] = useState<ComposeValues>(() => initialValues(existing));
  const [errors, setErrors] = useState<ComposeErrors>({});
  const [formError, setFormError] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [saved, setSaved] = useState<NoticeAttachment[]>(existing?.attachments ?? []);
  const [busy, setBusy] = useState(false);

  const options = useAudienceOptions();
  const debouncedClauses = useDebouncedValue(values.clauses, 500);
  const preview = useAudiencePreview(debouncedClauses, values.priority, !published);
  const save = useSaveNotice();
  const publish = usePublishNotice();
  const upload = useUploadAttachment();
  const remove = useRemoveAttachment();

  const canEmergency = perms.includes("notices.post.institution");
  const set = <K extends keyof ComposeValues>(k: K, v: ComposeValues[K]) => setValues((p) => ({ ...p, [k]: v }));

  const snippet = useMemo(() => buildNoticeSnippet(values.body), [values.body]);
  const mode = publishMode(values.publishAt);

  const draftBody = () => ({
    title: values.title,
    body: values.body,
    priority: values.priority,
    requiresAck: values.requiresAck,
    pinned: values.priority === "EMERGENCY" ? true : values.pinned,
    // A SCHEDULED notice cannot clear its publish time here (use unschedule).
    ...(values.publishAt !== null || existing?.status !== "SCHEDULED" ? { publishAt: values.publishAt } : {}),
    expiresAt: values.expiresAt,
    audience: { clauses: values.clauses },
  });

  /** Saves the notice, then uploads queued files. Returns the notice id, or null on failure. */
  async function persist(): Promise<string | null> {
    const res = await save.mutateAsync({ id: existing?.id, body: draftBody() });
    const id = existing?.id ?? res.id;
    const failed: File[] = [];
    for (const f of files) {
      try {
        const a = await upload.mutateAsync({ noticeId: id, file: f });
        setSaved((p) => [...p, a]);
      } catch (e) {
        failed.push(f);
        toast.error(`${f.name}: ${describeApiError(e)}`);
      }
    }
    setFiles(failed);
    if (failed.length > 0) {
      setFormError("Some attachments did not upload. The notice was saved as a draft; retry or remove them.");
      if (!existing) router.replace(`/notices/${id}/edit`);
      return null;
    }
    return id;
  }

  async function onSaveDraft() {
    setFormError("");
    const errs = validateCompose(values, false);
    setErrors(errs);
    if (Object.keys(errs).length > 0) return;
    setBusy(true);
    try {
      const id = await persist();
      if (id) {
        toast.success("Draft saved.");
        router.push("/notices/mine");
      }
    } catch (e) {
      setFormError(describeApiError(e));
    } finally {
      setBusy(false);
    }
  }

  async function onPublish() {
    setFormError("");
    const errs = validateCompose(values, true);
    setErrors(errs);
    if (Object.keys(errs).length > 0) return;
    if (preview.data?.overLimit) {
      setFormError(`This audience is over the ${preview.data.max} recipient limit. Narrow it.`);
      return;
    }
    setBusy(true);
    try {
      const id = await persist();
      if (!id) return;
      await publish.mutateAsync({ id, body: buildPublishBody(values.publishAt) });
      toast.success(mode === "schedule" ? "Notice scheduled." : "Notice is being sent.");
      router.push("/notices/mine");
    } catch (e) {
      setFormError(describeApiError(e));
    } finally {
      setBusy(false);
    }
  }

  async function onSavePublished() {
    if (!existing) return;
    setFormError("");
    const errs = validateCompose({ ...values, clauses: [{ type: "INSTITUTION" }] }, false);
    delete errs.audience;
    setErrors(errs);
    if (Object.keys(errs).length > 0) return;
    // Managers who are not the poster may only change pin and expiry.
    const tooBig = existing.isPoster ? checkPublishedEdit(existing, values) : null;
    if (tooBig) {
      setFormError(tooBig);
      return;
    }
    setBusy(true);
    try {
      await save.mutateAsync({
        id: existing.id,
        body: existing.isPoster
          ? { title: values.title, body: values.body, pinned: values.pinned, expiresAt: values.expiresAt }
          : { pinned: values.pinned, expiresAt: values.expiresAt },
      });
      toast.success("Notice updated. Recipients are not notified again.");
      router.push(`/notices/${existing.id}`);
    } catch (e) {
      setFormError(describeApiError(e));
    } finally {
      setBusy(false);
    }
  }

  if (!published && options.isLoading) return <p className="text-sm text-gray-500">Loading...</p>;
  if (!published && (options.isError || !options.data)) {
    return <ErrorBlock error={options.error} onRetry={() => void options.refetch()} />;
  }

  const priorities: NoticePriority[] = canEmergency ? ["NORMAL", "IMPORTANT", "EMERGENCY"] : ["NORMAL", "IMPORTANT"];

  return (
    <form
      className="space-y-6 pb-28"
      onSubmit={(e) => {
        e.preventDefault();
      }}
    >
      {formError ? <InlineError message={formError} /> : null}
      {existing?.failureReason ? <InlineError message={`Last publish attempt: ${existing.failureReason}`} /> : null}

      <div className="space-y-1">
        <label htmlFor="notice-title" className="text-sm font-medium text-gray-900">
          Title
        </label>
        <Input
          id="notice-title"
          className="h-11"
          value={values.title}
          disabled={published && !existing?.isPoster}
          maxLength={NOTICE_TITLE_MAX}
          onChange={(e) => set("title", e.target.value)}
        />
        <FieldError message={errors.title} />
      </div>

      <div className="space-y-1">
        <label htmlFor="notice-body" className="text-sm font-medium text-gray-900">
          Message
        </label>
        <Textarea
          id="notice-body"
          rows={8}
          value={values.body}
          disabled={published && !existing?.isPoster}
          maxLength={NOTICE_BODY_MAX}
          onChange={(e) => set("body", e.target.value)}
        />
        <p className="text-xs text-gray-500">
          Use **bold**, *italic*, lines starting with &quot;- &quot; for bullets, and https:// links. {values.body.length}/{NOTICE_BODY_MAX}
        </p>
        <FieldError message={errors.body} />
        {snippet ? (
          <p className="text-xs text-gray-600">
            Lock screens show the title and the first 100 characters: &quot;{snippet}&quot;
          </p>
        ) : null}
      </div>

      {!published ? (
        <>
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium text-gray-900">Priority</legend>
            <div className="flex flex-wrap gap-2">
              {priorities.map((p) => (
                <label
                  key={p}
                  className={`flex min-h-[44px] cursor-pointer items-center gap-2 rounded-lg border px-4 text-sm ${
                    values.priority === p ? "border-primary-600 bg-primary-50" : "border-gray-300"
                  }`}
                >
                  <input
                    type="radio"
                    name="priority"
                    checked={values.priority === p}
                    onChange={() => setValues((v) => ({ ...v, priority: p, pinned: p === "EMERGENCY" ? true : v.pinned }))}
                  />
                  {PRIORITY_LABEL[p]}
                </label>
              ))}
            </div>
            {values.priority === "EMERGENCY" ? (
              <p className="text-xs text-red-700">Emergency notices are pinned and reach people even if they muted announcements.</p>
            ) : null}
          </fieldset>

          <label className="flex min-h-[44px] items-center gap-3 text-sm text-gray-900">
            <input
              type="checkbox"
              className="h-5 w-5"
              checked={values.requiresAck}
              onChange={(e) => set("requiresAck", e.target.checked)}
            />
            Recipients must acknowledge this notice
          </label>
        </>
      ) : null}

      <label className="flex min-h-[44px] items-center gap-3 text-sm text-gray-900">
        <input
          type="checkbox"
          className="h-5 w-5"
          checked={values.priority === "EMERGENCY" ? true : values.pinned}
          disabled={values.priority === "EMERGENCY"}
          onChange={(e) => set("pinned", e.target.checked)}
        />
        Pin to the top of the board
      </label>

      <div className="grid gap-4 sm:grid-cols-2">
        {!published ? (
          <div className="space-y-1">
            <label htmlFor="notice-publish-at" className="text-sm font-medium text-gray-900">
              Publish at (optional)
            </label>
            <Input
              id="notice-publish-at"
              type="datetime-local"
              className="h-11"
              value={toLocalInput(values.publishAt)}
              onChange={(e) => set("publishAt", fromLocalInput(e.target.value))}
            />
            <FieldError message={errors.publishAt} />
          </div>
        ) : null}
        <div className="space-y-1">
          <label htmlFor="notice-expires-at" className="text-sm font-medium text-gray-900">
            Expires at (optional)
          </label>
          <Input
            id="notice-expires-at"
            type="datetime-local"
            className="h-11"
            value={toLocalInput(values.expiresAt)}
            onChange={(e) => set("expiresAt", fromLocalInput(e.target.value))}
          />
          <FieldError message={errors.expiresAt} />
        </div>
      </div>

      {!published && options.data ? (
        <section className="space-y-2" aria-label="Audience">
          <h2 className="text-sm font-medium text-gray-900">Audience</h2>
          <AudienceBuilder
            clauses={values.clauses}
            options={options.data}
            permissions={perms}
            onChange={(c) => set("clauses", c)}
          />
          <FieldError message={errors.audience} />
          <div aria-live="polite" className="text-sm text-gray-700">
            {preview.isError ? (
              <span className="text-danger-700">{describeApiError(preview.error)}</span>
            ) : preview.data ? (
              preview.data.overLimit ? (
                <span className="text-danger-700">
                  {preview.data.total} recipients is over the limit of {preview.data.max}. Narrow the audience.
                </span>
              ) : (
                <span>
                  This will reach <strong>{preview.data.total}</strong> {preview.data.total === 1 ? "person" : "people"}.
                </span>
              )
            ) : null}
          </div>
        </section>
      ) : null}

      {!published ? (
        <section className="space-y-2" aria-label="Attachments">
          <h2 className="text-sm font-medium text-gray-900">Attachments</h2>
          {existing ? (
            <AttachmentList
              noticeId={existing.id}
              attachments={saved}
              removing={remove.isPending}
              onRemove={(attachmentId) =>
                remove.mutate(
                  { noticeId: existing.id, attachmentId },
                  { onSuccess: () => setSaved((p) => p.filter((a) => a.id !== attachmentId)) },
                )
              }
            />
          ) : null}
          <AttachmentPicker files={files} savedCount={saved.length} onChange={setFiles} />
        </section>
      ) : null}

      <div className="fixed inset-x-0 bottom-0 z-20 border-t border-gray-200 bg-white p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] md:static md:border-0 md:p-0">
        <div className="mx-auto flex max-w-3xl flex-col gap-2 sm:flex-row sm:justify-end">
          {published ? (
            <Button type="button" className="min-h-[44px]" disabled={busy} onClick={() => void onSavePublished()}>
              Save changes
            </Button>
          ) : (
            <>
              <Button type="button" variant="outline" className="min-h-[44px]" disabled={busy} onClick={() => void onSaveDraft()}>
                Save draft
              </Button>
              <Button
                type="button"
                className="min-h-[44px]"
                disabled={busy || preview.data?.overLimit === true}
                onClick={() => void onPublish()}
              >
                {mode === "schedule" ? "Schedule" : "Publish now"}
              </Button>
            </>
          )}
        </div>
      </div>
    </form>
  );
}
