# 09 · Deployment to Google Cloud

Phases 01–19 built the platform; it only runs on a laptop through `scripts/dev.sh`, Docker Compose and the Vite proxy. This plan takes it to **Google Cloud (GCP)**. Written on 2026-12-17 from a read of the code and the discussion with the owner; nothing here has been run yet.

The goal is learning DevOps by doing it, not the shortest path to a running app. That shapes the choices below: where a managed service would hide the interesting part, the plan builds it by hand.

Decided by the owner (2026-12-17):

- **Cloud:** GCP.
- **Infrastructure as code:** Terraform for everything in GCP. Nothing is created by clicking in the console, except the one-off bootstrap in I2.
- **Kubernetes:** a self-managed cluster on Compute Engine VMs, installed with **Kubespray** (Ansible).

Proposed in this plan, confirm in the phase that needs it:

- **TimescaleDB, Redis and Redpanda run inside the cluster** (I7). Cloud SQL is not an option for the database as far as is known: check its supported-extension list, but TimescaleDB has not been on it. In-cluster is also the part worth learning (StatefulSets, volumes, backups).
- **Secrets** come from GCP Secret Manager through External Secrets Operator (I7, I9). Alternative: SOPS-encrypted files in git.
- **Ingress** through the Gateway API (I6, I9), not ingress-nginx, which has been retired upstream. The controller (Envoy Gateway, Traefik, …) is picked in I6.
- **Images go to Docker Hub** for now (owner, 2026-12-17), one repository per service. CI logs in with a Docker Hub access token kept as a GitHub secret (I3). Moving to Artifact Registry is part of the second stage (end of this file).
- **Images** are tagged with the git commit SHA; manifests always name an exact SHA (I3).
- **Manifests** are Kustomize: one base, one overlay per cluster (I9).

```
                       DNS: <domain> ──> static IP
                                           │
                       GCP external load balancer (Terraform), ports 80/443
                                           │
       ┌───────────────────────── VPC, private nodes, Cloud NAT for egress ─────────────────────────┐
       │  Kubespray cluster: 1 control plane + 2 workers (3 control planes later)                   │
       │                                                                                            │
       │  Gateway (TLS from cert-manager)                                                           │
       │    ├── /bff/*, /quotes/*, /stream, /portfolio/* ──> bff :3005 ──Bearer──> sse-service :3003│
       │    │                                                               └──> portfolio :3006    │
       │    ├── /realms/*, /resources/*                  ──> keycloak :8080                         │
       │    └── everything else                          ──> frontend (static, index.html fallback) │
       │                                                                                            │
       │  ingestor :3001 ──> redpanda ──> consumer :3002 ──> timescaledb, redis                     │
       │  keycloak ──identity.events──> redpanda ──> portfolio, mailer :3007                        │
       │                                                                                            │
       │  namespaces: apps · data (timescaledb, redis, redpanda) · identity (keycloak) · platform    │
       └────────────────────────────────────────────────────────────────────────────────────────────┘
       Secret Manager · GCS (Terraform state, backups)
       GitHub Actions ──access token──> Docker Hub (images) <── nodes pull through Cloud NAT
```

Order: I1 → I2 → I3 → I4 → I5 → I6 → I7 → I8 → I9. Each step needs the one before it, except I1, which needs nothing in GCP and can start at once.

**Cost.** Everything from I4 on costs money while it runs: roughly three `e2-standard-2` VMs, disks, a load balancer and a static IP, very roughly $100–150 a month on-demand (check the GCP pricing calculator; Spot VMs are much cheaper but can be stopped at any time). I2 sets a billing budget with alerts before anything else exists. Every phase from I4 on ends with the owner deciding whether to leave the cluster running or `terraform destroy` it. **Ask the owner before every `terraform apply` that creates billable resources.**

**This laptop.** Do not run the whole stack in a local cluster (kind, minikube): the full dev stack already froze the machine once. Image builds run in GitHub Actions; local `docker build` only one image at a time, with `nice -n 19 ionice -c3`, after checking `free -m`. Terraform, Ansible and `kubectl` are light and run locally.

