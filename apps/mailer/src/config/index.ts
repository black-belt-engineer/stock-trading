import { Type, type Static } from "@sinclair/typebox";
import { parseEnv } from "@stock-platform/env";

const schema = Type.Object({
  REDIS_URL: Type.String({ minLength: 1 }),
  KAFKA_BROKERS: Type.String({ minLength: 1, default: "localhost:9092" }),
  IDENTITY_EVENTS_TOPIC: Type.String({ default: "identity.events" }),
  IDENTITY_EVENTS_GROUP_ID: Type.String({ default: "mailer-welcome" }),
  KEYCLOAK_INTERNAL_URL: Type.String({ default: "http://localhost:8180/realms/stock-platform" }),
  KC_MAILER_CLIENT_ID: Type.String({ default: "stock-mailer" }),
  KC_MAILER_CLIENT_SECRET: Type.String({ default: "" }),
  SMTP_HOST: Type.String({ default: "smtp-relay.brevo.com" }),
  SMTP_PORT: Type.Integer({ minimum: 1, default: 587 }),
  SMTP_USER: Type.String({ default: "" }),
  SMTP_PASS: Type.String({ default: "" }),
  MAIL_FROM: Type.String({ default: "" }),
  APP_URL: Type.String({ default: "http://localhost:5173" }),
  PORT: Type.Integer({ minimum: 1, default: 3007 }),
  LOG_LEVEL: Type.String({ default: "info" }),
  NODE_ENV: Type.String({ default: "development" }),
});

export type AppConfig = Static<typeof schema>;

let cached: AppConfig | undefined;

export function loadConfig(): AppConfig {
  if (!cached) {
    cached = parseEnv(schema);
  }
  return cached;
}
