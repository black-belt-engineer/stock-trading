import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { runMigrations } from "@stock-platform/db";
import { insertTicksStatement } from "@stock-platform/market-store";
import type { PriceEvent } from "@stock-platform/types";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { CandleWindow } from "../models/candles.js";
import { CandleRepository } from "./candle.repository.js";
import { TickRepository } from "./tick.repository.js";

/**
 * Contract between the consumer (writer) and this service (reader) of the market tables.
 * It creates a scratch database, runs the consumer's own migrations, writes ticks with the
 * consumer's batch insert statement from `@stock-platform/market-store`, and reads them back through
 * this service's repositories. A change on either side that breaks the other fails here.
 *
 * Needs a TimescaleDB server: `CONTRACT_DATABASE_URL` is a URL to it with the right to create
 * databases (the compose Postgres works: `postgresql://stockuser:stockpass@localhost:5432/postgres`).
 * Skipped without it. Run with `pnpm --filter @stock-platform/sse-service test:contract`.
 */
const ADMIN_URL = process.env["CONTRACT_DATABASE_URL"];

const CONSUMER_MIGRATIONS = fileURLToPath(new URL("../../../consumer/migrations/", import.meta.url));

const MINUTE = 60_000;
const SYMBOL = "CNTR";

function tick(timestamp: number, price: number, size: number, side: PriceEvent["side"]): PriceEvent {
  return {
    symbol: SYMBOL,
    name: "Contract Test",
    price,
    previousPrice: price,
    changePercent: 0,
    volume: size,
    timestamp,
    source: "fake",
    size,
    side,
    exchange: "TEST",
    conditions: [],
  };
}

function urlFor(database: string, base: string): string {
  const url = new URL(base);
  url.pathname = `/${database}`;
  return url.toString();
}

function fixedWindow(from: number, to: number, widthMs: number): CandleWindow {
  const starts: number[] = [];
  for (let start = from; start < to; start += widthMs) starts.push(start);
  return { bucketing: { kind: "fixed", widthMs }, starts, ends: starts.map((s) => s + widthMs), from, to };
}

describe.skipIf(ADMIN_URL === undefined)("market store contract (consumer → SSE service)", () => {
  const database = `contract_${randomBytes(6).toString("hex")}`;
  let admin: pg.Pool | undefined;
  let pool: pg.Pool | undefined;

  // A recent minute on a 5-minute edge, so 1m and 5m buckets line up and retention keeps it.
  const t0 = Math.floor((Date.now() - 60 * MINUTE) / (5 * MINUTE)) * (5 * MINUTE);
  const firstTick = tick(t0, 10.25, 100, "buy");
  const ticks = [
    firstTick,
    tick(t0 + 10_000, 12.5, 50, "sell"),
    tick(t0 + 20_000, 11.75, 25, "buy"),
    tick(t0 + MINUTE, 13.1, 10, "buy"),
  ];

  function db(): pg.Pool {
    if (!pool) throw new Error("The contract database was not set up");
    return pool;
  }

  beforeAll(async () => {
    if (ADMIN_URL === undefined) return;
    admin = new pg.Pool({ connectionString: ADMIN_URL, max: 1 });
    await admin.query(`CREATE DATABASE ${database}`);
    pool = new pg.Pool({ connectionString: urlFor(database, ADMIN_URL), max: 4 });
    await runMigrations(pool, { dir: CONSUMER_MIGRATIONS, table: "consumer_schema_migrations" });
    // One statement, as the consumer writes a batch. The last row repeats the first delivery
    // within the same statement: the insert must ignore it.
    const rows = [...ticks, firstTick].map((event) => ({ event, idempotencyKey: `${event.symbol}:${event.timestamp}` }));
    const { text, values } = insertTicksStatement(rows);
    await pool.query(text, values);
  }, 60_000);

  afterAll(async () => {
    await pool?.end();
    await admin?.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
    await admin?.end();
  });

  const range = (): { from: Date; to: Date } => ({ from: new Date(t0), to: new Date(t0 + 5 * MINUTE) });

  it("counts every tick once", async () => {
    await expect(new TickRepository(db()).countInRange(SYMBOL, range())).resolves.toBe(4);
  });

  it("pages ticks newest first with the stored price, size and side", async () => {
    const repository = new TickRepository(db());
    const first = await repository.findPage(SYMBOL, range(), 2, null);
    expect(first.map((row) => [row.price, row.size, row.side])).toEqual([
      [13.1, 10, "buy"],
      [11.75, 25, "buy"],
    ]);
    expect(first[0]?.time).toBe(new Date(t0 + MINUTE).toISOString());
    const after = first.at(-1)?.cursor ?? null;
    const second = await repository.findPage(SYMBOL, range(), 2, after);
    expect(second.map((row) => [row.price, row.size, row.side])).toEqual([
      [12.5, 50, "sell"],
      [10.25, 100, "buy"],
    ]);
  });

  it("streams ticks oldest first", async () => {
    const prices: (number | null)[] = [];
    for await (const batch of new TickRepository(db()).streamRange(SYMBOL, range(), 100)) {
      prices.push(...batch.map((row) => row.price));
    }
    expect(prices).toEqual([10.25, 12.5, 11.75, 13.1]);
  });

  it("reads 1-minute candles from the aggregate", async () => {
    const rows = await new CandleRepository(db()).aggregate(SYMBOL, fixedWindow(t0, t0 + 2 * MINUTE, MINUTE));
    expect(rows).toEqual([
      { start: t0, lastTrade: t0 + 20_000, open: 10.25, high: 12.5, low: 10.25, close: 11.75, volume: 175 },
      { start: t0 + MINUTE, lastTrade: t0 + MINUTE, open: 13.1, high: 13.1, low: 13.1, close: 13.1, volume: 10 },
    ]);
  });

  it("rolls 1-minute rows up into wider candles", async () => {
    const rows = await new CandleRepository(db()).aggregate(SYMBOL, fixedWindow(t0, t0 + 5 * MINUTE, 5 * MINUTE));
    expect(rows).toEqual([{ start: t0, lastTrade: t0 + MINUTE, open: 10.25, high: 13.1, low: 10.25, close: 13.1, volume: 185 }]);
  });

  it("finds the last close before a bucket edge", async () => {
    await expect(new CandleRepository(db()).lastPriceBefore(SYMBOL, t0 + MINUTE)).resolves.toBe(11.75);
    await expect(new CandleRepository(db()).lastPriceBefore(SYMBOL, t0)).resolves.toBeNull();
  });
});
