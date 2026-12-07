import type { PriceEvent } from "@stock-platform/types";

/**
 * The Postgres read model of market data: what the consumer writes and the SSE service reads.
 * The schema itself is the consumer's migrations (`apps/consumer/migrations`); this module holds
 * the names and encodings both sides must agree on, so a change shows up as a compile error in
 * both apps instead of a runtime error in one. `apps/sse-service/src/repositories/
 * market-store.contract.test.ts` runs the SSE queries against the migrated schema.
 */

/** Raw ticks, one row per Kafka message (a hypertable). Written only by the consumer. */
export const STOCK_TICKS_TABLE = "stock_ticks";

/** The 1-minute continuous aggregate of {@link STOCK_TICKS_TABLE} (ADR-003). Read by the SSE service. */
export const CANDLES_1M_VIEW = "candles_1m";

export type TradeSide = PriceEvent["side"];

/** `stock_ticks.side` is a SMALLINT: 1 is a buy, -1 a sell. */
export function sideToStored(side: TradeSide): 1 | -1 {
  return side === "buy" ? 1 : -1;
}

/** Reads `stock_ticks.side` back; anything other than 1 or -1 (old rows have NULL) is `null`. */
export function sideFromStored(value: unknown): TradeSide | null {
  if (value === 1) return "buy";
  if (value === -1) return "sell";
  return null;
}

/**
 * A numeric column as `pg` returns it: DOUBLE PRECISION (`price`) as a number, NUMERIC (`size`,
 * and any `sum` of it) as a string. `null` for NULL or anything not finite.
 */
export function numericOrNull(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/**
 * Inserts one tick. `$1` is the event time in epoch ms. A repeated delivery of the same Kafka
 * message (same idempotency key and time) is a no-op.
 */
export const INSERT_TICK_SQL = `
  INSERT INTO ${STOCK_TICKS_TABLE} (time, symbol, price, size, side, idempotency_key, source)
  VALUES (to_timestamp($1 / 1000.0), $2, $3, $4, $5, $6, $7)
  ON CONFLICT (idempotency_key, time) DO NOTHING
`;

/** The parameters of {@link INSERT_TICK_SQL}, in order. */
export function insertTickValues(event: PriceEvent, idempotencyKey: string): unknown[] {
  return [
    event.timestamp,
    event.symbol,
    event.price,
    event.size,
    sideToStored(event.side),
    idempotencyKey,
    event.source,
  ];
}
