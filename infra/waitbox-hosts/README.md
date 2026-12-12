# Waitbox Managed Bare-Metal Firecracker Hosts (`infra/waitbox-hosts`)

Standalone Terraform root (following `infra/ci-runners`) for provisioning dedicated Linux KVM/NVMe servers running `waitbox-runner` with Firecracker microVMs, TAP/nftables egress guards, and local NVMe thin workspace caching.

```sh
cd infra/waitbox-hosts
cp terraform.tfvars.example terraform.tfvars
terraform init
terraform apply
```
