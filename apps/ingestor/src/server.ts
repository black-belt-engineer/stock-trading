import { loadLocalEnv, runService } from "@stock-platform/env";
import { configureLogger, createLogger } from "@stock-platform/logger";
import { loadConfig } from "./config/index.js";
import { buildApp } from "./app.js";

const log = createLogger("ingestor");

loadLocalEnv({ importMetaUrl: import.meta.url, log });

runService({
  name: "ingestor",
  log,
  start: async () => {
    const config = loadConfig();
    configureLogger(log, { level: config.LOG_LEVEL, environment: config.NODE_ENV });

    const { app, ingestionService, kafkaProducer } = await buildApp(config, log);

    ingestionService.start();

    await app.listen({ port: config.PORT, host: "0.0.0.0" });
    log.info({ port: config.PORT }, "HTTP server listening");

    return async () => {
      await ingestionService.stop();
      await app.close();
      await kafkaProducer.disconnect();
      log.info("HTTP server closed");
    };
  },
});
