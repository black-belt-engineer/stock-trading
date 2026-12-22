# Runbook: cluster add-ons

What a bare Kubespray cluster lacks, installed from plain manifests (no Helm) in `infra/k8s/platform/`. Each folder is a Kustomize folder that pins an upstream release and adds a small, commented patch where needed.

| Folder | What | Version | Namespace |
|---|---|---|---|
| `gateway-api` | Gateway API CRDs, Standard channel | v1.7.1 | (cluster-wide) |
| `cert-manager` | Certificates from Let's Encrypt; `cluster-issuers.yaml` has the staging and production issuers | v1.22.0 | `cert-manager` |
| `traefik` | The Gateway controller, its RBAC, GatewayClass `traefik` and Gateway `public` | v3.8.3 | `platform` |
| `metrics-server` | `kubectl top`, autoscaling | v0.9.2 | `kube-system` |
| `gce-pd-csi` | GCE Persistent Disk CSI driver (upstream `noauth` overlay), default StorageClass `pd-balanced` | v1.30.0 manifests, driver image v1.26.0 | `gce-pd-csi-driver` |

How traffic gets in: `https://<ip>.sslip.io` resolves to the static IP from `infra/terraform/gateway.tf`. The passthrough load balancer sends 80/443 to a worker unchanged; the Traefik Service lists that IP under `externalIPs`, so kube-proxy hands the packets to a Traefik Pod on 8000/8443; Traefik routes by the Gateway's listeners and the HTTPRoutes attached to them. Today the hostname is `34-172-137-225.sslip.io`.

Every command needs the kubeconfig and the IAP tunnel from `docs/runbooks/kubespray.md` ("Reach the API"), and runs from the repository root:

```bash
export KUBECONFIG=$PWD/infra/ansible/inventory/artifacts/admin.conf
```

## Install (or reinstall) everything

After `cluster.yml` on a new cluster, in this order. Each step is safe to repeat.

```bash
cd infra/k8s/platform

# 1. Gateway API CRDs. Server-side apply: the CRDs are too large for kubectl's client-side
#    "last-applied" annotation.
kubectl apply --server-side -k gateway-api

# 2. cert-manager (after the CRDs: it checks for them only when it starts), then its issuers
#    once the webhook is up.
kubectl apply --server-side -k cert-manager
kubectl -n cert-manager rollout status deploy/cert-manager-webhook
kubectl apply -f cert-manager/cluster-issuers.yaml

# 3. Traefik and the Gateway. cert-manager sees the Gateway and requests the certificate.
kubectl apply -k traefik
kubectl -n platform get gateway public            # PROGRAMMED True, ADDRESS = static IP
kubectl -n platform get certificate public-tls    # READY True after about 30 seconds

# 4. metrics-server
kubectl apply -k metrics-server
kubectl top nodes                                 # works about a minute later

# 5. The disk driver and the default StorageClass
kubectl apply -k gce-pd-csi
kubectl get csinode                               # both workers list pd.csi.storage.gke.io
```

`kubectl apply -k` warns that `spec.externalIPs is deprecated`: Kubernetes 1.36 still implements it (kube-proxy in IPVS mode here). See "Later" below.

## Check: a disk follows its Pod to another worker

A PVC gets a new GCP disk; data written on `worker-1` is still there when the Pod is recreated on `worker-2`:

```bash
kubectl create namespace smoke
kubectl -n smoke apply -f - <<'YAML'
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: data
spec:
  accessModes: [ReadWriteOnce]
  resources:
    requests: { storage: 10Gi }
YAML

# A Pod on the given worker that runs a command, then sleeps, with the disk at /data
disk_pod() {
  kubectl -n smoke apply -f - <<YAML
apiVersion: v1
kind: Pod
metadata:
  name: disk
spec:
  nodeSelector: { kubernetes.io/hostname: $1 }
  containers:
    - name: sh
      image: busybox:1.37.0
      command: [sh, -c, "$2; sleep 3600"]
      volumeMounts: [{ name: data, mountPath: /data }]
  volumes:
    - name: data
      persistentVolumeClaim: { claimName: data }
YAML
  kubectl -n smoke wait pod/disk --for=condition=Ready --timeout=240s
}

disk_pod worker-1 'date > /data/written-on-worker-1'
kubectl -n smoke get pvc data                              # Bound
gcloud compute disks list --filter='name~^pvc-' --format='table(name,type.basename(),sizeGb,users.basename())'   # attached to worker-1

kubectl -n smoke delete pod disk
disk_pod worker-2 true
kubectl -n smoke exec disk -- cat /data/written-on-worker-1   # the date from worker-1
```

