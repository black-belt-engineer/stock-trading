package dev.streamtick.keycloak.events;

import java.util.Optional;
import java.util.regex.Pattern;
import org.keycloak.events.Event;
import org.keycloak.events.EventType;

/**
 * {@code {"type":"user.registered","userId":…,"occurredAt":…}}: a new account. Keycloak fires
 * {@code REGISTER} for the sign-up form and for a first sign-in with Google. The mailer service
 * sends the welcome email on it.
 */
public record UserRegistered(String userId, long occurredAt) implements IdentityEvent {

  // Keycloak user ids are UUIDs. Anything else is not published (and could not break the JSON).
  private static final Pattern USER_ID = Pattern.compile("^[0-9a-fA-F-]{36}$");

  public static Optional<UserRegistered> fromUserEvent(Event event) {
    if (event == null || event.getType() != EventType.REGISTER) return Optional.empty();
    String userId = event.getUserId();
    if (userId == null || !USER_ID.matcher(userId).matches()) return Optional.empty();
    return Optional.of(new UserRegistered(userId, event.getTime()));
  }

  @Override
  public String type() {
    return "user.registered";
  }

  /** Every field is a UUID or a number, so nothing needs escaping. */
  @Override
  public String toJson() {
    return "{\"type\":\"user.registered\",\"userId\":\"" + userId + "\",\"occurredAt\":" + occurredAt + "}";
  }
}
