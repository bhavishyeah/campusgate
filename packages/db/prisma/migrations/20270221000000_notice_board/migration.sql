-- CAMPASS notice board and circulars.
--
-- THREE new TENANT-OWNED tables: notices, notice_recipients, notice_attachments.
-- Standard ENABLE + FORCE RLS pair {tenant_isolation_select, tenant_isolation_modify},
-- composite same-tenant FKs, guard triggers and guarded campass_app grants.
-- campass_app stays NOSUPERUSER NOBYPASSRLS.
--
-- Hand-authored (Prisma models neither the CHECKs, RLS, triggers nor the guarded
-- grants). STRICTLY ADDITIVE: only CREATEs new objects and seeds catalogue rows.
-- It does NOT bump institution_memberships.permissionsVersion: users see the new
-- notices.* keys after their next login or token refresh.
--
-- Ordering (house style, lettered):
--   a. enums.
--   b. tables + PK.
--   c. indexes and uniques.
--   d. tenant-root FKs to institutions.
--   e. composite same-tenant FKs.
--   f. CHECKs.
--   g. ENABLE + FORCE RLS, standard policy pair.
--   h. guard triggers.
--   i. guarded campass_app GRANTs + REVOKEs.
--   j. catalogue seed (six permissions + role_permissions pairs).

-- a. enums
CREATE TYPE "NoticePriority" AS ENUM ('NORMAL', 'IMPORTANT', 'EMERGENCY');
CREATE TYPE "NoticeStatus" AS ENUM ('DRAFT', 'SCHEDULED', 'PUBLISHING', 'PUBLISHED', 'WITHDRAWN');
CREATE TYPE "NoticePosterScope" AS ENUM ('INSTITUTION', 'DEPARTMENT', 'SECTION');

-- b. tables
CREATE TABLE "notices" (
    "id"                TEXT NOT NULL,
    "institutionId"     TEXT NOT NULL,
    "title"             TEXT NOT NULL,
    "body"              TEXT NOT NULL,
    "priority"          "NoticePriority" NOT NULL DEFAULT 'NORMAL',
    "requiresAck"       BOOLEAN NOT NULL DEFAULT false,
    "pinned"            BOOLEAN NOT NULL DEFAULT false,
    "status"            "NoticeStatus" NOT NULL DEFAULT 'DRAFT',
    "publishAt"         TIMESTAMP(3),
    "expiresAt"         TIMESTAMP(3),
    "audience"          JSONB NOT NULL,
    "posterScope"       "NoticePosterScope" NOT NULL,
    "postedByUserId"    TEXT NOT NULL,
    "posterRoleKey"     TEXT NOT NULL,
    "publishClaimedAt"  TIMESTAMP(3),
    "publishClaimToken" UUID,
    "publishAttempts"   INTEGER NOT NULL DEFAULT 0,
    "snapshotAt"        TIMESTAMP(3),
    "publishedAt"       TIMESTAMP(3),
    "fanoutDoneAt"      TIMESTAMP(3),
    "recipientCount"    INTEGER,
    "failureReason"     TEXT,
    "editedAt"          TIMESTAMP(3),
    "editCount"         INTEGER NOT NULL DEFAULT 0,
    "withdrawnAt"       TIMESTAMP(3),
    "withdrawnByUserId" TEXT,
    "withdrawReason"    TEXT,
    "createdAt"         TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt"         TIMESTAMP(3) NOT NULL,
    CONSTRAINT "notices_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "notice_recipients" (
    "id"             TEXT NOT NULL,
    "institutionId"  TEXT NOT NULL,
    "noticeId"       TEXT NOT NULL,
    "userId"         TEXT NOT NULL,
    "notificationId" TEXT,
    "deliveredAt"    TIMESTAMP(3),
    "readAt"         TIMESTAMP(3),
    "ackAt"          TIMESTAMP(3),
    "createdAt"      TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "notice_recipients_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "notice_attachments" (
    "id"               TEXT NOT NULL,
    "institutionId"    TEXT NOT NULL,
    "noticeId"         TEXT NOT NULL,
    "filename"         TEXT NOT NULL,
    "contentType"      TEXT NOT NULL,
    "sizeBytes"        INTEGER NOT NULL,
    "checksumSha256"   TEXT NOT NULL,
    "storageKey"       TEXT NOT NULL,
    "uploadedByUserId" TEXT NOT NULL,
    "removedAt"        TIMESTAMP(3),
    "createdAt"        TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "notice_attachments_pkey" PRIMARY KEY ("id")
);

