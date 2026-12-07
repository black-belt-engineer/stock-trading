import type { FastifyPluginAsync } from "fastify";
import fp from "fastify-plugin";
import { isAppError, RateLimitedError } from "./errors.js";

/** The part of a logger the handler needs, so this package does not depend on pino. */
export type ErrorLog = {
  error: (obj: object, message: string) => void;
};

export type ErrorHandlerOptions = {
  log: ErrorLog;
};

/** The body every service sends for an error. */
export type ErrorBody = {
  error: string;
  code: string;
};

export type ErrorResponse = {
  statusCode: number;
  body: ErrorBody;
  headers: Record<string, string>;
};

function hasValidation(error: unknown): boolean {
  return error instanceof Error && "validation" in error && Boolean(error.validation);
}

/** A 4xx that Fastify itself raised (bad JSON, body too large, wrong content type…). */
function clientStatusOf(error: unknown): number | null {
  if (!(error instanceof Error) || !("statusCode" in error)) return null;
  const status = error.statusCode;
  return typeof status === "number" && status >= 400 && status < 500 ? status : null;
}

function codeOf(error: Error): string {
  return "code" in error && typeof error.code === "string" ? error.code : "BAD_REQUEST";
}

/**
 * Maps any thrown value to the response the services send. `null` means "unexpected": the
 * caller logs it and answers 500 without leaking the message.
 */
export function errorResponseOf(error: unknown): ErrorResponse | null {
  if (isAppError(error)) {
    const headers: Record<string, string> =
      error instanceof RateLimitedError ? { "retry-after": String(error.retryAfterSeconds) } : {};
    return { statusCode: error.statusCode, body: { error: error.message, code: error.code }, headers };
  }
  if (error instanceof Error && hasValidation(error)) {
    return { statusCode: 400, body: { error: error.message, code: "VALIDATION_ERROR" }, headers: {} };
  }
  const clientStatus = clientStatusOf(error);
  if (error instanceof Error && clientStatus !== null) {
    return { statusCode: clientStatus, body: { error: error.message, code: codeOf(error) }, headers: {} };
  }
  return null;
}

const INTERNAL: ErrorBody = { error: "Internal Server Error", code: "INTERNAL_ERROR" };

const errorHandlerImpl: FastifyPluginAsync<ErrorHandlerOptions> = async (fastify, opts) => {
  fastify.setErrorHandler((error, _request, reply) => {
    const response = errorResponseOf(error);
    if (response === null) {
      opts.log.error({ err: error }, "Unhandled error");
      return reply.code(500).send(INTERNAL);
    }
    return reply.code(response.statusCode).headers(response.headers).send(response.body);
  });
};

/**
 * The one error handler of every service: `AppError` → its status and code (with `Retry-After`
 * for {@link RateLimitedError}), schema validation → 400, other 4xx raised by Fastify → that
 * status, anything else → a logged 500. Wrapped with fastify-plugin so it sets the root handler;
 * register it before the routes.
 */
export const errorHandlerPlugin = fp(errorHandlerImpl, { name: "error-handler" });
