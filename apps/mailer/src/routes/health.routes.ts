import { pingRedis } from "@stock-platform/redis";
import type { FastifyPluginAsync } from "fastify";
import fp from "fastify-plugin";

const healthRoutesImpl: FastifyPluginAsync = async (fastify) => {
  fastify.get("/health", async () => ({ status: "ok" }));

  fastify.get("/health/live", async () => ({ status: "ok" }));

  fastify.get("/health/ready", async (_request, reply) => {
    const redis = await pingRedis(fastify.redis);
    return reply.code(redis ? 200 : 503).send({ status: redis ? "ok" : "unavailable", checks: { redis } });
  });
};

export const healthRoutes = fp(healthRoutesImpl, { name: "health-routes" });