-- c. indexes and uniques
CREATE UNIQUE INDEX "notices_id_institutionId_key" ON "notices"("id", "institutionId");
CREATE INDEX "notices_institutionId_postedByUserId_createdAt_idx" ON "notices"("institutionId", "postedByUserId", "createdAt");
CREATE INDEX "notices_scheduler_idx" ON "notices"("status", "publishAt") WHERE "status" IN ('SCHEDULED', 'PUBLISHING');
CREATE UNIQUE INDEX "notice_recipients_noticeId_userId_key" ON "notice_recipients"("noticeId", "userId");
CREATE UNIQUE INDEX "notice_recipients_id_institutionId_key" ON "notice_recipients"("id", "institutionId");
CREATE INDEX "notice_recipients_institutionId_userId_noticeId_idx" ON "notice_recipients"("institutionId", "userId", "noticeId");
CREATE INDEX "notice_recipients_noticeId_readAt_idx" ON "notice_recipients"("noticeId", "readAt");
CREATE UNIQUE INDEX "notice_attachments_id_institutionId_key" ON "notice_attachments"("id", "institutionId");
CREATE UNIQUE INDEX "notice_attachments_institutionId_storageKey_key" ON "notice_attachments"("institutionId", "storageKey");
CREATE INDEX "notice_attachments_institutionId_noticeId_idx" ON "notice_attachments"("institutionId", "noticeId");

-- d. tenant-root FKs
ALTER TABLE "notices" ADD CONSTRAINT "notices_institutionId_fkey"
    FOREIGN KEY ("institutionId") REFERENCES "institutions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "notice_recipients" ADD CONSTRAINT "notice_recipients_institutionId_fkey"
    FOREIGN KEY ("institutionId") REFERENCES "institutions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "notice_attachments" ADD CONSTRAINT "notice_attachments_institutionId_fkey"
    FOREIGN KEY ("institutionId") REFERENCES "institutions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- e. composite same-tenant FKs
ALTER TABLE "notices" ADD CONSTRAINT "notices_postedByUserId_institutionId_fkey"
    FOREIGN KEY ("postedByUserId", "institutionId") REFERENCES "users"("id", "institutionId")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "notice_recipients" ADD CONSTRAINT "notice_recipients_noticeId_institutionId_fkey"
    FOREIGN KEY ("noticeId", "institutionId") REFERENCES "notices"("id", "institutionId")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "notice_recipients" ADD CONSTRAINT "notice_recipients_userId_institutionId_fkey"
    FOREIGN KEY ("userId", "institutionId") REFERENCES "users"("id", "institutionId")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "notice_attachments" ADD CONSTRAINT "notice_attachments_noticeId_institutionId_fkey"
    FOREIGN KEY ("noticeId", "institutionId") REFERENCES "notices"("id", "institutionId")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "notice_attachments" ADD CONSTRAINT "notice_attachments_uploadedByUserId_institutionId_fkey"
    FOREIGN KEY ("uploadedByUserId", "institutionId") REFERENCES "users"("id", "institutionId")
    ON DELETE RESTRICT ON UPDATE CASCADE;

-- f. CHECKs
ALTER TABLE "notices"
    ADD CONSTRAINT "notices_title_chk" CHECK (char_length("title") BETWEEN 1 AND 200),
    ADD CONSTRAINT "notices_body_chk" CHECK (char_length("body") BETWEEN 1 AND 5000),
    ADD CONSTRAINT "notices_scheduled_publishAt_chk" CHECK ("status" <> 'SCHEDULED' OR "publishAt" IS NOT NULL),
    ADD CONSTRAINT "notices_expiry_after_publish_chk" CHECK ("expiresAt" IS NULL OR "publishAt" IS NULL OR "expiresAt" > "publishAt"),
    ADD CONSTRAINT "notices_publishAttempts_chk" CHECK ("publishAttempts" >= 0),
    ADD CONSTRAINT "notices_editCount_chk" CHECK ("editCount" >= 0),
    ADD CONSTRAINT "notices_recipientCount_chk" CHECK ("recipientCount" IS NULL OR "recipientCount" >= 1),
    ADD CONSTRAINT "notices_audience_chk" CHECK (jsonb_typeof("audience") = 'object');
ALTER TABLE "notice_attachments"
    ADD CONSTRAINT "notice_attachments_sizeBytes_chk" CHECK ("sizeBytes" BETWEEN 1 AND 10485760),
    ADD CONSTRAINT "notice_attachments_contentType_chk" CHECK ("contentType" IN ('application/pdf', 'image/png', 'image/jpeg')),
    ADD CONSTRAINT "notice_attachments_checksum_chk" CHECK ("checksumSha256" ~ '^[0-9a-f]{64}$'),
    ADD CONSTRAINT "notice_attachments_filename_chk" CHECK (char_length("filename") BETWEEN 1 AND 255),
    ADD CONSTRAINT "notice_attachments_storageKey_chk" CHECK ("storageKey" LIKE 'notices/%');

