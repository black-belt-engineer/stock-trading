# Runbook: Keycloak and the apps

Keycloak (namespace `identity`) and the seven apps (namespace `apps`), with the public routes (roadmap I8 and I9, phase 25). Plain manifests with Kustomize:

| Folder | What it holds |
|---|---|
| `infra/k8s/base/<service>/` | Deployment, Service (if something connects to it), ExternalSecret, and its settings as a generated ConfigMap |
| `infra/k8s/base/routes.yaml` | The one public origin: which path goes to which Service, and HTTP to HTTPS |
| `infra/k8s/base/network-policies.yaml` | Who may connect to whom |
| `infra/k8s/overlays/kubespray/` | What belongs to this cluster: **hostname, image tags, replica counts** |
| `infra/keycloak/kustomization.yaml` | The realm file as a ConfigMap |

Every command runs from the repository root, with the IAP tunnel open (`docs/runbooks/kubespray.md`, "Reach the API") and:

```bash
export KUBECONFIG=$PWD/infra/ansible/inventory/artifacts/admin.conf
```

## Install

Needs, in this order: the VMs (`infra/terraform/README.md`), Kubernetes (`kubespray.md`), the add-ons (`cluster-addons.md`), and External Secrets with the data services (`data-services.md`).

**1. The hostname.** It is made from the static IP, so it changes when the IP does. Replace the old one everywhere, *before* installing Traefik. The spelling with dashes goes first: in `sed` a dot matches any character, so the other way round would change both to dots.

```bash
OLD=34.172.137.225
NEW=$(terraform -chdir=infra/terraform output -raw gateway_ip)
grep -rlE "$OLD|${OLD//./-}" infra/k8s | xargs sed -i "s/${OLD//./-}/${NEW//./-}/g; s/$OLD/$NEW/g"
git diff --stat      # traefik.yaml, gateway.yaml and overlays/kubespray/kustomization.yaml
```

**2. The image tags.** Manifests name the exact commit the images were built from. CI pushes all eight on every merge to `master`:

```bash
SHA=$(git rev-parse origin/master)
gh run list --workflow images.yml --limit 1      # must be a success for that commit
sed -i -E "s/newTag: [0-9a-f]{40}/newTag: $SHA/" infra/k8s/overlays/kubespray/kustomization.yaml
```

**3. Apply.**

```bash
kubectl diff  -k infra/k8s/overlays/kubespray     # later runs: what would change
kubectl apply -k infra/k8s/overlays/kubespray

kubectl get externalsecret -A                     # all SecretSynced
kubectl -n identity rollout status deploy/keycloak --timeout=6m
kubectl -n apps rollout status deploy/bff --timeout=6m
kubectl -n apps get pods
kubectl get httproute -A
```

On a first install the bff Pods restart a few times until Keycloak is ready. That is normal: the bff reads Keycloak's settings when it starts.

## Checks

```bash
HOST=$(kubectl -n platform get gateway public -o jsonpath='{.spec.listeners[?(@.name=="websecure")].hostname}')

curl -sSI http://$HOST/ | grep -iE '^HTTP|^location'          # 301 to https://<host>/ (no odd port)
curl -sS https://$HOST/chart/AAPL | grep -o '<div id="root"'   # a deep link gets the app
curl -sS https://$HOST/portfolio | grep -o '<div id="root"'    # the page, from the frontend
curl -sS -o /dev/null -w '%{http_code}\n' https://$HOST/portfolio/watchlist      # 401: the API, from the bff
curl -sS https://$HOST/realms/stock-platform/.well-known/openid-configuration | grep -o '"issuer":"[^"]*"'
```

Then in a browser at `https://<host>`: register, log in, watch live prices, open a chart, add to the watchlist, place a paper trade, log out. In the developer tools the session cookie is `__Host-session` with `Secure`.

**The price stream.** Keep the dashboard open with the Network tab on `/stream`:

- It stays open for several minutes, with prices arriving as they happen and not in batches.
- `kubectl -n apps delete pod -l app=bff` ends it, the browser opens a new one within seconds, and prices continue.

**Any Pod can go.** Each comes back by itself, and the app keeps working or recovers:

