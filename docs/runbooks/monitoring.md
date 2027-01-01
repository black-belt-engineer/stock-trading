# Runbook: monitoring

Three web pages, all only reachable from the laptop:

- **Headlamp** shows what runs in the cluster: nodes, Pods, events, logs.
- **Grafana** shows how the apps and Kafka are doing: metrics, logs and traces.
- **Redpanda Console** shows what is inside Kafka: topics, messages, consumer groups.

| Tool | What it does | Values file in `infra/k8s/monitoring/` |
|---|---|---|
| Headlamp | The cluster as a web page, read-only | `headlamp-values.yaml`, `headlamp-role.yaml` |
| Prometheus | Stores metrics (numbers over time) | `prometheus-values.yaml` |
| Grafana | Shows everything below | `prometheus-values.yaml` (same chart) |
| Loki | Stores logs | `loki-values.yaml` |
| Alloy | Reads every Pod's log and sends it to Loki | `alloy-values.yaml` |
| Tempo | Stores traces (the path of one request through the services) | `tempo-values.yaml` |
| Redpanda Console | Kafka as a web page | `console-values.yaml` |

How the data gets there:

```
apps ── metrics ──────────────> Prometheus ─┐
     ── traces ───────────────> Tempo ──────┼─> Grafana
     ── stdout ──> Alloy ─────> Loki ───────┘
nodes, Pods, Redpanda <── read by ── Prometheus
```

The apps contain no monitoring code. `packages/telemetry` is loaded before each Node service (the `CMD` in its Dockerfile) and wraps the libraries it uses: HTTP, Fastify, Kafka, Postgres, Redis. Where it sends the data is in `infra/k8s/base/kustomization.yaml`. Without those settings, as in development, it does nothing.

Prometheus replaces Mimir, the "M" in LGTM: Mimir does the same job for installations too big for one Prometheus.

Nothing is stored on a disk. When a monitoring Pod is deleted, its history is gone.

## 1. Add worker-3

The monitoring runs on its own node (about 1.60 USD a day), because the other two workers have almost no CPU left to reserve. Every values file pins its Pods to `worker-3`, so they stay `Pending` until it exists.

```bash
cd infra/terraform
terraform plan      # must say: 1 to add, 0 to change, 0 to destroy
terraform apply
```

Then install Kubernetes on it with `docs/runbooks/kubespray.md`, "Add a worker", step 3. `worker-3` is already in the inventory.

## 2. Install

From the repository root, with the IAP tunnel open and the cluster's kubeconfig:

```bash
export KUBECONFIG=$PWD/infra/ansible/inventory/artifacts/admin.conf
kubectl get nodes                                 # worker-3 is Ready

# Once per laptop: where the charts come from. Loki and Tempo moved to grafana-community.
helm repo add prometheus-community https://prometheus-community.github.io/helm-charts
helm repo add grafana https://grafana.github.io/helm-charts
helm repo add grafana-community https://grafana-community.github.io/helm-charts
helm repo add headlamp https://kubernetes-sigs.github.io/headlamp/
helm repo add redpanda https://charts.redpanda.com

cd infra/k8s/monitoring

# The namespace, Headlamp's role and our two dashboards
kubectl apply -k .

# Let the monitoring reach Redpanda. Only this file: the rest of data/ stays as it is.
kubectl -n data apply -f ../data/network-policy.yaml

# The charts. The same command installs, and later updates after a change to a values file.
helm upgrade --install prometheus prometheus-community/kube-prometheus-stack --version 97.3.1 -n monitoring -f prometheus-values.yaml
helm upgrade --install loki       grafana-community/loki                     --version 22.8.4 -n monitoring -f loki-values.yaml
helm upgrade --install tempo      grafana-community/tempo                    --version 3.2.2  -n monitoring -f tempo-values.yaml
helm upgrade --install alloy      grafana/alloy                              --version 1.17.0 -n monitoring -f alloy-values.yaml
helm upgrade --install headlamp   headlamp/headlamp                          --version 0.47.0 -n monitoring -f headlamp-values.yaml
helm upgrade --install console    redpanda/console                           --version 3.15.0 -n monitoring -f console-values.yaml

kubectl -n monitoring get pods                    # all Running after 2-3 minutes
```

Keep the release names: the services are called after them (`loki`, `tempo`), and the apps and Grafana use those names.

