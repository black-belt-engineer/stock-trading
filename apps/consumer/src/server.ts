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

    return async () => {
      await kafkaConsumerService.disconnect();
      await app.close();
    };
  },
});
