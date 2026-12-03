---
title: Hugging Face
description: Deploy and scale Inference Endpoints, run Spaces and Jobs, manage model and dataset repositories, compare Inference Providers and chat with any model, and track usage, quotas and organization tokens on Hugging Face.
sidebar_order: 41
---

Connecting Hugging Face lets you deploy and scale Inference Endpoints, run Spaces and Jobs, manage your repositories, and keep an eye on usage and tokens in one place.

## What you can manage

- **Inference Endpoints**: create one (from the Inference Catalog or with your own model, cloud, region and hardware), edit autoscaling, security level, revision and tags, change hardware, pause, resume, scale to zero and delete. Each endpoint has a **Metrics** tab, a **Logs** tab and a **Playground** for text-generation models.
- **Spaces**: create one (Gradio, Docker or static, on any hardware), change visibility, restart, factory rebuild, pause, change hardware, set the sleep time, and add or remove secrets and variables. Deleting a Space deletes its repository.
- **Models** and **Datasets**: the repositories your namespace owns. Create, delete, switch visibility, turn gated access on or off, and disable discussions.
- **Jobs** and **Scheduled Jobs**: run a Docker image or a Space's image on Jobs hardware, cancel a running job, and create, edit, suspend, resume or trigger cron schedules.
- **Inference Provider Models**: every model the Inference Providers router serves, with each partner provider's price per million tokens, context length, time to first token and throughput, plus a Playground.
- **Service Accounts** (Team and Enterprise organizations): create and delete them, create read, write or inference-only tokens from **Get credentials**, and delete existing tokens.
- **Member Access Tokens** (Team and Enterprise organizations): every member token the organization can see, with role, last use and approval state. Revoke a token's access to the organization.
- **Webhooks**: your Hub webhooks, which you can enable, disable and delete.

## Connect with Hugging Face

**Connect with Hugging Face** on the add-account form signs you in to Hugging Face, so you don't need to create an access token. Hugging Face asks you to approve:

- your profile and which organizations you belong to, to name the account and fill the **Namespace** picker
- managing your repositories, Inference Endpoints, Jobs and webhooks, and calling Inference Providers, so you can create, scale, pause and delete them
- whether you have a payment method set up

On the same screen, tick each organization you want to manage. Infrawrench can only reach the organizations you tick there, and nothing changes unless you act in Infrawrench. After you approve, the account is named after your user. Then pick the **Namespace** as usual.

Signing in this way doesn't cover usage reports, organization service accounts or member tokens, so **Costs** and those pages need an access token (below). The connection renews itself. If you revoke Infrawrench under **Settings > Connected Apps** on huggingface.co, the account is marked **Reconnect required**, and **Reconnect** in its credentials signs you in again.

Connect with Hugging Face works in the web app, in the desktop app's cloud mode, and for accounts stored locally on the desktop (which sign in through your browser).

![Hugging Face add-account form showing the Connect with Hugging Face button above the Access Token field](https://agent-assets.infrawrench.com/docs-screenshots/plugins/huggingface/add-account-connect.png)

## Connect with an access token

1. On huggingface.co, open **Settings > Access Tokens > Create new token**.
2. A **Write** token covers everything. For a **fine-grained** token, grant these on your user and on each organization you want to manage:
   - Repositories: read and write
   - Inference Endpoints: read and write
   - Jobs: write
   - Inference: Make calls to Inference Providers
   - Webhooks: read and write
   - Billing: read usage
3. Paste the `hf_…` token, then pick the **Namespace**: your user, or one of your organizations. The picker is filled from the token, so you never type an organization name.

Add one account per namespace you want to manage. Organization-only features (service accounts, member tokens, billed Inference Providers usage) need an organization admin's token and a Team or Enterprise plan.

![Hugging Face Add-account form with the access token filled in and an organization chosen in the Namespace picker (a native dropdown, shown closed)](https://agent-assets.infrawrench.com/docs-screenshots/plugins/huggingface/add-account-namespace.png)

## Create an Inference Endpoint

Choose a **Configuration**:

- **From the Inference Catalog** lists the models Hugging Face has tested, each with an engine (vLLM, TGI, llama.cpp and others) and hardware already chosen. Pick one and name the endpoint.
- **Custom** lets you choose the model (your own repositories, trending models, or any model id), the task, the **Cloud and Region** (AWS, Google Cloud and Azure regions available to your namespace), and the **Hardware** for that region with its price per replica-hour. Set min and max replicas. A minimum of 0 scales the endpoint to zero after the idle timeout, so it costs nothing until the next request.

![Create Inference Endpoint form in Custom mode, with AWS us-east-1 selected and the Hardware picker showing GPU sizes and monthly prices](https://agent-assets.infrawrench.com/docs-screenshots/plugins/huggingface/create-endpoint.png)

The endpoint page shows the hourly price and current burn (price times running replicas), the replicas and their stages, and **Change hardware**, which offers every size available in the endpoint's region.

## Metrics, logs and playground

The endpoint **Metrics** tab charts requests by status code, response time percentiles, pending requests, running replicas, and CPU, memory, GPU and GPU memory per replica. Endpoints running vLLM or SGLang with metrics turned on also get KV cache usage, prefix cache hit ratio, time to first token, inter-token latency and waiting and running requests. The default window is the last three hours.

The **Logs** tab shows the endpoint's logs and can filter to one replica.

The **Playground** calls the endpoint's OpenAI-compatible `/v1/chat/completions` route (served by TGI, vLLM and SGLang containers). On an Inference Provider model it calls `router.huggingface.co`, and the model picker decides who serves it:

- the plain id uses the fastest provider
- `:cheapest` uses the cheapest
- `:preferred` follows your provider order
- `:<provider>` pins one provider

![Inference Provider model detail page showing the providers table with prices and latency, with the Playground tab beside Overview](https://agent-assets.infrawrench.com/docs-screenshots/plugins/huggingface/provider-model.png)

## Costs and quotas

- **Organizations**: billed Inference Providers spend per day, by model, tagged with the provider and the member who made the requests. History goes back 12 months.
- **Users**: Jobs spend for the current billing period, per job, tagged with the hardware.
- **Quotas**: Inference Endpoints accelerator quotas per cloud and GPU type, and (for users) the daily ZeroGPU quota.

## Status

Incidents from status.huggingface.co are matched to your resources: Hub and Git incidents to repositories and Spaces, Inference Endpoints incidents to endpoints, Spaces Proxy incidents to Spaces, and Jobs incidents to Jobs.

## Tips and limits

- **Inference Endpoints and Spaces compute aren't in the cost data.** Hugging Face doesn't share billing for them, so the endpoint page shows the list price per replica-hour instead. Check the billing page on huggingface.co for those totals.
- A namespace without Inference Endpoints billing set up shows no endpoints, not an error.
- Space secrets are write-only: you see their keys and descriptions, never their values. Adding or removing a secret or variable restarts the Space.
- Free `cpu-basic` Spaces always sleep after 48 hours idle. Only upgraded hardware can change the sleep time.
- A job's command runs under `/bin/sh -c`, so type it as you would in a shell. Leave it empty to use the image's entrypoint.
- Revoking a member token only removes its access to the organization. It keeps working for the owner's personal repositories.
- Endpoint security levels match Hugging Face's `public`, `authenticated` (shown as Protected in Hugging Face's own console) and `private` (AWS PrivateLink).

## Quantum readiness

Inference Endpoint and Space hostnames are listed as endpoints in the quantum readiness inventory.
