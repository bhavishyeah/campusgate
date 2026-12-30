-- Additive: serves the bell list ORDER BY createdAt DESC, id DESC for a user without a read filter.
CREATE INDEX IF NOT EXISTS "notifications_userId_createdAt_id_idx" ON "notifications" ("userId", "createdAt" DESC, "id" DESC);
