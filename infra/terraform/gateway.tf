# The way in from the internet: a static IP and a passthrough Network Load Balancer that
# sends ports 80 and 443 to the two workers. Passthrough means Google does not proxy or
# rewrite anything: packets reach a worker still addressed to the static IP and port, with
# the visitor's own source IP. On the worker, kube-proxy catches them, because the Traefik
# Service lists this IP under externalIPs (infra/k8s/platform/traefik/traefik.yaml).

# The static IP. Its sslip.io name (34-1-2-3.sslip.io for 34.1.2.3) is the cluster's hostname.
resource "google_compute_address" "gateway" {
  name   = "gateway"
  region = var.region

  depends_on = [google_project_service.compute]
}

# The workers as one group, the unit a backend service sends traffic to.
resource "google_compute_instance_group" "workers" {
  name      = "workers"
  zone      = "us-central1-a"
  network   = google_compute_network.lab.id
  instances = [google_compute_instance.worker_1.self_link, google_compute_instance.worker_2.self_link]
}

# A worker gets traffic only while TCP port 80 answers on it. The probe is addressed to
# the static IP, so it goes the same way as real traffic (kube-proxy, then Traefik).
resource "google_compute_region_health_check" "gateway" {
  name   = "gateway"
  region = var.region

  tcp_health_check {
    port = 80
  }
}

resource "google_compute_region_backend_service" "gateway" {
  name                  = "gateway"
  region                = var.region
  protocol              = "TCP"
  load_balancing_scheme = "EXTERNAL"
  health_checks         = [google_compute_region_health_check.gateway.id]

  backend {
    group          = google_compute_instance_group.workers.self_link
    balancing_mode = "CONNECTION"
  }
}

# Ports 80 and 443 on the static IP go to the backend service.
resource "google_compute_forwarding_rule" "gateway" {
  name                  = "gateway"
  region                = var.region
  ip_address            = google_compute_address.gateway.address
  ip_protocol           = "TCP"
  ports                 = ["80", "443"]
  load_balancing_scheme = "EXTERNAL"
  backend_service       = google_compute_region_backend_service.gateway.id
}

# 80 and 443 to the workers from anywhere. A passthrough load balancer keeps the visitor's
# source IP, so the rule cannot be narrowed to Google's ranges; the health-check probes
# (35.191.0.0/16, 209.85.152.0/22, 209.85.204.0/22) are covered too. The workers have no
# public IP, so the static IP is the only address that leads here.
resource "google_compute_firewall" "gateway" {
  name          = "allow-gateway"
  network       = google_compute_network.lab.id
  source_ranges = ["0.0.0.0/0"]
  target_tags   = ["worker"]

  allow {
    protocol = "tcp"
    ports    = ["80", "443"]
  }
}
