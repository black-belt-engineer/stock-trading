import { describe, expect, it } from "vitest";
import { numericOrNull, sideFromStored, sideToStored } from "./index.js";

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
