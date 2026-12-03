---
title: Runpod
description: Manage Runpod GPU and CPU pods, Serverless endpoints, templates, network volumes, registry credentials and SSH keys, and track billed spend, balance, savings plans and account limits.
sidebar_order: 50
---

Runpod is a GPU cloud with on-demand pods and autoscaling Serverless endpoints. Use this plugin to manage both, plus the storage and templates behind them, and see what they actually cost you.

## What you can manage

- **Pods** (GPU and CPU): create with a GPU type picker that shows each GPU's VRAM, Secure and Community Cloud prices and current stock. Choose Secure or Community Cloud, a data center (only ones with the chosen GPU free), a template or image, disks, ports, a network volume and registry credentials. Start, stop, restart, lock and unlock from the header, with only the actions Runpod allows in the pod's current state. Edit the name, image, disk sizes, mount path, ports and lock. Delete to terminate.
- **Serverless endpoints**: create from a Serverless template or a container image, with queue or load balancer routing, a GPU pool or CPU flavor, worker counts, scaling, idle timeout, execution timeout and FlashBoot. Edit the image, worker counts, scaling, timeouts and FlashBoot, and purge the queue from the header of a queue endpoint. Queue endpoints show their live queue (jobs waiting, running, completed and failed) and worker counts, plus their run URLs and OpenAI-compatible base URL. Load balancer endpoints show their base URL.
- **Templates** (your own, for pods or Serverless): create and edit the image, disks, ports, start command and visibility. The readme is shown but is edited in the Runpod console.
- **Network volumes**: create in any data center that supports network storage, on the standard or high performance tier, rename, grow, delete. Each volume lists the pods and endpoints that mount it.
- **Container registry credentials**: add (name, username, password or token) and delete. Runpod never shows the password again.
- **SSH keys**: the public keys in your Runpod account settings, which Runpod installs on new pods that have SSH access. Pods created here always ask for it. Add and delete keys here. A running pod keeps the keys it started with.

Pods with SSH show a ready-to-run `ssh` command through Runpod's SSH proxy, and the built-in terminal connects the same way. Pods that expose `22/tcp` also get a direct command over the public IP and mapped port, which supports SCP and SFTP.

