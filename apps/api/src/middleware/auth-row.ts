import { privilegedPrisma, type UserRole } from "@campusgate/db";

// Row returned by loadAuthRow. `roles` has exactly the shape the previous
// Prisma nested select produced (roles[].role{key, permissions[].permission.key})
// so resolvePermissions (shared with login) yields the same set.
export interface AuthRow {
  id: string;
  role: UserRole;
  institutionId: string;
  accountStatus: string;
  institutionStatus: string;
  membershipId: string | null;
  membershipStatus: string | null;
  permissionsVersion: number | null;
  departmentScope: string | null;
  roles: { role: { key: string; permissions: { permission: { key: string } }[] } }[];
}

// The authenticate read: user + institution status + the user's membership in
// its OWN institution + roles + permissions, in one parameterised statement
// (the only bound value is the token's userId). Runs on privilegedPrisma: no
// tenant GUC exists yet and these are RLS tables (§6.3).
// INNER JOIN institutions: institutionId is a required FK, as in the old
// required `institution` relation. LEFT JOIN the membership on
// (userId, user's institutionId), unique by @@unique([userId, institutionId]),
// so a membership in another institution is never used.
// Returns [] when the user does not exist; membership columns are null when
// there is no membership.
export function loadAuthRow(userId: string): Promise<AuthRow[]> {
  return privilegedPrisma.$queryRaw<AuthRow[]>`
    SELECT u."id", u."role"::text AS "role", u."institutionId",
           u."accountStatus"::text AS "accountStatus",
           i."status"::text AS "institutionStatus",
           m."id" AS "membershipId",
           m."membershipStatus"::text AS "membershipStatus",
           m."permissionsVersion", m."departmentScope",
           COALESCE((
             SELECT json_agg(json_build_object('role', json_build_object(
                      'key', r."key",
                      'permissions', COALESCE((
                        SELECT json_agg(json_build_object('permission', json_build_object('key', p."key")))
                        FROM "public"."role_permissions" rp
                        JOIN "public"."permissions" p ON p."id" = rp."permissionId"
                        WHERE rp."roleId" = r."id"
                      ), '[]'::json))))
             FROM "public"."membership_roles" mr
             JOIN "public"."roles" r ON r."id" = mr."roleId"
             WHERE mr."membershipId" = m."id"
           ), '[]'::json) AS "roles"
    FROM "public"."users" u
    JOIN "public"."institutions" i ON i."id" = u."institutionId"
    LEFT JOIN "public"."institution_memberships" m
      ON m."userId" = u."id" AND m."institutionId" = u."institutionId"
    WHERE u."id" = ${userId}`;
}
