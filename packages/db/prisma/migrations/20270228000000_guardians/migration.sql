-- CAMPASS guardians (parents).
--
-- FOUR new TENANT-OWNED tables: guardian_profiles, guardian_links,
-- guardian_settings, guardian_overdue_alerts. Standard ENABLE + FORCE RLS pair
-- {tenant_isolation_select, tenant_isolation_modify}, composite same-tenant FKs,
-- guard triggers and guarded campass_app grants. campass_app stays NOSUPERUSER
-- NOBYPASSRLS.
--
-- Hand-authored (Prisma models neither the CHECKs, RLS, triggers, the partial
-- unique index nor the guarded grants). STRICTLY ADDITIVE: adds one UserRole
-- value, CREATEs new objects and seeds catalogue rows. It does NOT bump
-- institution_memberships.permissionsVersion: holders see the new guardians.*
-- keys after their next login or token refresh.
--
-- Ordering (house style, lettered):
--   0. enum value (own statement, first, never used elsewhere in this file).
--   a. enums.
--   b. tables + PK.
--   c. indexes and uniques.
--   d. tenant-root FKs to institutions.
--   e. composite same-tenant FKs.
--   f. CHECKs.
--   g. ENABLE + FORCE RLS, standard policy pair.
--   h. guard triggers.
--   i. guarded campass_app GRANTs + REVOKEs.
--   j. catalogue seed (role row, four permissions, role_permissions pairs).

-- 0. UserRole.GUARDIAN. Postgres cannot use a new enum value in the same
--    transaction that adds it; nothing below does (the role row key is text).
ALTER TYPE "UserRole" ADD VALUE IF NOT EXISTS 'GUARDIAN';

-- a. enums
CREATE TYPE "GuardianLinkStatus" AS ENUM ('ACTIVE', 'REVOKED');
CREATE TYPE "GuardianRelationship" AS ENUM ('MOTHER', 'FATHER', 'LEGAL_GUARDIAN', 'SPOUSE', 'SIBLING', 'OTHER');

-- b. tables
CREATE TABLE "guardian_profiles" (
    "id"            TEXT NOT NULL,
    "institutionId" TEXT NOT NULL,
    "userId"        TEXT NOT NULL,
    "name"          TEXT NOT NULL,
    "createdAt"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt"     TIMESTAMP(3) NOT NULL,
    CONSTRAINT "guardian_profiles_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "guardian_links" (
    "id"              TEXT NOT NULL,
    "institutionId"   TEXT NOT NULL,
    "guardianUserId"  TEXT NOT NULL,
    "studentId"       TEXT NOT NULL,
    "relationship"    "GuardianRelationship" NOT NULL,
    "status"          "GuardianLinkStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdByUserId" TEXT NOT NULL,
    "createdAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt"       TIMESTAMP(3),
    "revokedByUserId" TEXT,
    "revokeReason"    TEXT,
    CONSTRAINT "guardian_links_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "guardian_settings" (
    "id"                  TEXT NOT NULL,
    "institutionId"       TEXT NOT NULL,
    "shareAdultMovements" BOOLEAN NOT NULL DEFAULT false,
    "updatedByUserId"     TEXT,
    "createdAt"           TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt"           TIMESTAMP(3) NOT NULL,
    CONSTRAINT "guardian_settings_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "guardian_overdue_alerts" (
    "id"             TEXT NOT NULL,
    "institutionId"  TEXT NOT NULL,
    "passId"         TEXT NOT NULL,
    "claimedAt"      TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt"    TIMESTAMP(3),
    "recipientCount" INTEGER,
    CONSTRAINT "guardian_overdue_alerts_pkey" PRIMARY KEY ("id")
);