---

## I1 · A production image for every service

**Problem.** Only `apps/consumer`, `apps/ingestor` and `apps/sse-service` have a Dockerfile. `bff`, `portfolio`, `mailer`, the frontend and Keycloak have none. The existing three use `node:20-alpine`, while the root `package.json` requires Node `>=22`.

**Plan.**

1. Move the three existing Dockerfiles to `node:22-alpine` (builder and runner). Keep their pattern: build from the repository root, `pnpm install --frozen-lockfile`, `turbo run build` filtered to the app and its packages, `pnpm deploy --prod /out`, a non-root user in the runner.
2. Add the same Dockerfile to `apps/bff`, `apps/portfolio` and `apps/mailer`. Each copies only the workspace packages it depends on (read its `package.json`). Expose the app's port: bff 3005, portfolio 3006, mailer 3007.
3. Copy the migrations into the runner image where an app has them (`apps/consumer/migrations`, `apps/portfolio/migrations`), if `pnpm deploy` does not already include them. Check how the migration runner (phase 17) finds them at run time.
4. `apps/frontend/Dockerfile`: build with Vite in a Node stage; serve `dist/` from a small web server (nginx or Caddy) in the runner. Unknown paths fall back to `index.html` (deep links such as `/chart/AAPL`, see `02-ui-foundation.md`). Hashed files under `/assets` get a long `Cache-Control`; `index.html` gets `no-cache`. Run it as a non-root user on an unprivileged port (8080).
5. `infra/keycloak/Dockerfile`: `FROM quay.io/keycloak/keycloak:26.8.1` (the version in `docker-compose.yml`), copy both provider JARs (`stock-kafka-listener.jar`, `keycloak-theme.jar`) into `/opt/keycloak/providers/`, set the build-time options (`KC_DB=postgres`, `KC_HEALTH_ENABLED=true`, and any others the Keycloak docs list as build-time), run `kc.sh build`, and start with `start --optimized`. The JARs are built before the image: the theme with `pnpm build-keycloak-theme`, the listener with Maven.
6. Check `.dockerignore` still keeps every build small: no `node_modules`, `dist`, `.env.*`, `.git`, Maven `target/`.

**Edge cases.**

- No image may contain `.env.local` or any secret. Configuration comes only from environment variables at run time (I9). The frontend reads no `import.meta.env` today (`VITE_BFF_URL` and `VITE_KEYCLOAK_URL` are only used by `vite.config.ts` in development), so its image needs no configuration at all. Keep it that way: a `VITE_*` value used by app code would be baked in at build time.
- `SIGTERM` must reach Node (it is PID 1 with `CMD ["node", …]`); the services already shut down on `SIGTERM` through `packages/env`.
- Keycloak's options are split into build-time and run-time. A build-time option passed only at run time forces a rebuild at start, or is ignored with `--optimized`. Check each option against the Keycloak docs.
- Building images locally is heavy on this laptop (see "This laptop" above).

**Future issues.**

- Image size and build time grow with every package; a later step can build only the apps a commit changed (`turbo --filter=...[HEAD^]`).
- Scan images for known vulnerabilities (Docker Scout, Trivy in CI, or Artifact Registry in the second stage).

**Done when.** Each of the eight images builds, one at a time, and starts: the Node services answer `/health/live`, the frontend serves `index.html` for `/chart/AAPL`, and Keycloak starts with `start --optimized` and both providers listed in its startup log.

---

## I2 · Terraform foundation

**Problem.** There is no GCP project, no place for Terraform state and no way for CI to reach GCP.

**Plan.**

1. Bootstrap, done once by hand and written down in `infra/terraform/README.md`: create the GCP project, link billing, create the GCS bucket for Terraform state (versioning on, uniform access, no public access). Everything after this is Terraform.
2. Layout:
   ```
   infra/terraform/
     modules/            network, cluster-vms, …
     envs/dev/           main.tf, backend.tf (GCS), variables.tf, terraform.tfvars
   ```
