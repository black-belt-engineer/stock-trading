import type { PriceEvent } from "@stock-platform/types";
import { describe, expect, it, vi } from "vitest";
import type { ConsumedTick } from "../models/consumed-message.js";
import type { ApplyTickResult, SessionBaseline, SessionTick } from "../repositories/price-redis.repository.js";
import { MarketDataService } from "./market-data.service.js";

function tick(symbol: string, timestamp: number, offset: string): ConsumedTick {
  const event: PriceEvent = {
    symbol,
    name: symbol,
    price: 10,
    previousPrice: 10,
    changePercent: 0,
    volume: 1,
    timestamp,
    source: "fake",
    size: 1,
    side: "buy",
    exchange: "XNAS",
    conditions: [],
  };
  return { event, idempotencyKey: `${symbol}:${timestamp}`, offset };
}

const EMPTY_BASELINE: SessionBaseline = { previousClose: null, open: null, high: null, low: null, volume: null };

type Calls = string[];

function fakes(calls: Calls, options: { failAt?: string; coldSymbols?: string[] } = {}) {
  const baselines: { key: string; notYetApplied: readonly string[] }[] = [];
  const store = {
    insertTicks: vi.fn(async (ticks: readonly { idempotencyKey: string }[]) => {
      calls.push(`pg:${ticks.map((t) => t.idempotencyKey).join(",")}`);
    }),
    findSessionBaseline: vi.fn(
      async (_symbol: string, _sessionStart: number, _before: number, _notYetApplied: readonly string[] = []) =>
        EMPTY_BASELINE,
    ),
  };
  const redis = {
    applyTick: async (
      sessionTick: SessionTick,
      key: string,
      loadBaseline: () => Promise<SessionBaseline>,
    ): Promise<ApplyTickResult> => {
      if (key === options.failAt) throw new Error("Redis is down");
      if (options.coldSymbols?.includes(sessionTick.event.symbol)) {
        await loadBaseline();
        baselines.push({ key, notYetApplied: store.findSessionBaseline.mock.lastCall?.[3] ?? [] });
      }
      calls.push(`redis:${key}`);
      return "applied";
    },
  };
  return { store, redis, baselines };
}

describe("MarketDataService.persistBatch", () => {
  it("stores the batch in one insert, then applies each tick in order", async () => {
    const calls: Calls = [];
    const { store, redis } = fakes(calls);
    const service = new MarketDataService(store, redis);
    const batch = [tick("AAPL", 1, "10"), tick("MSFT", 2, "11"), tick("AAPL", 3, "12")];

    await service.persistBatch(batch, async (t) => {
      calls.push(`applied:${t.offset}`);
    });

    expect(calls).toEqual([
      "pg:AAPL:1,MSFT:2,AAPL:3",
      "redis:AAPL:1",
      "applied:10",
      "redis:MSFT:2",
      "applied:11",
      "redis:AAPL:3",
      "applied:12",
    ]);
  });

  it("leaves the batch's later ticks of the same symbol out of a cold-start baseline", async () => {
    const calls: Calls = [];
    const { store, redis, baselines } = fakes(calls, { coldSymbols: ["AAPL"] });
    const service = new MarketDataService(store, redis);
    const batch = [tick("AAPL", 1, "10"), tick("MSFT", 2, "11"), tick("AAPL", 3, "12"), tick("AAPL", 4, "13")];

    await service.persistBatch(batch, async () => undefined);

    expect(baselines).toEqual([
      { key: "AAPL:1", notYetApplied: ["AAPL:3", "AAPL:4"] },
      { key: "AAPL:3", notYetApplied: ["AAPL:4"] },
      { key: "AAPL:4", notYetApplied: [] },
    ]);
  });

  it("reports the ticks applied before a failure, then throws", async () => {
    const calls: Calls = [];
    const { store, redis } = fakes(calls, { failAt: "AAPL:3" });
    const service = new MarketDataService(store, redis);
    const applied: string[] = [];

    await expect(
      service.persistBatch([tick("AAPL", 1, "10"), tick("MSFT", 2, "11"), tick("AAPL", 3, "12")], async (t) => {
        applied.push(t.offset);
      }),
    ).rejects.toThrow("Redis is down");
    expect(applied).toEqual(["10", "11"]);
  });

  it("does nothing for an empty batch", async () => {
    const calls: Calls = [];
    const { store, redis } = fakes(calls);
    await new MarketDataService(store, redis).persistBatch([], async () => undefined);
    expect(store.insertTicks).not.toHaveBeenCalled();
  });
});
