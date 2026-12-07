import { sessionIdFor, sessionStartFor } from "@stock-platform/symbols";
import type { ConsumedTick } from "../models/consumed-message.js";
import type { ApplyTickResult, PriceRedisRepository } from "../repositories/price-redis.repository.js";
import type { StockTickRepository } from "../repositories/stock-tick.repository.js";

/** Called after each tick reached Redis, in batch order. The Kafka offset may be resolved then. */
export type TickApplied = (tick: ConsumedTick, result: ApplyTickResult) => Promise<void>;

export class MarketDataService {
  constructor(
    private readonly stockTickRepository: Pick<StockTickRepository, "insertTicks" | "findSessionBaseline">,
    private readonly priceRedisRepository: Pick<PriceRedisRepository, "applyTick">,
  ) {}

  /**
   * Persists one Kafka batch of a partition, in order:
   * 1. Postgres: every tick in one multi-row insert per 1,000 (idempotent on the message key).
   *    Every tick is stored, also one that arrives after a newer one.
   * 2. Redis: day values, sparkline and stream entry, one atomic step per tick, in batch order
   *    (idempotent on the message key). The session comes from the event time. `onApplied`
   *    runs after each one.
   *
   * Throws on the first failure. Ticks before it have been reported to `onApplied`, so the
   * caller can commit them; the rest are retried with the batch.
   */
  async persistBatch(ticks: readonly ConsumedTick[], onApplied: TickApplied): Promise<void> {
    if (ticks.length === 0) return;
    await this.stockTickRepository.insertTicks(ticks);

    for (const [index, tick] of ticks.entries()) {
      const { event, idempotencyKey } = tick;
      const sessionId = sessionIdFor(event.timestamp, event.exchange);
      const result = await this.priceRedisRepository.applyTick({ event, sessionId }, idempotencyKey, () =>
        this.stockTickRepository.findSessionBaseline(
          event.symbol,
          sessionStartFor(event.timestamp, event.exchange),
          event.timestamp,
          pendingKeysOf(ticks, index, event.symbol),
        ),
      );
      await onApplied(tick, result);
    }
  }
}

/** Keys of the ticks of `symbol` after `index`: stored in Postgres, not yet in Redis. */
function pendingKeysOf(ticks: readonly ConsumedTick[], index: number, symbol: string): string[] {
  return ticks
    .slice(index + 1)
    .filter((tick) => tick.event.symbol === symbol)
    .map((tick) => tick.idempotencyKey);
}
