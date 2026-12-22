# Runbook: data services

TimescaleDB, Redis and Redpanda in namespace `data`, and the secrets they and the apps need (roadmap I7, phase 24). Plain manifests in `infra/k8s/data/`; External Secrets Operator in `infra/k8s/platform/external-secrets/`.

| Service | In-cluster address | Image | Disk |
|---|---|---|---|
| TimescaleDB | `timescaledb.data.svc:5432`, databases `stockdb` (user `stockuser`) and `keycloak` (user `keycloak`) | `timescale/timescaledb:2.28.3-pg15` | `data-timescaledb-0`, 10 Gi |
| Redis | `redis://redis.data.svc:6379` (no password) | `redis:7.4.12-alpine` | `data-redis-0`, 10 Gi |
| Redpanda | `KAFKA_BROKERS=redpanda.data.svc:9092` | `redpanda:v24.2.11` | `data-redpanda-0`, 10 Gi |

Same versions as `docker-compose.yml`, so the cluster runs what development tested. Only Pods in `apps`, `identity` and `data` can connect (`network-policy.yaml`).

Every command runs from the repository root, with the IAP tunnel open (`docs/runbooks/kubespray.md`, "Reach the API") and:

```bash
export KUBECONFIG=$PWD/infra/ansible/inventory/artifacts/admin.conf
```

## Secrets

Terraform (`infra/terraform/secrets.tf`) creates the Secret Manager entries, empty, and lets the nodes' service account read them. The values are added with `gcloud`, so they never reach the Terraform state or git:

```bash
# A random value (32 bytes, URL-safe: it goes into DATABASE_URL), never printed.
gen() { openssl rand -base64 32 | tr '+/' '-_' | tr -d '=\n'; }
for s in postgres-password stockdb-password keycloak-db-password kc-bootstrap-admin-password \
         kc-bff-client-secret kc-portfolio-client-secret kc-mailer-client-secret session-encryption-key; do
  gen | gcloud secrets versions add "$s" --project kubernetes-lab-2026 --data-file=-
done

# Values you have (phase 25): type them, nothing lands in the shell history.
read -rs v && printf '%s' "$v" | gcloud secrets versions add smtp-pass --project kubernetes-lab-2026 --data-file=-
```

`smtp-user`, `smtp-pass`, `google-client-id` and `google-client-secret` have no value yet. An ExternalSecret that names one of them stays `SecretSyncedError` until it has one.

External Secrets Operator reads the entries as the VM's service account, from the metadata server: there is no key file. The trade-off: any Pod on a node can ask the metadata server for that account's token, so any Pod could read these secrets. On GKE, Workload Identity would narrow this to one Kubernetes service account.

An `ExternalSecret` turns entries into a Kubernetes Secret; `template` can build a value such as a URL from them (example for phase 25):

```yaml
apiVersion: external-secrets.io/v1
kind: ExternalSecret
metadata:
  name: stockdb-url
  namespace: apps
spec:
  refreshInterval: 1h
  secretStoreRef: {kind: ClusterSecretStore, name: gcp-secret-manager}
  target:
    name: stockdb-url
    template:
      data:
        DATABASE_URL: "postgresql://stockuser:{{ .pw }}@timescaledb.data.svc:5432/stockdb"
  data:
    - secretKey: pw
      remoteRef: {key: stockdb-password}
```

**Changing a database password** needs two steps, because Postgres keeps its own copy (the init script runs only on an empty disk): add the new version in Secret Manager, wait for the ExternalSecret to refresh (or `kubectl annotate externalsecret <name> force-sync=$(date +%s) --overwrite`), then set it in Postgres with `ALTER ROLE stockuser PASSWORD '…'`, and restart the apps.

## Install (or reinstall)

After the platform add-ons (`docs/runbooks/cluster-addons.md`), and once Terraform has created the secrets and the values exist:

