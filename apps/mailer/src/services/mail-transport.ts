import type { Logger } from "@stock-platform/logger";
import { createTransport } from "nodemailer";
import type { AppConfig } from "../config/index.js";

export function createMailTransport(config: AppConfig, log: Logger) {
  const transport = createTransport({
    host: config.SMTP_HOST,
    port: config.SMTP_PORT,
    secure: config.SMTP_PORT === 465, // 465 uses TLS from the start, 587 upgrades with STARTTLS
    auth: { user: config.SMTP_USER, pass: config.SMTP_PASS },
  });

  // Shows wrong credentials in the log at start-up instead of at the first registration.
  transport
    .verify()
    .then(() => log.info("SMTP credentials accepted"))
    .catch((err: unknown) => log.error({ err }, "SMTP check failed"));

  return transport;
}

export type MailTransport = ReturnType<typeof createMailTransport>;
