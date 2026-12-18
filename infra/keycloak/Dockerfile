# Keycloak with the app's two providers, built for `start --optimized`.
#
# Build the provider JARs first, then the image, from the repository root:
#   pnpm build-keycloak-theme                                  # apps/keycloak-theme/dist_keycloak/keycloak-theme.jar
#   mvn -B -f infra/keycloak/event-listener/pom.xml package    # infra/keycloak/event-listener/target/stock-kafka-listener.jar
#   docker build -f infra/keycloak/Dockerfile -t stock-keycloak .
#
# Keycloak's options come in two kinds. Build-time options (database vendor, health endpoints,
# the provider JARs, features) are fixed by `kc.sh build` below; changing one means building
# the image again. Everything else (database URL and credentials, hostname, proxy headers, the
# event listener's Kafka settings) is a run-time option, given as KC_* environment variables or
# command-line flags when the container starts (I8). The image holds no secrets.

# Same version as docker-compose.yml.
FROM quay.io/keycloak/keycloak:26.8.1 AS builder

# Build-time options.
ENV KC_DB=postgres
# /health/live and /health/ready on the management port 9000, for the Kubernetes probes.
ENV KC_HEALTH_ENABLED=true

# The login theme (Keycloakify, K2) and the stock-kafka event listener (K6).
COPY apps/keycloak-theme/dist_keycloak/keycloak-theme.jar /opt/keycloak/providers/
COPY infra/keycloak/event-listener/target/stock-kafka-listener.jar /opt/keycloak/providers/

RUN /opt/keycloak/bin/kc.sh build

FROM quay.io/keycloak/keycloak:26.8.1
COPY --from=builder /opt/keycloak/ /opt/keycloak/

# The base image already runs as the unprivileged `keycloak` user (uid 1000).
ENTRYPOINT ["/opt/keycloak/bin/kc.sh"]
# --optimized skips the build check at start: the build above already happened.
CMD ["start", "--optimized"]
