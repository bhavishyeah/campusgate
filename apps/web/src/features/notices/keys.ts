/** Every request parameter of a query is part of its key. */
export const noticesKeys = {
  all: ["notices"] as const,
  board: (f: { filter: string; includeExpired: boolean }) => ["notices", "board", f] as const,
  mine: (f: { scope: "mine" | "all" }) => ["notices", "mine", f] as const,
  detail: (id: string) => ["notices", "detail", id] as const,
  stats: (id: string) => ["notices", "stats", id] as const,
  recipients: (id: string, status: string, page: number) => ["notices", "recipients", id, status, page] as const,
  options: () => ["notices", "audience-options"] as const,
  preview: (audienceJson: string, priority: string) => ["notices", "preview", audienceJson, priority] as const,
} as const;