![A running Runpod GPU pod's detail page with its Stop, Restart and Lock buttons in the header, and the account expanded in the sidebar listing its pods, serverless endpoint and network volume](https://agent-assets.infrawrench.com/docs-screenshots/plugins/runpod/account-pod.png)

![The Runpod create pod form with the GPU type picker showing VRAM, Secure and Community prices and stock for several GPUs](https://agent-assets.infrawrench.com/docs-screenshots/plugins/runpod/create-pod-gpu.png)

## Connect your account

In the Runpod console, open **Settings**, then **API Keys**, and click **Create API Key**.

- Choose **All** permission to create, change and delete resources. A **Read Only** key lists everything and reads billing, balance and limits, but every change fails.
- A **Restricted** key scoped to individual Serverless endpoints can't list pods or read billing, so it isn't enough here.
- The key is shown once, so copy it before closing the dialog. Keys start with `rpa_`.

![The Add account form for Runpod with the API Key field](https://agent-assets.infrawrench.com/docs-screenshots/plugins/runpod/add-account.png)

## Cost

You see what Runpod actually billed, not an estimate:

- **Pods**: per pod and per day, including GPU or CPU time and the pod's disks.
- **Serverless**: per endpoint and per day.
- **Network volumes** and **high-performance storage**: per volume and per day.

Amounts are in USD. Terminated pods keep their billing history, under their pod ID. Runpod doesn't report the hours or GB billed per object, so cost rows carry amounts only. Public Endpoint and Instant Cluster spend aren't included.

Your **account balance** appears in the [credit burndown](../features/credit-burndown.md) section, and active **savings plans** appear in [commitments](../features/commitments.md) with their upfront cost and effective hourly rate.

The create pod form also shows a monthly estimate from the GPU's list price for the cloud you picked. Disk storage is billed on top and isn't in the estimate.

![The Costs panel for a Runpod account grouped by service, showing Pods, Serverless and Network Volumes](https://agent-assets.infrawrench.com/docs-screenshots/plugins/runpod/cost-by-service.png)

## Savings and governance

- **Orphan finder**: stopped pods, which stop billing for GPU time but keep billing for their pod volume, and network volumes no pod or endpoint mounts.
- **Sleep schedules**: stop and start pods on a schedule.
- **Quota radar**: your hourly spend limit against your current spend rate, and your Serverless worker quota against the total max workers across your endpoints. Both go up with your account balance.
- **Provider status**: incidents on [uptime.runpod.io](https://uptime.runpod.io) show against the data centers your pods and volumes run in, and against Serverless and the SSH proxy.
- **Terraform export**: pods, Serverless endpoints, templates, network volumes and registry credentials export to Runpod's `runpod/runpod` provider, version 2. Everything except registry credentials can be imported by ID. Check the plan before applying an imported pod, because replacing a pod destroys it. A Serverless endpoint exports once it has synced since the move to Runpod's current API.

## Run CI jobs

A Runpod connection can run [Infrawrench CI](../features/ci.md) cloud jobs once an organization admin opts it in. Each job gets a pod of its own on Runpod's Secure Cloud, which is terminated when the job ends:

| `cloud.kind` | Runs on | Default `machine` | Default `image`                               |
| ------------ | ------- | ----------------- | --------------------------------------------- |
| `container`  | A pod   | `cpu3c-2`         | `docker.io/library/buildpack-deps:noble-curl` |

A job with `cloud.gpu` gets a GPU pod: `cloud.gpu: rtx4090:2` asks for two RTX 4090s. The type is matched against Runpod's GPU catalog by its ID or its name, so `NVIDIA H100 80GB HBM3`, `H100 SXM` and `h100-sxm` all name the same GPU. Runpod places exactly the type asked for, so a type that matches several (`h100` matches H100 SXM, PCIe and NVL) is refused with the choices named. Without `cloud.gpu`, a `machine` is a CPU flavor and a vCPU count (`cpu3c-2`, `cpu5c-8`; a power of two from 2), or a GPU type for a one-GPU pod. `cloud.region` is a data center ID such as `US-TX-3`; without one Runpod chooses.

Runpod bills a pod by the second, with no minimum, and you need an hour's worth of credit to start one. CI pods have no volume disk, so nothing is billed once a pod is gone.

The pod holds none of the connection's credentials. Runpod gives every pod a key scoped to that pod (`RUNPOD_API_KEY`); the job's command takes it out of the job's environment and uses it only to terminate its own pod when the job ends or its time is up. Runpod has no time limit for a pod of its own, so if that fails Infrawrench terminates the pod when the job ends, and again later if that fails. Runpod's API cannot put tags on a pod, so a CI pod is named `iwci-` and the job's key, and its tags are in its `INFRAWRENCH_CI_TAGS` environment variable.

Runpod has no call that says what a key may do, so opting a connection in reads the pod list and tries to terminate a pod that does not exist. Use a key with **All** access: a **Read Only** key fails the check.

## Quirks

- A pod being provisioned or starting its container shows as starting, and one Runpod reports as failed shows as error. An errored pod can be started again.
- Stopping a pod wipes its container disk and keeps its pod volume. Starting it again needs a free GPU on the same host, which isn't guaranteed. A network volume avoids that.
- A locked pod can't be stopped until you unlock it.
- Network volumes and pod volumes can only grow. A pod or template volume is at least 10 GB, and Runpod can't remove one once it's set.
- A new pod has no storage that survives a restart unless you give it a pod volume or a network volume, and exposes no ports unless you list them. The form fills in both.
- Pod volumes and network volumes can't share a pod, and CPU pods can't have a pod volume. Choosing a network volume with **Any** data center places the pod in that volume's data center.
- Picking an SSH public key on the create pod form uses that key instead of the keys in your account settings.
- Templates are copied when a pod or endpoint is created. Later edits to the template don't reach it, and endpoints no longer show which template they came from.
- Runpod has retired spot pods and the pod reset action. Restart a pod to restart its container, or create a new pod for a clean one. FlashBoot is now Off, On or On with priority capacity.
- Pods and endpoints show the fields Runpod still reports, so host machine IDs are gone. Utilization and host maintenance details need a key Runpod's GraphQL API accepts, as does the readme on templates.
- Only environment variable names are shown, not values, so secrets in them stay in Runpod.
- Utilization (GPU, GPU memory, CPU, memory) is a current snapshot, not a history. Runpod doesn't provide metrics history.

## Quantum readiness

Pod and Serverless Endpoint hostnames are listed as endpoints in the quantum readiness inventory. SSH key public keys are read for it too.
