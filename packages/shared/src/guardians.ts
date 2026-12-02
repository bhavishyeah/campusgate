import { z } from "zod";

/**
 * Guardians (parents): wire schemas and limits shared by the API and the web.
 * Nothing here touches a database or the DOM. The tenant is never accepted from
 * the client; it comes from the verified token.
 */

export const GUARDIAN_RELATIONSHIPS = [
  "MOTHER",
  "FATHER",
  "LEGAL_GUARDIAN",
  "SPOUSE",
  "SIBLING",
  "OTHER",
] as const;
export type GuardianRelationship = (typeof GUARDIAN_RELATIONSHIPS)[number];

export const GUARDIAN_NAME_MAX = 120;
export const GUARDIAN_EMAIL_MAX = 254;
export const GUARDIAN_REVOKE_REASON_MAX = 200;
/** Active guardians per student / active children per guardian. */
export const GUARDIAN_MAX_PER_STUDENT = 5;
export const GUARDIAN_MAX_CHILDREN = 10;

// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/g;

export const guardianRelationshipSchema = z.enum(GUARDIAN_RELATIONSHIPS);

/** POST /api/guardians/links */
export const addGuardianLinkSchema = z
  .object({
    studentId: z.string().min(1).max(64),
    name: z
      .string()
      .transform((s) => s.replace(CONTROL_CHARS, "").trim())
      .pipe(z.string().min(1).max(GUARDIAN_NAME_MAX)),
    email: z
      .string()
      .trim()
      .toLowerCase()
      .max(GUARDIAN_EMAIL_MAX)
      .pipe(z.string().email()),
    relationship: guardianRelationshipSchema,
  })
  .strict();
export type AddGuardianLinkInput = z.infer<typeof addGuardianLinkSchema>;

/** POST /api/guardians/links/:id/revoke */
export const revokeGuardianLinkSchema = z
  .object({
    reason: z.string().max(GUARDIAN_REVOKE_REASON_MAX).optional(),
  })
  .strict();
export type RevokeGuardianLinkInput = z.infer<typeof revokeGuardianLinkSchema>;

/** PUT /api/guardians/settings */
export const guardianSettingsSchema = z
  .object({
    shareAdultMovements: z.boolean(),
  })
  .strict();
export type GuardianSettingsInput = z.infer<typeof guardianSettingsSchema>;
