import { createKafkaWithEnsuredTopic, type Consumer } from "@stock-platform/kafka";
import type { Logger } from "@stock-platform/logger";
import type { AppConfig } from "../config/index.js";
import { parseUserRegistered } from "../models/user-registered.js";
import type { WelcomeService } from "./welcome.service.js";

const RETENTION_MS = String(7 * 24 * 60 * 60 * 1000);
const RECONNECT_DELAY_MS = 30_000;

/**
 * Reads `identity.events` and sends the welcome email for every `user.registered`. The offset is
 * committed only after the email is handled, so a failed send is retried.
 */
export class IdentityEventsConsumer {
  private consumer: Consumer | undefined;
  private reconnectTimer: NodeJS.Timeout | undefined;
  private stopped = false;

  constructor(
    private readonly config: AppConfig,
    private readonly welcome: WelcomeService,
    private readonly log: Logger,
  ) {}

  start(): void {
    void this.connect();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.reconnectTimer);
    await this.consumer?.disconnect();
  }

  private async connect(): Promise<void> {
    const topic = this.config.IDENTITY_EVENTS_TOPIC;
    try {
      const kafka = await createKafkaWithEnsuredTopic({
        clientId: "mailer",
        brokers: this.config.KAFKA_BROKERS,
        topic,
        numPartitions: 3,
        replicationFactor: 1,
        configEntries: [{ name: "retention.ms", value: RETENTION_MS }],
      });
      if (this.stopped) return;

      const consumer = kafka.consumer({ groupId: this.config.IDENTITY_EVENTS_GROUP_ID });
      this.consumer = consumer;
      // kafkajs restarts itself after most errors; when it gives up, start again after a pause.
      consumer.on("consumer.crash", (event) => {
        this.log.error({ err: event.payload.error }, "Kafka consumer crashed");
        if (!event.payload.restart) void this.reconnectLater();
      });

      await consumer.connect();
      // A new consumer group starts at the newest event, so the first start does not email
      // everyone who registered in the last 7 days.
      await consumer.subscribe({ topic, fromBeginning: false });
      await consumer.run({
        autoCommit: false,
        eachMessage: async ({ partition, message }) => {
          const event = parseUserRegistered(message.value?.toString() ?? "");
          if (event !== null) {
            await this.welcome.send(event.userId);
          }
          await consumer.commitOffsets([{ topic, partition, offset: (BigInt(message.offset) + 1n).toString() }]);
        },
      });
      this.log.info({ topic }, "Listening for new registrations");
    } catch (err) {
      this.log.error({ err }, "Could not connect to Kafka, retrying in 30 s");
      await this.reconnectLater();
    }
  }

  private async reconnectLater(): Promise<void> {
    await this.consumer?.disconnect().catch(() => undefined);
    this.consumer = undefined;
    if (this.stopped) return;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => void this.connect(), RECONNECT_DELAY_MS);
  }
}
