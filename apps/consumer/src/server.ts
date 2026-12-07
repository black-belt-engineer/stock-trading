import { loadLocalEnv, runService } from "@stock-platform/env";
import { configureLogger, createLogger } from "@stock-platform/logger";
import { loadConfig } from "./config/index.js";
import { buildApp } from "./app.js";

const log = createLogger("consumer");

loadLocalEnv({ importMetaUrl: import.meta.url, log });

runService({
  name: "consumer",
  log,
  start: async () => {
    const config = loadConfig();
    configureLogger(log, { level: config.LOG_LEVEL, environment: config.NODE_ENV });

    const { app, healthService, marketDataService, kafkaConsumerService } = await buildApp(config, log);

    await marketDataService.initialize();

    const consumer = await kafkaConsumerService.connect();

    void kafkaConsumerService.subscribeAndRun(consumer, async (event, message) => {
      try {
        const result = await marketDataService.persistPriceEvent(event, message);
        if (result === "older") {
          // Stored, and counted toward the day, but not shown: a newer tick already is.
          log.info({ idempotencyKey: message.idempotencyKey }, "Tick arrived after a newer one");
        }
        healthService.recordMessageProcessed();
      } catch (err) {
        log.error({ err, idempotencyKey: message.idempotencyKey }, "Failed to process message");
        throw err;
      }
    });
async function start(): Promise<void> {
  const config = loadConfig();
  configureLogger(log, { level: config.LOG_LEVEL, environment: config.NODE_ENV });

  const { app, healthService, marketDataService, kafkaConsumerService } = await buildApp(config, log);

  const consumer = await kafkaConsumerService.connect();

  void kafkaConsumerService.subscribeAndRun(consumer, async (ticks, applied) => {
    try {
      await marketDataService.persistBatch(ticks, async (tick, result) => {
        if (result === "older") {
          // Stored, and counted toward the day, but not shown: a newer tick already is.
          log.info({ idempotencyKey: tick.idempotencyKey }, "Tick arrived after a newer one");
        }
        healthService.recordMessageProcessed();
        await applied(tick);
      });
    } catch (err) {
      log.error({ err, ticks: ticks.length }, "Failed to process batch");
      throw err;
    }
  });

  await app.listen({ port: config.PORT, host: "0.0.0.0" });
  log.info({ port: config.PORT }, "Consumer HTTP server listening");

  const shutdown = async (signal: NodeJS.Signals): Promise<void> => {
    log.info({ signal }, "Shutting down consumer");
    await kafkaConsumerService.disconnect();
    await app.close();
    process.exit(0);
  };

  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

start().catch((err: unknown) => {
  log.error({ err }, "Fatal error");
  process.exit(1);
});

    await app.listen({ port: config.PORT, host: "0.0.0.0" });
    log.info({ port: config.PORT }, "Consumer HTTP server listening");

    return async () => {
      await kafkaConsumerService.disconnect();
      await app.close();
    };
  },
});
