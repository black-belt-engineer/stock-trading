import pino from "pino";
import type { Logger } from "pino";

export type CreateLoggerOptions = {
  level?: string;
  environment?: string;
};

export function createLogger(name: string, options: CreateLoggerOptions = {}): Logger {
  return pino({
    name,
    level: options.level ?? "info",
    ...(options.environment ? { base: { env: options.environment } } : {}),
  });
}

/**
 * Applies the app's config to a logger made before the config could be loaded, so one
 * process keeps one logger. Call it once: setBindings adds fields and never replaces them.
 */
export function configureLogger(log: Logger, options: CreateLoggerOptions): void {
  if (options.level) log.level = options.level;
  if (options.environment) log.setBindings({ env: options.environment });
}

export type { Logger };
