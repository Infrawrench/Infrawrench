---
title: Chat with a repository
description: Talk with Claude about a repository on ombud.io, let it run commands in a short-lived container, and turn the discussion into a branch page a T3 Code thread works on.
sidebar_order: 10
---

Every repository on [ombud.io](../getting-started/get-started) has a **Chat** tab beside **Code**, and a **Chat** button beside the **Code** button on its front page. A chat is a conversation with Claude about the repository: it reads the code, the history, issues and branch pages, answers with paths and line numbers, and when the two of you agree on a change, it opens a [branch page](../collaboration/branches) for it and hands the work to an agent.

![The Chat tab of a repository on ombud.io: the list of chats on the left, a conversation on the right with a question, Claude's answer citing two files, a few collapsed tool calls (List a directory, Read a file), and the message box at the bottom](https://agent-assets.infrawrench.com/docs-screenshots/ombud/collaboration/chat/chat-tab.png)

## Model and effort

Under the message box you pick the model that answers and how hard it thinks before it does. The choice goes with each message you send, so you can ask a quick question with a faster model and switch back for a careful one in the same chat; it is remembered in your browser for the next chat. A new chat also picks the branch it reads there, starting at the repository's default branch.

| Model             | For                                     |
| ----------------- | --------------------------------------- |
| Claude Opus 5.5   | The default: the most careful reader    |
| Claude Sonnet 5.5 | Faster, for everyday questions          |
| Claude Haiku 5.5  | Fastest and cheapest, for quick lookups |

Effort runs from **Low** to **Max** and starts at **Medium**. Higher effort thinks longer and costs more per message; the chat's cost beside its title counts every message at the price of the model that answered it.

## Who can chat

You have to be signed in. A chat runs on an organisation's AI allowance, the same pool as review agents and AI Chat in the Infrawrench app:

| You                                 | The chat is billed to                                     | Container |
| ----------------------------------- | --------------------------------------------------------- | --------- |
| Have write access to the repository | The repository's organisation                             | Yes       |
| Can read it (a public repository)   | The organisation your own namespace is connected to       | No        |
| Neither connected nor able to write | Nobody, so there is no chat: connect your namespace first | No        |

Connect your own namespace to an organisation under **Settings > Profile**. An organisation's monthly AI spend cap (under **Settings > AI Chat** in the Infrawrench app) applies to chats as it does to everything else on the pool.

A chat is yours: nobody else sees it, including the repository's administrators, and you keep reading it only while you can read the repository.

## What Claude can do

It acts as you and can do no more than you could on the site.

- **Read**: list directories and read files at any branch, tag or commit; read history, commits and comparisons; list branches; read issues.
- **Branch pages**: everything the branch page does, through the same tools agents use over [MCP](../collaboration/agents-and-mcp): open a page (**start_work**), edit its title and description, comment, review, resolve threads, send its agent instructions, ask for a review run, dismiss findings, mark it ready, update it from its base, merge it, close and reopen it.
- **Hand work to T3 Code**: list your [T3 Code environments](../collaboration/agents) and their models, and start a T3 Code thread on one of them for a branch page, so another machine does the work.

### Approving what changes the forge

Anything that changes the forge waits for you, unless you turned on [autonomous mode](#autonomous-mode) for the chat. When Claude wants to open a page, comment, send an instruction, merge or start a T3 Code thread, the chat stops and shows the call with exactly what it will send. **Approve** runs it as shown; **Decline** (with a reason if you like) tells Claude not to, and it asks what you want instead. Writing a message instead of answering declines it too.

When one answer holds several such calls, three T3 Code threads started at once for instance, you are asked about them one at a time, in the order Claude made them. The others wait under the card until it is their turn. Declining one leaves the ones after it unrun.

This is deliberate. Claude reads what is in the repository, and a README, an issue or a comment can say anything; nothing it reads can make it act with your account without you seeing it first.

![A chat waiting for approval: Claude's message proposing the branch page, then a card titled Start work from an ask showing the ask, title, branch, T3 Code environment and model as JSON, with Approve and Decline buttons](https://agent-assets.infrawrench.com/docs-screenshots/ombud/collaboration/chat/chat-approval-card.png)

## Autonomous mode

A chat asks before each change until you tell it not to. Under the chat's title, **Changes to the repository** switches between **Ask first** and **Autonomous**. Turning **Autonomous** on asks you to confirm, and you can switch back at any time, in the middle of an answer too: the chat asks again from its next change.

In an autonomous chat a change runs the moment Claude makes it, merging included, so it can open branch pages, start agents on them, follow their reviews and merge what passes while you are away. Each change it made by itself is in the conversation, marked **Ran automatically**, with what it sent and what came back.

<insert [The header of a chat with the Changes to the repository control set to Autonomous, and below it a conversation where a Start work from an ask row is tagged Ran automatically] here>

<insert [The Turn on autonomous mode confirmation dialog over a chat, listing what the chat will do without asking and its limits, with Turn on and Cancel buttons] here>

It is bounded, and the bounds are enforced on the server whatever Claude or the repository's text says:

- **This repository only.** A change that names another repository, or a fork's branch, waits for you as usual.
- **Some things always ask**: deleting a branch, merging past blocking findings, dismissing a finding, and dismissing a review.
- **Your access.** Claude still acts as you. Autonomous mode changes who is asked, never what is allowed: protected branches, required checks and required approvals hold as they do for you.
- **Write access.** The switch is there for people who can write to the repository.

Two limits put the chat back to **Ask first**. The chat says which was reached, and the change that met it waits for your approval:

| Limit                                           | Value |
| ----------------------------------------------- | ----- |
| Spend per chat while autonomous                 | $10   |
| Open branch pages with an agent at work at once | 4     |

A page stops counting when it is merged or closed. After the page limit you can turn autonomous mode on again, and it starts another agent once a page has landed. After the spend limit, go on in a new chat or approve each change yourself.

<insert [A chat that left autonomous mode: the notice under the title saying the chat has cost $10 and asks before each change from here, and an approval card for Merge a branch showing the same reason above its Approve and Decline buttons] here>

## The container

With write access, Claude can start a Linux container with the repository's code at a branch unpacked in `/workspace`, to search it, run its tests or try a command, and tell you what happened. It is Debian with Node.js 24, running as root, so it can install what it needs with `apt-get` or the project's package manager; it has internet access for that.

The container has no credentials and no Git history. Nothing done in it reaches the repository: changes reach the repository only through a branch page an agent works on. A [secret file](../security-and-automation/secret-files) is in it as its pointer, never its contents.

| Limit                                  | Value                      |
| -------------------------------------- | -------------------------- |
| Longest a container lives              | 30 minutes                 |
| Stopped after no commands for          | 10 minutes                 |
| Containers running at once, per person | 2                          |
| Containers started per person, per day | 20                         |
| Containers started per chat            | 5                          |
| Longest command                        | 5 minutes                  |
| Output kept per command                | The last 20,000 characters |

While a command runs, its row in the chat shows how long it has been running and the last lines it printed, as they are printed, even with the row closed. Open the row for the command and everything it has printed so far. Once it ends, the row shows its exit code (in red when the command failed) and the end of its output, which is what Claude reads too.

![A chat with a Run a command row in progress: the command on the row, a running timer, and the last six lines of its output beneath it while the row is closed](https://agent-assets.infrawrench.com/docs-screenshots/ombud/collaboration/chat/chat-run-command-in-progress.png)

The chat shows when its container runs, with **Stop** beside it. Removing a chat stops its container.

## When a page changes

A chat keeps an eye on the branch pages it opened and the ones it handed to an agent. When something happens to one of them, the chat is told and answers by itself, without you sending a message, so a chat that started three agents is called back as each of them gets somewhere.

| What happened                  | The chat is told                                         |
| ------------------------------ | -------------------------------------------------------- |
| A push to the page's branch    | The new version's number                                 |
| The checks on its head settled | Whether they passed, and how many failed                 |
| A review of it finished        | How many must-fix, should-fix and note findings are open |
| It was marked ready for review | That it left draft                                       |
| It was merged, or closed       | Which of the two                                         |

The chat waits about thirty seconds after the first of these, so a push, its checks and its review arrive together as one turn. In the conversation they show as a **Forge events** row, each line a page and what happened to it, apart from what you said. Claude is told what happened and to which page, never what the page or the repository says, and reads the page with its tools before it does anything about it.

<insert [A chat with a Forge events row between two of Claude's answers: two lines, each with a small icon, a link reading #12 Peer with the shared services VPC, and what happened (version 5 was pushed, its checks passed), with the time on the right] here>

A turn started this way is yours in every respect: it acts as you, with what you can do on the site now, and is billed where a message of yours would be, with the model and effort of your last message. Anything that changes the forge follows the chat's mode: it [waits for your approval](#approving-what-changes-the-forge) in **Ask first**, or runs within [autonomous mode](#autonomous-mode)'s bounds in **Autonomous**. While a chat is waiting for you to approve or decline a call, what happens to its pages is kept and told with your answer.

Keep the chat open and it shows the turn as it goes, a step at a time. Close it and the answer is there when you come back.

A chat stops answering by itself when it can no longer run a turn: you lost access to the repository, your namespace is no longer connected to an organisation, or the chat reached its spend or its length. What happened in the meantime is told with your next message.

## Limits

| Limit                                         | Value                |
| --------------------------------------------- | -------------------- |
| Messages per person, per day                  | 200                  |
| Turns started by page changes, per person/day | 300                  |
| Spend per message                             | $3                   |
| Spend per chat                                | $25                  |
| Spend per autonomous chat                     | $10, then it asks    |
| Model steps per message                       | 40                   |
| Longest turn started by a page change         | 10 minutes           |
| Chats kept per repository                     | 50 (the oldest goes) |

When one is reached the chat says which, and you can go on in a new chat.

## Start a repository with an agent

The [New repository](../getting-started/get-started) page has **Start with an agent**. Tick it and the repository starts with a chat that builds the project you describe: it plans the work, opens branch pages, starts T3 Code threads on them in parallel, reviews what they push, merges it, and goes on until the project does what you asked for.

<insert [The New repository page with Start with an agent ticked: What to build filled in, Language or stack left empty, Licence set to MIT License, two deploy targets ticked, Fully autonomous selected under Autonomy, and the Threads section showing an Environment and a Model] here>

| Field             | What it does                                                                                                                                                                                   |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| What to build     | The description the chat works towards, in your words. Required. It is also the README's first text.                                                                                           |
| Language or stack | Optional, for example `Go` or `Rust + Axum`. What you write here always wins.                                                                                                                  |
| Licence           | None, MIT, ISC or Apache 2.0, added to the first commit as `LICENSE`.                                                                                                                          |
| Deploy targets    | Where the project is to run. The chat has CI and deploy configuration written for each one.                                                                                                    |
| Autonomy          | **Fully autonomous** (the default here): it opens pages, instructs agents and merges without asking you. **Ask me before each action**: each of those waits for your approval, as in any chat. |
| Threads           | The [T3 Code environment](../collaboration/agents) and the model every thread it starts runs on.                                                                                               |

**Create and start** makes the repository with a README and the licence, opens its chat, and sends the first message for you: what to build and what you chose. The chat answers with the stack and the plan.

### How the stack is chosen

A language or stack you name is used as it is. When you leave the field empty, the chat picks:

- **TanStack Start (TypeScript)** by default.
- **Rust** when the description calls for high performance, low latency, systems or command-line work.
- Something else only when the domain clearly needs it, Python for machine learning for example.

It says which it picked and why in its first answer. Tell it to use something else and it does.

### How it works through the project

1. One branch page first, the scaffold: the project's skeleton, tooling, a test, CI under `.infrawrench/` and the deploy configuration for your targets.
2. Once that has merged, feature pages that touch separate areas of the code, a few at a time in parallel.
3. As each page's thread pushes, the chat reads its checks and findings, sends the thread instructions to fix what failed, and merges what is green.
4. It stops and summarises when the project does what you described.

### Deploy targets and secrets

The chat never asks for a secret and never handles one. For each target it names the CI secrets the deploy reads, by key only, and adds a [deploy step](../collaboration/branches) to the branch page for every secret you have to set and everything you have to do by hand at the provider. Set the secrets under the repository's **Settings > CI**, **Secrets and variables**.

| Target                       | Secrets its deploy usually reads                                                     |
| ---------------------------- | ------------------------------------------------------------------------------------ |
| Cloudflare Workers and Pages | `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`                                      |
| Vercel                       | `VERCEL_TOKEN`, `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID`                                 |
| Netlify                      | `NETLIFY_AUTH_TOKEN`, `NETLIFY_SITE_ID`                                              |
| Fly.io                       | `FLY_API_TOKEN`                                                                      |
| AWS                          | `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_REGION`                           |
| Google Cloud                 | `GOOGLE_CREDENTIALS`, `GOOGLE_CLOUD_PROJECT`                                         |
| Azure                        | `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID` |
| Railway                      | `RAILWAY_TOKEN`                                                                      |
| Render                       | `RENDER_API_KEY`, `RENDER_SERVICE_ID`                                                |
| Neon                         | `NEON_API_KEY`, `NEON_PROJECT_ID`, `DATABASE_URL`                                    |
| Supabase                     | `SUPABASE_ACCESS_TOKEN`, `SUPABASE_DB_PASSWORD`, `SUPABASE_PROJECT_ID`               |
| PlanetScale                  | `PLANETSCALE_SERVICE_TOKEN_ID`, `PLANETSCALE_SERVICE_TOKEN`                          |

Starting with an agent needs what any chat needs: the repository's owner has to be an organisation, or your own namespace connected to one, so there is an AI allowance to run on. Without one the form says so and creates nothing. The chat's [limits](#limits) apply to it as to any other.

## From a discussion to a branch page

1. Ask about the code and discuss the change.
2. When you agree, ask Claude to open a branch page. It writes the ask for whoever does the work: the goal, what you decided and why, the files involved and how to check it.
3. Tell it which T3 Code environment and model to use, or let it list them for you. Approve the call.
4. The page opens as a draft and the thread starts on that machine. Follow it from the page, or leave the chat open: it is told [when the page changes](#when-a-page-changes) and reports back.