```bash
for app in ingestor consumer sse-service bff portfolio mailer frontend; do
  kubectl -n apps delete pod -l app=$app && kubectl -n apps rollout status deploy/$app
done
```

**Network policies.** From another namespace nothing in `apps` answers:

```bash
kubectl create namespace smoke
kubectl -n smoke run nc --rm -i --restart=Never --image=busybox:1.37 -- nc -z -w 3 sse-service.apps.svc 3003 \
  || echo "blocked, as it should be"
kubectl delete namespace smoke
```

## Deploy a new version, or go back

Set the tag (step 2 above; for a rollback, an older commit), then `kubectl apply -k infra/k8s/overlays/kubespray`. Database migrations only go forward: an older image refuses to start on a newer schema.

A changed setting in a `configMapGenerator` restarts the Pods by itself, because the ConfigMap's name contains a hash of its content. A changed **secret** does not: after the ExternalSecret has refreshed (within an hour), run `kubectl -n apps rollout restart deploy/<app>`.

## Keycloak

**Admin console.** It is not on the public hostname. Forward the port and open <http://localhost:8080/admin>. Use local port 8080: Keycloak is told that address (`KC_HOSTNAME_ADMIN`).

```bash
kubectl -n identity port-forward deploy/keycloak 8080:8080
gcloud secrets versions access latest --secret kc-bootstrap-admin-password --project kubernetes-lab-2026   # user: admin
```

**Changing the realm.** Keycloak imports the realm file only when the realm does not exist, so editing `infra/keycloak/realm-stock-platform.json` changes nothing in a running cluster. Two ways:

- *Keep the users:* make the change in the admin console, and make the same change in the file, so the next new cluster has it too.
- *Start over:* delete the realm in the admin console (Realm settings → Action → Delete), then `kubectl -n identity rollout restart deploy/keycloak`. **This deletes every account.** Their watchlists and trades stay in `stockdb` until the portfolio service's nightly cleanup.

A new hostname counts as a realm change: the redirect URLs of client `stock-bff` are written at import. A new cluster has an empty database, so it imports them correctly.

## Optional features, off for now

Both are off (owner, 2026-12-22).

- **Welcome mail:** add values to `smtp-user` and `smtp-pass` (`data-services.md`, "Secrets"). Give the mailer an ExternalSecret with `SMTP_USER`, `SMTP_PASS` and `KC_MAILER_CLIENT_SECRET`, like the bff's, and a `secretRef` to it. Add `MAIL_FROM` to its ConfigMap, and `APP_URL=https://<host>` in the overlay. Port 587 is the default; GCP blocks 25.
- **Google sign-in:** create an OAuth client with the redirect URI `https://<host>/realms/stock-platform/broker/google/endpoint`; it has not been checked that Google accepts an sslip.io name. Then enable the provider `google` in the admin console with the client's id and secret.

## Teardown

The apps have no disks. Deleting the data services' claims first is what matters: see `data-services.md`, "Disks and teardown", then `infra/terraform/README.md`.

## Troubleshooting

- **Login pages answer 500, and Keycloak logs `No resolvable bootstrap urls`:** Keycloak's event listener creates its Kafka client on the first event and fails when the name `redpanda.data.svc` does not resolve, which is the case while the Redpanda Pod is not ready. Fix Redpanda (`kubectl -n data get pods`); Keycloak recovers by itself on the next request.
- **bff in `CrashLoopBackOff` with `OIDC discovery failed: issuer is …`:** `KEYCLOAK_ISSUER_URL` and `KC_HOSTNAME` in the overlay differ. They must be the same hostname.
- **Keycloak shows "Invalid parameter: redirect_uri":** the realm was imported with another hostname. See "Changing the realm".
- **404 from Traefik on every path:** the hostname does not match the Gateway's listener, or a route was not accepted: `kubectl describe httproute -A`, look at `Accepted` and `ResolvedRefs`.
- **502 or a timeout for one Service only:** its Pods are not ready, or a NetworkPolicy blocks the caller.
- **`ErrImagePull` that mentions a rate limit:** Docker Hub limits anonymous pulls, and all nodes share one address (Cloud NAT). Wait, or add an `imagePullSecret` with a read-only Docker Hub token.
