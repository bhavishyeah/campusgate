import type { FastifyInstance } from "fastify";
import { withTenant } from "@campusgate/db";
import { authenticate } from "../middleware/auth.js";

export async function notificationRoutes(app: FastifyInstance) {
  // Every notification route is scoped to the authenticated user
  app.addHook("preHandler", authenticate);

  // ─── LIST NOTIFICATIONS ────────────────────────────────────────────────────
  app.get("/", async (request, reply) => {
    const { userId, institutionId } = request.user;
    const { page = "1", limit = "20", unreadOnly } = request.query as Record<
      string,
      string
    >;

    const pageNum = Math.max(1, parseInt(page) || 1);
    const limitNum = Math.min(50, Math.max(1, parseInt(limit) || 20));

    const where: { userId: string; read?: boolean } = { userId };
    if (unreadOnly === "true") where.read = false;

    // One grouped count gives both the list total and the unread count, so the
    // request needs two queries (rows + counts) instead of three.
    const [notifications, groups] = await withTenant(institutionId, (tx) =>
      Promise.all([
        tx.notification.findMany({
          where,
          // id tiebreaker: batch inserts share createdAt, so skip/take must be deterministic
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          skip: (pageNum - 1) * limitNum,
          take: limitNum,
        }),
        tx.notification.groupBy({ by: ["read"], where: { userId }, _count: { _all: true } }),
      ]),
    );
    const unreadCount = groups.find((g) => !g.read)?._count._all ?? 0;
    const readCount = groups.find((g) => g.read)?._count._all ?? 0;
    const total = unreadOnly === "true" ? unreadCount : unreadCount + readCount;
    return reply.send({
      notifications,
      unreadCount,
      pagination: {
        page: pageNum,
        limit: limitNum,
        total,
        totalPages: Math.ceil(total / limitNum),
      },
    });
  });

  // ─── UNREAD COUNT ──────────────────────────────────────────────────────────
  app.get("/unread-count", async (request, reply) => {
    const { userId, institutionId } = request.user;
    const unreadCount = await withTenant(institutionId, (tx) =>
      tx.notification.count({
        where: { userId, read: false },
      }),
    );
    return reply.send({ unreadCount });
  });

  // ─── MARK ONE AS READ ──────────────────────────────────────────────────────
  app.post("/:id/read", async (request, reply) => {
    const { userId, institutionId } = request.user;
    const { id } = request.params as { id: string };

    const result = await withTenant(institutionId, async (tx) => {
      // Scope the update to the owner so users cannot touch others' notifications
      const updated = await tx.notification.updateMany({
        where: { id, userId },
        data: { read: true },
      });

      if (updated.count === 0) return { notFound: true as const };
      // Keep the notice board's own read state in step with the bell.
      await tx.noticeRecipient.updateMany({
        where: { institutionId, userId, notificationId: id, readAt: null },
        data: { readAt: new Date() },
      });

      const unreadCount = await tx.notification.count({
        where: { userId, read: false },
      });

      return { unreadCount };
    });

    if ("notFound" in result) {
      return reply.status(404).send({ error: "Notification not found" });
    }

    return reply.send({ success: true, unreadCount: result.unreadCount });
  });

  // ─── MARK ALL AS READ ──────────────────────────────────────────────────────
  app.post("/read-all", async (request, reply) => {
    const { userId, institutionId } = request.user;

    const { updated, unreadCount } = await withTenant(institutionId, async (tx) => {
      const result = await tx.notification.updateMany({
        where: { userId, read: false },
        data: { read: true },
      });
      await tx.noticeRecipient.updateMany({
        where: { institutionId, userId, readAt: null },
        data: { readAt: new Date() },
      });
      // Rows may arrive while this runs, so report the real remaining count.
      const remaining = await tx.notification.count({ where: { userId, read: false } });
      return { updated: result.count, unreadCount: remaining };
    });

    return reply.send({ success: true, updated, unreadCount });
  });
}