-- c. indexes and uniques
CREATE UNIQUE INDEX "guardian_profiles_userId_key" ON "guardian_profiles"("userId");
CREATE UNIQUE INDEX "guardian_profiles_id_institutionId_key" ON "guardian_profiles"("id", "institutionId");
CREATE UNIQUE INDEX "guardian_links_id_institutionId_key" ON "guardian_links"("id", "institutionId");
CREATE UNIQUE INDEX "guardian_links_active_guardian_student_key" ON "guardian_links"("guardianUserId", "studentId") WHERE "status" = 'ACTIVE';
CREATE INDEX "guardian_links_institutionId_studentId_status_idx" ON "guardian_links"("institutionId", "studentId", "status");
CREATE INDEX "guardian_links_institutionId_guardianUserId_status_idx" ON "guardian_links"("institutionId", "guardianUserId", "status");
CREATE UNIQUE INDEX "guardian_settings_institutionId_key" ON "guardian_settings"("institutionId");
CREATE UNIQUE INDEX "guardian_overdue_alerts_passId_key" ON "guardian_overdue_alerts"("passId");
CREATE INDEX "guardian_overdue_alerts_institutionId_idx" ON "guardian_overdue_alerts"("institutionId");

-- d. tenant-root FKs
ALTER TABLE "guardian_profiles" ADD CONSTRAINT "guardian_profiles_institutionId_fkey"
    FOREIGN KEY ("institutionId") REFERENCES "institutions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "guardian_links" ADD CONSTRAINT "guardian_links_institutionId_fkey"
    FOREIGN KEY ("institutionId") REFERENCES "institutions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "guardian_settings" ADD CONSTRAINT "guardian_settings_institutionId_fkey"
    FOREIGN KEY ("institutionId") REFERENCES "institutions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "guardian_overdue_alerts" ADD CONSTRAINT "guardian_overdue_alerts_institutionId_fkey"
    FOREIGN KEY ("institutionId") REFERENCES "institutions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- e. composite same-tenant FKs
ALTER TABLE "guardian_profiles" ADD CONSTRAINT "guardian_profiles_userId_institutionId_fkey"
    FOREIGN KEY ("userId", "institutionId") REFERENCES "users"("id", "institutionId")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "guardian_links" ADD CONSTRAINT "guardian_links_guardianUserId_institutionId_fkey"
    FOREIGN KEY ("guardianUserId", "institutionId") REFERENCES "users"("id", "institutionId")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "guardian_links" ADD CONSTRAINT "guardian_links_createdByUserId_institutionId_fkey"
    FOREIGN KEY ("createdByUserId", "institutionId") REFERENCES "users"("id", "institutionId")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "guardian_links" ADD CONSTRAINT "guardian_links_revokedByUserId_institutionId_fkey"
    FOREIGN KEY ("revokedByUserId", "institutionId") REFERENCES "users"("id", "institutionId")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "guardian_links" ADD CONSTRAINT "guardian_links_studentId_institutionId_fkey"
    FOREIGN KEY ("studentId", "institutionId") REFERENCES "student_profiles"("id", "institutionId")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "guardian_settings" ADD CONSTRAINT "guardian_settings_updatedByUserId_institutionId_fkey"
    FOREIGN KEY ("updatedByUserId", "institutionId") REFERENCES "users"("id", "institutionId")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "guardian_overdue_alerts" ADD CONSTRAINT "guardian_overdue_alerts_passId_institutionId_fkey"
    FOREIGN KEY ("passId", "institutionId") REFERENCES "gate_passes"("id", "institutionId")
    ON DELETE RESTRICT ON UPDATE CASCADE;

-- f. CHECKs
ALTER TABLE "guardian_profiles"
    ADD CONSTRAINT "guardian_profiles_name_chk" CHECK (char_length(btrim("name")) BETWEEN 1 AND 120);
ALTER TABLE "guardian_links"
    ADD CONSTRAINT "guardian_links_revoked_state_chk" CHECK (("status" = 'ACTIVE') = ("revokedAt" IS NULL)),
    ADD CONSTRAINT "guardian_links_revokedBy_chk" CHECK ("status" = 'ACTIVE' OR "revokedByUserId" IS NOT NULL),
    ADD CONSTRAINT "guardian_links_revokeReason_chk" CHECK ("revokeReason" IS NULL OR char_length("revokeReason") <= 200);