-- g. RLS: ENABLE + FORCE with the fail-closed nullif-guarded policy pair.
DO $$
DECLARE
  t text;
  tables text[] := ARRAY['notices', 'notice_recipients', 'notice_attachments'];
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
-- h.1 notices: no DELETE, frozen identity columns, frozen audience/priority/requiresAck
--     once past DRAFT/SCHEDULED, legal status transitions only.
CREATE OR REPLACE FUNCTION "notices_guard"()
  RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'notices is guarded: DELETE is not permitted'
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW."institutionId"  IS DISTINCT FROM OLD."institutionId"
  OR NEW."postedByUserId" IS DISTINCT FROM OLD."postedByUserId"
  OR NEW."posterScope"    IS DISTINCT FROM OLD."posterScope"
  OR NEW."posterRoleKey"  IS DISTINCT FROM OLD."posterRoleKey"
  OR NEW."createdAt"      IS DISTINCT FROM OLD."createdAt"
  THEN
    RAISE EXCEPTION 'immutable notices column changed'
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD."status" NOT IN ('DRAFT', 'SCHEDULED') AND (
       NEW."audience"    IS DISTINCT FROM OLD."audience"
    OR NEW."priority"    IS DISTINCT FROM OLD."priority"
    OR NEW."requiresAck" IS DISTINCT FROM OLD."requiresAck")
  THEN
    RAISE EXCEPTION 'notices audience/priority/requiresAck are frozen once publishing starts'
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF NOT (
       (OLD."status" = NEW."status")
    OR (OLD."status" = 'DRAFT'      AND NEW."status" IN ('SCHEDULED', 'PUBLISHING', 'WITHDRAWN'))
    OR (OLD."status" = 'SCHEDULED'  AND NEW."status" IN ('DRAFT', 'PUBLISHING', 'WITHDRAWN'))
    OR (OLD."status" = 'PUBLISHING' AND NEW."status" IN ('PUBLISHED', 'WITHDRAWN'))
    OR (OLD."status" = 'PUBLISHING' AND NEW."status" = 'DRAFT' AND OLD."snapshotAt" IS NULL)
    OR (OLD."status" = 'PUBLISHED'  AND NEW."status" = 'WITHDRAWN'))
  THEN
    RAISE EXCEPTION 'illegal notices status transition: % -> %', OLD."status", NEW."status"
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;$$;
CREATE TRIGGER "notices_guard"
  BEFORE UPDATE OR DELETE ON "notices"
  FOR EACH ROW EXECUTE FUNCTION "notices_guard"();

-- h.2 notice_recipients: no DELETE, identity frozen, receipt columns set once.
CREATE OR REPLACE FUNCTION "notice_recipients_guard"()
  RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'notice_recipients is guarded: DELETE is not permitted'
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW."institutionId" IS DISTINCT FROM OLD."institutionId"
  OR NEW."noticeId"      IS DISTINCT FROM OLD."noticeId"
  OR NEW."userId"        IS DISTINCT FROM OLD."userId"
  OR NEW."createdAt"     IS DISTINCT FROM OLD."createdAt"
  THEN
    RAISE EXCEPTION 'immutable notice_recipients column changed'
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF (OLD."notificationId" IS NOT NULL AND NEW."notificationId" IS DISTINCT FROM OLD."notificationId")
  OR (OLD."deliveredAt"    IS NOT NULL AND NEW."deliveredAt"    IS DISTINCT FROM OLD."deliveredAt")
  OR (OLD."readAt"         IS NOT NULL AND NEW."readAt"         IS DISTINCT FROM OLD."readAt")
  OR (OLD."ackAt"          IS NOT NULL AND NEW."ackAt"          IS DISTINCT FROM OLD."ackAt")
  THEN
    RAISE EXCEPTION 'notice_recipients receipt columns are set once'
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;$$;
CREATE TRIGGER "notice_recipients_guard"
  BEFORE UPDATE OR DELETE ON "notice_recipients"
  FOR EACH ROW EXECUTE FUNCTION "notice_recipients_guard"();

