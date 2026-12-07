import Fastify from "fastify";
import { describe, expect, it, vi } from "vitest";
import { errorHandlerPlugin } from "./fastify.js";
import { NotFoundError, RateLimitedError } from "./errors.js";

async function appThrowing(error: unknown) {
  const log = { error: vi.fn() };
  const app = Fastify();
  await app.register(errorHandlerPlugin, { log });
  app.get("/boom", async () => {
    throw error;
  });
  app.post("/echo", { schema: { body: { type: "object", required: ["a"] } } }, async () => ({ ok: true }));
  return { app, log };
}

describe("errorHandlerPlugin", () => {
  it("sends an AppError's status and code", async () => {
    const { app, log } = await appThrowing(new NotFoundError("No such alert"));
    const res = await app.inject({ method: "GET", url: "/boom" });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "No such alert", code: "NOT_FOUND" });
    expect(log.error).not.toHaveBeenCalled();
  });

  it("adds Retry-After to a RateLimitedError", async () => {
    const { app } = await appThrowing(new RateLimitedError(7.2));
    const res = await app.inject({ method: "GET", url: "/boom" });
    expect(res.statusCode).toBe(429);
    expect(res.headers["retry-after"]).toBe("8");
  });

  it("answers 400 for a schema validation failure", async () => {
    const { app } = await appThrowing(new Error("unused"));
    const res = await app.inject({ method: "POST", url: "/echo", payload: {} });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: "VALIDATION_ERROR" });
  });

  it("keeps Fastify's own 4xx instead of turning it into a 500", async () => {
    const { app, log } = await appThrowing(new Error("unused"));
    const res = await app.inject({
      method: "POST",
      url: "/echo",
      headers: { "content-type": "application/json" },
      payload: "{not json",
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: "FST_ERR_CTP_INVALID_JSON_BODY" });
    expect(log.error).not.toHaveBeenCalled();
  });

  it("logs anything else and hides its message behind a 500", async () => {
    const { app, log } = await appThrowing(new Error("db password is hunter2"));
    const res = await app.inject({ method: "GET", url: "/boom" });
    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({ error: "Internal Server Error", code: "INTERNAL_ERROR" });
    expect(log.error).toHaveBeenCalledOnce();
  });

  it("applies to routes registered in child scopes", async () => {
    const log = { error: vi.fn() };
    const app = Fastify();
    await app.register(errorHandlerPlugin, { log });
    await app.register(async (child) => {
      child.get("/child", async () => {
        throw new NotFoundError("gone");
      });
    });
    const res = await app.inject({ method: "GET", url: "/child" });
    expect(res.statusCode).toBe(404);
  });
});
