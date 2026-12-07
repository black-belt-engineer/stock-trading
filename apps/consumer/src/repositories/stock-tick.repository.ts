import type { Pool } from "pg";
import {
  insertTicksStatement,
  MAX_TICKS_PER_INSERT,
  numericOrNull,
  STOCK_TICKS_TABLE,
  type TickToInsert,
} from "@stock-platform/market-store";
import type { SessionBaseline } from "./price-redis.repository.js";

export class StockTickRepository {
  /** The table comes from `apps/consumer/migrations`, run by `migrate()` before this is built. */
  constructor(private readonly db: Pool) {}

  /**
   * Stores `ticks` with one multi-row insert per {@link MAX_TICKS_PER_INSERT} rows; each
   * statement is its own implicit transaction. A tick already stored is skipped (ON CONFLICT),
   * so a batch that is retried after a partial failure inserts only what is missing.
   */
  async insertTicks(ticks: readonly TickToInsert[]): Promise<void> {
    for (let start = 0; start < ticks.length; start += MAX_TICKS_PER_INSERT) {
      const { text, values } = insertTicksStatement(ticks.slice(start, start + MAX_TICKS_PER_INSERT));
      await this.db.query(text, values);
    }
  }

  /**
   * The day values stored before `beforeTimestamp` (epoch ms), for a cold
   * start in Redis: the last price before the session started (the previous
   * close) and open, high, low and volume of the ticks of this session so far.
   * The tick being applied is already in the table, hence "before".
   *
   * `notYetApplied` are the keys of ticks of the same batch that are already in the table but
   * not yet in Redis. They are left out, so the baseline holds exactly the ticks applied before
   * this one, as when every tick was stored and applied on its own.
   */
  async findSessionBaseline(
    symbol: string,
    sessionStart: number,
    beforeTimestamp: number,
    notYetApplied: readonly string[] = [],
  ): Promise<SessionBaseline> {
    const result = await this.db.query(
      `
      SELECT
        (SELECT price FROM ${STOCK_TICKS_TABLE}
          WHERE symbol = $1 AND time < to_timestamp($2 / 1000.0)
            AND NOT (idempotency_key = ANY($4::text[]))
          ORDER BY time DESC LIMIT 1) AS previous_close,
        (SELECT price FROM ${STOCK_TICKS_TABLE}
          WHERE symbol = $1 AND time >= to_timestamp($2 / 1000.0) AND time < to_timestamp($3 / 1000.0)
            AND NOT (idempotency_key = ANY($4::text[]))
          ORDER BY time ASC LIMIT 1) AS open,
        MAX(price) AS high,
        MIN(price) AS low,
        SUM(size) AS volume
      FROM ${STOCK_TICKS_TABLE}
      WHERE symbol = $1 AND time >= to_timestamp($2 / 1000.0) AND time < to_timestamp($3 / 1000.0)
        AND NOT (idempotency_key = ANY($4::text[]))
    `,
      [symbol, sessionStart, beforeTimestamp, notYetApplied],
    );
    const row: unknown = result.rows[0];
    if (typeof row !== "object" || row === null) {
      return { previousClose: null, open: null, high: null, low: null, volume: null };
    }
    return {
      previousClose: numericOrNull(Reflect.get(row, "previous_close")),
      open: numericOrNull(Reflect.get(row, "open")),
      high: numericOrNull(Reflect.get(row, "high")),
      low: numericOrNull(Reflect.get(row, "low")),
      volume: numericOrNull(Reflect.get(row, "volume")),
    };
  }
}
