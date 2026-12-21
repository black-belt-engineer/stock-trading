# The lab's own network: one VPC with one subnet for the nodes. Custom mode, so no
# subnets appear in other regions the way they do in the "default" network.
resource "google_compute_network" "lab" {
  name                    = "lab"
  auto_create_subnetworks = false

  depends_on = [google_project_service.compute]
}

# The nodes' subnet. Kubespray's Pod (10.233.64.0/18) and Service (10.233.0.0/18) ranges
# live inside the cluster and must not overlap it.
resource "google_compute_subnetwork" "nodes" {
  name          = "nodes"
  network       = google_compute_network.lab.id
  region        = var.region
  ip_cidr_range = "10.10.0.0/24"
}

# Cloud Router + Cloud NAT: the nodes have no public IP, but still reach the internet
# (Kubespray downloads, image pulls from Docker Hub, apt). Nothing can connect in through NAT.
resource "google_compute_router" "lab" {
  name    = "lab"
  network = google_compute_network.lab.id
  region  = var.region
}

resource "google_compute_router_nat" "lab" {
  name                               = "lab"
  router                             = google_compute_router.lab.name
  region                             = var.region
  nat_ip_allocate_option             = "AUTO_ONLY"
  source_subnetwork_ip_ranges_to_nat = "ALL_SUBNETWORKS_ALL_IP_RANGES"

  log_config {
    enable = true
    filter = "ERRORS_ONLY"
  }
}

# Firewall. A custom VPC denies all incoming traffic until a rule allows it.

# SSH only from Google's IAP range: `gcloud compute ssh --tunnel-through-iap` and Ansible.
resource "google_compute_firewall" "iap_ssh" {
  name          = "allow-iap-ssh"
  network       = google_compute_network.lab.id
  source_ranges = ["35.235.240.0/20"]
  target_tags   = ["control-plane", "worker"]

  allow {
    protocol = "tcp"
    ports    = ["22"]
  }
}

# The Kubernetes API only from IAP: kubectl on the laptop goes through an IAP tunnel to 6443.
resource "google_compute_firewall" "iap_apiserver" {
  name          = "allow-iap-apiserver"
  network       = google_compute_network.lab.id
  source_ranges = ["35.235.240.0/20"]
  target_tags   = ["control-plane"]

  allow {
    protocol = "tcp"
    ports    = ["6443"]
  }
}

# Everything between nodes: etcd, kubelet, NodePorts and Calico's VXLAN tunnel (UDP 4789,
# Kubespray's default encapsulation), which carries Pod-to-Pod traffic between nodes.
resource "google_compute_firewall" "internal" {
  name          = "allow-internal"
  network       = google_compute_network.lab.id
  source_ranges = [google_compute_subnetwork.nodes.ip_cidr_range]
  target_tags   = ["control-plane", "worker"]

  allow {
    protocol = "all"
  }
}
