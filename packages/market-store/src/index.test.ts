import { describe, expect, it } from "vitest";
import type { PriceEvent } from "@stock-platform/types";
import { insertTicksStatement, MAX_TICKS_PER_INSERT, numericOrNull, sideFromStored, sideToStored } from "./index.js";

function event(timestamp: number): PriceEvent {
  return {
    symbol: "AAPL",
    name: "Apple",
    price: 1.5,
    previousPrice: 1.5,
    changePercent: 0,
    volume: 10,
    timestamp,
    source: "fake",
    size: 10,
    side: "sell",
    exchange: "XNAS",
    conditions: [],
  };
}

describe("side encoding", () => {
  it("round-trips both sides", () => {
    expect(sideFromStored(sideToStored("buy"))).toBe("buy");
    expect(sideFromStored(sideToStored("sell"))).toBe("sell");
  });

  it("reads anything else as null", () => {
    expect(sideFromStored(null)).toBeNull();
    expect(sideFromStored(0)).toBeNull();
    expect(sideFromStored("1")).toBeNull();
  });
});

describe("numericOrNull", () => {
  it("reads DOUBLE PRECISION numbers and NUMERIC strings", () => {
    expect(numericOrNull(12.5)).toBe(12.5);
    expect(numericOrNull("300")).toBe(300);
  });

  it("is null for NULL, blanks and non-finite values", () => {
    expect(numericOrNull(null)).toBeNull();
    expect(numericOrNull(" ")).toBeNull();
    expect(numericOrNull(Number.NaN)).toBeNull();
    expect(numericOrNull("abc")).toBeNull();
  });
});

describe("insertTicksStatement", () => {
  it("numbers seven parameters per row, in column order", () => {
    const { text, values } = insertTicksStatement([
      { event: event(1000), idempotencyKey: "AAPL:1000" },
      { event: event(2000), idempotencyKey: "AAPL:2000" },
    ]);
    expect(text).toContain("($1 / 1000.0), $2, $3, $4, $5, $6, $7)");
    expect(text).toContain("($8 / 1000.0), $9, $10, $11, $12, $13, $14)");
    expect(text).not.toContain("$15");
    expect(values).toEqual([1000, "AAPL", 1.5, 10, -1, "AAPL:1000", "fake", 2000, "AAPL", 1.5, 10, -1, "AAPL:2000", "fake"]);
  });

  it("refuses an empty or oversized batch", () => {
    expect(() => insertTicksStatement([])).toThrow(RangeError);
    const many = Array.from({ length: MAX_TICKS_PER_INSERT + 1 }, (_, i) => ({ event: event(i), idempotencyKey: `k${i}` }));
    expect(() => insertTicksStatement(many)).toThrow(RangeError);
  });
});
