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

    await app.listen({ port: config.PORT, host: "0.0.0.0" });
    log.info({ port: config.PORT }, "Consumer HTTP server listening");

    return async () => {
      await kafkaConsumerService.disconnect();
      await app.close();
    };
  },
});