## 3. Deploy the apps with telemetry

Logs, nodes and Pods work right after step 2. Metrics and traces of the apps need images that contain `packages/telemetry`: merge to `master`, wait for the `images` workflow, then set the new tag and apply (`docs/runbooks/apps.md`, "Deploy a new version").

## Open Headlamp

```bash
kubectl -n monitoring port-forward svc/headlamp 8081:80
kubectl -n monitoring create token headlamp --duration=8h      # in a second terminal
```

Open <http://localhost:8081> and paste the token. Secrets and every change are refused; that is the role, not a fault.

## Open Grafana

```bash
kubectl -n monitoring port-forward svc/prometheus-grafana 3000:80
kubectl -n monitoring get secret prometheus-grafana -o jsonpath='{.data.admin-password}' | base64 -d; echo
```

Open <http://localhost:3000>, user `admin`.

- **Dashboards → Stock apps:** requests, errors, response times, Kafka messages, memory, and errors in the logs.
- **Dashboards → Kafka:** consumer lag, consumers, messages, latency, disk and memory of the broker.
- **Dashboards → Kubernetes / …:** nodes, namespaces and Pods, ready-made by the chart.
- **Explore → Loki:** logs. `{app="consumer"}`, or `{namespace="apps"} |= "error"`.
- **Explore → Tempo → Search:** traces. Pick service `bff` and open one to see where the time went.

From a log line with a `trace_id`, a link opens the trace. From a span in a trace, a link opens what that service logged around that moment.

## Open Redpanda Console

```bash
kubectl -n monitoring port-forward svc/console 8082:8080
```

Open <http://localhost:8082>. There is no login, and it can **delete topics and messages**, so be careful what you click.

## Kafka: what to watch

**Consumer lag** is the number of messages written but not yet processed. Near 0 is healthy. A short peak after a restart is normal; a line that keeps climbing means the consumer is too slow or stuck.

Two alerts (`prometheus-values.yaml`) appear in Grafana under Alerting. Nobody gets a message, because Alertmanager is off.

- `KafkaConsumerBehind`: a group has been more than 1000 messages behind for 5 minutes.
- `KafkaConsumerGone`: a group has had no consumer for 5 minutes.

To see it happen, stop the consumer, watch the lag climb, then start it again and watch it fall:

```bash
kubectl -n apps scale deploy/consumer --replicas=0
kubectl -n apps scale deploy/consumer --replicas=1
```

The group `portfolio-identity` has no lag line until the first account is deleted: before that it has not read anything.

## Check

```bash
kubectl -n monitoring port-forward svc/prometheus-operated 9090:9090 &
# After a minute: one line per service
curl -sG localhost:9090/api/v1/query --data-urlencode 'query=count by (job) (nodejs_eventloop_utilization_ratio)' | grep -o '"job":"[^"]*"'
kill %1
```

## Good to know

- Health checks and `/stream` are left out of the metrics and traces. A stream stays open for minutes and would spoil the response times.
- A price's path has two traces, one in the ingestor and one in the consumer. The consumer handles messages in batches, so its trace *links* to the ingestor's instead of continuing it.
- Every request is traced. Before a heavy load test, keep 1 in 10 by adding these two lines to the `telemetry` ConfigMap in `infra/k8s/base/kustomization.yaml`:
  `OTEL_TRACES_SAMPLER=parentbased_traceidratio` and `OTEL_TRACES_SAMPLER_ARG=0.1`. Metrics still count everything.

## When something goes wrong

- **Pods stay `Pending`:** `worker-3` is missing or not `Ready`.
- **No metrics or traces from the apps:** the images are older than `packages/telemetry`, or the Pods have no `OTEL_…` settings: `kubectl -n apps exec deploy/bff -- env | grep OTEL`.
- **The Kafka dashboard is empty, or Console cannot connect:** the network policy is missing: `kubectl -n data get networkpolicy redpanda-from-monitoring`.
- **No logs in Grafana:** `kubectl -n monitoring logs deploy/alloy -c alloy`.

## Remove

```bash
cd infra/k8s/monitoring
helm -n monitoring uninstall console headlamp alloy tempo loki prometheus
kubectl delete -k .
```

The apps keep running; their data is dropped. To stop paying for `worker-3`, remove the node (`kubespray.md`, "Add a worker", last line).
