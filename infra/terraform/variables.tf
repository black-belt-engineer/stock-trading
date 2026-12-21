# The lab's project and region. Their values are in terraform.tfvars.
variable "project_id" {
  type = string
}

variable "region" {
  type = string
}

# Kept out of git (the repository is public): set it in billing.auto.tfvars, which .gitignore excludes.
variable "billing_account" {
  type        = string
  description = "Billing account ID, like 000000-000000-000000"
}