```bash
# 1. External Secrets Operator (CRDs need server-side apply), then its store.
kubectl apply --server-side -k infra/k8s/platform/external-secrets
kubectl -n external-secrets rollout status deploy/external-secrets-webhook
kubectl apply -f infra/k8s/platform/external-secrets/cluster-secret-store.yaml
kubectl get clustersecretstore                     # gcp-secret-manager  Valid  READY True

# 2. The data services. The topics Job retries until the broker is ready.
kubectl apply -k infra/k8s/data
kubectl -n data get externalsecret                 # timescaledb  SecretSynced
kubectl -n data rollout status sts/timescaledb
kubectl -n data rollout status sts/redis
kubectl -n data rollout status sts/redpanda
kubectl -n data wait --for=condition=complete job/redpanda-topics --timeout=5m
```

`kubectl apply -k` reports the StatefulSets as `configured` on every run even when nothing changed; `kubectl diff -k infra/k8s/data` shows whether anything really would.

## Checks

```bash
K="kubectl -n data"

# Topic settings (ADR-003): stock-prices 6 partitions, retention.ms 43200000, segment.ms 3600000;
# identity.events 3 partitions, retention.ms 604800000.
$K exec redpanda-0 -- rpk topic describe stock-prices identity.events -c | grep -E 'NAME|PARTITIONS|retention.ms |segment.ms '

# Not development mode: no "unsafe-bypass-fsync" in the start line, write caching off.
$K logs redpanda-0 | grep -E '^/opt/redpanda/bin/redpanda'
$K exec redpanda-0 -- rpk cluster config get write_caching_default        # false

# Redis: 256 MB, noeviction, AOF on.
$K exec redis-0 -- redis-cli config get maxmemory-policy
$K exec redis-0 -- redis-cli config get appendonly

# After the consumer has started (phase 25): hypertable, aggregate and the three policies.
$K exec timescaledb-0 -- psql -U postgres -d stockdb \
  -c "select hypertable_name, owner from timescaledb_information.hypertables" \
  -c "select proc_name, schedule_interval from timescaledb_information.jobs where job_id >= 1000"
```

**A Pod comes back with its data:** write a marker, delete the Pod, read it back. For Redpanda use a throwaway topic, and pass `-i` to `kubectl exec` so the message reaches `rpk`:

```bash
$K exec redis-0 -- redis-cli set probe yes
$K delete pod redis-0 && $K rollout status sts/redis
$K exec redis-0 -- redis-cli get probe && $K exec redis-0 -- redis-cli del probe

$K exec redpanda-0 -- rpk topic create probe -p 1
echo hello | $K exec -i redpanda-0 -- rpk topic produce probe
$K delete pod redpanda-0 && $K rollout status sts/redpanda
$K exec redpanda-0 -- rpk topic consume probe -o start -n 1 && $K exec redpanda-0 -- rpk topic delete probe
```

**Who can connect:** from a namespace other than `apps`, `identity` and `data` every port must be refused:

```bash
kubectl create namespace smoke
kubectl -n smoke run nc --rm -i --restart=Never --image=busybox:1.37 -- nc -z -w 3 timescaledb.data.svc 5432 \
  || echo "blocked, as it should be"
kubectl delete namespace smoke
```

## Backups

A CronJob dumps `stockdb` and `keycloak` every day at 03:00 UTC with `pg_dump -Fc`, into `gs://kubernetes-lab-2026-backups/timescaledb/<time>/`. The bucket deletes dumps after 14 days. Redis and Redpanda are not backed up: Redis holds caches and sessions (losing it logs users out), and Redpanda keeps price ticks for 12 hours.

```bash
# A backup now, and its logs. The "circular foreign-key constraints … continuous_agg" warning
# is expected (TimescaleDB's own dump tests show it) and harmless.
$K create job --from=cronjob/timescaledb-backup backup-now
$K wait --for=condition=complete job/backup-now --timeout=5m
$K logs job/backup-now -c dump; $K delete job backup-now

gcloud storage ls -l -r gs://kubernetes-lab-2026-backups/timescaledb/
```

