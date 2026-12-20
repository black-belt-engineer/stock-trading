# Terraform state lives in the GCS bucket created by hand during the bootstrap (README.md).
# A backend block cannot read variables, so the bucket name is written out here.
terraform {
  backend "gcs" {
    bucket = "kubernetes-lab-2026-tfstate"
    prefix = "terraform/state"
  }
}
