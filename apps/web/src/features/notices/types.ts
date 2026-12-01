import type {
  NoticeAudience,
  NoticeEffectiveStatus,
  NoticePriority,
  NoticeStatus,
} from "@campusgate/shared";

export type { NoticeAudience, NoticeEffectiveStatus, NoticePriority, NoticeStatus };

export interface BoardItem {
  id: string;
  title: string;
  snippet: string;
  priority: NoticePriority;
  pinned: boolean;
  requiresAck: boolean;
  effectiveStatus: NoticeEffectiveStatus;
  expiresAt: string | null;
  publishedAt: string | null;
  editedAt: string | null;
  posterRoleKey: string;
  attachmentCount: number;
  readAt: string | null;
  ackAt: string | null;
}

export interface BoardPage {
  items: BoardItem[];
  total: number;
  page: number;
  pageSize: number;
  unreadCount: number;
}

export interface MineItem {
  id: string;
  title: string;
  priority: NoticePriority;
  requiresAck: boolean;
  pinned: boolean;
  status: NoticeStatus;
  effectiveStatus: NoticeEffectiveStatus;
  publishAt: string | null;
  expiresAt: string | null;
  publishedAt: string | null;
  recipientCount: number | null;
  failureReason: string | null;
  deliveryIncomplete: boolean;
  editedAt: string | null;
  createdAt: string;
  readCount: number;
  ackCount: number;
}

export interface MinePage {
  items: MineItem[];
  total: number;
  page: number;
  pageSize: number;
}

export interface NoticeAttachment {
  id: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
}

export interface NoticeDetail {
  id: string;
  title: string;
  body: string;
  priority: NoticePriority;
  requiresAck: boolean;
  pinned: boolean;
  status: NoticeStatus;
  effectiveStatus: NoticeEffectiveStatus;
  publishAt?: string | null;
  expiresAt: string | null;
  publishedAt: string | null;
  editedAt: string | null;
  posterRoleKey: string;
  audience?: NoticeAudience;
  recipientCount?: number | null;
  failureReason?: string | null;
  withdrawReason?: string | null;
  attachments: NoticeAttachment[];
  postedBy: { displayName: string; roleLabel: string };
  myState: { readAt: string | null; ackAt: string | null } | null;
  canEdit: boolean;
  canViewStats: boolean;
  isPoster: boolean;
}

export interface WithdrawnStub {
  id: string;
  status: "WITHDRAWN";
  effectiveStatus: "WITHDRAWN";
  withdrawn: true;
}

export type NoticeDetailResponse = NoticeDetail | WithdrawnStub;

export function isWithdrawnStub(d: NoticeDetailResponse): d is WithdrawnStub {
  return (d as WithdrawnStub).withdrawn === true;
}

export interface NoticeStats {
  recipients: number;
  delivered: number;
  read: number;
  acknowledged: number;
  requiresAck: boolean;
  status: NoticeStatus;
}

export interface RecipientRow {
  id: string;
  displayName: string;
  email?: string;
  readAt: string | null;
  ackAt: string | null;
  deliveredAt: string | null;
}

export interface RecipientsPage {
  items: RecipientRow[];
  total: number;
  page: number;
  pageSize: number;
}

export interface AudienceOptions {
  institution: boolean;
  departments: { id: string; name: string }[];
  programs: { id: string; name: string; departmentId: string }[];
  sections: { id: string; label: string | null; programId: string; programName: string }[];
  hostelBuildings: { id: string; name: string }[];
  transportRoutes: { id: string; name: string }[];
  roles: readonly string[];
}

export interface AudiencePreview {
  total: number;
  max: number;
  overLimit: boolean;
}

export interface SavedNotice {
  id: string;
  status: NoticeStatus;
}

export interface CreatedAttachment extends NoticeAttachment {}

export interface SignedAttachmentUrl {
  url: string;
  expiresAt: string;
  filename: string;
}

export type BoardFilter = "all" | "unread" | "pinned" | "ack_pending";
