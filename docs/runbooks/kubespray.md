# Runbook: the Kubespray cluster

The lab cluster: four VMs from `infra/terraform` (`cp-1`, `worker-1`, `worker-2` and, for the monitoring, `worker-3`, zone `us-central1-a`), Kubernetes installed by Kubespray from `infra/ansible`. Nothing has a public IP: SSH and the Kubernetes API go through IAP tunnels from the laptop.

| What | Where |
|---|---|
| Kubespray | `infra/ansible/kubespray`, a git submodule pinned at tag `v2.32.0` |
| Inventory | `infra/ansible/inventory/inventory.ini` (node names, the IAP SSH settings) |
| Cluster settings | `infra/ansible/inventory/group_vars/k8s_cluster.yml` (Kubernetes 1.36.4, containerd, Calico VXLAN, Pod and Service ranges) |
| Admin kubeconfig | `infra/ansible/inventory/artifacts/admin.conf`, written by Kubespray. **Not in git**: it is a full admin credential |

## Once per laptop

```bash
# Fetch Kubespray at the pinned tag (a fresh clone has an empty folder)
git submodule update --init infra/ansible/kubespray

# Ansible and Kubespray's Python dependencies, in a virtualenv (gitignored)
cd infra/ansible
python3 -m venv .venv
.venv/bin/pip install -r kubespray/requirements.txt
```

Every command below runs from `infra/ansible/kubespray`, so Kubespray's own `ansible.cfg` applies, and needs your OS Login user name (made from your Google account):

```bash
cd infra/ansible/kubespray
export OSLOGIN_USER=$(gcloud compute os-login describe-profile --format='value(posixAccounts[0].username)')
```

The first `gcloud compute ssh <node> --zone us-central1-a --tunnel-through-iap` creates `~/.ssh/google_compute_engine` and registers it with OS Login; Ansible uses the same key.

## Create the cluster

1. Create the VMs: `terraform apply` in `infra/terraform` (see its README).
2. Check Ansible reaches every node:

   ```bash
   ../.venv/bin/ansible -i ../inventory/inventory.ini all -u "$OSLOGIN_USER" -m ping
   ```

3. Install Kubernetes (about 20 minutes):

   ```bash
   ../.venv/bin/ansible-playbook -i ../inventory/inventory.ini -u "$OSLOGIN_USER" -b cluster.yml
   ```

4. Install the add-ons (Gateway, certificates, disks, metrics): `docs/runbooks/cluster-addons.md`. The monitoring comes last: `docs/runbooks/monitoring.md`.

## Reach the API

The API listens on `cp-1:6443`, reachable only through IAP. Open a tunnel in a second terminal and leave it running:

```bash
gcloud compute start-iap-tunnel cp-1 6443 --local-host-port=localhost:6443 --zone us-central1-a
```

Kubespray writes the kubeconfig with the node's internal IP. Point it at the tunnel once after each `cluster.yml` (the API certificate already includes `127.0.0.1`):

```bash
export KUBECONFIG=$PWD/../inventory/artifacts/admin.conf
kubectl config set-cluster cluster.local --server=https://127.0.0.1:6443
kubectl get nodes
```

## Check the cluster

