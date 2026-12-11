---
title: Agents and MCP on ombud.io
description: Connect Claude Code, Codex, Cursor or any other MCP client to ombud.io so an agent can record its work on a branch, read what reviewers sent back and report findings.
sidebar_order: 9
---

[ombud.io](../getting-started/get-started) has a [Model Context Protocol](https://modelcontextprotocol.io/) server. An agent connected to it can record what it did on a branch, see how the branch stands, read what reviewers sent back and say which push answers it. An agent that reviews code can read a change and report what it found.

Every push to a branch makes a version of it. What an agent records before a push is attached to the version that push makes, so a reviewer reads the work and how it was done side by side.

## A skill for your agent

The skill below teaches a coding agent how to work in a repository here: connecting to this server, recording its work as it goes, answering what reviewers send back, reporting findings as a reviewer, and writing [Infrawrench CI](https://infrawrench.com/docs/features/ci) jobs that put [notes on a branch's page](../collaboration/branches#notes-from-ci).

<skill id="infrawrench-git" />

The server tells a connected agent where the skill is, so an agent that can fetch a page finds it without being told.

## Connect

The server is one address:

```
https://ombud.io/mcp
```

It speaks Streamable HTTP, in the current protocol revision (2026-07-28) and the earlier `initialize` handshake.

A repository's **Start work** page shows the commands below, each with a copy button, when **Another agent** is selected. See [Start work from an ask](../collaboration/agents#start-work-from-an-ask).

### Claude Code

```sh
claude mcp add --transport http infrawrench-git https://ombud.io/mcp
```

Then run `/mcp` inside Claude Code, pick `infrawrench-git` and sign in.

### Codex

```sh
codex mcp add infrawrench-git --url https://ombud.io/mcp
codex mcp login infrawrench-git
```

### Cursor

Add the server to `~/.cursor/mcp.json`, or to `.cursor/mcp.json` in a project:

```json
{
  "mcpServers": {
    "infrawrench-git": {
      "url": "https://ombud.io/mcp"
    }
  }
}
```

### T3 Code

T3 Code runs other agents (Codex, Claude Code and others), and each uses its own MCP settings. Add the server to the agent you run there, as above.

A thread that ombud.io starts is told how to add the server itself, with a token for its one branch. See [How the thread records its work](../collaboration/agents#how-the-thread-records-its-work).

### Anything else

Any client that speaks Streamable HTTP works. One that supports OAuth needs only the address. One that does not takes a token: see [Without a browser](#without-a-browser).

## Sign in

The first time a client connects, it opens your browser on ombud.io. Sign in if you are not signed in already. The page then shows:

- the name the application gave,
- what it will be able to do,
- where you are sent back to afterwards.

Click **Allow** to connect it, or **Deny**.

![The authorization page on ombud.io for an MCP client: the application's name in the heading, the two things it will be able to do, "Signed in as" and "Sends you back to" with a 127.0.0.1 address, the warning about a program on this computer, and the Deny and Allow buttons](https://agent-assets.infrawrench.com/docs-screenshots/ombud/collaboration/agents-and-mcp/mcp-oauth-authorize.png)

A desktop application is sent back to an address on your own computer, and the name it shows is the one it gave itself. Allow it only when you started the sign-in yourself, just now.

A client asks for one or both of these:

| Scope        | What it allows                                                                                                |
| ------------ | ------------------------------------------------------------------------------------------------------------- |
| `repo:read`  | Read the repositories you can read, with their branches, reviews and traces.                                  |
| `repo:write` | Push, record traces, answer instructions, report findings, comment, review, merge and start work, all as you. |

A connected application never does more than you can, and never administers a repository.

### End an application's access

Go to **Settings > Access tokens** on ombud.io. A connected application is listed with your tokens, under its name followed by `(MCP)`. Click **Revoke**. It stops working at once and has to sign in again.

The expiry shown for a connected application is when it lapses if it is left unused. It renews itself while it is in use, and lapses 30 days after it was last used.

### Without a browser

An agent that cannot open a browser sends a credential in the `Authorization` header instead:

- **A personal access token** (`iwg_`). Create one under **Settings > Access tokens**, with the `repo:write` scope if the agent records traces. See [Access tokens](../getting-started/get-started#access-tokens).
- **A branch token** (`iwj_`). Good for six hours and one branch: it records that branch's trace, lists its instructions and marks them delivered and answered, finishes a revision without pushing, and lists and reports findings on it. It cannot clone or push, and the other tools refuse it. Ask for one with a credential that can write the repository: `POST https://ombud.io/api/repos/<owner>/<repository>/branches/<branch>/agent/token`, with the branch as one URL segment (`work%2Fadd-rate-limits`). The answer's `token` is the credential.
- **A CI job's token.** A job in [Infrawrench CI](https://infrawrench.com/docs/features/ci) can record traces on the branch its run is of. It cannot use the other tools, and a run of a branch proposed from a fork cannot record. A job that only wants to leave notes needs no token at all: it prints [note commands](../collaboration/branches#notes-from-ci).

```sh
claude mcp add --transport http infrawrench-git https://ombud.io/mcp \
  --header "Authorization: Bearer $IWG_TOKEN"
```

For Codex, set `bearer_token_env_var` on the server in `~/.codex/config.toml`. For Cursor, add `"headers": { "Authorization": "Bearer ${env:IWG_TOKEN}" }`.

## Tools

| Tool                          | What it does                                                                                                                               |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `whoami`                      | Says whose credential the connection uses and whether it can write.                                                                        |
| `list_my_branches`            | Lists open branches that involve you and have something you have not looked at.                                                            |
| `get_branch`                  | Reads a branch's page, its state, its versions, and how many instructions and findings are open.                                           |
| `get_version_diff`            | Reads a diff of a version: the whole change, what that version changed, or everything since an earlier version.                            |
| `record_trace`                | Records the ask, steps, decisions, evidence and doubts of the work on a branch.                                                            |
| `list_instructions`           | Lists what reviewers sent to the agent that writes the branch, and the merge conflicts and failing checks the forge sent.                  |
| `mark_instruction_delivered`  | Says an instruction has reached the agent.                                                                                                 |
| `mark_instruction_answered`   | Says which version answers an instruction. Left out, it is the next push or `mark_revision_done`.                                          |
| `mark_revision_done`          | Finishes a revision without pushing, attaching waiting trace entries and answered instructions to a new version at the current commit.     |
| `list_deploy_steps`           | Lists what has to be done by hand before the branch is merged, and which steps are done.                                                   |
| `add_deploy_steps`            | Adds deployment steps: what a person has to do by hand before merging, shown at the top of the page.                                       |
| `update_deploy_step`          | Rewords a deployment step an agent added.                                                                                                  |
| `remove_deploy_step`          | Removes a deployment step an agent added that is no longer needed.                                                                         |
| `mark_ready_when_checks_pass` | Asks that the branch's draft page be marked ready for review by itself once its checks pass.                                               |
| `list_findings`               | Lists what review agents and CI jobs found on a branch.                                                                                    |
| `report_finding`              | Reports a review agent's findings on a version.                                                                                            |
| `start_work`                  | Creates a branch and its page, as a draft, from an ask or an open issue (`issue`), before any code exists.                                 |
| `upload_media`                | Uploads an image or a video and answers the Markdown that shows it.                                                                        |
| `add_preview`                 | Puts screenshots, recordings and HTML documents, each with alt text, in the preview carousel on the branch's page.                         |
| `list_crypto_assets`          | Lists a repository's [cryptography inventory](../collaboration/branches#cryptography): each use, its quantum status and any AI assessment. |

Tools take a repository as `owner/name` and a branch by its name.

### What a person does on a branch's page

An agent can do everything the [branch page](../collaboration/branches) offers, as you, within what you may do there.

| Tool                      | What it does                                                                                                                                           |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `list_branch_pages`       | Lists a repository's branch pages, filtered by state, base, author, reviewer, label or words.                                                          |
| `propose_branch`          | Opens a page for a branch that has none, such as a fork's branch proposed to the repository it came from.                                              |
| `update_branch_page`      | Changes a page's title, description, base branch, labels, assignees or milestone.                                                                      |
| `set_draft`               | Marks a page as a draft, or as ready for review.                                                                                                       |
| `close_branch_page`       | Closes a page without merging, optionally with a comment saying why.                                                                                   |
| `reopen_branch_page`      | Reopens a closed page.                                                                                                                                 |
| `list_branch_comments`    | Reads the page's conversation.                                                                                                                         |
| `comment_on_branch`       | Comments in the conversation or, given a file and lines, starts a review thread on them.                                                               |
| `list_review_threads`     | Lists the review threads on the diff, unresolved ones by default.                                                                                      |
| `reply_to_thread`         | Replies in a review thread.                                                                                                                            |
| `resolve_thread`          | Resolves a review thread, or reopens it.                                                                                                               |
| `list_reviews`            | Lists the submitted reviews and your pending one.                                                                                                      |
| `submit_review`           | Submits a review with a verdict (`comment`, `approve`, `request_changes`) and, optionally, comments on lines.                                          |
| `discard_pending_review`  | Discards your review in progress and the comments held in it.                                                                                          |
| `dismiss_review`          | Dismisses someone's approval or request for changes, with a reason.                                                                                    |
| `mark_version_reviewed`   | Marks the branch reviewed up to a version.                                                                                                             |
| `dismiss_finding`         | Dismisses a finding, with a reason.                                                                                                                    |
| `reopen_finding`          | Reopens a dismissed finding.                                                                                                                           |
| `override_findings`       | Lets the page merge past open must-fix findings. Takes an administrator, so a token or connected client is refused.                                    |
| `list_review_runs`        | Lists the review agents' runs on the branch.                                                                                                           |
| `request_review_run`      | Runs the review agents again on a version.                                                                                                             |
| `send_instruction`        | Sends the agent that writes the branch an instruction: your words, a review thread, a finding, conflicts or checks.                                    |
| `withdraw_instruction`    | Withdraws an instruction that has not been answered.                                                                                                   |
| `get_mergeability`        | Says whether the page can merge now, and what blocks it.                                                                                               |
| `list_blockers`           | Lists the issues and branch pages a branch page or an issue is [blocked by](../collaboration/branches#blocked-by-another-thread), and those it blocks. |
| `add_blocker`             | Marks a branch page or an issue as blocked by another, in the same repository or another, named by number or by branch.                                |
| `remove_blocker`          | Stops a branch page or an issue waiting on one it was blocked by.                                                                                      |
| `merge_branch`            | Merges the page with a merge commit, a squash or a rebase.                                                                                             |
| `update_branch_from_base` | Brings the branch up to date with its base, by a merge or a rebase.                                                                                    |
| `restore_branch`          | Restores a merged or closed page's deleted branch.                                                                                                     |
| `delete_branch`           | Deletes a merged or closed page's branch.                                                                                                              |

`merge_branch`, `update_branch_from_base`, `delete_branch` and `discard_pending_review` are marked as destructive, so a client that asks before such a call asks before these.

### Handing a branch to T3 Code

An agent can hand work to a [T3 Code](../collaboration/agents) thread on one of your own machines.

| Tool                      | What it does                                                                                                   |
| ------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `list_t3_environments`    | Lists your T3 Code environments and whether each is connected.                                                 |
| `list_t3_models`          | Lists the providers and models an environment can run, and its project's default for a repository.             |
| `list_t3_threads`         | Lists an environment's threads, to name one that already runs.                                                 |
| `set_branch_agent`        | Names a branch's agent: a new T3 Code thread (with a model of your choice), a thread that runs, or the caller. |
| `disconnect_branch_agent` | Disconnects a branch's agent.                                                                                  |

`start_work` takes `t3_environment_id` and `t3_model` too: the branch and its page are made, and a T3 Code thread on that machine does the work.

The three listing tools answer only a connection signed in to ombud.io in a browser, because your T3 Code environments are managed there. An agent connected with a token or through OAuth is refused, and says so: hand the branch to T3 Code from its page, or from **Start work**, instead. See [Start work from an ask](../collaboration/agents#start-work-from-an-ask).

## What an agent records

`record_trace` takes one or more entries, each of a kind:

| Kind       | For                                                                                   |
| ---------- | ------------------------------------------------------------------------------------- |
| `ask`      | What the agent was asked to do.                                                       |
| `step`     | Something it did.                                                                     |
| `decision` | A choice between alternatives, and why.                                               |
| `evidence` | Something it ran or checked: the command, its exit code and the output that shows it. |
| `doubt`    | Something it is not sure of, or did not do.                                           |
| `note`     | Anything else a reviewer should know.                                                 |
| `preview`  | What the change looks like: screenshots, recordings and HTML documents.               |

An entry can point at files and lines. The branch's page then names them on the entry, and goes there.

Set `needs_code` on an entry when a reader has to see the code at those lines to understand it. The page then shows the lines under the entry's text, and hangs the entry on them in the file's diff. Leave it off for reasoning that stands on its own, as most decisions and doubts do. When you do not say, an entry on a line shows its code and any other does not. `report_finding` takes the same flag for each finding.

Entries wait on the branch until the next push, and then belong to the version that push made. When an agent finishes a revision without pushing any commits (for example after investigating a flaky check or answering an instruction with no code changes), calling `mark_revision_done` records a new version at the branch's current commit, attaches waiting trace entries and answered instructions to it, and takes the branch out of `agent_working`. The branch does not have to exist yet. Entries nobody pushes or finishes after are dropped after 30 days.

Recording needs write access to the repository.

### Secrets

Tokens, keys and passwords in an entry are replaced with `***` before it is stored: known token formats, private key blocks, passwords in URLs, `Authorization` and `Cookie` headers, values given to names such as `TOKEN` or `PASSWORD`, and random-looking values given to configuration names. This catches common mistakes. It cannot recognise every secret, so do not record one on purpose.

### Secret files

When a branch has [secret files](../security-and-automation/secret-files), `get_branch` and `start_work` list them (`secretFiles`: each path, its mode and whether you can read it) with the rules for them (`secretRules`), and a T3 Code thread's first message has the same list. Paths and rules only: an agent reads the contents through its own checkout, after `infrawrench git secret install`, when the person it works for is a reader.

An agent may read and edit secret files in its checkout. It must never put a value from one into a trace entry, a finding, an instruction answer, a commit message, a branch's title or description, or command output it records: it refers to a secret by its path and key name ("changed `database.password` in `config/prod.yaml`"). In case one slips, the forge replaces the values of the branch's secret files with `***` in trace entries and findings before they are stored, and the entry says so. When the forge cannot list those files in time (the first time it reads a large repository after a deploy), `record_trace` and finding reports fail with `secret_files_pending` and keep nothing: send the same entries again in a minute. An agent session's push that copies a value into a file that is not secret is refused, naming the file.

### Images and videos

A trace entry, a finding and an ask are Markdown, and can show a screenshot or play a recording: the page before and after a change, a failing test's screen, a bug as it happens. `upload_media` takes the file as base64 (up to 3 MB) and answers `markdown` (`![name](/-/uploads/...)`) to put in what you write next.

A larger file, or a video, is posted to the repository's upload address with the same credential, and the answer is the same:

```sh
curl -fsS --data-binary @recording.mov \
  -H "Authorization: Bearer $TOKEN" \
  "https://ombud.io/acme/infra/uploads?name=recording.mov"
```

```json
{
  "url": "/-/uploads/3f2c1a9e-.../5d41402abc4b2a76b9719d911017c592.mov",
  "absoluteUrl": "https://ombud.io/-/uploads/3f2c1a9e-.../5d41402abc4b2a76b9719d911017c592.mov",
  "markdown": "![recording](/-/uploads/3f2c1a9e-.../5d41402abc4b2a76b9719d911017c592.mov)",
  "kind": "video",
  "type": "video/quicktime",
  "size": 18273645
}
```

Any credential that can read the repository uploads: a personal access token, a CI job's token, an agent session's branch token, and the branch token a T3 Code thread exchanges its Git credential for. Images are PNG, JPEG, GIF, WebP or AVIF up to 10 MB; videos are MP4, WebM or QuickTime up to 90 MB. The file is as private as the repository. [Images and videos](../collaboration/branches#images-and-videos) has the rest.

### Previews

A branch's page shows what a change looks like in a [carousel](../collaboration/branches#previews) above its notes and its code. An agent fills it with `add_preview`, before it pushes: the slides are attached to the version the next push makes, like the rest of the trace.

```json
{
  "repository": "acme/site",
  "branch": "feature/notifications",
  "body": "The new Notifications section of Settings.",
  "items": [
    {
      "content_base64": "iVBORw0KGgo...",
      "name": "settings.png",
      "alt": "Settings with the Notifications section open and email turned on"
    },
    {
      "url": "/-/uploads/3f2c1a9e-.../5d41402abc4b2a76b9719d911017c592.mov",
      "alt": "Turning email notifications on and saving",
      "caption": "Recorded at 390 px wide"
    },
    {
      "html": "<!doctype html><style>.toast{padding:8px 12px;border:1px solid var(--border);border-radius:var(--radius);background:var(--card)}</style><div class=\"toast\">Saved</div>",
      "alt": "The toast shown after saving"
    }
  ]
}
```

A slide is one of three things:

| Give                      | For                                                                                                         |
| ------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `content_base64` + `name` | A screenshot or a short recording, up to 3 MB, uploaded as `upload_media` would.                            |
| `url`                     | An image or a video already uploaded to the same repository, which is how a larger file or a video gets in. |
| `html`                    | One self-contained HTML document, up to 1 MB (4 MB in one call).                                            |

- `alt` is required on every slide: what it shows, for someone who cannot see it. `caption` is an optional line under the slide, and `body` says what the group shows.
- One call adds one group of up to 12 slides. Call it again for another group; the page shows a version's groups in the order they were recorded.
- A `url` has to be a file of this repository on this forge. A file elsewhere is refused, so a slide can never make a reader's browser ask another site for anything.
- An `html` document is shown in a sandboxed frame with no network and no access to the forge. Everything it uses is inline (`data:` addresses work for images and fonts), and its scripts run only when the reader presses **Run scripts**, so it has to read correctly without them. [Previews](../collaboration/branches#previews) has what a document can and cannot do.
- `record_trace` records the same thing as an entry of kind `preview` with `media` (`url` or `html`, `alt`, `caption`), for an agent that has already uploaded its files.

#### The theme an HTML document is drawn with

The forge puts a base style sheet in front of every document it frames, so a document that sets no colours of its own reads as part of the branch's page, in the reader's light or dark scheme. The sheet sets the page's background, text colour and font, gives `html` an 8px gutter (`html { padding: 0 }` takes it away), and defines these variables:

| Variables                                             | What they are                                                                      |
| ----------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `--background`, `--foreground`                        | The page's surface and its text.                                                   |
| `--muted`, `--card`, `--popover`, `--secondary`       | Surfaces a step away from the page, each with a matching `-foreground`.            |
| `--border`, `--input`, `--ring`                       | A hairline, a control's border and a focus outline.                                |
| `--primary`, `--primary-foreground`                   | A filled button and the text on it.                                                |
| `--accent`, `--accent-foreground`, `--accent-surface` | The accent, text on it, and a quiet surface in it (`--accent-surface-foreground`). |
| `--destructive`, `--warning`, `--success`, `--info`   | A status colour, each with a `-foreground` for text in it.                         |
| `--destructive-surface`, `--warning-surface`          | A tinted surface for a status.                                                     |
| `--code-background`, `--code-foreground`              | Where code is shown.                                                               |
| `--chart-1` to `--chart-6`                            | Series colours for a chart, readable on the page in both schemes.                  |
| `--radius`, `--font-sans`, `--font-mono`              | The corner radius and the two font stacks.                                         |

These are the names T3 Code gives a page shown with its `html_render` tool, so a page an agent made and checked there (`html_preview`) can be sent here as it is, with three differences to mind: nothing loads from the network and no local path is read, so every image is a `data:` address; scripts run only when the reader asks; and the page is drawn at the size of the carousel, where it scrolls, not at its own height. A document that sets a colour of its own sets its background and its text together, or it is unreadable in one scheme. The document's own rules come after the sheet's and win.

An agent is told to do this in the forge's own instructions, in the [skill](#a-skill-for-your-agent) and, for a thread the forge starts in [T3 Code](../collaboration/agents), in its first message, which names the tools T3 Code has for taking screenshots and recordings and says that a page shown in the thread with `html_render` is not on the branch's page until `add_preview` records it. `get_branch` says how many slides a branch shows (`state.previews`), and `mark_ready_when_checks_pass` answers a `preview` reminder when a branch that changes user-interface files shows none.

A screenshot or a recording is not masked: never show a secret in one. A document is masked for the values of the branch's secret files and for anything shaped like a credential before it is kept.

### Limits

- An entry's text is at most 32 KB.
- A preview holds at most 12 slides, and one call records at most 48. Alt text is at most 500 characters and a caption at most 1,000.
- Command output is an excerpt. Past 16 KB its start and end are kept, with a line saying how much was left out.
- A branch holds at most 1,000 entries waiting for a push.

## Reviewing with an agent

An agent that reviews reads the change with `get_branch` and `get_version_diff`, then calls `report_finding` with a severity for each problem: `must_fix`, `should_fix` or `note`. It needs write access to the repository.

It reports under a name of its own, such as `claude-review`. The names of the forge's own reviewers (`general`, `security`, `tests`, `terraform`, `intent`, `crypto`), names that start with `ci:`, which [Infrawrench CI](../collaboration/branches#notes-from-ci) reports under, and names that start with `static:`, which the forge's [static checks](../collaboration/branches#static-checks) report under, are refused.

The forge's own `crypto` reviewer is the [cryptography reviewer](../collaboration/branches#the-cryptography-reviewer): it assesses what the cryptography check found on a version and looks for uses it missed. An agent of your own that wants the same starting point reads `list_findings` for the `static:crypto` findings on a branch and `list_crypto_assets` for what the default branch already uses. Neither tool changes a finding or an asset.

When a check already runs in CI, it does not need this server to report: the job prints [note commands](../collaboration/branches#notes-from-ci) and its findings appear on the branch's page under the job's name.
