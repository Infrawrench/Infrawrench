---
title: Infrawrench for Open Source
description: Teams behind a large open source project get the paid plan free. Who qualifies, how to verify your GitHub organization, and what happens if the project stops qualifying.
sidebar_order: 4
---

An organization that maintains a large open source project gets the [paid plan](./billing-and-plans.md) at no cost: every seat, every paid feature, [CI](./billing-and-plans.md#ci) and [AI usage](./billing-and-plans.md#ai-usage) unmetered, and an organization namespace on [git.infrawrench.com](../features/git.md). You verify once, through the GitHub organization that owns the project, and the plan lasts as long as the project qualifies.

## Who qualifies

The project belongs to a **GitHub organization** (not a personal account), and at least one of its repositories meets every one of these:

| Requirement  | What counts                                                                                                                                                                                              |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Public       | Not private, not a fork, not archived.                                                                                                                                                                   |
| License      | GitHub detects a license approved by the [Open Source Initiative](https://opensource.org/licenses) (MIT, Apache-2.0, the GPL, LGPL and AGPL families, BSD, MPL-2.0, ISC and the rest of the OSI's list). |
| Stars        | 1,000 or more.                                                                                                                                                                                           |
| Contributors | 25 or more, as GitHub counts them (anonymous contributors included). For the very largest projects GitHub won't count them, and those meet this bar.                                                     |
| Maintained   | Something was pushed to it in the last 365 days.                                                                                                                                                         |

Only the organization's 10 most-starred public repositories are looked at, so the qualifying one is normally your main project.

The numbers come from GitHub itself. Of the public repositories that are not forks or archived, about 61,000 have 1,000 stars or more, 12,000 have 5,000 and 5,500 have 10,000. At 1,000 stars, established projects had 30 to 800 contributors, while repositories that had only gone viral (lists, one-person demos) had fewer than a dozen, so the contributor count is what tells the two apart.

If GitHub shows your license as **Other**, it could not match your license file to a known license. That happens with several license files or an edited license text. Keep one standard `LICENSE` file at the repository's root and GitHub detects it.

## Verify your GitHub organization

You need the **billing** permission to verify, and permission to connect GitHub (Admins have both). Installing the app on the GitHub organization takes one of its owners.

1. Go to **Settings > Billing**. The **Open source** card lists the requirements.
2. Click **Connect a GitHub organization**. GitHub asks where to install the Infrawrench GitHub App: pick the organization that owns the project. If you aren't an owner there, GitHub sends the request to one, and you come back here once they approve it.
3. Back on the Billing page, pick the organization and click **Verify**.

If a repository qualifies, the plan starts at once: the Billing page shows **Open Source Plan** and the repository it was verified with. If none does, the card lists each repository with what it missed, for example "under 25 contributors" or "no OSI-approved license detected". Fix what you can and click **Verify** again.

<insert [Settings > Billing on an organization on the open source plan: the plan card reading "Open Source Plan" and the Open source card showing the verified repository, its stars, contributors and license, and the Check again button] here>

<insert [The Open source card after a verification that did not qualify: the GitHub organization picker, the Verify button and the list of repositories with what each one missed] here>

The GitHub App is the same one [pull request checks](../features/pr-checks.md), [CI](../features/ci.md) and [GitHub issues](../features/github-issues.md) use. You can choose **Only select repositories** when installing it: the check reads public repositories, which it can see either way.

A GitHub organization backs one Infrawrench organization's plan at a time. If another organization already verified it, **Verify** says so.

## What's included

Everything on the paid plan, with nothing billed:

- Unlimited seats and connected accounts, the audit log, API keys, custom graphs and every other paid feature.
- [Infrawrench CI](../features/ci.md) with no compute or storage charges.
- [AI chat](../features/ai-chat.md), workflows' `infra.ai()` and [review agents](../features/git-branches.md#review-agents) without the free plan's $5 monthly allowance. An admin can still set a monthly AI cap under **Settings > AI Chat**.
- On git.infrawrench.com: your organization's namespace, unlimited private repositories and their storage. The organization's page there shows an **Open source** badge.

### If you're already paying

Metered charges (CI, Git storage, AI) stop as soon as the plan starts. Your monthly seat subscription doesn't cancel itself: the Billing page says it's still active, and **Manage subscription** opens the Stripe portal where you cancel it. Prepaid capacity slots you've bought aren't refunded.

## Keeping the plan

We check the project again every 7 days. If it no longer qualifies, or the GitHub App was uninstalled or disconnected, the plan goes into a **30-day grace period**: the Billing page shows **Ending**, the date it ends and why. Nothing changes during that time, and if the project qualifies again before the date (for example after you reinstall the app), the plan carries on. If GitHub can't be reached or is rate limiting, the check waits and tries again instead of counting it against you.

When the grace period runs out, the organization moves to the free plan. Nothing is deleted: the [free plan's limits](./billing-and-plans.md#plans) apply from then on, and you can upgrade or verify again at any time.

**Check again** on the Billing page runs the check straight away, so you don't have to wait for the next weekly one.

## API

The same steps are on the API, with the billing permissions:

- `GET /api/org/{orgId}/billing/open-source` returns the requirements, your plan and the GitHub organizations you can verify through.
- `POST /api/org/{orgId}/billing/open-source/verify` with `{ "installationId": 123 }` runs the check. It answers `granted: true` with the plan, or `granted: false` with each repository's `shortfalls`.

See the [OpenAPI reference](./openapi.md) for the full shapes.
