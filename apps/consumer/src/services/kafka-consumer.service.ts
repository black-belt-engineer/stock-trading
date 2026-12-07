import { createKafkaWithEnsuredTopic, PRICE_TOPIC_CONFIG_ENTRIES, type Consumer } from "@stock-platform/kafka";
import {
  parseJson,
  priceEventMessageKey,
  PriceEventSchema,
  type PriceEvent,
} from "@stock-platform/types";
import type { Logger } from "@stock-platform/logger";
import type { AppConfig } from "../config/index.js";
import type { ConsumedTick } from "../models/consumed-message.js";

/** The raw record fields {@link decodeBatch} reads. */
export type RawRecord = {
  offset: string;
  key: Buffer | null;
  value: Buffer | null;
};

export type DecodedBatch = {
  /** The valid records before the first invalid one, in offset order. */
  ticks: ConsumedTick[];
  /** Why the record after `ticks` cannot be processed, or `null` when every record is valid. */
  failure: Error | null;
};

/**
 * Decodes the records of one batch in order and stops at the first one that is empty, has no
 * key, does not parse as a {@link PriceEvent}, or whose key does not match its payload. The
 * records before it are still processed and committed; the batch then fails at that record, as
 * `eachMessage` used to.
 */
export function decodeBatch(topic: string, partition: number, records: readonly RawRecord[]): DecodedBatch {
  const ticks: ConsumedTick[] = [];
  for (const record of records) {
    const at = `${topic}:${partition}:${record.offset}`;
    if (!record.value) {
      return { ticks, failure: new Error(`Empty message at ${at}`) };
    }
    const idempotencyKey = record.key?.toString();
    if (!idempotencyKey) {
      return { ticks, failure: new Error(`Missing message key at ${at}`) };
    }
    const event = parseJson(PriceEventSchema, record.value.toString());
    if (!event) {
      return { ticks, failure: new Error(`Malformed price event at ${at}`) };
    }
    const expectedKey = priceEventMessageKey(event);
    if (idempotencyKey !== expectedKey) {
      return {
        ticks,
        failure: new Error(`Message key "${idempotencyKey}" does not match payload key "${expectedKey}" at ${at}`),
      };
    }
    ticks.push({ event, idempotencyKey, offset: record.offset });
  }
  return { ticks, failure: null };
}

/**
 * Persists the decoded ticks of one batch; must call `applied` after each one, in order, so its
 * offset can be committed even when a later tick fails.
 */
export type BatchHandler = (ticks: readonly ConsumedTick[], applied: (tick: ConsumedTick) => Promise<void>) => Promise<void>;

export class KafkaConsumerService {
  private consumer: Consumer | undefined;

  constructor(
    private readonly config: AppConfig,
    private readonly log: Logger,
  ) {}

  async connect(): Promise<Consumer> {
    const kafka = await createKafkaWithEnsuredTopic({
      clientId: this.config.KAFKA_CLIENT_ID,
      brokers: this.config.KAFKA_BROKERS,
      topic: this.config.KAFKA_TOPIC,
      numPartitions: this.config.KAFKA_TOPIC_PARTITIONS,
      replicationFactor: this.config.KAFKA_REPLICATION_FACTOR,
      configEntries: PRICE_TOPIC_CONFIG_ENTRIES,
    });

    const consumer = kafka.consumer({ groupId: this.config.KAFKA_GROUP_ID });
    await consumer.connect();
    this.consumer = consumer;

    consumer.on("consumer.crash", (ev) => {
      this.log.error({ ev }, "Kafka consumer crashed");
    });

    this.log.info(
      { topic: this.config.KAFKA_TOPIC, groupId: this.config.KAFKA_GROUP_ID },
      "Kafka consumer connected",
    );

    return consumer;
  }

  /**
   * Runs `onBatch` for each fetched batch of a partition. Offsets are committed by hand once per
   * batch, after the batch, never before its ticks are in Postgres and Redis (at least once).
   * When the batch fails part-way, the offsets of the ticks applied before the failure are
   * committed first, then the error goes to KafkaJS, which retries the rest of the batch.
   */
  async subscribeAndRun(consumer: Consumer, onBatch: BatchHandler): Promise<void> {
    await consumer.subscribe({ topic: this.config.KAFKA_TOPIC, fromBeginning: false });

    await consumer.run({
      autoCommit: false,
      eachBatchAutoResolve: false,
      eachBatch: async ({ batch, resolveOffset, heartbeat }) => {
        const { topic, partition } = batch;
        const { ticks, failure } = decodeBatch(topic, partition, batch.messages);
        if (failure) {
          this.log.error({ topic, partition, err: failure }, "Invalid message in batch");
        }

        let lastApplied: string | undefined;
        try {
          await onBatch(ticks, async (tick) => {
            resolveOffset(tick.offset);
            lastApplied = tick.offset;
            // Ignored by KafkaJS until heartbeatInterval has passed, so cheap per tick.
            await heartbeat();
          });
        } finally {
          if (lastApplied !== undefined) {
            await consumer.commitOffsets([{ topic, partition, offset: (BigInt(lastApplied) + 1n).toString() }]);
          }
        }

        if (failure) throw failure;
      },
    });
  }

  async disconnect(): Promise<void> {
    if (this.consumer) {
      await this.consumer.disconnect();
    }
  }
}
