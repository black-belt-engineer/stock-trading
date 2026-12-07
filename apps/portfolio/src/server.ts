import { loadLocalEnv } from "@stock-platform/env";
import { configureLogger, createLogger } from "@stock-platform/logger";
import { loadConfig } from "./config/index.js";
import { buildApp } from "./app.js";

const log = createLogger("portfolio");

loadLocalEnv({ importMetaUrl: import.meta.url, log });

async function start(): Promise<void> {
  const config = loadConfig();
  configureLogger(log, { level: config.LOG_LEVEL, environment: config.NODE_ENV });

  const app = await buildApp(config, log);

  await app.listen({ port: config.PORT, host: "0.0.0.0" });
  log.info({ port: config.PORT }, "portfolio service listening");

  const shutdown = async (signal: NodeJS.Signals): Promise<void> => {
    log.info({ signal }, "Shutting down portfolio service");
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

process.on("uncaughtException", (err) => {
  log.error({ err }, "Uncaught exception");
  process.exit(1);
});

process.on("unhandledRejection", (reason) => {
  log.error({ reason }, "Unhandled rejection");
  process.exit(1);
});
