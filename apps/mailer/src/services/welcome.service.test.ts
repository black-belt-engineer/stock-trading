import { describe, expect, it } from "vitest";
import { isPermanentRecipientError } from "./welcome.service.js";

function smtpError(code: string, permanent?: boolean): Error {
  return Object.assign(new Error(code), { code, permanent });
}

describe("isPermanentRecipientError", () => {
  it("gives up only on a recipient refused for good", () => {
    expect(isPermanentRecipientError(smtpError("EENVELOPE", true))).toBe(true);
  });

  it("retries everything else", () => {
    expect(isPermanentRecipientError(smtpError("EENVELOPE", false))).toBe(false); // 4xx deferral
    expect(isPermanentRecipientError(smtpError("EAUTH", true))).toBe(false); // wrong credentials
    expect(isPermanentRecipientError(smtpError("ECONNECTION"))).toBe(false); // no reply at all
    expect(isPermanentRecipientError(new Error("Keycloak unreachable"))).toBe(false);
    expect(isPermanentRecipientError("nope")).toBe(false);
  });
});