## Check: a page over HTTPS with a valid certificate

```bash
kubectl -n smoke apply -f - <<'YAML'
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
spec:
  replicas: 1
  selector:
    matchLabels: { app: web }
  template:
    metadata:
      labels: { app: web }
    spec:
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
---
apiVersion: gateway.networking.k8s.io/v1
kind: HTTPRoute
metadata:
  name: web
spec:
  parentRefs:
    - { name: public, namespace: platform, sectionName: websecure }
  hostnames: [34-172-137-225.sslip.io]
  rules:
    - backendRefs: [{ name: web, port: 80 }]
YAML
kubectl -n smoke rollout status deploy/web

# No -k: curl must trust the certificate. Expect 200 and "Welcome to nginx!".
curl -sS https://34-172-137-225.sslip.io/ | grep -o '<title>.*</title>'
```

Clean up. Deleting the namespace deletes the PVC, and the StorageClass then deletes the GCP disk:

```bash
kubectl delete namespace smoke
gcloud compute disks list --filter='name~^pvc-'   # empty after a few seconds
```

## Certificates

- Issuer: the Gateway's annotation `cert-manager.io/cluster-issuer` (`traefik/gateway.yaml`). Production is in use. For experiments that may request many certificates, switch to `letsencrypt-staging` first: its certificates are untrusted, but its rate limits are generous.
- cert-manager renews the certificate by itself about 30 days before it expires (Let's Encrypt certificates last 90 days).
- sslip.io is not on the Public Suffix List, so its subdomains share Let's Encrypt's per-domain limit with every sslip.io user; Let's Encrypt has raised that limit for sslip.io. If issuance fails with `rateLimited`, use staging and try production later.
- Inspect: `kubectl -n platform describe certificate public-tls`, then the `certificaterequest`, `order` and `challenge` objects.

## After a rebuild: a new static IP

If the teardown destroyed the static IP, the next `terraform apply` gets a new one, and the hostname changes with it. `docs/runbooks/apps.md` ("Install", step 1) replaces the old one everywhere under `infra/k8s` with one command: the Traefik Service and Deployment, both Gateway listeners, and the apps' overlay. Do it before installing Traefik. The examples in this runbook still show the old name.

If Traefik was already installed, apply `traefik` again; cert-manager gets a certificate for the new name.

## When something goes wrong

- **`curl` times out:** `gcloud compute backend-services get-health gateway --region us-central1`. Both workers should be `HEALTHY` (the probe is TCP 80 on the static IP). If not, check the Traefik Pods and that the Service still has the IP: `kubectl -n platform get svc traefik`.
- **404 from Traefik:** no HTTPRoute matches the hostname and path, or the route is not accepted: `kubectl get httproute -A`, then `kubectl -n <ns> describe httproute <name>` and look at `Accepted` / `ResolvedRefs`. A Gateway listener whose port is not one of Traefik's entry points (8000, 8443) is refused; see the Traefik logs.
- **A PVC stays `Pending`:** normal until a Pod uses it (`WaitForFirstConsumer`). If a Pod is waiting too, `kubectl describe pvc` and the driver's logs: `kubectl -n gce-pd-csi-driver logs deploy/csi-gce-pd-controller -c gce-pd-driver`. Permission errors point at the `k8s-nodes` roles in `infra/terraform/vms.tf`.
- **The `csi-snapshotter` container logs errors about `VolumeSnapshot`:** expected. Upstream's manifests include the snapshot sidecar, but the VolumeSnapshot CRDs are not installed. Nothing else is affected.
- **`kubectl top` says metrics are not available:** wait a minute after install; then `kubectl -n kube-system logs deploy/metrics-server`.

## Later

- `spec.externalIPs` is deprecated in Kubernetes 1.36. If a later Kubernetes or kube-proxy drops it, the alternatives are Traefik on `hostPort` 80/443 on the workers, or a proxy load balancer that forwards to NodePorts.
- Traefik sees a node's address as the client, not the visitor's: kube-proxy SNATs traffic for `externalTrafficPolicy: Cluster`. `Local` would keep the visitor's address but only send traffic to workers running a Traefik Pod.
