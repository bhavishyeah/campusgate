// Test-only adapter for the route suites that mock @campusgate/db with
// `user.findUnique` + `institutionMembership.findUnique` fixtures for the
// authenticate step. authenticate now reads those rows with one raw statement
// (middleware/auth-row.ts); this builds the same row from the existing mocks,
// called with the same arguments the previous two Prisma reads used, so every
// suite keeps its fixtures and assertions. authenticate's own branches are
// pinned against the real SQL call in middleware/__tests__/authenticate.test.ts.
//
// Use in a suite:
//   vi.mock("../../middleware/auth-row.js", async () => {
//     const { privilegedPrisma } = await import("@campusgate/db");
//     const { authRowFromMocks } = await import("./helpers/auth-row-from-mocks.js");
//     return { loadAuthRow: (userId: string) => authRowFromMocks(privilegedPrisma, userId) };
//   });

const membershipSelect = {
  id: true,
  membershipStatus: true,
  permissionsVersion: true,
  departmentScope: true,
  roles: {
    select: {
      role: {
        select: {
          key: true,
          permissions: { select: { permission: { select: { key: true } } } },
        },
      },
    },
  },
};

export async function authRowFromMocks(db: any, userId: string) {
  const user = await db.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      role: true,
      institutionId: true,
      accountStatus: true,
      institution: { select: { status: true } },
    },
  });
  if (!user) return [];
  // The previous code never read the membership for SUPER_ADMIN.
  const membership =
    user.role === "SUPER_ADMIN"
      ? null
      : await db.institutionMembership.findUnique({
          where: { userId_institutionId: { userId: user.id, institutionId: user.institutionId } },
          select: membershipSelect,
        });
  return [
    {
      id: user.id,
      role: user.role,
      institutionId: user.institutionId,
      accountStatus: user.accountStatus,
      institutionStatus: user.institution.status,
      membershipId: membership?.id ?? null,
      membershipStatus: membership?.membershipStatus ?? null,
      permissionsVersion: membership?.permissionsVersion ?? null,
      departmentScope: membership?.departmentScope ?? null,
      roles: membership?.roles ?? [],
    },
  ];
}
