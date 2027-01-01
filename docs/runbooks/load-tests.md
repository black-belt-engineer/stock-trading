# Runbook: load tests

Four [k6](https://grafana.com/docs/k6/latest/) scripts in `load-tests/`. They are TypeScript, which k6 runs directly; `pnpm --filter @stock-platform/load-tests lint` checks the types. They go the way a visitor goes: load balancer, Traefik, bff, services, Redis and TimescaleDB, signed in through Keycloak.

| Script | Question it answers | Page visits a second | Open streams | Time, plus sign-in |
|---|---|---|---|---|
| `smoke.ts` | Do the scripts and the cluster work? | one user, each page once | 1 | 30 s |
| `average.ts` | Is a normal busy day fast? | 10 | 50 | 13 min |
| `stress.ts` | Where is the limit? | 20, 40, 60, 80, 100 | up to 200 | 16 min, or until it breaks |
| `spike.ts` | Does it survive a sudden crowd, and recover? | 10 → 80 → 10 | 50 → 200 → 50 | 6 min |

One page visit is about 3.5 requests: 40% dashboard, 30% chart, 15% history, 15% portfolio with a buy and a sell.

## Where the numbers come from

From `infra/terraform/vms.tf` and `infra/k8s`:

- Traffic reaches only `worker-1` and `worker-2`, both `e2-standard-2`: **4 vCPUs and 16 GB together**. The databases, Redpanda and Keycloak run on them too.
- No container has a CPU limit, so under load they all compete for those 4 vCPUs. CPU should run out first.
- bff and sse-service have two Pods each. portfolio, Redis, TimescaleDB and Keycloak have one. A Node process uses about one core, so portfolio can also be the first to fill up.
- The apps have a 256 MB memory limit. A Pod above it is killed and restarted (`OOMKilled`).
- There is no autoscaler.

Assuming about 10 ms of CPU for a request in all services together, and about 1 vCPU used by everything in the background, the limit is near 300 requests a second, or 85 visits. **That is an estimate, not a measurement.** So the average test stays at about a tenth of it and the stress test goes past it. After the first stress run, set `average.ts` and `spike.ts` from the real limit.

The response-time limits in the scripts (95% of requests under 500 ms on an average day) are a choice too, as the project has no target yet.

## Run

Use [Cloud Shell](https://shell.cloud.google.com), not the laptop (400 virtual users need memory, and home internet would be measured too) and not the cluster (k6 would use the CPU it is measuring). It is free.

```bash
# k6, the version the scripts were written with
curl -sSL https://github.com/grafana/k6/releases/download/v2.4.0/k6-v2.4.0-linux-amd64.tar.gz | tar xz
export PATH=$PATH:$PWD/k6-v2.4.0-linux-amd64

# The scripts: clone the repository, or upload the folder load-tests/
cd load-tests

# The hostname changes with the static IP
IP=$(gcloud compute addresses describe gateway --region us-central1 --project kubernetes-lab-2026 --format='value(address)')
export BASE_URL=https://${IP//./-}.sslip.io
# Any password of 8 characters or more. Use the same one every time.
read -rs LOAD_TEST_PASSWORD && export LOAD_TEST_PASSWORD

k6 run smoke.ts
k6 run average.ts
k6 run stress.ts
k6 run spike.ts
```

One at a time, in this order. Wait a few minutes between them, so one test does not start on the leftovers of another.

Each test first signs in its accounts (`loadtest-1@example.com` to `loadtest-50@example.com`), one by one. The first run registers them, which takes longer.

**Watch the cluster** from the laptop, with the IAP tunnel open:

```bash
kubectl top nodes
kubectl top pods -A --sort-by=cpu | head -15
kubectl get pods -A | grep -v Running      # should list nothing that is broken
kubectl -n apps get pods                   # RESTARTS should not go up
```

## Read the result

- **Exit code 0:** every threshold passed. **99:** at least one did not; it has a ✗ in the summary.
- **`http_req_duration{scenario:browse}`** is the number to look at. The one without a scenario includes the streams, which always take 25 seconds.
- **`request timeout` warnings are normal.** k6 cannot read event streams, so each stream is a request that is cut off after 25 seconds on purpose. Real failures are in `streams_failed`.
- **`dropped_iterations`:** visits k6 could not start because all its virtual users were waiting. The cluster is too slow, or Cloud Shell is: check `top` there.
- **Stress stopped early:** that is the expected end. The time it stopped at gives the step (3 minutes each, after sign-in). The thresholds count from the start of the test, so the real limit is often one step lower.
- **503 on `/portfolio/orders`:** the latest price is older than 5 seconds. The price pipeline (ingestor, Redpanda, consumer) cannot keep up.

Not tested: many people signing in at the same moment. Sign-in happens before the measuring starts.

## Clean up

The accounts stay in Keycloak, and their orders in `stockdb`. To remove both, delete the `loadtest-` users in the admin console (`apps.md`, "Keycloak"). The portfolio service then deletes their data. Destroying the cluster removes everything as well.
