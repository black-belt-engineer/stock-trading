# Keycloak realm as code

`realm-stock-platform.json` is the `stock-platform` realm (roadmap `08-identity.md`, K1). Compose mounts this folder at `/opt/keycloak/data/import`, and Keycloak starts with `--import-realm`.

**Keycloak imports a realm only if it does not exist yet.** Editing the JSON changes nothing on a running stack. Apply your edits with:

```sh
scripts/dev.sh --reset-realm --setup-only
```

That deletes the realm, which also deletes its users and sessions, and reimports it. A regenerated `KC_BFF_CLIENT_SECRET` or `KC_PORTFOLIO_CLIENT_SECRET` needs a reset as well.

## Rules for the file

- Keep it hand-written and minimal. Do not paste an admin-console export: it contains generated ids, keys and secrets.
- Never commit a secret. Reference an environment variable with `${NAME}`; Keycloak resolves it at import, and compose passes the variable to the container.
- JSON has no comments, so the reasons for the settings are listed here.

## Why the settings are what they are

| Setting | Value | Why |
|---|---|---|
| `loginTheme` | `stock-platform` | The Keycloakify theme in `apps/keycloak-theme`. `pnpm build-keycloak-theme` writes the JAR to `dist_keycloak/`; `scripts/dev.sh` copies it, with the event listener's JAR, into `providers/` (gitignored), which compose mounts at `/opt/keycloak/providers`. Keycloak loads both at start-up. Needs a JDK (with `javac`) and Maven; `scripts/dev.sh` checks for them and rebuilds both JARs on every run. |
| `registrationEmailAsUsername`, `loginWithEmailAllowed` | `true` | The email is the login, as in the hand-written auth. |
| `rememberMe` | `false` | Sessions last 7 days anyway (the old refresh TTL). |
| `resetPasswordAllowed`, `verifyEmail` | `false` | There is no SMTP yet (owner decision, 2026-11-18). Turn them on together with Mailpit. |
| `passwordPolicy` | `length(8) and maxLength(128)` | The rules of the old `createUserBodySchema`. |
| Brute force | 5 failures, then 15 minutes locked | Replaces phase 10's Redis login limit (5 per email in 15 minutes). `MULTIPLE` with `waitIncrementSeconds` = `maxFailureWaitSeconds` = 900 gives one flat 15-minute lockout. Failures older than 15 minutes (`maxDeltaTimeSeconds`) are forgotten. Two failures less than 1 s apart lock for 1 minute (Keycloak's anti-automation default). Locked users see the same "Invalid username or password" message, so a lockout does not reveal that the account exists. |
| `accessTokenLifespan` | 600 s | Same as the old `ACCESS_TOKEN_TTL_SECONDS`. |
| `ssoSessionIdleTimeout`, `ssoSessionMaxLifespan` | 604800 s (7 days) | Same as the old `REFRESH_TOKEN_TTL_SECONDS`. The BFF's refresh token lives as long as the SSO session. |
| User profile | `username`, `email`, `firstName` labelled "Name" | One name field, like the register form (owner decision, 2026-11-18). `lastName` is removed, so the ID token's `name` claim is just that field. The lengths match the old schema: email ≤ 254, name 1–100. |

