/**
 * Notice attachment storage key. All three segments are server-minted;
 * institutionId comes only from the verified token. The `notices/` prefix keeps
 * these blobs apart from documents in the shared bucket and is enforced by a
 * CHECK on notice_attachments.storageKey.
 */
export function buildNoticeAttachmentKey(
  institutionId: string,
  noticeId: string,
  attachmentId: string,
): string {
  return `notices/${institutionId}/${noticeId}/${attachmentId}`;
}