-- h.3 notice_attachments: no DELETE; only removedAt may change, NULL to a value.
CREATE OR REPLACE FUNCTION "notice_attachments_guard"()
  RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'notice_attachments is guarded: DELETE is not permitted'
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW."institutionId"    IS DISTINCT FROM OLD."institutionId"
  OR NEW."noticeId"         IS DISTINCT FROM OLD."noticeId"
  OR NEW."filename"         IS DISTINCT FROM OLD."filename"
  OR NEW."contentType"      IS DISTINCT FROM OLD."contentType"
  OR NEW."sizeBytes"        IS DISTINCT FROM OLD."sizeBytes"
  OR NEW."checksumSha256"   IS DISTINCT FROM OLD."checksumSha256"
  OR NEW."storageKey"       IS DISTINCT FROM OLD."storageKey"
  OR NEW."uploadedByUserId" IS DISTINCT FROM OLD."uploadedByUserId"
  OR NEW."createdAt"        IS DISTINCT FROM OLD."createdAt"
  OR (OLD."removedAt" IS NOT NULL AND NEW."removedAt" IS DISTINCT FROM OLD."removedAt")
  THEN
    RAISE EXCEPTION 'notice_attachments is guarded: only removedAt may be set once'
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;$$;
CREATE TRIGGER "notice_attachments_guard"
  BEFORE UPDATE OR DELETE ON "notice_attachments"
  FOR EACH ROW EXECUTE FUNCTION "notice_attachments_guard"();

-- i. grants (guarded + idempotent; roles may not exist locally). No DELETE:
--    the guards forbid it anyway. Never grant BYPASSRLS.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'campass_app') THEN
    GRANT SELECT, INSERT, UPDATE ON "notices", "notice_recipients", "notice_attachments" TO "campass_app";
    REVOKE DELETE, TRUNCATE ON "notices", "notice_recipients", "notice_attachments" FROM "campass_app";
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON "notices", "notice_recipients", "notice_attachments" FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON "notices", "notice_recipients", "notice_attachments" FROM authenticated;
  END IF;
END
$$;

-- j. Catalogue seed: six notices.* permissions (module 'notice_board', matching
--    permissions.ts) then the role_permissions pairs (lockstep with
--    ROLE_PERMISSIONS). No new role rows.
INSERT INTO "permissions" ("id","key","module","description") VALUES
  ('perm_notices_view_own',         'notices.view_own',         'notice_board', 'Read the notice board, open notices addressed to you, mark read, acknowledge, download attachments'),
  ('perm_notices_post_institution', 'notices.post.institution', 'notice_board', 'Post notices to any audience in the institution, including EMERGENCY priority'),
  ('perm_notices_post_department',  'notices.post.department',  'notice_board', 'Post notices to audiences inside the poster''s own department'),
  ('perm_notices_post_section',     'notices.post.section',     'notice_board', 'Post notices to the class sections the poster is actively assigned to teach'),
  ('perm_notices_stats_view',       'notices.stats.view',       'notice_board', 'See delivery, read and acknowledgement stats and recipient lists of notices the caller posted'),
  ('perm_notices_manage',           'notices.manage',           'notice_board', 'See all notices, withdraw or pin any notice, view stats for any notice')
ON CONFLICT ("key") DO NOTHING;
INSERT INTO "role_permissions" ("id","roleId","permissionId")
SELECT 'rp_' || r."key" || '__' || p."key", r."id", p."id"
FROM (VALUES
  ('STUDENT',           'notices.view_own'),
  ('FACULTY',           'notices.view_own'),
  ('ACCOUNTANT',        'notices.view_own'),
  ('LIBRARIAN',         'notices.view_own'),
  ('WARDEN',            'notices.view_own'),
  ('ADMISSION_OFFICER', 'notices.view_own'),
  ('HR_MANAGER',        'notices.view_own'),
  ('EMPLOYEE',          'notices.view_own'),
  ('TRANSPORT_MANAGER', 'notices.view_own'),
  ('INVENTORY_MANAGER', 'notices.view_own'),
  ('SERVICE_AGENT',     'notices.view_own'),
  ('DOCUMENT_MANAGER',  'notices.view_own'),
  ('GUARD',             'notices.view_own'),
  ('HOD',               'notices.view_own'),
  ('ADMIN',             'notices.view_own'),
  ('ADMIN',             'notices.post.institution'),
  ('HOD',               'notices.post.department'),
  ('FACULTY',           'notices.post.section'),
  ('ADMIN',             'notices.stats.view'),
  ('HOD',               'notices.stats.view'),
  ('FACULTY',           'notices.stats.view'),
  ('ADMIN',             'notices.manage')
) AS m("roleKey","permKey")
JOIN "roles"       r ON r."key" = m."roleKey" AND r."institutionId" IS NULL
JOIN "permissions" p ON p."key" = m."permKey"
ON CONFLICT ("roleId", "permissionId") DO NOTHING;
