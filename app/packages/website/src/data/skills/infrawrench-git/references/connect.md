# Connecting the forge's MCP server

The server is one address, `https://ombud.io/mcp`, over Streamable HTTP. A client that supports OAuth needs only the address: the first call opens the user's browser on ombud.io to sign in and allow the application. Adding a server is the user's to do; give them the command for their client.

## Claude Code

```sh
claude mcp add --transport http infrawrench-git https://ombud.io/mcp
```

Then `/mcp` inside Claude Code, pick `infrawrench-git` and sign in.

## Codex

```sh
codex mcp add infrawrench-git --url https://ombud.io/mcp
codex mcp login infrawrench-git
```

## Cursor

In `~/.cursor/mcp.json`, or `.cursor/mcp.json` in the project:

```json
{
  "mcpServers": {
    "infrawrench-git": {
      "url": "https://ombud.io/mcp"
    }
  }
}
```

## Without a browser

A client that cannot open a browser sends a personal access token (`iwg_...`, made under **Settings > Access tokens** on ombud.io, with the `repo:write` scope to record traces and report findings) in the `Authorization` header:

```sh
claude mcp add --transport http infrawrench-git https://ombud.io/mcp \
  --header "Authorization: Bearer $IWG_TOKEN"
```

Read the token from the environment. Never write it into a file that is committed, a trace entry or a note.

## A token for one branch

An agent that works on one branch does not need a person's whole access. Ask the forge for a token for that branch, with any credential that can write the repository (a personal access token, an organisation's API key):

```sh
curl -fsS -X POST -H "Authorization: Bearer $IWG_TOKEN" \
  https://ombud.io/api/repos/<owner>/<repository>/branches/<branch>/agent/token
```

`<branch>` is the branch's name as one URL segment (`work%2Fadd-rate-limits`). The answer is `{ "token", "expiresAt", "branch" }`. The token lasts six hours; ask again for another. Send it as the MCP server's `Authorization: Bearer` header, or to the API.

It records that branch's trace, lists its instructions and marks them delivered and answered, finishes a revision without pushing (`mark_revision_done`), and lists and reports findings on it. It does nothing else: it cannot clone or push, reach another branch or repository, send or withdraw an instruction, or dismiss a finding. With it, `whoami` answers `kind: "agent"` and the `branch`, and `get_branch`, `get_version_diff`, `list_my_branches` and `start_work` are refused.

A thread ombud.io starts in T3 Code is told to ask for one with the machine's own Git credential and to keep it in a file in the worktree's Git directory. Never print the token, and never put it in a message, a commit or a trace.

## Calling a tool without a client

A session that has not loaded the server's tools can still call them: each call is one `POST` of a JSON-RPC request, and `tools/list` in place of `tools/call` describes every tool.

```sh
curl -fsS https://ombud.io/mcp \
  -H "Authorization: Bearer $INFRAWRENCH_GIT_TOKEN" \
  -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"record_trace","arguments":{"repository":"acme/infra","branch":"work/add-rate-limits","entries":[{"kind":"decision","body":"A token bucket, not a fixed window: bursts are fine here."}]}}}'
```

## What a connection may do

| Scope        | Allows                                                                                 |
| ------------ | -------------------------------------------------------------------------------------- |
| `repo:read`  | Read the repositories the user can read, with their branches, reviews and traces.      |
| `repo:write` | Push, record traces, answer instructions, report findings and start work, as the user. |

A connection never does more than its user can, and never administers a repository. `whoami` says whose credential it is and whether it can write.

## The tools

| Tool                          | Use                                                                                                       |
| ----------------------------- | --------------------------------------------------------------------------------------------------------- |
| `whoami`                      | Whose credential this is, whether it can write, and the branch of a branch token.                         |
| `list_my_branches`            | Open branches that involve the user and have something new.                                               |
| `get_branch`                  | A branch's page, state, versions, and how many instructions and findings are open.                        |
| `get_version_diff`            | A version's diff: the whole change, that version alone, or since an earlier version.                      |
| `record_trace`                | Record the ask, steps, decisions, evidence and doubts of the work on a branch.                            |
| `list_instructions`           | What reviewers sent to the agent that writes the branch.                                                  |
| `mark_instruction_delivered`  | Say an instruction has reached you.                                                                       |
| `mark_instruction_answered`   | Say which version answers an instruction. Left out, it is the next push or `mark_revision_done`.          |
| `mark_revision_done`          | Finish a revision without pushing, attaching waiting traces and answered instructions to a new version.   |
| `mark_ready_when_checks_pass` | Ask that the branch's draft page be marked ready for review once its checks pass.                         |
| `list_findings`               | What reviewers and CI jobs found on a branch.                                                             |
| `report_finding`              | Report a reviewer's findings on a version.                                                                |
| `start_work`                  | Create a branch and its page, as a draft, from an ask or an open issue (`issue`), before any code exists. |
| `upload_media`                | Upload an image or a video and get the Markdown that shows it.                                            |
| `add_preview`                 | Put screenshots, recordings and HTML documents, with alt text, in the carousel on the branch's page.      |

What a person does on a branch's page, each as the user and within what they may do there:

| Tool                                                                         | Use                                                                                                     |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `list_branch_pages`                                                          | A repository's branch pages, filtered by state, base, author, reviewer, label or words.                 |
| `propose_branch`                                                             | Open a page for a branch that has none: a fork's branch, proposed to the repository it came from.       |
| `update_branch_page`, `set_draft`, `close_branch_page`, `reopen_branch_page` | Edit the title, description, base, labels or assignees; mark draft or ready; close or reopen.           |
| `list_branch_comments`, `comment_on_branch`                                  | Read the conversation; comment there or, with `path` and `line`, start a thread on lines of the diff.   |
| `list_review_threads`, `reply_to_thread`, `resolve_thread`                   | Threads on the diff (unresolved by default); reply in one; resolve or reopen it.                        |
| `list_reviews`, `submit_review`, `discard_pending_review`, `dismiss_review`  | Reviews; submit yours with a verdict (`comment`, `approve`, `request_changes`); discard or dismiss one. |
| `mark_version_reviewed`                                                      | Mark the branch reviewed up to a version.                                                               |
| `dismiss_finding`, `reopen_finding`, `override_findings`                     | Dismiss a finding with a reason, reopen it, or merge past open must-fix ones (an administrator's).      |
| `list_review_runs`, `request_review_run`                                     | The review agents' runs; run them again on a version.                                                   |
| `send_instruction`, `withdraw_instruction`                                   | Send the agent that writes the branch an instruction, or withdraw one.                                  |
| `get_mergeability`, `merge_branch`                                           | Whether the page can merge and what blocks it; merge it. Merge only when asked to.                      |
| `update_branch_from_base`, `restore_branch`, `delete_branch`                 | Bring the branch up to date with its base; restore or delete a merged or closed page's branch.          |
| `list_t3_environments`, `list_t3_models`, `list_t3_threads`                  | The user's T3 Code environments, what each can run, and its threads. Refused over a token.              |
| `set_branch_agent`, `disconnect_branch_agent`                                | Hand the branch to a new or running T3 Code thread, or to yourself; disconnect its agent.               |

`start_work` also takes `t3_environment_id` and `t3_model`: a T3 Code thread on the user's machine then does the work, not you.
