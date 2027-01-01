# Terraform: the GCP lab

Everything in GCP is created from this folder, except the bootstrap below. One environment, one project (`kubernetes-lab-2026`), region `us-central1`.

| File | What it holds |
|---|---|
| `backend.tf` | Where the state is kept: the GCS bucket from the bootstrap |
| `main.tf` | Version pins, the provider, the billing budget, the APIs |
| `network.tf` | VPC `lab`, subnet `nodes` (10.10.0.0/24), Cloud Router and NAT, firewall rules |
| `vms.tf` | The nodes' service account (with the disk driver's roles) and the four on-demand VMs: `cp-1`, `worker-1`, `worker-2`, `worker-3` (monitoring) |
| `gateway.tf` | Static IP `gateway`, the passthrough load balancer for 80/443 to the workers, firewall `allow-gateway` |
| `outputs.tf` | Node names and internal IPs, the gateway IP |
| `variables.tf` | `project_id`, `region`, `billing_account` |
| `terraform.tfvars` | The values of `project_id` and `region` |
| `billing.auto.tfvars` | The billing account ID. **Not in git** (you create it, see below) |
| `.terraform.lock.hcl` | The exact provider build; committed so every `init` gets the same one |

## Bootstrap (done once, by hand)

Terraform needs a project to work in and a bucket to keep its state, so these come first. Done on 2026-12-20.

```bash
# Log in twice: once for gcloud, once for the credentials Terraform uses (application default credentials)
gcloud auth login
gcloud auth application-default login

# The project, linked to the billing account
gcloud projects create kubernetes-lab-2026
gcloud billing accounts list                       # note the ACCOUNT_ID
gcloud billing projects link kubernetes-lab-2026 --billing-account=ACCOUNT_ID
gcloud config set project kubernetes-lab-2026

# The APIs Terraform needs before it can enable the others
gcloud services enable cloudresourcemanager.googleapis.com serviceusage.googleapis.com \
  cloudbilling.googleapis.com billingbudgets.googleapis.com

# The state bucket: private, uniform access, versioned (an old state can be recovered)
gcloud storage buckets create gs://kubernetes-lab-2026-tfstate \
  --location=us-central1 --uniform-bucket-level-access --public-access-prevention
gcloud storage buckets update gs://kubernetes-lab-2026-tfstate --versioning
```

Then put the billing account ID where Terraform finds it, outside git:

```bash
echo 'billing_account = "ACCOUNT_ID"' > infra/terraform/billing.auto.tfvars
```

## Everyday use

```bash
cd infra/terraform
terraform init      # downloads the provider, connects to the state bucket
terraform plan      # shows what would change; changes nothing
terraform apply     # makes the changes, after asking
```

## Tear the cluster down

The VMs cost money every hour they exist (roughly 7 USD a day for the four VMs and NAT, plus about 0.7 USD a day for the load balancer and its IP). When you are done, destroy the network, the service account, the static IP and the health check, and everything that depends on them (VMs, NAT, load balancer, firewall rules, IAM bindings, including the nodes' access to the secrets and the backup bucket): 36 resources. The budget, the APIs and the custom role `pdCsiDriver` stay (a deleted custom role blocks its ID for 7 days, and it costs nothing):

```bash
terraform destroy -target=google_compute_network.lab -target=google_service_account.nodes \
  -target=google_compute_address.gateway -target=google_compute_region_health_check.gateway
```

The static IP is the cluster's hostname (`<ip>.sslip.io`). After a rebuild it is a new IP: update it in `infra/k8s/platform/traefik/` (see `docs/runbooks/cluster-addons.md`). To keep the same IP across rebuilds, leave `-target=google_compute_address.gateway` out; an unused static IP costs about 0.24 USD a day.

A plain `terraform destroy` would also delete the budget, so don't use it. `terraform apply` brings the cluster's VMs back (then run Kubespray again, `docs/runbooks/kubespray.md`).

Disks: each VM's boot disk is deleted with it. The CSI driver (phase 23) creates a disk for each PersistentVolumeClaim; Terraform does not know them. Before the destroy, delete the PersistentVolumeClaims while the cluster still runs (the StorageClass deletes the disk with its claim), or afterwards delete what `gcloud compute disks list --filter='name~^pvc-'` still shows, or they keep costing money.

Since phase 24 the `data` namespace holds three such claims (TimescaleDB, Redis, Redpanda): `kubectl delete namespace data` deletes them and their disks, and **all the data in them**; the nightly database dumps stay in the bucket. See `docs/runbooks/data-services.md`. The Secret Manager entries (`secrets.tf`) and the backup bucket (`backups.tf`) are not in the targeted teardown, so a rebuilt cluster finds the same passwords and the old dumps; together they cost a few cents a month.

## Rules

- **Secret values never go through Terraform.** The state stores every attribute in plain text. Terraform creates Secret Manager entries; their values are added with `gcloud secrets versions add` (phase 24).
- State, `.terraform/` and `billing.auto.tfvars` are in `.gitignore`. Never commit them.
- The budget sends e-mails at 25%, 50%, 90% and 100% of 20 USD. It **does not stop** spending: tear the cluster down with `terraform destroy` when you are done.
