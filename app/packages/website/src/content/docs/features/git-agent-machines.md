---
title: Agent machines
description: Run the agent behind a branch page on git.infrawrench.com in a cloud sandbox in one of your organization's connected accounts, made when the branch has work and destroyed when it has none.
sidebar_order: 9
---

An agent machine is a cloud sandbox that runs the [agent behind a branch's page](./git-agents.md) on git.infrawrench.com. Infrawrench makes one when the branch has work for its agent, gives it the work, and destroys it when the work runs out. Nobody keeps a terminal, an editor or a VM open for the branch to move forward.

A machine runs in one of your organization's own connected accounts. The provider that hosts it bills that account for it, at the provider's own rates.

> **Cloud only.** Agent machines belong to a cloud organization with a [namespace on git.infrawrench.com](./git.md#claim-a-namespace), and work on branch pages in that organization's repositories.

## Where a machine runs

A machine is hosted by a connection of your organization whose provider can run a coding agent in a sandbox of its own. Today that is one provider:

| Provider  | What hosts the machine                                                                         | Credentials                                          |
| --------- | ---------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| Anthropic | A [Claude Managed Agents](https://platform.claude.com/docs/en/managed-agents/overview) session | The connection's standard **API Key**. No admin key. |

The session runs in the Anthropic organization that owns the key, and Anthropic bills its tokens and running time to that organization. [Anthropic > Agent machines](../plugins/anthropic.md#agent-machines) lists what a machine creates there.

## Turn agent machines on

You need the `git:admin` permission. Admins and owners have it by default.

1. [Connect an account](../getting-started/add-first-account.md) that can host a machine, if your organization has none.
2. Go to **Settings > Git** and find the **Agent machines** card.
3. Turn machines on, choose the connection under **Connection**, and click **Save**.

The card's other controls (the model, how many machines run at once, a spend limit per machine) are described in [Settings > Git](./git.md#agent-machines).

<insert [Settings > Git scrolled to the Agent machines card just after it was turned on and saved: the Run agents on machines switch on, Connection set to an Anthropic connection named "Platform team" with "Claude Managed Agents" in brackets, Model set to Default, Machines at once set to 3, an empty Spend limit per machine field showing "No limit", "Running now: 0" at the top right, and "Saved" beside the Save button] here>

## When a machine is made

A branch's page is worked on by a machine when **Agent machine** was chosen under **Start work**, or when someone clicked **Run on an agent machine** on a page that has no agent. Both appear for people who can push to a repository of an organization that has turned machines on. The page then gets a machine whenever there is something for the agent to do:

- **Starting work.** The ask the page was started with is the machine's first message.
- **An instruction from a reviewer.** A review comment, a finding or a note [sent to the agent](./git-agents.md#send-an-instruction) from the branch's page.
- **Failing checks.** The instruction the forge sends when the [checks on the branch's newest commit fail](./git-branches.md#failing-checks).
- **Merge conflicts.** The instruction the forge sends when the page [stops merging cleanly into its base](./git-branches.md#merge-conflicts).

A page has at most one machine at a time. The machine clones the repository, checks out the branch, does the work, records what it did on the branch's trace, and pushes. Each push is a new version on the branch's page, the same as with any other agent.

<insert [A branch page on git.infrawrench.com whose agent runs on an agent machine, captured while the machine is working: the part of the page that shows the agent, with the machine's host named as Claude Managed Agents, the machine shown as working, and the control that stops it; below it the version the machine pushed and its trace entries] here>

## The five-minute idle window

A machine that has finished what it was given is kept for five minutes in case more work arrives.

- **Work that arrives within five minutes goes to the same machine.** It still has the repository cloned and remembers what it did, so a follow-up instruction is quick. The five minutes start again when it next runs out of work.
- **After five minutes with nothing to do, the machine is destroyed.** Its sandbox and everything in it are deleted at the provider. What it pushed, its trace and its answers to instructions stay on the branch's page.
- **When more work arrives later, a new machine is made.** It starts from the branch as it stands, with the page's description and the new instructions.

A destroyed machine uses nothing at the provider, so a branch that waits a day for review costs nothing in between.

While a machine is idle, the branch's page shows the time it will be destroyed unless work arrives. After it is gone, **Start again** on the page asks for the work once more without waiting for an instruction.

## Other reasons a machine is destroyed

Besides running out of work, a machine is destroyed at once when:

- **Someone clicks Stop** on the branch's page.
- **The page is merged or closed**, or is given another agent.
- **Agent machines are turned off**, or moved to another connection, in **Settings > Git**. Every running machine is destroyed, not only new ones refused.
- **It has run for about five and a half hours.** That is the longest one machine lives, whatever it is doing. A page that still has work gets a new machine.

The branch's page says why its last machine ended, and what it cost when the provider reports that.

<insert [A branch page on git.infrawrench.com after its agent machine was destroyed for having had nothing to do for five minutes: the part of the page that shows the agent, with no machine running and the reason the last one ended, and the versions that machine pushed still listed on the page] here>

## After a failure or a stop

When a machine could not start, its agent failed, or a person stopped it, the page is left alone. The same ask does not start another machine, and neither do the instructions the forge sends by itself (failing checks, merge conflicts). That keeps a broken branch from spending your money in a loop.

The page is worked on again when someone asks for it:

- **Try again** on the branch's page, which asks for the same work once more.
- **An instruction of your own**, sent to the agent from the branch's page.

<insert [A branch page on git.infrawrench.com whose agent machine failed: the part of the page that shows the agent, with the one-sentence reason the machine ended and the control that tries the work again, and beside it the Instructions section holding a queued failing-checks instruction that has not started a new machine] here>

## Limits

Both are set on the **Agent machines** card in [Settings > Git](./git.md#agent-machines).

| Limit                   | What it does                                                                                                                                      | Range                                      |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| Machines at once        | The most machines your organization runs at the same time. A page with work beyond that waits, and gets a machine when another one ends.          | 1 to 20. Starts at 3.                      |
| Spend limit per machine | The most one machine may cost, in US dollars. It is passed to the provider as the machine's budget, and the provider stops the agent at that sum. | $1 to $10,000. Empty by default: no limit. |

The spend limit is per machine, not per branch or per month: a page whose machine was destroyed and made again starts a new budget. It is offered only for a provider that can hold a machine to a budget. A machine that reaches its limit is destroyed, and its page waits like one whose machine failed: [someone has to ask again](#after-a-failure-or-a-stop).

A change to the settings applies to machines made afterwards. A running machine keeps the model and the limit it was started with.

## What a machine can reach

A machine works with one credential, made for it when it starts:

- **It pushes one branch and nothing else.** The credential pushes the branch of the page the machine works for. It can't push another branch or a tag, delete the branch, or download archives. It also lets the machine record its trace and read and answer the instructions of that one page.
- **The agent never sees it as text.** The credential is kept in the provider's own secret store, not in the sandbox. The sandbox holds a placeholder, and the provider puts the real value into requests on their way out, only when they go to git.infrawrench.com. It is never part of a message to the agent, and Infrawrench keeps no copy of it.
- **It lasts at most six hours.** A machine is destroyed before then, at about five and a half hours, so the credential does not run out under a machine that is still pushing. A new machine gets a new credential.

That credential is the only one a machine is given: nothing for your connected accounts, your other repositories or the Infrawrench API. The sandbox has internet access, so the agent can install toolchains and fetch a project's dependencies.

Everything the machine does on the branch is reviewed like any other agent's work: it shows as versions, a trace and answered instructions on the [branch's page](./git-branches.md#branches), and nothing merges without the page's usual checks and approvals.

## Permissions

| Permission  | What it allows here                                              | Default roles        |
| ----------- | ---------------------------------------------------------------- | -------------------- |
| `git:read`  | See the Agent machines card and how many machines are running    | Member, Admin, Owner |
| `git:admin` | Turn machines on or off, choose the connection, model and limits | Admin, Owner         |

## Other places

- **API:** `GET` and `PUT /api/org/:orgId/git/agent-machines`, described in the [OpenAPI document](../team-and-billing/openapi.md).
- **[Anthropic plugin](../plugins/anthropic.md#agent-machines):** what a machine creates in your Anthropic organization and how it is billed.
