import { loadLocalEnv, runService } from "@stock-platform/env";
import { configureLogger, createLogger } from "@stock-platform/logger";
import { loadConfig } from "./config/index.js";
import { buildApp } from "./app.js";

const log = createLogger("sse-service");

loadLocalEnv({ importMetaUrl: import.meta.url, log });

runService({
  name: "SSE service",
  log,
  start: async () => {
    const config = loadConfig();
    configureLogger(log, { level: config.LOG_LEVEL, environment: config.NODE_ENV });

    const app = await buildApp(config, log);
    await app.listen({ port: config.PORT, host: "0.0.0.0" });
    log.info({ port: config.PORT }, "SSE service listening");

    // `app.close()` ends the open streams first (the `preClose` hook in app.ts), so it no longer
    // waits for connected browsers.
    return () => app.close();
  },
});
