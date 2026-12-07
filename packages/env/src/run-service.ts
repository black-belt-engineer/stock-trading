import { registerShutdownHandlers } from "./shutdown.js";

/** The part of a logger `runService` needs. */
export type ServiceLog = {
  info: (obj: object, message: string) => void;
  error: (obj: object, message: string) => void;
};

/** Stops what `start` started. Called once, on the first SIGTERM or SIGINT. */
export type StopService = () => Promise<void>;

export type RunServiceOptions = {
  /** Used in the log lines, for example `"portfolio"`. */
  name: string;
  log: ServiceLog;
  /** Builds and starts the service; resolves to the function that stops it. */
  start: () => Promise<StopService>;
};

/**
 * The process lifecycle shared by every Node service:
 * - an uncaught exception or unhandled rejection is logged and exits with code 1;
 * - a failing `start` is logged as fatal and exits with code 1;
 * - the first SIGTERM or SIGINT runs `stop` once (a second signal does nothing), then exits 0;
 *   a failing `stop` is logged and exits with code 1.
 */
export function runService(options: RunServiceOptions): void {
  const { name, log, start } = options;

  process.on("uncaughtException", (err) => {
    log.error({ err }, "Uncaught exception");
    process.exit(1);
  });
  process.on("unhandledRejection", (reason) => {
    log.error({ reason }, "Unhandled rejection");
    process.exit(1);
  });

  start()
    .then((stop) => {
      registerShutdownHandlers({
        onShutdown: async (signal) => {
          log.info({ signal }, `Shutting down ${name}`);
          try {
            await stop();
          } catch (err) {
            log.error({ err }, `${name} did not shut down cleanly`);
            process.exit(1);
          }
          process.exit(0);
        },
      });
    })
    .catch((err: unknown) => {
      log.error({ err }, "Fatal error");
      process.exit(1);
    });
}
