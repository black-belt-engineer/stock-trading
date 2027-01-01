# Node names and internal IPs, for reference. The Ansible inventory lists the names only:
# Ansible reaches each node over IAP by name, and Kubespray finds the IPs itself.
output "nodes" {
  value = {
    (google_compute_instance.cp_1.name)     = google_compute_instance.cp_1.network_interface[0].network_ip
    (google_compute_instance.worker_1.name) = google_compute_instance.worker_1.network_interface[0].network_ip
    (google_compute_instance.worker_2.name) = google_compute_instance.worker_2.network_interface[0].network_ip
    (google_compute_instance.worker_3.name) = google_compute_instance.worker_3.network_interface[0].network_ip
  }
}

# The static IP of the load balancer; the Traefik Service and the Gateway's hostname use it.
output "gateway_ip" {
  value = google_compute_address.gateway.address
}
