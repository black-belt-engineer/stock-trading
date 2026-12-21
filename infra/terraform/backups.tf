# The bucket for the nightly TimescaleDB dumps (infra/k8s/data/timescaledb-backup.yaml).
# Not part of the cluster teardown: the backups outlive the cluster. Private, like the state
# bucket. Dumps older than 14 days are deleted by Google, so it never grows without limit.
resource "google_storage_bucket" "backups" {
  name     = "kubernetes-lab-2026-backups"
  location = var.region

  uniform_bucket_level_access = true
  public_access_prevention    = "enforced"

  # Lets `terraform destroy` remove the bucket even while it holds dumps.
  force_destroy = true

  lifecycle_rule {
    condition {
      age = 14
    }
    action {
      type = "Delete"
    }
  }
}

# The backup CronJob runs as the nodes' service account (metadata server, no key file):
# write and read objects in this bucket only. Reading is for the restore.
resource "google_storage_bucket_iam_member" "nodes_backups" {
  bucket = google_storage_bucket.backups.name
  role   = "roles/storage.objectAdmin"
  member = google_service_account.nodes.member
}
