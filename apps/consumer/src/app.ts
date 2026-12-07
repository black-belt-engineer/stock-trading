import { isAppError } from "@stock-platform/errors";
import { dbPlugin } from "@stock-platform/db";
import { redisPlugin } from "@stock-platform/redis";
import type { Logger } from "@stock-platform/logger";
import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import Fastify, { type FastifyInstance } from "fastify";
import type { AppConfig } from "./config/index.js";
import { PriceRedisRepository } from "./repositories/price-redis.repository.js";
import { StockTickRepository } from "./repositories/stock-tick.repository.js";
import { migrate } from "./migrations.js";
import { healthRoutes } from "./routes/health.routes.js";
import { HealthService } from "./services/health.service.js";
import { KafkaConsumerService } from "./services/kafka-consumer.service.js";
import { MarketDataService } from "./services/market-data.service.js";

export type ConsumerApp = {
  app: FastifyInstance;
  healthService: HealthService;
  marketDataService: MarketDataService;
  kafkaConsumerService: KafkaConsumerService;
};

export async function buildApp(config: AppConfig, log: Logger): Promise<ConsumerApp> {
  const app = Fastify({ logger: false }).withTypeProvider<TypeBoxTypeProvider>();

  app.setErrorHandler((error, _request, reply) => {
    if (isAppError(error)) {
      return reply.code(error.statusCode).send({
        error: error.message,
        code: error.code,
      });
    }
    log.error({ err: error }, "Unhandled error");
    return reply.code(500).send({ error: "Internal Server Error", code: "INTERNAL_ERROR" });
  });

  await app.register(dbPlugin, { connectionString: config.DATABASE_URL });
  await app.register(redisPlugin, { url: config.REDIS_URL });

  // Ordered migrations (`apps/consumer/migrations`) before anything touches a table. A failed or
  // refused migration, or a database without TimescaleDB, stops the start.
  const applied = await migrate(app.db, { info: (message) => log.info(message) });
  log.info({ applied }, "Schema ready");

  const stockTickRepository = new StockTickRepository(app.db);
  const priceRedisRepository = new PriceRedisRepository(app.redis);
  const marketDataService = new MarketDataService(stockTickRepository, priceRedisRepository);
  const healthService = new HealthService(app.db, app.redis);
  const kafkaConsumerService = new KafkaConsumerService(config, log);

  await app.register(healthRoutes, { healthService });

  return { app, healthService, marketDataService, kafkaConsumerService };
}
