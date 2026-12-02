// features/guardians/hooks.ts — plain TS module (no "use client").
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { AddGuardianLinkInput } from "@campusgate/shared";
import { toast } from "sonner";
import { api, ApiError } from "@/lib/api";
import { describeApiError } from "@/lib/apiErrors";
import { canAny } from "@/lib/authz";
import { useAuthStore } from "@/stores/auth";
import type { StudentProfile } from "@/features/sis/types";
import { guardiansKeys } from "./keys";
import type {
  AddLinkResponse,
  ChildDetail,
  ChildListItem,
  GuardianSettings,
  GuardiansSummary,
  LinksPage,
  MyGuardians,
} from "./types";

export const LINKS_PAGE_SIZE = 20;

export function useCanManageGuardians(): boolean {
  const perms = useAuthStore((s) => s.permissions);
  return canAny(["guardians.links.manage"], perms);
}
export function useCanChangeSetting(): boolean {
  const perms = useAuthStore((s) => s.permissions);
  return canAny(["guardians.settings.manage"], perms);
}

export function useMyChildren() {
  return useQuery<ChildListItem[], ApiError>({
    queryKey: guardiansKeys.children(),
    queryFn: () => api.get("/api/guardians/me/children"),
    retry: false,
  });
}
export function useMyChild(studentId: string) {
  return useQuery<ChildDetail, ApiError>({
    queryKey: guardiansKeys.child(studentId),
    queryFn: () => api.get(`/api/guardians/me/children/${encodeURIComponent(studentId)}`),
    retry: false,
  });
}
export function useGuardiansSummary() {
  return useQuery<GuardiansSummary, ApiError>({
    queryKey: guardiansKeys.summary(),
    queryFn: () => api.get("/api/guardians/summary"),
    retry: false,
  });
}
export function useGuardianSettings(enabled: boolean) {
  return useQuery<GuardianSettings, ApiError>({
    queryKey: guardiansKeys.settings(),
    queryFn: () => api.get("/api/guardians/settings"),
    enabled,
    retry: false,
  });
}
export function useUpdateSetting() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (shareAdultMovements: boolean) => api.put("/api/guardians/settings", { shareAdultMovements }),
    onSuccess: () => {
      toast.success("Setting updated");
      void qc.invalidateQueries({ queryKey: guardiansKeys.all });
    },
    onError: (err) => toast.error(describeApiError(err)),
  });
}
export function useGuardianLinks(page: number, status: "ACTIVE" | "REVOKED" | "") {
  return useQuery<LinksPage, ApiError>({
    queryKey: guardiansKeys.links({ page, status }),
    queryFn: () => {
      const sp = new URLSearchParams({ page: String(page), pageSize: String(LINKS_PAGE_SIZE) });
      if (status) sp.set("status", status);
      return api.get(`/api/guardians/links?${sp.toString()}`);
    },
    placeholderData: keepPreviousData,
    retry: false,
  });
}
export function useAddLink() {
  const qc = useQueryClient();
  return useMutation<AddLinkResponse, unknown, AddGuardianLinkInput>({
    mutationFn: (body) => api.post("/api/guardians/links", body),
    onSuccess: () => void qc.invalidateQueries({ queryKey: guardiansKeys.all }),
  });
}
export function useRevokeLink() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { id: string; reason?: string }) =>
      api.post(`/api/guardians/links/${encodeURIComponent(v.id)}/revoke`, v.reason ? { reason: v.reason } : {}),
    onSuccess: () => {
      toast.success("Link revoked");
      void qc.invalidateQueries({ queryKey: guardiansKeys.all });
    },
    onError: (err) => toast.error(describeApiError(err)),
  });
}
export function useResendInvite() {
  return useMutation({
    mutationFn: (id: string) => api.post(`/api/guardians/links/${encodeURIComponent(id)}/resend-invite`, {}),
    onSuccess: () => toast.success("Invite sent"),
    onError: (err) => toast.error(describeApiError(err)),
  });
}
/** Student search for the add dialog, reusing the SIS list endpoint. */
export function useStudentSearch(q: string) {
  const perms = useAuthStore((s) => s.permissions);
  return useQuery<{ students: StudentProfile[] }, ApiError>({
    queryKey: guardiansKeys.students(q),
    queryFn: () => api.get(`/api/students?q=${encodeURIComponent(q)}&pageSize=8`),
    enabled: q.trim().length >= 2 && canAny(["students.view"], perms),
    retry: false,
  });
}
/** Student's own card. Retry off; the card hides itself on any error (module off, no profile). */
export function useMyGuardians() {
  return useQuery<MyGuardians, ApiError>({
    queryKey: guardiansKeys.myGuardians(),
    queryFn: () => api.get("/api/guardians/me/guardians"),
    retry: false,
  });
}
