const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Reads `{"type":"user.registered","userId":"<uuid>",…}` from a Kafka message and returns the
 * user id. Anything else on the topic (such as `user.deleted`) or a malformed message is `null`.
 */
export function parseUserRegistered(raw: string): { userId: string } | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;

  const type: unknown = Reflect.get(value, "type");
  const userId: unknown = Reflect.get(value, "userId");
  if (type !== "user.registered" || typeof userId !== "string" || !UUID_PATTERN.test(userId)) return null;
  return { userId: userId.toLowerCase() };
}
