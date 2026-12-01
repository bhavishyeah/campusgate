// features/notices/hooks.ts — plain TS module (no "use client"), same style as features/documents/hooks.ts.
import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import type { NoticeAudienceClause, NoticePriority } from "@campusgate/shared";
import { toast } from "sonner";
import { api, ApiError } from "@/lib/api";
import { describeApiError } from "@/lib/apiErrors";
import { canAny } from "@/lib/authz";
import { readIdParam } from "@/lib/paging";
import { useAuthStore } from "@/stores/auth";
import { audienceIsValid } from "./audience";
import { noticesKeys } from "./keys";
import { uploadNoticeAttachment } from "./upload";
import type {
  AudienceOptions,
  AudiencePreview,
  BoardFilter,
  BoardPage,
  CreatedAttachment,
  MinePage,
  NoticeDetailResponse,
  NoticeStats,
  RecipientsPage,
  SavedNotice,
  SignedAttachmentUrl,
} from "./types";

export const BOARD_PAGE_SIZE = 20;
export const MINE_PAGE_SIZE = 20;
export const RECIPIENTS_PAGE_SIZE = 50;

const POST_KEYS = ["notices.post.institution", "notices.post.department", "notices.post.section"] as const;

function qs(params: Record<string, string | number | boolean | undefined>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === "") continue;
    sp.set(k, String(v));
  }
  const s = sp.toString();
  return s ? `?${s}` : "";
}

function invalidateNotices(qc: QueryClient): void {
  void qc.invalidateQueries({ queryKey: noticesKeys.all });
}

export function useCanPost(): boolean {
  const perms = useAuthStore((s) => s.permissions);
  return canAny([...POST_KEYS], perms);
}

export function useCanManage(): boolean {
  const perms = useAuthStore((s) => s.permissions);
  return canAny(["notices.manage"], perms);
}

// ─── Board (infinite "Load more") ───────────────────────────────────────────
export function useNoticeBoard(filter: BoardFilter, includeExpired: boolean) {
  const perms = useAuthStore((s) => s.permissions);
  const allowed = canAny(["notices.view_own"], perms);
  return useInfiniteQuery<BoardPage, ApiError>({
    queryKey: noticesKeys.board({ filter, includeExpired }),
    queryFn: ({ pageParam }) =>
      api.get(`/api/notices${qs({ filter, includeExpired, page: pageParam as number, pageSize: BOARD_PAGE_SIZE })}`),
    initialPageParam: 1,
    getNextPageParam: (last) => (last.page * last.pageSize < last.total ? last.page + 1 : undefined),
    enabled: allowed,
  });
}

// ─── My notices ─────────────────────────────────────────────────────────────
export function useMyNotices(scope: "mine" | "all", page: number) {
  const perms = useAuthStore((s) => s.permissions);
  const allowed = canAny([...POST_KEYS, "notices.manage"], perms);
  return useQuery<MinePage, ApiError>({
    queryKey: [...noticesKeys.mine({ scope }), page],
    queryFn: () => api.get(`/api/notices/mine${qs({ scope, page, pageSize: MINE_PAGE_SIZE })}`),
    enabled: allowed,
    placeholderData: keepPreviousData,
  });
}

// ─── Detail ─────────────────────────────────────────────────────────────────
export function useNotice(id: string | undefined) {
  const validId = readIdParam(id);
  const q = useQuery<NoticeDetailResponse, ApiError>({
    queryKey: noticesKeys.detail(validId ?? ""),
    queryFn: () => api.get(`/api/notices/${validId}`),
    enabled: validId !== undefined,
    retry: false,
  });
  const notFound = q.error instanceof ApiError && q.error.status === 404;
  return Object.assign(q, { notFound });
}

export function useNoticeStats(id: string, enabled: boolean) {
  return useQuery<NoticeStats, ApiError>({
    queryKey: noticesKeys.stats(id),
    queryFn: () => api.get(`/api/notices/${id}/stats`),
    enabled,
    retry: false,
  });
}

export function useNoticeRecipients(id: string, status: "all" | "unread" | "unacked", page: number, enabled: boolean) {
  return useQuery<RecipientsPage, ApiError>({
    queryKey: noticesKeys.recipients(id, status, page),
    queryFn: () => api.get(`/api/notices/${id}/recipients${qs({ status, page, pageSize: RECIPIENTS_PAGE_SIZE })}`),
    enabled,
    placeholderData: keepPreviousData,
    retry: false,
  });
}

