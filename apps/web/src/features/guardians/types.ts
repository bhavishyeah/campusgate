export type ChildState = "ON_CAMPUS" | "OUTSIDE" | "OVERDUE";
export type NotSharedReason = "ADULT_NOT_SHARED" | "NOT_ENROLLED";
export type SharingBasis =
  | "MINOR"
  | "ADULT_SETTING_ON"
  | "ADULT_SETTING_OFF"
  | "UNKNOWN_SETTING_ON"
  | "UNKNOWN_SETTING_OFF";

export interface ChildCore {
  studentId: string;
  firstName: string;
  relationship: string;
  shared: boolean;
  notSharedReason?: NotSharedReason;
  enrolled: boolean;
}
export interface ChildListItem extends ChildCore {
  state?: ChildState;
}
export interface Movement {
  exitAt: string;
  returnAt: string | null;
  minutesLate: number;
}
export interface ChildDetail {
  child: ChildCore;
  state?: ChildState;
  expectedReturn?: string;
  permittedWindow?: { from: string; to: string };
  movements?: Movement[];
}
export interface GuardiansSummary {
  shareAdultMovements: boolean;
  activeLinks: number;
  unactivatedGuardians: number;
  linkedStudentsWithUnknownDob: number;
  studentsWithUnknownDob: number;
  capped: boolean;
}
export interface GuardianSettings {
  shareAdultMovements: boolean;
  updatedAt: string | null;
}
export interface GuardianLinkRow {
  id: string;
  status: "ACTIVE" | "REVOKED";
  relationship: string;
  studentId: string;
  studentName: string;
  enrollmentNo: string;
  studentDobUnknown: boolean;
  guardianUserId: string;
  guardianName: string | null;
  guardianEmail: string;
  activated: boolean;
  createdAt: string;
  revokedAt: string | null;
  revokeReason: string | null;
}
export interface LinksPage {
  total: number;
  page: number;
  pageSize: number;
  items: GuardianLinkRow[];
}
export interface AddLinkResponse {
  link: unknown;
  guardian: { userId: string; name: string; email: string; reusedExisting: boolean; nameKept: boolean };
  invite: { status: "SENT" | "NOT_SENT" | "NOT_NEEDED"; code?: string };
}
export interface MyGuardians {
  shared: boolean;
  basis: SharingBasis;
  guardians: { name: string; relationship: string; maskedEmail: string; activated: boolean }[];
}
