import { loadLocalEnv, runService } from "@stock-platform/env";
import { configureLogger, createLogger } from "@stock-platform/logger";
import { loadConfig } from "./config/index.js";
import { buildApp } from "./app.js";

const log = createLogger("portfolio");

loadLocalEnv({ importMetaUrl: import.meta.url, log });

runService({
  name: "portfolio service",
  log,
  start: async () => {
    const config = loadConfig();
    configureLogger(log, { level: config.LOG_LEVEL, environment: config.NODE_ENV });

    const app = await buildApp(config, log);
    await app.listen({ port: config.PORT, host: "0.0.0.0" });
    log.info({ port: config.PORT }, "portfolio service listening");

    return () => app.close();
  },
});
