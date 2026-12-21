# Pin Terraform and the Google provider. .terraform.lock.hcl pins the exact provider build.
terraform {
  required_version = "~> 1.16"

  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 8.12"
    }
  }
}

# Terraform runs from the laptop with your gcloud login (application default credentials).
# The Billing Budgets API refuses user credentials unless requests name a quota project,
# hence user_project_override and billing_project.
provider "google" {
  project               = var.project_id
  region                = var.region
  user_project_override = true
  billing_project       = var.project_id
}

# Used for the project number, which the budget filter needs.
data "google_project" "lab" {}

# The billing budget: 20 USD a month for this project, with an e-mail to the billing
# account's admins at 25%, 50%, 90% and 100%. It only alerts; it never stops spending.
# Credits (free trial, promotions) are left out, so the alerts follow the real usage cost.
resource "google_billing_budget" "monthly" {
  billing_account = var.billing_account
  display_name    = "kubernetes-lab-2026 monthly"

  depends_on = [google_project_service.billingbudgets]

  budget_filter {
    projects               = ["projects/${data.google_project.lab.number}"]
    credit_types_treatment = "EXCLUDE_ALL_CREDITS"
  }

  amount {
    specified_amount {
      currency_code = "USD"
      units         = "20"
    }
  }

  threshold_rules {
    threshold_percent = 0.25
  }
  threshold_rules {
    threshold_percent = 0.5
  }
  threshold_rules {
    threshold_percent = 0.9
  }
  threshold_rules {
    threshold_percent = 1.0
  }
}

# APIs the later phases need. Since provider 7, destroying one of these resources leaves the
# API enabled (disable_on_destroy defaults to false), so a destroy never switches an API off.

# Billing budgets (the budget above).
resource "google_project_service" "billingbudgets" {
  service = "billingbudgets.googleapis.com"
}

# Compute Engine: the network, VMs and load balancer (phase 22).
resource "google_project_service" "compute" {
  service = "compute.googleapis.com"
}

# Identity-Aware Proxy: SSH and the Kubernetes API through IAP tunnels, nodes have no public IP (phase 22).
resource "google_project_service" "iap" {
  service = "iap.googleapis.com"
}

# Secret Manager: database passwords and client secrets (phase 24).
resource "google_project_service" "secretmanager" {
  service = "secretmanager.googleapis.com"
}

# IAM: the service account the nodes run as (phase 22).
resource "google_project_service" "iam" {
  service = "iam.googleapis.com"
}
