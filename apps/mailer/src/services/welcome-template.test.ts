import { describe, expect, it } from "vitest";
import { renderWelcomeEmail } from "./welcome-template.js";

describe("renderWelcomeEmail", () => {
  it("greets the user by name and links to the app", () => {
    const email = renderWelcomeEmail({ name: "Ada", appUrl: "https://app.example.com" });
    expect(email.subject).toBe("Welcome to Streamtick");
    expect(email.html).toContain("Welcome to Streamtick, Ada");
    expect(email.html).toContain('href="https://app.example.com/"');
    expect(email.text).toContain("Welcome to Streamtick, Ada!");
    expect(email.text).toContain("Open the dashboard: https://app.example.com/");
  });

  it("escapes the name", () => {
    const email = renderWelcomeEmail({ name: '<img src=x onerror="alert(1)">', appUrl: "https://app.example.com" });
    expect(email.html).not.toContain("<img");
    expect(email.html).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
  });

  it("has a greeting without a name", () => {
    const email = renderWelcomeEmail({ name: "  ", appUrl: "https://app.example.com/" });
    expect(email.html).toContain(">Welcome to Streamtick<");
    expect(email.html).toContain('href="https://app.example.com/"');
  });
});
