package dev.streamtick.keycloak.events;

/**
 * A message the listener publishes to {@code identity.events}, keyed by {@link #userId()} so one
 * user's events stay in order on one partition. Only the user id leaves Keycloak: no email, no name.
 */
public sealed interface IdentityEvent permits UserDeleted, UserRegistered {

  String userId();

  /** The {@code type} field of the message, such as {@code user.deleted}. */
  String type();

  /** The message value. */
  String toJson();
}
