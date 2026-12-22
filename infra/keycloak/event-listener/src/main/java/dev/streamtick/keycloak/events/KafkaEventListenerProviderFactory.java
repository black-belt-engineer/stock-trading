package dev.streamtick.keycloak.events;

import org.jboss.logging.Logger;
import org.keycloak.Config;
import org.keycloak.events.EventListenerProvider;
import org.keycloak.events.EventListenerProviderFactory;
import org.keycloak.models.KeycloakSession;
import org.keycloak.models.KeycloakSessionFactory;

/**
 * Factory of the {@code stock-kafka} event listener (K6). Configured through Keycloak's SPI
 * options, set in docker-compose:
 * <pre>
 *   --spi-events-listener--stock-kafka--bootstrap-servers=kafka:29092
 *   --spi-events-listener--stock-kafka--topic=identity.events
 * </pre>
 * The realm turns it on by listing {@code stock-kafka} in {@code eventsListeners}.
 */
public final class KafkaEventListenerProviderFactory implements EventListenerProviderFactory {

  public static final String ID = "stock-kafka";
  private static final Logger LOG = Logger.getLogger(KafkaEventListenerProviderFactory.class);

  private IdentityEventPublisher publisher;

  @Override
  public void init(Config.Scope config) {
    String bootstrapServers = config.get("bootstrapServers", "kafka:29092");
    String topic = config.get("topic", "identity.events");
    // Opens no connection, so a broker that is down stops neither Keycloak nor a login.
    publisher = IdentityEventPublisher.create(bootstrapServers, topic);
    LOG.infof("stock-kafka listener: user deletions and registrations go to %s on %s", topic, bootstrapServers);
  }

  @Override
  public void postInit(KeycloakSessionFactory factory) {
  }

  @Override
  public EventListenerProvider create(KeycloakSession session) {
    return new KafkaEventListenerProvider(session, publisher);
  }

  @Override
  public void close() {
    if (publisher != null) publisher.close();
  }

  @Override
  public String getId() {
    return ID;
  }
}
