package dev.streamtick.keycloak.events;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import org.junit.jupiter.api.Test;
import org.keycloak.events.Event;
import org.keycloak.events.EventType;

class UserRegisteredTest {

  private static final String ID = "876fa7db-9db6-4027-b24e-dc5d4d9e5600";

  @Test
  void registrationBecomesAMessage() {
    Event event = new Event();
    event.setType(EventType.REGISTER);
    event.setUserId(ID);
    event.setTime(1700000000000L);
    UserRegistered registered = UserRegistered.fromUserEvent(event).orElseThrow();
    assertEquals(
        "{\"type\":\"user.registered\",\"userId\":\"" + ID + "\",\"occurredAt\":1700000000000}",
        registered.toJson());
    assertEquals("user.registered", registered.type());
  }

  @Test
  void otherEventsAndBadIdsAreIgnored() {
    Event login = new Event();
    login.setType(EventType.LOGIN);
    login.setUserId(ID);
    assertTrue(UserRegistered.fromUserEvent(login).isEmpty());

    Event failed = new Event();
    failed.setType(EventType.REGISTER_ERROR);
    failed.setUserId(ID);
    assertTrue(UserRegistered.fromUserEvent(failed).isEmpty());

    Event noUser = new Event();
    noUser.setType(EventType.REGISTER);
    assertTrue(UserRegistered.fromUserEvent(noUser).isEmpty());

    Event badId = new Event();
    badId.setType(EventType.REGISTER);
    badId.setUserId("\"},{\"x\":\"");
    assertTrue(UserRegistered.fromUserEvent(badId).isEmpty());

    assertTrue(UserRegistered.fromUserEvent(null).isEmpty());
  }
}
