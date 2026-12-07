import { describe, expect, it } from "vitest";
import { decodeBatch, type RawRecord } from "./kafka-consumer.service.js";

function record(offset: string, timestamp: number, overrides: Partial<RawRecord> = {}): RawRecord {
  const event = {
    symbol: "AAPL",
    name: "Apple",
    price: 1,
    previousPrice: 1,
    changePercent: 0,
    volume: 1,
    timestamp,
    source: "fake",
    size: 1,
    side: "buy",
    exchange: "XNAS",
    conditions: [],
  };
  return { offset, key: Buffer.from(`AAPL:${timestamp}`), value: Buffer.from(JSON.stringify(event)), ...overrides };
}

describe("decodeBatch", () => {
  it("decodes every valid record in order", () => {
    const { ticks, failure } = decodeBatch("prices", 0, [record("5", 100), record("6", 200)]);
    expect(failure).toBeNull();
    expect(ticks.map((t) => [t.offset, t.idempotencyKey, t.event.timestamp])).toEqual([
      ["5", "AAPL:100", 100],
      ["6", "AAPL:200", 200],
    ]);
  });

  it("stops at the first invalid record and keeps the ones before it", () => {
    const { ticks, failure } = decodeBatch("prices", 2, [
      record("5", 100),
      record("6", 200, { value: Buffer.from("{nope") }),
      record("7", 300),
    ]);
    expect(ticks.map((t) => t.offset)).toEqual(["5"]);
    expect(failure?.message).toBe("Malformed price event at prices:2:6");
  });

  it("refuses an empty value, a missing key and a key that does not match the payload", () => {
    expect(decodeBatch("t", 0, [record("1", 1, { value: null })]).failure?.message).toMatch(/Empty message/);
    expect(decodeBatch("t", 0, [record("1", 1, { key: null })]).failure?.message).toMatch(/Missing message key/);
    expect(decodeBatch("t", 0, [record("1", 1, { key: Buffer.from("AAPL:2") })]).failure?.message).toMatch(
      /does not match payload key "AAPL:1"/,
    );
  });
});
