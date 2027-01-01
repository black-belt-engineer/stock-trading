# The four cluster nodes, all in zone us-central1-a. Ubuntu 24.04 LTS, pinned to one image
# build so a newer image never makes Terraform replace a running node.

# The identity the nodes run as, instead of the default Compute Engine account (which has
# Editor on the whole project).
resource "google_service_account" "nodes" {
  account_id   = "k8s-nodes"
  display_name = "Kubernetes nodes"

  depends_on = [google_project_service.iam]
}

# Write logs and metrics, nothing else.
resource "google_project_iam_member" "nodes_log_writer" {
  project = var.project_id
  role    = "roles/logging.logWriter"
  member  = google_service_account.nodes.member
}

resource "google_project_iam_member" "nodes_metric_writer" {
  project = var.project_id
  role    = "roles/monitoring.metricWriter"
  member  = google_service_account.nodes.member
}

# The GCE Persistent Disk CSI driver (infra/k8s/platform/gce-pd-csi) runs with the nodes'
# identity, read from the metadata server, so no service-account key exists anywhere.
# These are the roles its upstream setup script grants (deploy/setup-project.sh, v1.30.0).

# Create, delete, resize and snapshot disks.
resource "google_project_iam_member" "nodes_storage_admin" {
  project = var.project_id
  role    = "roles/compute.storageAdmin"
  member  = google_service_account.nodes.member
}

# Attach and detach disks to the VMs: not in storageAdmin, and instanceAdmin would allow far
# more. A deleted custom role keeps its ID for 7 days, so the teardown leaves this one in place.
resource "google_project_iam_custom_role" "pd_csi" {
  role_id     = "pdCsiDriver"
  title       = "GCE PD CSI driver"
  permissions = ["compute.instances.get", "compute.instances.attachDisk", "compute.instances.detachDisk", "compute.disks.get"]

  depends_on = [google_project_service.iam]
}

resource "google_project_iam_member" "nodes_pd_csi" {
  project = var.project_id
  role    = google_project_iam_custom_role.pd_csi.id
  member  = google_service_account.nodes.member
}

# Attaching a disk to a VM means acting as the VM's service account, so the driver needs
# serviceAccountUser. Granted on k8s-nodes itself only, not project-wide.
resource "google_service_account_iam_member" "nodes_act_as_self" {
  service_account_id = google_service_account.nodes.name
  role               = "roles/iam.serviceAccountUser"
  member             = google_service_account.nodes.member
}

# Control plane.
# can_ip_forward lets the node send packets for its Pods (Kubespray's GCP guide).
# OS Login: SSH access comes from your Google account's IAM roles, not from keys in metadata.
resource "google_compute_instance" "cp_1" {
  name           = "cp-1"
  zone           = "us-central1-a"
  machine_type   = "e2-standard-2"
  tags           = ["control-plane"]
  can_ip_forward = true

  boot_disk {
    initialize_params {
      image = "ubuntu-os-cloud/ubuntu-2404-noble-amd64-v20261217"
      size  = 30
      type  = "pd-balanced"
    }
  }

  # No access_config block, so no public IP. Outbound traffic goes through Cloud NAT.
  network_interface {
    subnetwork = google_compute_subnetwork.nodes.id
  }

  metadata = {
    enable-oslogin = "TRUE"
  }

  service_account {
    email  = google_service_account.nodes.email
    scopes = ["cloud-platform"]
  }
}

# Workers: on-demand, like the control plane. Spot VMs were tried first (owner, 2026-12-21)
# but worker-1 was preempted twice within 20 minutes, each time in the middle of Kubespray.
# To try Spot again, add to a worker:
#   scheduling {
#     provisioning_model          = "SPOT"
#     preemptible                 = true
#     automatic_restart           = false
#     instance_termination_action = "STOP"
#   }
resource "google_compute_instance" "worker_1" {
  name           = "worker-1"
  zone           = "us-central1-a"
  machine_type   = "e2-standard-2"
  tags           = ["worker"]
  can_ip_forward = true

  # Written out, because Terraform keeps the old value when the block is simply left out.
  scheduling {
    provisioning_model = "STANDARD"
    preemptible        = false
    automatic_restart  = true
  }

  boot_disk {
    initialize_params {
      image = "ubuntu-os-cloud/ubuntu-2404-noble-amd64-v20261217"
      size  = 30
      type  = "pd-balanced"
    }
  }

  network_interface {
    subnetwork = google_compute_subnetwork.nodes.id
  }

  metadata = {
    enable-oslogin = "TRUE"
  }

  service_account {
    email  = google_service_account.nodes.email
    scopes = ["cloud-platform"]
  }

  # The disk driver attaches the databases' disks to the workers. Terraform does not know
  # them, and would detach them from the running VM.
  lifecycle {
    ignore_changes = [attached_disk]
  }
}

resource "google_compute_instance" "worker_2" {
  name           = "worker-2"
  zone           = "us-central1-a"
  machine_type   = "e2-standard-2"
  tags           = ["worker"]
  can_ip_forward = true

  # Written out, because Terraform keeps the old value when the block is simply left out.
  scheduling {
    provisioning_model = "STANDARD"
    preemptible        = false
    automatic_restart  = true
  }

  boot_disk {
    initialize_params {
      image = "ubuntu-os-cloud/ubuntu-2404-noble-amd64-v20261217"
      size  = 30
      type  = "pd-balanced"
    }
  }

  network_interface {
    subnetwork = google_compute_subnetwork.nodes.id
  }

  metadata = {
    enable-oslogin = "TRUE"
  }

  service_account {
    email  = google_service_account.nodes.email
    scopes = ["cloud-platform"]
  }

  # As on worker-1: leave the disk driver's disks alone.
  lifecycle {
    ignore_changes = [attached_disk]
  }
}

# For the monitoring stack (infra/k8s/monitoring), so it does not take CPU from the apps. Not in
# the load balancer's group (gateway.tf): visitors still come in through worker-1 and worker-2.
resource "google_compute_instance" "worker_3" {
  name           = "worker-3"
  zone           = "us-central1-a"
  machine_type   = "e2-standard-2"
  tags           = ["worker"]
  can_ip_forward = true

  # Written out, because Terraform keeps the old value when the block is simply left out.
  scheduling {
    provisioning_model = "STANDARD"
    preemptible        = false
    automatic_restart  = true
  }

  boot_disk {
    initialize_params {
      image = "ubuntu-os-cloud/ubuntu-2404-noble-amd64-v20261217"
      size  = 30
      type  = "pd-balanced"
    }
  }

  network_interface {
    subnetwork = google_compute_subnetwork.nodes.id
  }

  metadata = {
    enable-oslogin = "TRUE"
  }

  service_account {
    email  = google_service_account.nodes.email
    scopes = ["cloud-platform"]
  }

  # As on worker-1: leave the disk driver's disks alone.
  lifecycle {
    ignore_changes = [attached_disk]
  }
}
