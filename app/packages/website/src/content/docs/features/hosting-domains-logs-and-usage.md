---
title: Hosting domains, logs and usage
description: Add your own domains to Infrawrench Hosting environments, read request and app logs and metrics, and see what Hosting meters and bills.
sidebar_order: 15
---

## Custom domains

Every [Hosting](./hosting.md) environment has its platform address. To serve it on your own domain too:

1. Click **Domain** in the project's top bar, or open the environment's drawer (the **Internet** node) and go to **Domains**.
2. Enter the hostname under **Custom domain**, such as `shop.example.com`, and click **Add**.
3. Create the DNS records the domain lists at your DNS provider. Each has a **Type**, **Name** and **Value**, with buttons to copy them:
   - a `CNAME` from your hostname to Infrawrench's edge, which sends its traffic to the router;
   - a `TXT` record that proves the domain is yours, when the `CNAME` alone doesn't;
   - one or more `TXT` records that let the TLS certificate be issued before any traffic moves.
4. Wait for the domain to read **Active**. Infrawrench checks a pending domain often at first and less as time goes on; **Verify** checks it now.

<insert [The environment drawer's Domains section: the platform address marked Platform, shop.example.com marked Pending with three DNS records (a CNAME and two TXT records) each with Type, Name and Value and copy buttons, a Verify button, and a Remove button] here>

Once a domain is active, the router serves the environment on it, and a route can name it as its `host` to send that domain's requests somewhere of their own ([Routes and placement](./hosting-routes.md)). A domain that reads **Failed** says why; fix the records and click **Verify** again. **Remove** stops serving it.

- A domain belongs to one environment. Add it to production for your live site, or to a preview to try it there first.
- Hostnames under Infrawrench's own domains can't be added.
- Your plan sets how many custom domains you can have.

## Logs

A service's **Logs** tab shows the environment's log lines for that service, with **Search logs**, a **Level** (debug, info, warning, error) and a **Source**:

| Source         | What it is                                                                        |
| -------------- | --------------------------------------------------------------------------------- |
| **Requests**   | One line per request from the router: method, path, status, duration and trace id |
| **App output** | What the service wrote to its standard output and standard error                  |
| **Build**      | The release's build                                                               |
| **Deploy**     | What each deploy step did                                                         |

**Follow** keeps new lines coming as they arrive. `infrawrench hosting logs -f` does the same in a terminal, and the mobile app follows them too.

<insert [A service's Logs tab: Source set to Requests, Level All levels, Follow on, and a list of request lines with method, path, status, duration and trace id, two of them 500s highlighted as errors] here>

Request lines are sampled so a busy site doesn't drown its logs: every request that answers 5xx is kept (up to 200 per environment per minute), plus 20 others per minute. App output keeps up to 100 lines per environment per minute. Log lines are kept for 7 days.

## Metrics

A service's **Metrics** tab charts its **Requests**, **Errors**, **p95 latency**, **CPU**, **Memory** and **Instances** over a **Window** of 1 hour, 24 hours, 7 days or 30 days. Requests and latency come from the router, wherever the service runs; CPU, memory and instances come from Infrawrench's VMs. What a route costs where it runs is on the [Routes view](./hosting-routes.md#what-a-route-costs-and-move).

## Usage and billing

Hosting on Infrawrench's compute is metered:

| Meter                 | Counts                                                            |
| --------------------- | ----------------------------------------------------------------- |
| **Requests**          | Requests through the router                                       |
| **Active CPU**        | Active CPU milliseconds: a Worker's CPU time, a VM's measured CPU |
| **Memory**            | Memory held by VMs, in GB-seconds                                 |
| **Egress**            | Bytes sent to the internet, including requests your app makes     |
| **Retained releases** | Hours an old release stays addressable, per release               |
| **Database storage**  | Storage of databases Infrawrench provisioned, in GB-hours         |

Each meter has a monthly allowance included in your plan, and usage beyond it is billed per unit. Usage is reported to Stripe once a day for the day before. To see this month's usage of each meter, what your plan includes and what the rest costs, run `infrawrench hosting usage`.

Your plan also limits projects, services per project, preview environments, custom domains, retained releases, the skew window, provisioned databases, and a Worker's CPU time and subrequests per request; persistent VMs need a paid plan or a verified card. The app shows a limit where it applies (the skew window field says the most your plan allows), and anything refused for a limit says which.

Builds and migrations run as [CI](./ci.md) runs of the repository. Services in your own accounts run on those providers' bills, and show in [Cloud costs](./cloud-costs.md) beside everything else in the account.

**Self-hosting:** a meter is only billed when its `INFRAWRENCH_STRIPE_HOSTING_<METER>_METER_EVENT` is set (`..._REQUESTS_...`, `..._CPU_MS_...` and so on). Usage is still recorded without it.
