import { errorHandlerPlugin } from "@stock-platform/errors";
import type { Logger } from "@stock-platform/logger";
import { redisPlugin } from "@stock-platform/redis";
import Fastify, { type FastifyInstance } from "fastify";
import type { AppConfig } from "./config/index.js";
import { healthRoutes } from "./routes/health.routes.js";
import { IdentityEventsConsumer } from "./services/identity-events.consumer.js";
import { KeycloakUsers } from "./services/keycloak-users.js";
import { createMailTransport } from "./services/mail-transport.js";
import { WelcomeService } from "./services/welcome.service.js";

export async function buildApp(config: AppConfig, log: Logger): Promise<FastifyInstance> {
  const app = Fastify({ logger: false });
  await app.register(errorHandlerPlugin, { log });
  await app.register(redisPlugin, { url: config.REDIS_URL });
  await app.register(healthRoutes);

  if (!config.SMTP_USER || !config.SMTP_PASS || !config.MAIL_FROM || !config.KC_MAILER_CLIENT_SECRET) {
    log.warn("Welcome emails are off: set SMTP_USER, SMTP_PASS, MAIL_FROM and KC_MAILER_CLIENT_SECRET in .env.local");
    return app;
  }

  const transport = createMailTransport(config, log);
  const welcomeService = new WelcomeService(app.redis, new KeycloakUsers(config), transport, config, log);
  const consumer = new IdentityEventsConsumer(config, welcomeService, log);
  consumer.start();

  app.addHook("onClose", async () => {
    await consumer.stop();
  });

  return app;
}
