import type { Logger } from "@stock-platform/logger";
import type { Redis } from "ioredis";
import type { AppConfig } from "../config/index.js";
import type { KeycloakUsers } from "./keycloak-users.js";
import type { MailTransport } from "./mail-transport.js";
import { renderWelcomeEmail } from "./welcome-template.js";

const SENT_MARK_TTL_SECONDS = 30 * 24 * 60 * 60;

/** The SMTP server refused the address for good (a 5xx reply to the recipient): retrying cannot help. */
export function isPermanentRecipientError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  return Reflect.get(error, "code") === "EENVELOPE" && Reflect.get(error, "permanent") === true;
}

export class WelcomeService {
  constructor(
    private readonly redis: Redis,
    private readonly users: KeycloakUsers,
    private readonly transport: MailTransport,
    private readonly config: AppConfig,
    private readonly log: Logger,
  ) {}

  /**
   * Sends the welcome email once per user. A Redis key marks the user as handled, so a replayed
   * Kafka event sends nothing.
   *
   * Throws when the email could not be sent but may succeed later (Brevo or Keycloak down, wrong
   * SMTP password). The consumer then does not commit the Kafka offset, so the event comes again.
   */
  async send(userId: string): Promise<void> {
    const sentKey = `mailer:welcome:${userId}`;
    const firstTime = await this.redis.set(sentKey, "1", "EX", SENT_MARK_TTL_SECONDS, "NX");
    if (firstTime !== "OK") {
      this.log.info({ userId }, "Welcome email already sent");
      return;
    }

    try {
      const user = await this.users.find(userId);
      if (user === null) {
        this.log.info({ userId }, "User deleted before the welcome email went out");
        return;
      }

      await this.transport.sendMail({
        from: this.config.MAIL_FROM,
        to: user.email,
        ...renderWelcomeEmail({ name: user.name, appUrl: this.config.APP_URL }),
      });
      this.log.info({ userId }, "Welcome email sent");
    } catch (error) {
      if (isPermanentRecipientError(error)) {
        this.log.warn({ err: error, userId }, "Email address refused, welcome email not sent");
        return;
      }
      // Remove the mark so the retry can send it.
      await this.redis.del(sentKey);
      throw error;
    }
  }
}
