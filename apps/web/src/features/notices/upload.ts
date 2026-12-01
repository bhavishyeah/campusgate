// Attachment upload for notices: raw bytes as the body, metadata in x-* headers
// (same contract as documents; lib/api.ts is JSON-only so a local fetch helper is used).
import {
  NOTICE_ATTACHMENT_CONTENT_TYPES,
  NOTICE_ATTACHMENT_MAX_BYTES,
  NOTICE_ATTACHMENT_MAX_COUNT,
} from "@campusgate/shared";
import { API_BASE, ApiError } from "@/lib/api";
import { useAuthStore } from "@/stores/auth";
import type { CreatedAttachment } from "./types";

export const MAX_ATTACHMENT_BYTES = NOTICE_ATTACHMENT_MAX_BYTES;
export const MAX_ATTACHMENTS = NOTICE_ATTACHMENT_MAX_COUNT;
export const ACCEPT_ATTRIBUTE = ".pdf,.png,.jpg,.jpeg,application/pdf,image/png,image/jpeg";

export function buildAttachmentHeaders(
  m: { filename: string; contentType: string },
  token: string | null,
): Record<string, string> {
  const headers: Record<string, string> = {
    "content-type": "application/octet-stream",
    // Header values must be latin1-safe; the server decodes it.
    "x-filename": encodeURIComponent(m.filename),
    "x-contenttype": m.contentType,
  };
  if (token) headers["authorization"] = `Bearer ${token}`;
  return headers;
}

/** Pure guard run before any network call. `existing` counts attachments already saved or queued. */
export function validateAttachment(
  file: { size: number; type: string },
  existing: number,
): { ok: true } | { ok: false; message: string } {
  if (existing >= MAX_ATTACHMENTS) return { ok: false, message: `At most ${MAX_ATTACHMENTS} attachments per notice.` };
  if (file.size === 0) return { ok: false, message: "That file is empty." };
  if (!(NOTICE_ATTACHMENT_CONTENT_TYPES as readonly string[]).includes(file.type)) {
    return { ok: false, message: "Only PDF, PNG and JPEG files are allowed." };
  }
  if (file.size > MAX_ATTACHMENT_BYTES) return { ok: false, message: "File is larger than the 10 MiB limit." };
  return { ok: true };
}

export async function uploadNoticeAttachment(noticeId: string, file: File): Promise<CreatedAttachment> {
  const token = useAuthStore.getState().token;
  const res = await fetch(`${API_BASE}/api/notices/${noticeId}/attachments`, {
    method: "POST",
    headers: buildAttachmentHeaders({ filename: file.name, contentType: file.type }, token),
    body: file,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401) useAuthStore.getState().logout();
    throw new ApiError(res.status, data);
  }
  return data as CreatedAttachment;
}