3. In `envs/dev`: enable the APIs the later steps need (Compute, Secret Manager, …); a billing budget with alert thresholds (for example 50%, 90%, 100%).
4. Pin the Terraform version and the provider versions; commit `.terraform.lock.hcl`. Add `*.tfstate*`, `.terraform/` and `*.tfvars` with secrets to `.gitignore`.

**Ask the owner:** the GCP region (latency to the owner and price differ), the project id, and whether a domain is available (needed in I9 for TLS and for Google sign-in's redirect URI).

**Edge cases.**

- Terraform state can contain secrets. The state bucket is private, and secret **values** are never generated or stored by Terraform: Terraform creates the Secret Manager entries, the values are added with `gcloud` (I7).
- A budget alerts; it does not stop spending.

**Future issues.**

- A second environment (`envs/prod`) reuses the modules with its own state.
- Terraform runs from the laptop at first. Running `terraform plan` in CI on pull requests is a later improvement.

**Done when.** `terraform plan` on a clean checkout shows no changes, the state is in the GCS bucket, and the budget exists with its alert thresholds.

---

## I3 · GitHub Actions: checks and image pushes

**Problem.** There is no CI. Nothing checks a pull request, and nothing builds or publishes images.

**Plan.**

1. `.github/workflows/ci.yml`, on `pull_request`: install with pnpm (cached), `pnpm lint`, `pnpm build`, unit tests. No GCP access. Contract tests need Postgres/Redis: run them with service containers, or leave them out of CI at first and say so.
2. `.github/workflows/images.yml`, on push to `master`:
   - `permissions: contents: read`
   - a matrix over the services (`ingestor`, `consumer`, `sse-service`, `bff`, `portfolio`, `mailer`, `frontend`)
   - `docker/login-action` with the Docker Hub username and an **access token** (not the account password) from the repository secrets `DOCKERHUB_USERNAME` and `DOCKERHUB_TOKEN`. Give the token only read and write scope.
   - `docker/build-push-action` with `context: .` and `file: apps/<service>/Dockerfile`, tags `<user>/stock-<service>:<sha>` and `:latest`, GitHub Actions layer cache per service
3. A separate job for Keycloak: set up Java and Maven, build both JARs, then build and push `infra/keycloak/Dockerfile`.
4. Pin each action to a version (check the current major version of each), or to a commit SHA.

**Edge cases.**

- Pull requests never get the Docker Hub token: `images.yml` runs only on `master`, and GitHub does not pass secrets to workflows from forks.
- The token does not expire by itself. If it leaks, revoke it in Docker Hub and make a new one; write that in a runbook.
- Public or private repositories: the GitHub repository is public and the images hold no secrets, so public images give nothing away and need no login to pull. Docker Hub's free plan limits private repositories. **Ask the owner** in phase 21.
- `latest` is for people, not manifests. Manifests use the SHA, so a rollback is going back to an older SHA.
- A matrix job that fails must fail the workflow (`fail-fast: false` keeps the other images building, but the run is still red).

**Future issues.**

- Build only changed services.
- Sign images and attach a software bill of materials.

**Done when.** A pull request runs `ci.yml` without the Docker Hub token, and a merge to `master` puts all eight images, tagged with the commit SHA, on Docker Hub.

---

## I4 · Network and VMs (Terraform)

**Problem.** Kubespray needs machines to install Kubernetes on.

**Plan.**

1. Network module: a custom VPC and one subnet for the nodes; Cloud Router and Cloud NAT, so nodes reach the internet (image pulls, OS updates) without public IPs.
2. Firewall rules, each as narrow as it can be:
   - SSH (22) only from Google's IAP range, for `gcloud compute ssh --tunnel-through-iap`
   - the Kubernetes API (6443) only from IAP
   - all traffic between nodes, including what the CNI needs: IP protocol 4 for Calico IP-in-IP, or UDP 4789 for VXLAN (match Kubespray's CNI settings in I5)
   - 80/443 to the workers only from the load balancer's ranges and health checks
3. VMs module: 1 control plane and 2 workers, Ubuntu LTS, `e2-standard-2` (2 vCPU, 8 GB), no public IP, network tags `control-plane` / `worker`, `can_ip_forward = true` (as in Kubespray's own GCP guide), a node service account with only the roles the nodes need (write logs and metrics, and what the disk driver in I6 needs). Nodes pull images from Docker Hub through Cloud NAT.
4. A static external IP and an external load balancer for 80/443, pointing at the workers on the Gateway's fixed NodePorts (I6).
5. Terraform outputs: node names and internal IPs, which I5 turns into the Ansible inventory.

**Edge cases.**

- Spot VMs cut the cost a lot but can be stopped at any time. Fine for workers while learning; keep the control plane on-demand, since losing it alone takes the cluster down.
- Persistent disks are separate resources from the VMs: `terraform destroy` on the VMs must not delete data disks by surprise, and must delete them when the whole environment is torn down. Make it explicit.

**Future issues.**

- Three control-plane nodes for a highly available etcd (learning: stop one and watch the cluster keep working; stop two and watch it lose quorum).
- Managed instance groups for workers, to add nodes without editing Terraform by hand.

**Done when.** `terraform apply` creates the network and three VMs; `gcloud compute ssh --tunnel-through-iap` reaches each; none has a public IP; a node can reach the internet through NAT.

---

## I5 · Kubernetes with Kubespray

**Problem.** The VMs have no Kubernetes.

**Plan.**

1. `infra/ansible/`: Kubespray pinned to a release tag (git submodule, or its container image at that tag), with the inventory and `group_vars` kept outside Kubespray's own folder.
2. Generate `inventory.ini` from the Terraform outputs of I4 (a small script, or Terraform's `local_file`). Ansible reaches the nodes over IAP: an SSH `ProxyCommand` using `gcloud compute start-iap-tunnel`.
3. Settings to choose and write down: Kubernetes version (one Kubespray supports), the CNI (Kubespray's default, Calico, is fine), the pod and service CIDRs (must not overlap the VPC subnet), the container runtime (containerd).
4. Run `cluster.yml`. Fetch the admin kubeconfig; reach the API through an IAP tunnel to port 6443.
5. Write `docs/runbooks/kubespray.md`: create, add a node (`scale.yml`), upgrade (`upgrade-cluster.yml`), reset (`reset.yml`), and how to reach the API.

**Edge cases.**

- The kubeconfig is an admin credential: keep it out of git, and out of any CI secret until there is a narrower one.
- Kubespray's cloud-provider settings (`cloud_provider: gce`) belong to the in-tree cloud providers that upstream Kubernetes has removed. Do not rely on them: load balancing is done by Terraform (I4) and disks by the CSI driver (I6). Check what the pinned Kubespray version still supports.
- Upgrading Kubernetes means one minor version at a time.

**Future issues.**

- Back up etcd regularly (a CronJob or a Kubespray option) to GCS.
- Kubespray is the hard way on GCP; most teams there use GKE, Google's managed Kubernetes.

**Done when.** `kubectl get nodes` shows three `Ready` nodes, and a test Deployment of two `nginx` Pods on different workers can reach each other by Service name.

---

## I6 · Cluster add-ons

**Problem.** A bare Kubespray cluster has no persistent disks, no way in from the internet, no certificates and no metrics.

**Plan.** Install each with its Helm chart or Kubespray option, versions pinned, values committed under `infra/k8s/platform/`:

1. **Storage:** the GCE Persistent Disk CSI driver and a default `StorageClass` (`pd-balanced`, `WaitForFirstConsumer`, `allowVolumeExpansion: true`). Kubespray has an option for this driver; check its variable name in the pinned version. The driver needs GCP credentials: the node service account roles from I4.
2. **Gateway API:** the Gateway API CRDs and one controller (decide: Envoy Gateway, Traefik, or another). Its Service is a `NodePort` with fixed ports that match the load balancer in I4.
3. **cert-manager** with a Let's Encrypt `ClusterIssuer` (staging first, then production: the production endpoint has rate limits).
4. **metrics-server**, so `kubectl top` and autoscaling work.

**Edge cases.**

- A disk is zonal. A Pod whose disk is in zone A cannot start on a node in zone B; keep all nodes in one zone for now, or use regional disks.
- Let's Encrypt's HTTP-01 challenge needs DNS already pointing at the load balancer.

**Done when.** A test PVC binds to a new GCP disk and keeps its data when its Pod is deleted and recreated on another worker; a test page is served over HTTPS at the domain with a valid certificate.

---

## I7 · Data services in the cluster

**Problem.** TimescaleDB, Redis and Redpanda run in Docker Compose with settings that `scripts/dev.sh` applies by hand. In the cluster they need disks, backups and the same settings, applied as code.

**Plan.** Namespace `data`. Each runs as a StatefulSet (through an operator or chart), with a PersistentVolumeClaim per Pod and a stable DNS name.

1. **TimescaleDB:** decide in the phase between a Postgres operator (CloudNativePG) with a TimescaleDB-enabled image, if a compatible one exists for the Postgres version, and a plain StatefulSet on `timescale/timescaledb` with a backup CronJob. Either way:
   - two databases, `stockdb` and `keycloak`, with their own users (today both use `stockuser`)
   - backups to a GCS bucket, and **a tested restore**
   - the consumer's migrations still create the hypertable, the continuous aggregate and the policies (ADR-003); `prepareSchema` warns if the extension is missing, which must not happen here
2. **Redis:** one instance with `maxmemory 256mb` and `maxmemory-policy noeviction` (ADR-003 §4). Turn **AOF persistence on**: BFF sessions live in Redis, so losing it logs every user out (ADR-003 "Future work").
3. **Redpanda:** its Helm chart, one broker to start, with memory limits like `docker-compose.yml` (`--memory 1G`, container limit about 1.5 GB). A Kubernetes Job (with `rpk`) creates or alters the topics as `scripts/dev.sh` does: `stock-prices` with `retention.ms=43200000` and `segment.ms=3600000` (ADR-003 §3), `identity.events` with 7 days. `ensureTopic` never alters an existing topic.
4. **Secrets:** install External Secrets Operator; create the Secret Manager entries in Terraform and add their values with `gcloud`. Database passwords, `KC_BFF_CLIENT_SECRET`, `KC_PORTFOLIO_CLIENT_SECRET`, `KC_MAILER_CLIENT_SECRET`, `SESSION_ENCRYPTION_KEY`, SMTP credentials and Google OAuth credentials all come from there.
5. NetworkPolicies: the `data` namespace accepts connections only from `apps` and `identity`.

**Edge cases.**

- Deleting a StatefulSet does not delete its PVCs, and deleting a PVC deletes the disk (depending on the reclaim policy). Know which before cleaning up.
- Resource requests must fit the nodes: Redpanda and Keycloak alone need about 3 GB.
- The first run of the consumer creates the continuous aggregate `WITH DATA`; on an empty database that is instant.

**Future issues.**

- A Redpanda cluster of three brokers, and topic replication factor 3, once there are three workers.
- A Postgres replica and automatic failover (an operator gives this).
- Managed alternatives to compare later: Memorystore for Redis, Google's managed Kafka.

**Done when.** All three run in `data`; deleting each Pod brings it back with its data; the topic settings match ADR-003 (`rpk topic describe`); a backup has been restored into a scratch database and its row counts checked.

---

## I8 · Keycloak in the cluster

**Problem.** Keycloak runs in `start-dev` with a realm whose URLs all point at `localhost` (`roadmap/08-identity.md`, K1 "Future issues").

**Plan.**

1. Namespace `identity`. Run the image from I1 with `start --optimized`, through the Keycloak Operator or a plain Deployment; 2 replicas need Keycloak's cache clustering, so start with 1.
2. Run-time configuration from a ConfigMap and Secrets: `KC_DB_URL` to the `keycloak` database, `KC_HOSTNAME=https://<domain>`, HTTP enabled behind the Gateway with proxy headers trusted (check the current option names), the Kafka bootstrap servers and topic for the event listener (today command-line `--spi-events-listener--stock-kafka--…` flags).
3. The realm: `infra/keycloak/realm-stock-platform.json` hard-codes `http://localhost:5173` redirect URIs and `http://host.docker.internal:3005` for back-channel logout. Make those values come from environment variables (the realm import already reads `${KC_BFF_CLIENT_SECRET}` this way) so one file serves both development and the cluster. In the cluster the back-channel logout URL is `http://bff.apps.svc:3005/bff/backchannel-logout`.
4. The admin console is not exposed through the Gateway; reach it with `kubectl port-forward`.
5. Google sign-in: add the production redirect URI in Google's console; the consent screen needs verification for real users (`08-identity.md`).

**Edge cases.**

- `--import-realm` skips an existing realm (K1). After the first import, realm changes need a reimport or the admin API; decide how and write it in a runbook.
- Keycloak must never use `stockdb`.
- The issuer becomes `https://<domain>/realms/stock-platform`; the services' `JWT_ISSUER` and `KEYCLOAK_ISSUER_URL` must match it exactly, while `KEYCLOAK_INTERNAL_URL` and `JWKS_URL` use the in-cluster address.

**Done when.** Keycloak is ready in the cluster, the realm exists with the production URLs, and the login page loads at `https://<domain>/realms/stock-platform/account` with the custom theme.

---

## I9 · The apps, and one origin (Q9)

**Problem.** Nothing describes the apps to Kubernetes, and the reverse proxy from Q9 does not exist: the Vite proxy does its job in development.

**Plan.**

1. `infra/k8s/base/<service>/`: a Deployment, a Service and a ConfigMap per service; `infra/k8s/overlays/kubespray/` sets image tags (`docker.io/<user>/stock-<service>:<sha>`), replica counts and environment values. Use `configMapGenerator`, so a changed value changes the ConfigMap's name and restarts the Pods (environment variables are only read at start).
2. Every container: `envFrom` its ConfigMap and its Secret (from External Secrets); readiness probe `/health/ready`, liveness probe `/health/live`; CPU and memory requests and limits; non-root, read-only root filesystem where the app allows it.
3. Replicas, from how each service behaves:
   - **ingestor: exactly 1.** It generates the simulated prices; two would publish every tick twice. Deployment strategy `Recreate`.
   - **consumer:** at most the number of partitions of `stock-prices`.
   - **sse-service:** 2 or more (S2: each instance has one Redis reader).
   - **bff:** 2 (sessions are in Redis).
   - **portfolio: 1** until it is checked that the nightly cleanup (`CLEANUP_HOUR_UTC`) and its `identity.events` consumer are safe with two instances.
   - **mailer:** 1.
   - **frontend:** 2.
4. Migrations: check how the consumer and portfolio run theirs (phase 17's runner). With more than one replica starting at once, they must take a lock or run as a Kubernetes Job before the rollout.
5. The Gateway routes (Q9), replacing the Vite proxy:
   - `/bff`, `/stream`, `/quotes`, `/portfolio/` (with the slash) → `bff:3005`
   - `/realms`, `/resources` → `keycloak:8080`
   - everything else → `frontend:8080`
   - HTTP → HTTPS redirect; TLS from cert-manager
6. Production settings: `NODE_ENV=production` (gives the `__Host-session` cookie with `Secure`); `PUBLIC_ORIGIN=https://<domain>`; `TRUST_PROXY` set to the Gateway's address range (the pod CIDR), not left empty.
7. NetworkPolicies: only the Gateway reaches `bff`, `frontend` and `keycloak`; only `bff` reaches `sse-service` and `portfolio`.
8. `mailer`: an SMTP provider for real mail. GCP blocks outbound port 25; use 587.

**Edge cases.**

- `/stream` is Server-Sent Events: the Gateway must not buffer the response and must allow long-lived connections (raise its timeouts). When the upstream closes, the browser's side must close too, as the Vite proxy does (`apps/frontend/vite.config.ts`, phase 03 note). Test this by deleting the bff Pod during a stream.
- `/portfolio` without the slash is the app's page, served by the frontend; `/portfolio/` with it is the API.
- A rollout must not drop open streams abruptly: give the bff and sse-service a `terminationGracePeriodSeconds` long enough for their shutdown, and let S1's resume (`Last-Event-ID`) reconnect clients.
- The SSE service's readiness covers Redis only (phase 07 note): with Postgres down, history fails while the Pod reports ready. Decide whether to add the check.

**Done when.** At `https://<domain>`, a new account can register, log in, see live prices, open a chart, add to the watchlist, place a paper trade and log out; a deep link to `/chart/AAPL` loads; deleting any app Pod recovers without user action; the session cookie is `__Host-session` with `Secure`.

**Edge case, image pulls.** Docker Hub limits pulls per hour, anonymous pulls the most, and every node reaches it through the same Cloud NAT IP, so they share one limit. Check Docker Hub's current limits. If a rollout hits it (`ErrImagePull` mentioning rate limits), add an `imagePullSecret` with a read-only Docker Hub token: authenticated pulls get a higher limit. Private repositories need that secret anyway.

**Not in this stage.** Deploys are `kubectl apply -k` from the laptop, and there is no monitoring beyond `kubectl logs`. A GKE comparison was dropped by the owner (2026-12-17).

---

## Second stage (later, not yet planned in detail)

Decided by the owner (2026-12-17): once I1–I9 run, a second stage adds the following. Each gets its own plan, edge cases and "Done when" before it becomes a phase; none is in `PHASES.md` yet.

- **Artifact Registry instead of Docker Hub.** Terraform creates a Docker repository in the cluster's region with a cleanup policy (for example, keep the 10 newest versions per image), and a Workload Identity Pool for GitHub with an attribute condition that admits only this repository. CI logs in without a stored token (`google-github-actions/auth`, then `docker/login-action` with `oauth2accesstoken`); the node service account gets `roles/artifactregistry.reader`, so nodes pull with no `imagePullSecret`. Image names in the overlay change; delete the Docker Hub token afterwards.
- **Monitoring, written 2027-01-02, not yet installed:** the metrics, logs and traces below, plus Headlamp, on a new `worker-3`. What was built and how to run it: `docs/runbooks/monitoring.md`. Kafka is included (Redpanda's metrics, lag, two alerts, Redpanda Console). Still open: exporters for Postgres and Redis.
- **Metrics:** Prometheus and Grafana (kube-prometheus-stack), dashboards for nodes, Pods, Postgres and Redis memory against the 256 MB ceiling (ADR-003 §4), and a few alerts.
- **Logs:** Loki with a log collector, so every service's logs are searchable in Grafana.
- **Traces:** Tempo. The services do not emit traces today: they need OpenTelemetry instrumentation (Fastify, kafkajs, pg, ioredis) and trace context carried through Kafka messages to follow one tick from the ingestor to the browser. This is code work in every app, not only infrastructure.
- **Kafka monitoring:** Redpanda's metrics in Prometheus, consumer-group lag for `stock-prices` and `identity.events`, an alert when lag keeps growing, and optionally Redpanda Console to look at topics and messages.
- **Argo CD:** GitOps from `infra/k8s/overlays/kubespray`, so a merged change reaches the cluster without `kubectl`. Decide then how a new image SHA reaches the overlay (CI opens a pull request, Argo CD Image Updater, or by hand).

The cluster from I4 is sized for the first stage. The monitoring stack needs memory of its own: expect to add a worker.
