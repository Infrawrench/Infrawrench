---
title: Billing and plans
description: What's free and what's paid in Infrawrench, how seats and prepaid capacity work, and how to upgrade or cancel.
sidebar_order: 3
---

> The desktop app in local-only mode is free and needs no account. You manage billing on the web app or, when signed in to a cloud organization, from the desktop app's Settings tab (checkout opens in your browser).

## Plans

| Feature                            | Free                   | Paid                        |
| ---------------------------------- | ---------------------- | --------------------------- |
| Users                              | 1                      | Unlimited                   |
| Connected accounts                 | 3                      | Unlimited                   |
| Plugins                            | All 153                | All 153                     |
| Dashboards                         | Yes                    | Yes                         |
| SSH terminal / SQL                 | Yes                    | Yes                         |
| Audit log                          | No                     | Yes                         |
| Custom graphs                      | No                     | Yes                         |
| API keys                           | No                     | Yes                         |
| AI chat                            | $5 usage / mo included | Metered, pay-as-you-go      |
| [Review agents](#ai-usage)         | From the AI allowance  | Metered, with AI usage      |
| [CI](#ci)                          | 100 vCPU-min / mo      | Unlimited, metered by usage |
| [Git](#git) organization namespace | Yes (7+ chars)         | Yes (any length)            |
| [Git](#git) public repositories    | Unlimited              | Unlimited                   |
| [Git](#git) private repositories   | 10, up to 2 GiB        | Unlimited, 10 GiB included  |
| Price                              | $0                     | $50 / seat / mo             |
| Prepaid capacity                   | Not available          | $400 / seat / 2 years       |

On the free plan, inviting a teammate or connecting a fourth account is refused with a prompt to upgrade.

Maintain a large open source project? [Infrawrench for Open Source](./open-source.md) gives your organization the paid plan free once you verify the GitHub organization that owns it.

You can hold a paid seat two ways, and mix them: rent seats monthly at $50 each (new subscriptions start with a 1-month free trial), or buy them outright as [prepaid capacity slots](#prepaid-capacity-slots) at $400 for two years. Either one puts your organization on the paid plan.

### AI usage

Free organizations (no payment method on file) can use [AI chat](../features/ai-chat.md) up to **$5 of usage per month**. After that, the assistant stops taking new requests until next month or until you upgrade. The same allowance covers `infra.ai()` in [workflows](../features/workflows.md) and [review agents](https://docs.ombud.io/collaboration/branches#review-agents) on ombud.io: it's one AI budget for the whole org, not one per feature.

Paid organizations are billed for AI usage with no built-in limit. There's no self-serve cap, so ask us if you want one set.

## Upgrade

1. Go to **Settings > Billing**.
2. Click **Upgrade to Pro** ($50/seat/month). This opens Stripe Checkout with a 1-month free trial for first-time subscribers.
3. Enter your card and set the number of seats. It starts at 1, and you change it in checkout, not on the Billing page.

You're on the paid plan as soon as checkout is confirmed. During the 1-month trial, the plan shows as **Trial** and works the same as an active paid plan.

The Billing page shows your current plan (with a status badge and, on a paid plan, your seats), the upgrade button, a **Manage subscription** button that opens the Stripe portal, the **Prepaid capacity** card and the [**Open source**](./open-source.md) card. On the free plan it also lists what Pro includes, Infrawrench CI and an organization's name on ombud.io among them.

You also get the choice right after creating an organization, where Free and Pro are shown side by side, including what each gets on ombud.io and that Infrawrench CI is part of Pro. **Continue with Free** costs nothing and you can upgrade later from Settings. **Upgrade to Pro** takes you straight to checkout.

![Onboarding plan-choice step showing the Free and Pro cards side by side after creating an organization](https://agent-assets.infrawrench.com/docs-screenshots/team-and-billing/billing-and-plans/onboarding-plan-choice.png)

![Billing page on the free plan: the current-plan card, the Upgrade to Pro button, the prepaid-capacity offer with its slot count selector, and the Pro plan includes card](https://agent-assets.infrawrench.com/docs-screenshots/team-and-billing/billing-and-plans/billing-page.png)

## Seats

A seat is one user in your organization. A pending invitation also takes a seat.

**Adding seats.** If you invite a fourth teammate while you have 3 seats, you're asked to confirm adding a seat before the invite goes out. The new seat is billed pro-rata from that day. You need billing permission as well as invite permission to do this.

**Removing seats.** When a member is removed (or deletes their own account), their seat is freed and your monthly seat count drops by one. The next invoice bills the lower count. There's no mid-cycle credit, since that seat was already paid for the period. Extra seats you bought beyond your member count are kept, and the count never drops below one. You can always change it yourself in the Stripe portal from **Settings > Billing**.

**Seats and slots together.** Your capacity is your monthly seats plus your active prepaid slots. An organization with 2 monthly seats and 3 slots can hold 5 people. When someone leaves and your slots already cover everyone remaining, your monthly seat count goes down so you aren't paying twice for the same people.

## Prepaid capacity slots

A **capacity slot** is a seat you buy outright instead of renting: **$400 once, and that seat is yours for two years**. Nothing renews, there's nothing to cancel, and there's no monthly invoice for it. Because capacity slots are one-time purchases rather than subscriptions, they do not include a trial period.

To buy slots:

1. Go to **Settings > Billing > Prepaid capacity**.
2. Choose how many slots you want.
3. Pay once. If you have a promotion code, enter it on the payment page.

The seats appear as soon as the payment is confirmed, and you get an invoice like any other charge.

Good to know:

- **A slot is a paid plan on its own.** An organization with a slot gets every paid feature (audit log, custom graphs, API keys) with no monthly subscription.
- **Slots add to monthly seats.** Mixing is fine: buy slots for people who'll definitely be around for two years, and rent monthly seats for everyone else.
- **Each purchase has its own term.** Three slots bought today expire together in two years. One more bought next month gets its own end date. The Billing page lists every purchase with its expiry.
- **When a term ends, that capacity stops counting.** Nothing is deleted and nobody is removed, but you're over capacity, so invites are refused until you buy more or remove people. If slots were your only paid seats, the organization drops back to the free plan and keeps read-only access to anything over the free limits, just like a cancelled subscription.
- **If you're full on slots alone**, the invite prompt can't offer to add a $50/month seat, because there's no subscription to grow. It sends you to Billing to buy another slot or start a monthly subscription.
- **Refunds take the seats back.** A refunded purchase stops counting immediately and stays in your purchase history.

![Billing page Prepaid capacity card showing the slot quantity selector, the buy button, and a purchase history list with one active slot and its expiry date](https://agent-assets.infrawrench.com/docs-screenshots/team-and-billing/billing-and-plans/prepaid-capacity-card.png)

**Self-hosting:** the Prepaid capacity card only appears when `STRIPE_CAPACITY_SLOT_PRICE_ID` is set. Without it, only the monthly plan is offered.

## Invoices and tax

Go to **Settings > Billing > Invoices** to download any invoice as a PDF. Set your tax details in **Settings > Billing > Tax**.

## Cancel

Go to **Settings > Billing > Cancel plan**. You move to the free plan at the end of the current billing period. If you're over the free limits (more than 1 user or 3 accounts), you keep read-only access until you trim down.

Cancelling the monthly subscription doesn't affect [prepaid capacity slots](#prepaid-capacity-slots). They're paid through their term, so you stay on the paid plan with that many seats until the last one expires.

## Trial

New monthly Pro subscriptions include a **1-month (30-day) free trial** at checkout. During the trial, your organization is in a **Trial** state that works identically to an active paid plan: unlimited seats (up to your seat count), unlimited connected accounts, audit logs, custom graphs, API keys, CI, Git organization namespaces, and paid AI usage limits.

Good to know:

- **One trial per organization.** If you cancel and re-subscribe later, billing starts immediately without a second trial.
- **No trial on prepaid capacity.** Prepaid capacity slots are one-time purchases and are billed immediately.
- **Abandoning checkout changes nothing.** Opening Stripe Checkout without completing it leaves your organization on the free plan.
- **Free plan never expires.** If you'd rather stay on the free tier, it has no time limit and you can start your Pro trial whenever you're ready.

## CI

[CI](../features/ci.md) includes **100 vCPU-minutes per month free** on every organization (about 400 standard 0.25-vCPU job-minutes), with no card required. Once a free organization reaches its monthly allowance, new runs pause until next month or until you upgrade to Pro. On a paid plan CI is unlimited and billed by what your pipelines use, on the same invoice as your seats:

| Unit      | Price                                              | What counts                                                                                                                                            |
| --------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| vCPU time | $0.00008 per vCPU-second ($0.0048 per vCPU-minute) | Each job's running time, at a quarter of a vCPU (four jobs share one), or at the whole vCPUs of its [`cpus:`](../features/ci.md#whole-vcpus-for-a-job) |
| Memory    | $0.000008 per GiB-second                           | The memory each job reserves (its `memory:`, 2 GiB unless it says), for as long as it runs                                                             |
| Storage   | $0.0002 per GiB-hour (about $0.14 per GiB-month)   | The space your caches and [downloads](../features/ci.md#downloads) take on the runners, measured every hour                                            |

For example, a job with `memory: 4GiB` that runs for 10 minutes is charged 150 vCPU-seconds (a quarter of a vCPU for 600 seconds, $0.012) and 2,400 GiB-seconds ($0.0192), about $0.03 in all. With `cpus: 2` as well it is charged 1,200 vCPU-seconds ($0.096) instead of 150. A job the task cache stands in for does not run, so it costs nothing, and a [cloud job](../features/ci.md#cloud-jobs) is billed by your provider, not here.

The **CI** page shows this month's runs, compute and storage. Complimentary organizations are never billed for CI.

## Git

Repositories on [ombud.io](../features/git.md) follow your plan:

|                      | Free                  | Paid                                                         |
| -------------------- | --------------------- | ------------------------------------------------------------ |
| Claim a namespace    | Yes (7+ characters)   | Yes (any length, including 1–6 char OG names)                |
| Rename namespace     | Yes (7+ characters)   | Yes (any length)                                             |
| Public repositories  | Unlimited             | Unlimited                                                    |
| Private repositories | 10                    | Unlimited                                                    |
| Private storage      | 2 GiB                 | 10 GiB included, then metered by the GiB-hour, up to 100 GiB |
| CI allowance         | 100 vCPU-minutes / mo | Unlimited, metered by usage                                  |

Every organization on the free plan can claim and rename a namespace of **7 or more characters** on ombud.io (in **Settings > Organisations** on ombud.io or **Settings > Git** in the app). Short organization names of **6 characters or fewer** require a paid plan; a short name claimed while paying stays if the plan later ends. Public repositories are free on every plan, and their storage counts toward nothing. On the free plan the limits are fixed: an eleventh private repository is refused, and so are pushes to private repositories once they hold 2 GiB. On a paid plan the first 10 GiB of private storage is included, and storage above that is measured every hour and billed on the same invoice as your seats. Pushes to private repositories are refused at 100 GiB. Write to us if you need more.

Coding agents can also create temporary, claimable organizations or user accounts directly through `ombud.io/auth.md` (with the same free limits and 100 vCPU-minutes/month of CI) to migrate repositories from GitHub and hand you a link to claim them and optionally enable two-way GitHub sync. Unclaimed temporary accounts are deleted automatically after 7 days.

Going over a limit never deletes or hides anything, including after you cancel: your repositories stay readable and clonable, and you can't add to the private ones until you're back under. **Settings > Git** shows where you stand. Complimentary organizations are never billed for Git storage.

A personal namespace on ombud.io is separate from any organization's plan: it includes 5 private repositories and 1 GiB of private storage.

Someone who signs up on ombud.io without belonging to an organization can [set up a workspace](https://docs.ombud.io/getting-started/get-started#set-up-a-workspace) there: a new organization on the Pro plan with one seat, paid for on the same Stripe checkout as an upgrade in the app. It is billed and managed like any other organization from then on, on this page.

A personal [username](https://docs.ombud.io/getting-started/get-started#sign-in-and-choose-a-username) of 6 characters or fewer costs $50, paid once by card by the person who claims it. It is not part of any organization's plan and appears on no organization's invoice. Longer usernames are free, and so is every organization's name. If the name is taken before the payment goes through, the payment is refunded automatically.

**Self-hosting:** storage is only billed when `INFRAWRENCH_STRIPE_GIT_STORAGE_METER_EVENT` and `STRIPE_GIT_STORAGE_PRICE_ID` are set. The limits apply either way. Short usernames are charged at the one-time Stripe price whose lookup key is `git_short_username` (or the one `STRIPE_GIT_SHORT_USERNAME_PRICE_ID` names); without such a price, or without the forge and the app sharing `GIT_JOB_TOKEN_KEY`, short usernames cannot be claimed. A platform admin can still [give someone a short username at no charge](https://docs.ombud.io/getting-started/get-started#usernames-given-by-an-operator).

## Hosting

[Ombud Hosting](../features/hosting.md) charges transparent, per-component usage rates for managed resources. Ejected providers (Cloudflare, Neon, or AWS connected to your own Infrawrench accounts) carry **$0 Infrawrench markup**.

| Component                            | Included monthly   | Price above included            | Ejectable     |
| ------------------------------------ | ------------------ | ------------------------------- | ------------- |
| Cloudflare Workers requests          | 1,000,000 requests | $0.35 per 1M requests           | Yes           |
| Cloudflare Workers CPU time          | 1,000,000 CPU-ms   | $0.025 per 1M CPU-ms            | Yes           |
| AWS Lambda SnapStart invocations     | 100,000 requests   | $0.25 per 1M requests           | Yes           |
| AWS Lambda SnapStart compute         | 50,000 GB-s        | $0.000020 per GB-s              | Yes           |
| AWS Lambda SnapStart cache           | 100,000 GB-s       | $0.0000020 per GB-s             | Yes           |
| AWS Lambda SnapStart restore         | 50 GB              | $0.00018 per GB                 | Yes           |
| Neon Postgres compute                | 25 CU-hours        | $0.19 per CU-hour               | Yes           |
| Neon Postgres storage                | 1 GiB-month        | $0.40 per GiB-month             | Yes           |
| Cloudflare Hyperdrive                | Included           | $0 (included with hosting)      | Yes           |
| Managed Container Registry (R2)      | 5 GiB-month        | $0.05 per GiB-month ($0 egress) | Stays managed |
| Custom domains (Cloudflare for SaaS) | 5 domains          | $0.15 per domain / month        | Yes           |

Configure organization-wide Neon compute/storage limits, AWS Lambda memory/concurrency ceilings, and optional monthly spend caps in **Settings > Hosting**. Complimentary organizations are never billed for managed hosting.
