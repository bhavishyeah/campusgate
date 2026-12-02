export const guardiansKeys = {
  all: ["guardians"] as const,
  children: () => ["guardians", "children"] as const,
  child: (id: string) => ["guardians", "child", id] as const,
  summary: () => ["guardians", "summary"] as const,
  settings: () => ["guardians", "settings"] as const,
  links: (f: { page: number; status: string }) => ["guardians", "links", f] as const,
  myGuardians: () => ["guardians", "me-guardians"] as const,
  students: (q: string) => ["guardians", "student-search", q] as const,
} as const;
