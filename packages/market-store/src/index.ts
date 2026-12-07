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

/** A tick to store and the Kafka record key it arrived with. */
export type TickToInsert = {
  event: PriceEvent;
  idempotencyKey: string;
};

/** Values per row of {@link insertTicksStatement}. Postgres allows 65,535 parameters a statement. */
const PARAMS_PER_ROW = 7;

/** The most rows one statement may hold, well under the parameter limit. */
export const MAX_TICKS_PER_INSERT = 1_000;

/**
 * One multi-row insert for `ticks` (1 to {@link MAX_TICKS_PER_INSERT}). The time is the event
 * time in epoch ms. A tick already stored, or repeated within `ticks` (a duplicate Kafka
 * delivery), is skipped: `ON CONFLICT DO NOTHING` also covers rows of the same statement.
 */
export function insertTicksStatement(ticks: readonly TickToInsert[]): { text: string; values: unknown[] } {
  if (ticks.length === 0 || ticks.length > MAX_TICKS_PER_INSERT) {
    throw new RangeError(`insertTicksStatement takes 1 to ${MAX_TICKS_PER_INSERT} ticks, got ${ticks.length}`);
  }
  const values: unknown[] = [];
  const rows: string[] = [];
  ticks.forEach(({ event, idempotencyKey }, index) => {
    const p = index * PARAMS_PER_ROW;
    rows.push(`(to_timestamp($${p + 1} / 1000.0), $${p + 2}, $${p + 3}, $${p + 4}, $${p + 5}, $${p + 6}, $${p + 7})`);
    values.push(
      event.timestamp,
      event.symbol,
      event.price,
      event.size,
      sideToStored(event.side),
      idempotencyKey,
      event.source,
    );
  });
  const text = `
    INSERT INTO ${STOCK_TICKS_TABLE} (time, symbol, price, size, side, idempotency_key, source)
    VALUES ${rows.join(",\n           ")}
    ON CONFLICT (idempotency_key, time) DO NOTHING
  `;
  return { text, values };
}
