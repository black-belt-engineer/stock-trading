import { describe, expect, it } from "vitest";
import { parseUserRegistered } from "./user-registered.js";

const ID = "876fa7db-9db6-4027-b24e-dc5d4d9e5600";

describe("parseUserRegistered", () => {
  it("reads the listener's message", () => {
    expect(parseUserRegistered(`{"type":"user.registered","userId":"${ID.toUpperCase()}","occurredAt":5}`)).toEqual({ userId: ID });
  });

  it("ignores other types and malformed messages", () => {
    expect(parseUserRegistered(`{"type":"user.deleted","userId":"${ID}","occurredAt":5,"source":"self"}`)).toBeNull();
    expect(parseUserRegistered(`{"type":"user.registered","userId":"not-a-uuid"}`)).toBeNull();
    expect(parseUserRegistered("not json")).toBeNull();
    expect(parseUserRegistered("null")).toBeNull();
  });
});
