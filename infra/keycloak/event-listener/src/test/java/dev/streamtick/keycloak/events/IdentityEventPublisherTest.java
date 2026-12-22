package dev.streamtick.keycloak.events;

import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;
import static org.junit.jupiter.api.Assertions.assertEquals;

import java.util.concurrent.atomic.AtomicInteger;
import org.apache.kafka.clients.producer.MockProducer;
import org.apache.kafka.common.KafkaException;
import org.apache.kafka.common.serialization.StringSerializer;
import org.junit.jupiter.api.Test;

class IdentityEventPublisherTest {

  private static UserDeleted deletionOf(String userId) {
    return new UserDeleted(userId, 1700000000000L, "admin");
  }

  @Test
  void aProducerThatCannotBeCreatedFailsNoCallerAndIsTriedAgain() {
    MockProducer<String, String> producer = new MockProducer<>(true, new StringSerializer(), new StringSerializer());
    AtomicInteger attempts = new AtomicInteger();
    IdentityEventPublisher publisher = new IdentityEventPublisher("identity.events", () -> {
      if (attempts.incrementAndGet() == 1) throw new KafkaException("No resolvable bootstrap urls");
      return producer;
    });
    assertEquals(0, attempts.get());

    assertDoesNotThrow(() -> publisher.publish(deletionOf("lost")));
    publisher.publish(deletionOf("sent-1"));
    publisher.publish(deletionOf("sent-2"));
    publisher.close();

    assertEquals(2, attempts.get());
    assertEquals(java.util.List.of("sent-1", "sent-2"), producer.history().stream().map(r -> r.key()).toList());
  }

  @Test
  void closingWithoutAnyMessageIsFine() {
    IdentityEventPublisher publisher = IdentityEventPublisher.create("name.does.not.resolve.invalid:9092", "identity.events");
    assertDoesNotThrow(publisher::close);
  }
}
