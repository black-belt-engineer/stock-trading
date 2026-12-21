# The three cluster nodes, all in zone us-central1-a. Ubuntu 24.04 LTS, pinned to one image
# build so a newer image never makes Terraform replace a running node.

# The identity the nodes run as, instead of the default Compute Engine account (which has
# Editor on the whole project). Phase 23 adds what the disk driver needs.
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
}
