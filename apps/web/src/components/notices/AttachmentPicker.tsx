"use client";

import { useRef, useState } from "react";
import { Paperclip, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatBytes } from "@/features/notices/labels";
import { ACCEPT_ATTRIBUTE, MAX_ATTACHMENTS, validateAttachment } from "@/features/notices/upload";

/** Queues files locally; they upload after the draft is saved. `savedCount` = attachments already on the notice. */
export function AttachmentPicker({
  files,
  savedCount,
  onChange,
}: {
  files: File[];
  savedCount: number;
  onChange: (files: File[]) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState("");

  const add = (list: FileList | null) => {
    if (!list) return;
    const next = [...files];
    setError("");
    for (const f of Array.from(list)) {
      const check = validateAttachment(f, savedCount + next.length);
      if (!check.ok) {
        setError(check.message);
        break;
      }
      next.push(f);
    }
    onChange(next);
    if (input.current) input.current.value = "";
  };

  return (
    <div className="space-y-2">
      <input
        ref={input}
        type="file"
        accept={ACCEPT_ATTRIBUTE}
        multiple
        className="sr-only"
        id="notice-attachments"
        onChange={(e) => add(e.target.files)}
      />
      <Button
        type="button"
        variant="outline"
        className="min-h-[44px]"
        disabled={savedCount + files.length >= MAX_ATTACHMENTS}
        onClick={() => input.current?.click()}
      >
        <Paperclip /> Add attachment
      </Button>
      <p className="text-xs text-gray-500">PDF, PNG or JPEG, up to 10 MiB each, at most {MAX_ATTACHMENTS} per notice.</p>
      {error ? (
        <p role="alert" className="text-sm text-danger-700">
          {error}
        </p>
      ) : null}
      {files.length > 0 ? (
        <ul className="space-y-1">
          {files.map((f, i) => (
            <li key={`${f.name}-${i}`} className="flex items-center gap-2 text-sm">
              <span className="min-w-0 flex-1 truncate">{f.name}</span>
              <span className="text-xs text-gray-500">{formatBytes(f.size)}</span>
              <button
                type="button"
                className="flex h-11 w-11 items-center justify-center rounded-lg text-gray-500 hover:bg-gray-100"
                aria-label={`Remove ${f.name}`}
                onClick={() => onChange(files.filter((_, j) => j !== i))}
              >
                <X className="h-4 w-4" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