| Events | saved for 7 days: login, register, logout, profile and password updates, `DELETE_ACCOUNT` and their errors | For debugging. An explicit list, so routine events such as token refreshes are not stored. The list only limits what is saved: event listeners get every event. |
| `eventsListeners` | `jboss-logging`, `stock-kafka` | `stock-kafka` is the K6 listener (`event-listener/`): it publishes `user.deleted` to the Kafka topic `identity.events` when a user deletes their account (`DELETE_ACCOUNT`) or an admin deletes a user, and `user.registered` when an account is created (`REGISTER`, for the mailer's welcome email). Listing it replaces Keycloak's default list, so `jboss-logging` is listed too. Its broker and topic are SPI options in `docker-compose.yml`. |
| `adminEventsEnabled` | `true`, without representations | So an admin's `DELETE` of a user is an event the listener sees. Without details, no user data is stored with it. |
| `roles`, `defaultRole` | `default-roles-stock-platform` with `offline_access`, `uma_authorization` and the `account` roles `view-profile`, `manage-account`, `delete-account` | `delete-account` must be a default role from the first import, or the `delete_account` action fails for every user. Declaring the default role replaces Keycloak's, so the two realm roles it contains are declared too, or the import fails. |
| `requiredActions` | Keycloak's 14 defaults, with `delete_account` enabled | A `requiredActions` list replaces the defaults instead of adding to them, so all are listed. Without them `UPDATE_PROFILE` and `UPDATE_PASSWORD` (the Settings buttons) would not exist. The values are those of a fresh 26.8 realm; check again after a Keycloak upgrade adds actions. |

### Client `stock-bff`

The BFF (`apps/bff`, K4) is the only client. The browser never sees a token.

| Setting | Value | Why |
|---|---|---|
| `publicClient` | `false`, secret `${KC_BFF_CLIENT_SECRET}` | Confidential: the BFF authenticates with a secret that `scripts/dev.sh` writes to `.env.local`. |
| Flows | standard flow only | No implicit flow, no direct access grants (password grant), no service account, no device or CIBA grant. |
| `pkce.code.challenge.method` | `S256` | Required on top of the secret; a request without a challenge is rejected. |
| `redirectUris` | `${APP_ORIGIN}/bff/callback` | Exact, no wildcard. `APP_ORIGIN` is the app's public origin: `http://localhost:5173` in compose, `https://<hostname>` in the cluster. |
| `post.logout.redirect.uris` | `${APP_ORIGIN}/*` | Any page of the app after logout. |
| `frontchannelLogout` | `false` | Back-channel logout only. |
| `backchannel.logout.url` | `${BFF_INTERNAL_URL}/bff/backchannel-logout`, session required | `BFF_INTERNAL_URL` is where Keycloak reaches the BFF: `http://host.docker.internal:3005` in compose, `http://bff.apps.svc:3005` in the cluster. Keycloak calls it when a session ends (admin console, another client, expiry). The logout token carries `sid`. |
| Audience mapper | custom audience `stock-platform`, access token only | The services keep `JWT_AUDIENCE=stock-platform`. The access token's `aud` is `["stock-platform", "account"]`; the ID token's stays `stock-bff`. |

The user profile is a JSON string inside `components`, because Keycloak stores it that way. To change it, edit it in the admin console (Realm settings → User profile → JSON editor) to validate it, then copy the result back here as a single escaped string.

### Identity provider `google`

| Setting | Value | Why |
|---|---|---|
| `enabled` | `false` in the file | JSON cannot switch a provider on by condition, so `scripts/dev.sh` sets it on every start: `true` when `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` are both in `.env.local`, otherwise `false`. A disabled provider is absent from `kcContext.social.providers`, so the theme shows no button (owner decision, 2026-11-18). |
| `clientId`, `clientSecret` | `${GOOGLE_CLIENT_ID}`, `${GOOGLE_CLIENT_SECRET}` | From `.env.local` through compose, resolved at import. Empty values import fine. Changing them needs `--reset-realm`. |
| Redirect URI at Google | `http://localhost:5173/realms/stock-platform/broker/google/endpoint` | Follows `KC_HOSTNAME`, not port 8180. |
| `trustEmail` | `true` | Google verifies emails, and there is no SMTP to verify them again. |
| `syncMode` | `IMPORT` | Name and email are copied at the first login only. |
| `defaultScope` | `openid email profile` | |
| `firstBrokerLoginFlowAlias` | `first broker login` | Keycloak's default flow. An existing email with a password leads to `login-idp-link-confirm`, then the password. |
| Mapper `google-name` | claim `name` into `firstName` | The user profile has one "Name" field; Google's own import would fill it with the given name only. |

### Client `stock-portfolio` and its service account

The portfolio service's nightly cleanup (K6) asks Keycloak whether the users it has rows for still exist.

| Setting | Value | Why |
|---|---|---|
| `serviceAccountsEnabled` | `true`, every flow off | It only uses the client credentials grant; nobody logs in with it. |
| `secret` | `${KC_PORTFOLIO_CLIENT_SECRET}` | Generated into `.env.local` by `scripts/dev.sh`. |
| User `service-account-stock-portfolio` | client role `realm-management/view-users` only | Enough for `GET /admin/realms/stock-platform/users/{id}` (`404` means deleted). It cannot change anything. |

### Client `stock-mailer` and its service account

The mailer (`apps/mailer`) looks up a new user's email and name for the welcome email. The events carry only the user id.

| Setting | Value | Why |
|---|---|---|
| `serviceAccountsEnabled` | `true`, every flow off | It only uses the client credentials grant; nobody logs in with it. |
| `secret` | `${KC_MAILER_CLIENT_SECRET}` | Generated into `.env.local` by `scripts/dev.sh`. |
| User `service-account-stock-mailer` | client role `realm-management/view-users` only | Enough for `GET /admin/realms/stock-platform/users/{id}`. It cannot change anything. |

## The `stock-kafka` event listener (`event-listener/`)

A Maven module (Java 21, `kafka-clients` shaded and relocated into the JAR). `scripts/dev.sh` builds `target/stock-kafka-listener.jar` and copies it into `providers/`.

- Publishes two messages, keyed by the user id. Nothing else leaves Keycloak.
  - `{ "type": "user.deleted", "userId": "<sub>", "occurredAt": <epoch ms>, "source": "self" | "admin" }`, read by the portfolio service.
  - `{ "type": "user.registered", "userId": "<sub>", "occurredAt": <epoch ms> }` on `REGISTER`, which Keycloak fires for the sign-up form and for a first sign-in with Google. Read by the mailer.
- Only after Keycloak's transaction commits, so a deletion or registration that rolls back is never announced.
- Sends on a background thread with short timeouts (at most about 10 s). A send that fails is logged at `ERROR` with the user id and is lost: for a deletion the portfolio service's nightly cleanup repairs it; for a registration no welcome email goes out. Nothing it does can fail the user's request.
- The producer is created on that background thread, at the first message. A broker that is down, or whose name does not resolve, stops neither Keycloak nor a login; the next message tries again.
- Broker and topic: `--spi-events-listener--stock-kafka--bootstrap-servers=kafka:29092` and `--…--topic=identity.events` in compose. `kafka:29092` is Redpanda's listener for containers; `localhost:9092` is for apps on the host.
- `mvn -f infra/keycloak/event-listener/pom.xml package` builds and runs its unit tests.

## Production image (`Dockerfile`)

Compose runs the stock image in `start-dev` with the JARs mounted. The cluster (roadmap `09-deployment.md`, I1 and I8) runs an image with both JARs inside, built ahead for `start --optimized`. Build the JARs first, then the image, from the repository root:

```sh
pnpm build-keycloak-theme
mvn -B -f infra/keycloak/event-listener/pom.xml package
docker build -f infra/keycloak/Dockerfile -t stock-keycloak .
```

The image copies the JARs from where their builds write them (`apps/keycloak-theme/dist_keycloak/`, `event-listener/target/`), not from `providers/`. The root `.dockerignore` keeps every Maven `target/` out of the build context except that one JAR.

- **Build-time options**, fixed in the image: `KC_DB=postgres`, `KC_HEALTH_ENABLED=true` and the providers. Changing any of them means building again. Metrics stay off until the monitoring stage (owner decision, 2026-12-17).
- **Run-time options**, given when the container starts (I8): `KC_DB_URL`, `KC_DB_USERNAME`, `KC_DB_PASSWORD`, `KC_HOSTNAME`, the proxy settings, and the listener's `--spi-events-listener--stock-kafka--…` flags.
- The realm file is not in the image. `kustomization.yaml` in this folder turns it into a ConfigMap, which `infra/k8s/base/keycloak` mounts at `/opt/keycloak/data/import`. Changing the realm in the cluster: `docs/runbooks/apps.md`.
