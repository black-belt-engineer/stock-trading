# CLAUDE.md

## Deployment phases (21–25): keep it simple

The owner is learning DevOps (Terraform, GitHub Actions, Kubespray, Kubernetes, Helm) with these phases. The code is there to teach the concepts, so plain code that is easy to follow beats clever, reusable code.

- Write the simplest version that meets the plan's "Done when". No extra abstraction "for later": no Terraform module until a second caller needs it, no `for_each`/`dynamic` blocks or locals maps where a few plain resources read more clearly, no reusable workflows or composite actions, no wrapper scripts or Makefiles unless the plan asks for them.
- Hardcode what is fixed for this lab (one environment, `us-central1`, one project) in `terraform.tfvars` or plain values. Add a variable only for a value that really changes or must stay out of git.
- Few files, each short. Put a short comment above each block saying what it does and why. Explain concepts in the PR and in chat, not in long comments.
- If the plan asks for something that feels over-engineered for a 1–2 day lab, say so and ask the owner before building it. Don't drop it silently.
- Still required, even when keeping it simple: pinned versions, no secrets, state or kubeconfig in git, and asking the owner before any `terraform apply`, Kubespray run or Helm install that creates billable resources.

## Lab facts (decided by the owner, 2026-12-20)

- GCP project `kubernetes-lab-2026`, region `us-central1`, state bucket `kubernetes-lab-2026-tfstate` (created by hand with gcloud).
- Budget: 20 USD a month, alerts at 25%, 50%, 90% and 100%. The cluster runs for 1–2 days in total, then is destroyed.
- No domain.
- Images: Docker Hub user `mistorbosz`, public repositories; GitHub secrets `DOCKERHUB_USERNAME` and `DOCKERHUB_TOKEN` are set.
