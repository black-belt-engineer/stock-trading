/**
 * Metrics and traces for a Node service, with OpenTelemetry. It wraps the libraries the
 * services already use, so the services themselves contain no telemetry code. The images load
 * it before the app: `node --import @stock-platform/telemetry dist/index.js`.
 *
 * Settings are OpenTelemetry's own environment variables (infra/k8s/base/kustomization.yaml).
 * Without them, as in development, nothing starts.
 */
import { register } from "node:module";
import { FastifyOtelInstrumentation } from "@fastify/otel";
import { HttpInstrumentation } from "@opentelemetry/instrumentation-http";
import { IORedisInstrumentation } from "@opentelemetry/instrumentation-ioredis";
import { KafkaJsInstrumentation } from "@opentelemetry/instrumentation-kafkajs";
import { PgInstrumentation } from "@opentelemetry/instrumentation-pg";
import { PinoInstrumentation } from "@opentelemetry/instrumentation-pino";
import { RuntimeNodeInstrumentation } from "@opentelemetry/instrumentation-runtime-node";
import { UndiciInstrumentation } from "@opentelemetry/instrumentation-undici";
import { NodeSDK } from "@opentelemetry/sdk-node";

/** Health probes are noise; a price stream stays open for minutes and would spoil the response times. */
function isIgnored(url: string): boolean {
  return url.startsWith("/health") || url.startsWith("/stream");
}

if (process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT) {
  // The services are ES modules. This hook lets OpenTelemetry wrap a library when it is imported.
  register("@opentelemetry/instrumentation/hook.mjs", import.meta.url);

  new NodeSDK({
    instrumentations: [
      // Incoming requests: count, errors, duration.
      new HttpInstrumentation({ ignoreIncomingRequestHook: (request) => isIgnored(request.url ?? "") }),
      // Adds the route (`/quotes/:symbol`) to them. One span per request, none per hook.
      new FastifyOtelInstrumentation({
        registerOnInitialization: true,
        instrumentHooks: false,
        instrumentHandler: false,
      }),
      // Outgoing requests: fetch, and the bff's proxy.
      new UndiciInstrumentation(),
      new KafkaJsInstrumentation(),
      new PgInstrumentation(),
      new IORedisInstrumentation(),
      // Adds trace_id to what is logged during a request or message. Logs still go to stdout only.
      new PinoInstrumentation({ disableLogSending: true }),
      // Event loop delay, heap and garbage collection.
      new RuntimeNodeInstrumentation(),
    ],
  }).start();
}