ALTER TABLE "guardian_overdue_alerts"
    ADD CONSTRAINT "guardian_overdue_alerts_recipientCount_chk" CHECK ("recipientCount" IS NULL OR "recipientCount" >= 0);

-- g. RLS: ENABLE + FORCE with the fail-closed nullif-guarded policy pair.
DO $$
DECLARE
  t text;
  tables text[] := ARRAY['guardian_profiles', 'guardian_links', 'guardian_settings', 'guardian_overdue_alerts'];
BEGIN
  FOREACH t IN ARRAY tables LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE  ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS "tenant_isolation_select" ON %I', t);
    EXECUTE format(
      'CREATE POLICY "tenant_isolation_select" ON %I FOR SELECT '
      || 'USING ("institutionId" = nullif(current_setting(''app.current_institution_id'', true), ''''))',
      t);
    EXECUTE format('DROP POLICY IF EXISTS "tenant_isolation_modify" ON %I', t);
    EXECUTE format(
      'CREATE POLICY "tenant_isolation_modify" ON %I FOR ALL '
      || 'USING ("institutionId" = nullif(current_setting(''app.current_institution_id'', true), '''')) '
      || 'WITH CHECK ("institutionId" = nullif(current_setting(''app.current_institution_id'', true), ''''))',
      t);
  END LOOP;
END
$$;

-- h. guard triggers (bind the owner too; GRANTs alone cannot restrict the owner)
-- h.1 guardian_links: no DELETE, identity frozen, only ACTIVE -> REVOKED, once.
--     A new link is a new row (keeps the audit meaning of each row).
CREATE OR REPLACE FUNCTION "guardian_links_guard"()
  RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'guardian_links is guarded: DELETE is not permitted'
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW."institutionId"   IS DISTINCT FROM OLD."institutionId"
  OR NEW."guardianUserId"  IS DISTINCT FROM OLD."guardianUserId"
  OR NEW."studentId"       IS DISTINCT FROM OLD."studentId"
  OR NEW."relationship"    IS DISTINCT FROM OLD."relationship"
  OR NEW."createdByUserId" IS DISTINCT FROM OLD."createdByUserId"
  OR NEW."createdAt"       IS DISTINCT FROM OLD."createdAt"
  THEN
    RAISE EXCEPTION 'immutable guardian_links column changed'
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD."status" = 'REVOKED' AND (
       NEW."status"          IS DISTINCT FROM OLD."status"
    OR NEW."revokedAt"       IS DISTINCT FROM OLD."revokedAt"
    OR NEW."revokedByUserId" IS DISTINCT FROM OLD."revokedByUserId"
    OR NEW."revokeReason"    IS DISTINCT FROM OLD."revokeReason")
  THEN
    RAISE EXCEPTION 'guardian_links is guarded: a REVOKED link cannot change'
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;$$;
CREATE TRIGGER "guardian_links_guard"
  BEFORE UPDATE OR DELETE ON "guardian_links"
  FOR EACH ROW EXECUTE FUNCTION "guardian_links_guard"();

-- h.2 guardian_settings: no DELETE, institutionId frozen.
CREATE OR REPLACE FUNCTION "guardian_settings_guard"()
  RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'guardian_settings is guarded: DELETE is not permitted'
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW."institutionId" IS DISTINCT FROM OLD."institutionId" THEN
    RAISE EXCEPTION 'immutable guardian_settings column changed'
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;$$;
CREATE TRIGGER "guardian_settings_guard"
  BEFORE UPDATE OR DELETE ON "guardian_settings"
  FOR EACH ROW EXECUTE FUNCTION "guardian_settings_guard"();

-- h.3 guardian_overdue_alerts: no DELETE, identity frozen, completion set once.
CREATE OR REPLACE FUNCTION "guardian_overdue_alerts_guard"()
  RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'guardian_overdue_alerts is guarded: DELETE is not permitted'
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW."institutionId" IS DISTINCT FROM OLD."institutionId"
  OR NEW."passId"        IS DISTINCT FROM OLD."passId"
  OR NEW."claimedAt"     IS DISTINCT FROM OLD."claimedAt"
  THEN
    RAISE EXCEPTION 'immutable guardian_overdue_alerts column changed'
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF (OLD."completedAt"    IS NOT NULL AND NEW."completedAt"    IS DISTINCT FROM OLD."completedAt")
  OR (OLD."recipientCount" IS NOT NULL AND NEW."recipientCount" IS DISTINCT FROM OLD."recipientCount")
  THEN
    RAISE EXCEPTION 'guardian_overdue_alerts completion columns are set once'
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;$$;
CREATE TRIGGER "guardian_overdue_alerts_guard"
  BEFORE UPDATE OR DELETE ON "guardian_overdue_alerts"
  FOR EACH ROW EXECUTE FUNCTION "guardian_overdue_alerts_guard"();

-- i. grants (guarded + idempotent; roles may not exist locally). No DELETE:
--    the guards forbid it anyway. Never grant BYPASSRLS.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'campass_app') THEN
    GRANT SELECT, INSERT, UPDATE ON "guardian_profiles", "guardian_links", "guardian_settings", "guardian_overdue_alerts" TO "campass_app";
    REVOKE DELETE, TRUNCATE ON "guardian_profiles", "guardian_links", "guardian_settings", "guardian_overdue_alerts" FROM "campass_app";
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON "guardian_profiles", "guardian_links", "guardian_settings", "guardian_overdue_alerts" FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON "guardian_profiles", "guardian_links", "guardian_settings", "guardian_overdue_alerts" FROM authenticated;
  END IF;
END
$$;

-- j. Catalogue seed. The GUARDIAN role row comes BEFORE the permissions block
--    (the transport precedent) so the catalogue-sync parser is unaffected. Four
--    guardians.* permissions (module 'guardians', matching permissions.ts), then
--    the role_permissions pairs (lockstep with ROLE_PERMISSIONS). GUARDIAN holds
--    guardians.view_own ONLY.
INSERT INTO "roles" ("id","key","name","institutionId") VALUES
  ('role_guardian', 'GUARDIAN', 'Guardian', NULL)
ON CONFLICT DO NOTHING;
INSERT INTO "permissions" ("id","key","module","description") VALUES
  ('perm_guardians_view_own',        'guardians.view_own',        'guardians', 'Guardian: view the linked children''s shared campus movement status and alerts'),
  ('perm_guardians_links_view_own',  'guardians.links.view_own',  'guardians', 'Student: see who is linked to you as a guardian (emails masked)'),
  ('perm_guardians_links_manage',    'guardians.links.manage',    'guardians', 'Add, revoke and re-invite guardian links; list guardian accounts'),
  ('perm_guardians_settings_manage', 'guardians.settings.manage', 'guardians', 'Change whether movements of adult students are shared with their guardians')
ON CONFLICT ("key") DO NOTHING;
INSERT INTO "role_permissions" ("id","roleId","permissionId")
SELECT 'rp_' || r."key" || '__' || p."key", r."id", p."id"
FROM (VALUES
  ('GUARDIAN', 'guardians.view_own'),
  ('STUDENT',  'guardians.links.view_own'),
  ('ADMIN',    'guardians.links.manage'),
  ('ADMIN',    'guardians.settings.manage')
) AS m("roleKey","permKey")
JOIN "roles"       r ON r."key" = m."roleKey" AND r."institutionId" IS NULL
JOIN "permissions" p ON p."key" = m."permKey"
ON CONFLICT ("roleId", "permissionId") DO NOTHING;