All four nodes `Ready`, then two `nginx` Pods on different workers that reach each other by Service name (cross-node Pod traffic goes through Calico's VXLAN tunnel, so this also checks the firewall):

```bash
kubectl get nodes -o wide

kubectl create namespace smoke
kubectl -n smoke apply -f - <<'YAML'
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
spec:
  replicas: 2
  selector:
    matchLabels: { app: web }
  template:
    metadata:
      labels: { app: web }
    spec:
      # At most one Pod per node, so the two Pods land on different workers.
      affinity:
        podAntiAffinity:
          requiredDuringSchedulingIgnoredDuringExecution:
            - labelSelector:
                matchLabels: { app: web }
              topologyKey: kubernetes.io/hostname
      containers:
        - name: nginx
          image: nginx:1.30.9-alpine
          ports: [{ containerPort: 80 }]
---
apiVersion: v1
kind: Service
metadata:
  name: web
spec:
  selector: { app: web }
  ports: [{ port: 80 }]
YAML
kubectl -n smoke rollout status deployment/web
kubectl -n smoke get pods -o wide

# From each Pod: the Service by name (DNS + kube-proxy), then every Pod by IP (one of them
# is on the other worker, so that request crosses nodes through the VXLAN tunnel).
ips=$(kubectl -n smoke get pods -l app=web -o jsonpath='{.items[*].status.podIP}')
for p in $(kubectl -n smoke get pods -l app=web -o name); do
  for target in web $ips; do
    echo "$p -> $target: $(kubectl -n smoke exec "$p" -- wget -qO- -T 5 "http://$target" | grep -o '<title>.*</title>')"
  done
done

kubectl delete namespace smoke
```

## Add a worker (`scale.yml`)

1. Add a `worker_3` VM in `infra/terraform/vms.tf` (copy `worker_2`) and `terraform apply`.
2. Add `worker-3` under `[kube_node]` in `inventory.ini`.
3. Refresh the facts of all nodes, then install only the new one:

   ```bash
   ../.venv/bin/ansible-playbook -i ../inventory/inventory.ini -u "$OSLOGIN_USER" -b playbooks/facts.yml
   ../.venv/bin/ansible-playbook -i ../inventory/inventory.ini -u "$OSLOGIN_USER" -b scale.yml --limit=worker-3
   ```

To remove a worker: `remove-node.yml -e node=worker-3`, with the node still in the inventory; then take it out of `inventory.ini` and `vms.tf`.

## Upgrade Kubernetes (`upgrade-cluster.yml`)

One minor version at a time (1.36 → 1.37, never 1.36 → 1.38). A newer Kubernetes usually needs a newer Kubespray:

1. Move the submodule to the next Kubespray tag and reinstall its requirements:

   ```bash
   git fetch --tags && git checkout v2.33.0   # example tag; run inside the submodule
   ../.venv/bin/pip install -r requirements.txt
   ```

2. Read that release's notes, set `kube_version` in `group_vars/k8s_cluster.yml` to a version it supports, then:

   ```bash
   ../.venv/bin/ansible-playbook -i ../inventory/inventory.ini -u "$OSLOGIN_USER" -b upgrade-cluster.yml
   ```

   It drains and upgrades one node at a time. Commit the submodule move and the new `kube_version` together.

## Reset (`reset.yml`)

Removes Kubernetes from the nodes, keeps the VMs. All cluster data (etcd, volumes on the nodes) is lost. It asks for confirmation:

```bash
../.venv/bin/ansible-playbook -i ../inventory/inventory.ini -u "$OSLOGIN_USER" -b reset.yml
```

To get rid of the VMs too, use the teardown in `infra/terraform/README.md` instead; the reset is then not needed.

## When something goes wrong

- **A worker is `NotReady` / Ansible cannot reach it:** `gcloud compute instances list`; if it shows `TERMINATED`, `gcloud compute instances start worker-1 --zone us-central1-a`. It rejoins by itself.
- **`kubectl` hangs or says connection refused:** the IAP tunnel to 6443 is not running, or the kubeconfig still has the internal IP (repeat `set-cluster` above).
- **A rerun of `cluster.yml`** is safe: Kubespray only changes what differs.
- **A VM was recreated** (new internal IP): Kubespray caches each node's facts for a day (`fact_caching` in its `ansible.cfg`) and will use the old IP, failing with `ping` errors. Add `--flush-cache` to the next `ansible-playbook` run.
- **Spot workers** (if you switch them back on in `vms.tf`): Google can stop one at any time. On 2026-12-21 `worker-1` was preempted twice within 20 minutes, each time in the middle of `cluster.yml`, which then stops with the worker `UNREACHABLE`. Check with `gcloud compute operations list --filter='operationType=compute.instances.preempted'`, start the VM again and rerun `cluster.yml`.
