package dev.streamtick.keycloak.events;

import java.util.Optional;
import org.jboss.logging.Logger;
import org.keycloak.events.Event;
import org.keycloak.events.EventListenerProvider;
import org.keycloak.events.admin.AdminEvent;
import org.keycloak.models.AbstractKeycloakTransaction;
import org.keycloak.models.KeycloakSession;

/**
 * Per-request listener. A deletion or a registration is published only after Keycloak's
 * transaction has committed, so one that fails and rolls back is never announced. Nothing thrown
 * here may reach Keycloak: it runs inside the user's own request.
 */
final class KafkaEventListenerProvider implements EventListenerProvider {

  private static final Logger LOG = Logger.getLogger(KafkaEventListenerProvider.class);

  private final KeycloakSession session;
  private final IdentityEventPublisher publisher;

  KafkaEventListenerProvider(KeycloakSession session, IdentityEventPublisher publisher) {
    this.session = session;
    this.publisher = publisher;
  }

  @Override
  public void onEvent(Event event) {
    try {
      Optional<? extends IdentityEvent> published = UserDeleted.fromUserEvent(event);
      if (published.isEmpty()) published = UserRegistered.fromUserEvent(event);
      publishAfterCommit(published);
    } catch (RuntimeException e) {
      LOG.error("stock-kafka listener failed on a user event", e);
    }
  }

  @Override
  public void onEvent(AdminEvent event, boolean includeRepresentation) {
    try {
      publishAfterCommit(UserDeleted.fromAdminEvent(event));
    } catch (RuntimeException e) {
      LOG.error("stock-kafka listener failed on an admin event", e);
    }
  }

  private void publishAfterCommit(Optional<? extends IdentityEvent> candidate) {
    if (candidate.isEmpty()) return;
    IdentityEvent event = candidate.get();
    session.getTransactionManager().enlistAfterCompletion(new AbstractKeycloakTransaction() {
      @Override
      protected void commitImpl() {
        publisher.publish(event);
      }

      @Override
      protected void rollbackImpl() {
        // The deletion or registration did not happen after all.
      }
    });
  }

  @Override
  public void close() {
  }
}