## Restore

A TimescaleDB dump is restored into a database with the **same TimescaleDB version**, between `timescaledb_pre_restore()` and `timescaledb_post_restore()` (they stop the background jobs and fix the catalog). This restores into a scratch database `restore_check` and compares it with the source; to replace `stockdb` itself, stop the apps that use it, drop and recreate it (owner `stockuser`), and restore the same way.

```bash
DUMP=gs://kubernetes-lab-2026-backups/timescaledb/<time>/stockdb.dump
gcloud storage cp "$DUMP" /tmp/stockdb.dump
kubectl cp /tmp/stockdb.dump data/timescaledb-0:/tmp/stockdb.dump && rm /tmp/stockdb.dump

$K exec -i timescaledb-0 -- bash -ec '
psql -U postgres -qc "CREATE DATABASE restore_check TEMPLATE template0"
psql -U postgres -d restore_check -qc "CREATE EXTENSION timescaledb" -c "SELECT timescaledb_pre_restore()"
pg_restore -U postgres -d restore_check --no-owner /tmp/stockdb.dump
psql -U postgres -d restore_check -c "SELECT timescaledb_post_restore()"
rm /tmp/stockdb.dump'

# Compare row counts up to the newest tick in the dump (the source keeps growing).
CUT=$($K exec timescaledb-0 -- psql -U postgres -d restore_check -tAc "select max(time) from stock_ticks")
for db in stockdb restore_check; do
  $K exec timescaledb-0 -- psql -U postgres -d $db -tAc \
    "select '$db', count(*) from stock_ticks where time <= '$CUT'"
done

$K exec timescaledb-0 -- psql -U postgres -c "DROP DATABASE restore_check"
```

## Disks and teardown

Each StatefulSet has one PersistentVolumeClaim, and each claim is a GCP disk (`pd-balanced`, reclaim `Delete`):

- Deleting a Pod or the StatefulSet keeps the claim, so the data stays.
- Deleting the claim deletes the disk and its data, for good.
- Before the Terraform teardown, delete the claims while the cluster runs, or the disks keep costing money (about 1 USD a month each):

```bash
kubectl delete namespace data        # the StatefulSets, then:
kubectl get pvc -n data              # gone with the namespace; check no disk is left:
gcloud compute disks list --filter='name~^pvc-'
```

The Secret Manager entries and the backup bucket are not part of the teardown: the next cluster finds the same passwords and the old backups. `terraform destroy` of the whole configuration removes them too (the bucket with its dumps: `force_destroy`).

## Upgrade External Secrets Operator

The operator is the chart rendered once with `helm template`. For a new version, render again into the same file, keep the header comment, change the CRD URL's tag in `kustomization.yaml`, and read the release notes for API changes:

```bash
helm template external-secrets external-secrets --repo https://charts.external-secrets.io \
  --version <new> --namespace external-secrets --set installCRDs=false > /tmp/eso.yaml
```

## Troubleshooting

- **Redpanda crash-loops with "redpanda.rpc_server missing"** (or another config checker): the start-up checks outside development mode need `rpc_server` and `admin` in `redpanda.yaml` (the ConfigMap). The "NTP", "scheduler tuned", "IRQs affinity" and similar checks fail as non-fatal inside a container and can be ignored.
- **The topics Job is `Failed`**: it gives up after 6 tries (for example while the broker crash-loops). Fix the broker, then `kubectl -n data delete job redpanda-topics && kubectl apply -k infra/k8s/data`.
- **ExternalSecret `SecretSyncedError`**: the entry has no value yet, or the name is wrong. `kubectl describe externalsecret <name>` shows Google's error.
- **The first start of TimescaleDB logs `background worker … trying to connect to template database, exiting`**: the image's init script installs the extension in `template1`; the scheduler started for it stops itself. Harmless.
