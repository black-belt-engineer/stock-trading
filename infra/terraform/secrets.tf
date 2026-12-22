# Secret Manager entries for the cluster (phase 24). Terraform creates the empty entries
# only: the values are added with `gcloud secrets versions add` (docs/runbooks/data-services.md),
# so they never appear in the Terraform state. External Secrets Operator copies them into
# Kubernetes Secrets (infra/k8s/platform/external-secrets).
#
# One resource with for_each instead of twelve copies of the same block: the list of names is
# the only thing that differs.
resource "google_secret_manager_secret" "cluster" {
  for_each = toset([
    # TimescaleDB: the `postgres` superuser, and the owners of the two databases.
    "postgres-password",
    "stockdb-password",
    "keycloak-db-password",
    # Keycloak: the admin console's bootstrap admin, and the three confidential clients.
    "kc-bootstrap-admin-password",
    "kc-bff-client-secret",
    "kc-portfolio-client-secret",
    "kc-mailer-client-secret",
    # The BFF's session encryption key.
    "session-encryption-key",
    # The mailer's SMTP login (Brevo), and "Continue with Google".
    "smtp-user",
    "smtp-pass",
    "google-client-id",
    "google-client-secret",
  ])

  secret_id = each.key

  # Stored by Google in a region it picks; no reason to pin one for a lab.
  replication {
    auto {}
  }

  depends_on = [google_project_service.secretmanager]
}

# The nodes may read these entries, and only these. External Secrets Operator has no other
# identity outside GKE: it reads Secret Manager as the VM's service account, from the
# metadata server, so no key file exists. Trade-off: any Pod that reaches the metadata server
# can read them too (owner's choice, 2026-12-21).
resource "google_secret_manager_secret_iam_member" "nodes_read" {
  for_each = google_secret_manager_secret.cluster

  secret_id = each.value.id
  role      = "roles/secretmanager.secretAccessor"
  member    = google_service_account.nodes.member
}