// ─── Compose helpers ────────────────────────────────────────────────────────
export function useAudienceOptions() {
  const canPost = useCanPost();
  return useQuery<AudienceOptions, ApiError>({
    queryKey: noticesKeys.options(),
    queryFn: () => api.get("/api/notices/audience/options"),
    enabled: canPost,
    staleTime: 60_000,
  });
}

/** Live recipient count. The caller debounces the audience (500 ms) before passing it in. */
export function useAudiencePreview(clauses: NoticeAudienceClause[], priority: NoticePriority, enabled: boolean) {
  const valid = audienceIsValid(clauses);
  const json = JSON.stringify(clauses);
  return useQuery<AudiencePreview, ApiError>({
    queryKey: noticesKeys.preview(json, priority),
    queryFn: () => api.post("/api/notices/audience/preview", { audience: { clauses }, priority }),
    enabled: enabled && valid,
    retry: false,
    staleTime: 15_000,
    placeholderData: keepPreviousData,
  });
}

// ─── Mutations ──────────────────────────────────────────────────────────────
export interface NoticeWriteBody {
  title?: string;
  body?: string;
  priority?: NoticePriority;
  requiresAck?: boolean;
  pinned?: boolean;
  publishAt?: string | null;
  expiresAt?: string | null;
  audience?: { clauses: NoticeAudienceClause[] };
}

export function useSaveNotice() {
  const qc = useQueryClient();
  return useMutation<SavedNotice, ApiError, { id?: string; body: NoticeWriteBody }>({
    mutationFn: ({ id, body }) => (id ? api.patch(`/api/notices/${id}`, body) : api.post("/api/notices", body)),
    onSuccess: () => invalidateNotices(qc),
  });
}

export function useUploadAttachment() {
  const qc = useQueryClient();
  return useMutation<CreatedAttachment, ApiError, { noticeId: string; file: File }>({
    mutationFn: ({ noticeId, file }) => uploadNoticeAttachment(noticeId, file),
    onSuccess: () => invalidateNotices(qc),
  });
}

export function useRemoveAttachment() {
  const qc = useQueryClient();
  return useMutation<unknown, ApiError, { noticeId: string; attachmentId: string }>({
    mutationFn: ({ noticeId, attachmentId }) => api.delete(`/api/notices/${noticeId}/attachments/${attachmentId}`),
    onSuccess: () => invalidateNotices(qc),
    onError: (e) => toast.error(describeApiError(e)),
  });
}

export function usePublishNotice() {
  const qc = useQueryClient();
  return useMutation<{ status: string }, ApiError, { id: string; body: { publishAt?: string } }>({
    mutationFn: ({ id, body }) => api.post(`/api/notices/${id}/publish`, body),
    onSuccess: () => invalidateNotices(qc),
  });
}

export function useUnschedule() {
  const qc = useQueryClient();
  return useMutation<{ status: string }, ApiError, string>({
    mutationFn: (id) => api.post(`/api/notices/${id}/unschedule`),
    onSuccess: () => invalidateNotices(qc),
    onError: (e) => toast.error(describeApiError(e)),
  });
}

export function useWithdraw() {
  const qc = useQueryClient();
  return useMutation<{ status: string }, ApiError, { id: string; reason?: string }>({
    mutationFn: ({ id, reason }) => api.post(`/api/notices/${id}/withdraw`, reason ? { reason } : {}),
    onSuccess: () => {
      invalidateNotices(qc);
      toast.success("Notice withdrawn.");
    },
    onError: (e) => toast.error(describeApiError(e)),
  });
}

export function useMarkNoticeRead() {
  const qc = useQueryClient();
  return useMutation<{ readAt: string; unreadCount: number }, ApiError, string>({
    mutationFn: (id) => api.post(`/api/notices/${id}/read`),
    onSuccess: () => invalidateNotices(qc),
  });
}

export function useAcknowledge() {
  const qc = useQueryClient();
  return useMutation<{ ackAt: string }, ApiError, string>({
    mutationFn: (id) => api.post(`/api/notices/${id}/ack`),
    onSuccess: () => {
      invalidateNotices(qc);
      toast.success("Acknowledged.");
    },
    onError: (e) => toast.error(describeApiError(e)),
  });
}

/** Mints a 120 s signed URL and opens it in a new tab (noopener). */
export async function openAttachment(noticeId: string, attachmentId: string): Promise<void> {
  try {
    const res = await api.get<SignedAttachmentUrl>(`/api/notices/${noticeId}/attachments/${attachmentId}/url`);
    window.open(res.url, "_blank", "noopener,noreferrer");
  } catch (e) {
    toast.error(describeApiError(e));
  }
}
