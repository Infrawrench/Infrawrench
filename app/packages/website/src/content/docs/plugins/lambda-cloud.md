---
title: Lambda Cloud
description: Launch, restart and terminate Lambda Cloud GPU instances with live capacity and price pickers, and manage filesystems, firewall rulesets and SSH keys.
sidebar_order: 50
---

Lambda Cloud rents on-demand GPU instances by the hour. Connect it to launch and manage your instances and everything they depend on.

## What you can manage

- **Instances**: launch with an instance type picker that shows vCPUs, memory, local storage, GPU and the monthly list price, and marks types Lambda has no capacity for right now. The region picker only offers regions with capacity for the type you picked. Choose an SSH key, image (Lambda Stack by default), filesystem, firewall ruleset, hostname, tags and cloud-init user data. Restart from the header, terminate with delete, and edit the name and tags.
- **Filesystems**: persistent storage in one region. Create, delete, and see whether an instance mounts it and roughly how much it holds.
- **Firewall rulesets**: per-region inbound rules attached to instances. Create, rename, and edit the rules.
- **Global firewall rules**: the inbound rules Lambda applies to every instance. Edit them here.
- **SSH keys**: add (paste a public key or pick one from your machine) and delete.

Every instance type, region, SSH key, image, filesystem and ruleset in the launch form is a picker filled from your account, so you never type an ID.

![The Lambda Cloud Create Instance form with the instance type picker open on the H100 (80 GB SXM5) group, showing the 1x, 2x and 4x types with monthly prices; the 8x type has no capacity, but its card cuts the label short](https://agent-assets.infrawrench.com/docs-screenshots/plugins/lambda-cloud/create-instance-types.png)

## Edit firewall rules

Firewall rules are plain text, one rule per line: `protocol ports source description`. Ports is a single port, a `min-max` range, or `-` for every port (ICMP takes `-`). For example:

```text
tcp 22 0.0.0.0/0 SSH
tcp 8000-8100 10.0.0.0/8 internal APIs
icmp - 0.0.0.0/0 ping
```

## Connect to an instance

Running instances show a ready-to-run `ssh ubuntu@<ip>` command, and the built-in terminal connects as `ubuntu`. The JupyterLab link includes its login token, so Infrawrench doesn't store it. It's fetched from Lambda when you open it.

![A Lambda Cloud instance detail page showing the instance type, GPU, region and price, the Connect section with the SSH command, and the Restart button in the header](https://agent-assets.infrawrench.com/docs-screenshots/plugins/lambda-cloud/instance-detail.png)

## Connect an account

1. In the Lambda Cloud dashboard, open **API keys** and click **Generate API key**.
2. Give it a name and copy the key. Lambda only shows it once.
3. Paste it into Infrawrench.

API keys belong to your Lambda team and have full access to it. Lambda has no read-only keys.

![The Add account form for Lambda Cloud with the API Key field](https://agent-assets.infrawrench.com/docs-screenshots/plugins/lambda-cloud/add-account.png)

## Cost

Lambda Cloud has no billing or usage API, so Infrawrench doesn't report spend. Each instance shows its hourly list price, and the launch form gives a monthly estimate from it. Filesystem storage is billed separately and isn't in the estimate.

## Savings and governance

- **Orphan finder**: filesystems no instance mounts, which keep billing for their stored data.
- **Posture checks**: a firewall ruleset, or the global rules, that allow SSH (TCP 22) from `0.0.0.0/0`.
- **Provider status**: incidents on [status.lambda.com](https://status.lambda.com) are matched to the regions they name and to your instances and filesystems.

## Run CI jobs

A Lambda Cloud connection can run [Infrawrench CI](../features/ci.md) cloud jobs once an organization admin opts it in. Each job gets a fresh on-demand instance, which is terminated when the job ends:

| `cloud.kind` | Runs on               | Default `machine` | Default `image`             |
| ------------ | --------------------- | ----------------- | --------------------------- |
| `vm`         | An on-demand instance | `gpu_1x_a10`      | Lambda Stack (Lambda's own) |

Ask for GPUs with `cloud.gpu`, such as `h100`, `a100:8` or `gh200`, and leave `cloud.machine` out: Infrawrench picks the cheapest instance type with that many of that GPU and a region with capacity for it right now (only in `cloud.region` if you name one). A `machine` such as `gpu_1x_h100_sxm5` or `gpu_8x_a100_80gb_sxm4` names the instance type itself. An `image` is an image family such as `ubuntu-24-04`, `lambda-stack-24-04` or `gpu-base-24-04`, or an image ID.

Lambda bills in one-minute increments until an instance is terminated, and a shutdown from inside the instance doesn't stop the bill. So the job stops at its time limit, and Infrawrench terminates the instance when the job ends (and again later if that fails). An instance often takes several minutes to boot, which is billed too.

The instance holds no Lambda credentials. Lambda requires an SSH key for every launch, so each job gets a key whose private half was never kept, removed from your account as soon as the instance starts. The job's tags are on the instance as Lambda tags.

Lambda's roles can't be checked without using them, so opting a connection in tries harmless calls. The API key's identity needs **Instance: Launch, Read, Terminate** and **SSH Key: Create, Read, Delete** in the default workspace, which the **Workspace Member** and **Workspace Owner** roles grant.

## Things to know

- Lambda instances can't be stopped, only restarted or terminated. Terminating deletes the instance's local storage, so keep data on a filesystem.
- An instance can only mount filesystems and use firewall rulesets from its own region.
- Lambda limits the API to about one request per second, and launches to one every 12 seconds.
- Lambda doesn't publish an official Terraform provider, so there's no Terraform export.

## Quantum readiness

SSH key public keys are read for the quantum readiness inventory.
