# ombud.io and Infrawrench CI

ombud.io is a Git forge where a branch is reviewed as a record of versions. Every push to a branch that is not the default branch makes a version, and the branch's page shows what there is to read about that version before its code: what the agent that wrote it recorded (its trace), what reviewers and CI jobs found (findings), and what reviewers sent back (instructions). There are no pull requests to open: a branch gets its page at its first push.

You are in such a repository when `git remote -v` names `ombud.io`. The user-facing guides are https://docs.ombud.io/collaboration/branches and https://docs.ombud.io/collaboration/agents-and-mcp. Read the files under `references/` when a step below says so.

## Connect

The forge's MCP server is `https://ombud.io/mcp`, usually added under the name `infrawrench-git`. If its tools (`record_trace`, `get_branch`, ...) are not available, tell the user how to add it: `references/connect.md` has the command for Claude Code, Codex and Cursor. Call `whoami` once when you are unsure whether you can write. Tools take a repository as `owner/name` and a branch by its name.

## When you write code on a branch

1. **Start.** Given a task with no branch yet, call `start_work` with the ask: it makes the branch and its page, as a draft. When the task is one of the repository's open issues, pass its number as `issue` instead: the page takes the issue's title and description and closes the issue when it is merged into the default branch. Then `git fetch origin && git switch <branch>`. If a branch already exists, check it out and call `get_branch` to see where it stands.
2. **Record as you work**, with `record_trace`, not only at the end. `references/trace.md` has the kinds and their fields. In short: one `ask`, a `step` for each piece of work, a `decision` when you chose between alternatives, `evidence` whenever you ran a check (the command, its exit code, the lines of output that show the result, failures too), and a `doubt` for anything you are unsure of, skipped or could not verify. Reviewers read doubts first. Reviewers on ombud.io only see the branch page, never your chat thread, so push everything of importance you tell the user (root-cause findings, trade-offs, caveats, verification summaries, and why you changed or left something alone) as trace entries too.
3. **Record before you push (or finish without pushing).** Entries wait on the branch and are attached to the version the next push makes. Then `git push`. If you are done with a revision without pushing any commits (for example after investigating a flaky check, answering an instruction without code changes, or recording follow-up notes), call `mark_revision_done`: it records a version at the branch's current commit, attaches waiting trace entries and answered instructions to it, and takes the branch out of `agent_working`. A `secret_files_pending` failure kept nothing: send the same entries again in a minute.
4. **After a push**, call `get_branch` for the branch's state, `list_instructions` for what reviewers sent back and `list_findings` for what reviewers and CI found.
5. **Answer instructions.** For each one you take on: `mark_instruction_delivered`, do the work, record it, `mark_instruction_answered`, then push. If you decide not to push any commits, record your full reasoning and evidence (`decision`, `evidence`, or `doubt`), call `mark_instruction_answered`, and then call `mark_revision_done` so the revision finishes without a push. An instruction whose `source` is `conflict` means the branch no longer merges cleanly into its base: fetch the base, rebase onto it (or merge it in), resolve every conflict it lists, run the checks again, and push (`git push --force-with-lease` after a rebase). The forge sends one by itself when a push leaves the branch conflicting, and marks it answered when a later push resolves it. An instruction whose `source` is `ci_failure` lists the checks that failed on the branch's newest commit, with a link to each run (`GET /api/repos/<owner>/<repo>/ci/runs/<run id>`, with the Git credential your machine has for the forge as a Bearer token, has every job's output; the branch token cannot read it). Read the output and decide: if the branch caused it, fix it, run the check, and push; if it did not (a flaky test, an outage, a failure the base has too), change nothing, record a `decision` with the root cause and `evidence`, mark it answered, and call `mark_revision_done` so the revision finishes without a push. The forge sends one by itself once a commit's checks have settled with a failure, and marks it answered when a later push passes.
6. **Show what you made.** When the change can be seen (a page, a component, a chart, a terminal's output, an email), put it at the top of the branch's page with `add_preview`: screenshots, a short recording and HTML documents, each with `alt` text saying what it shows. Reviewers look at the previews before the diff, and `mark_ready_when_checks_pass` reminds you when a branch that changes a UI shows none. "Previews" below has how.
7. **Say what has to be done by hand.** When merging needs a person to do something the branch does not do by itself (run a migration, set an environment variable or a secret, apply Terraform CI does not apply, turn on a flag, register a webhook), call `add_deploy_steps` with one step for each action, in the order they are to be done, each with the exact command or place. They show at the top of the branch's page as a checklist the person ticks off. Call `list_deploy_steps` first so you do not add one twice, `update_deploy_step` when one changes and `remove_deploy_step` when it is no longer needed. You cannot tick one off. Never put a secret's value in a step: name it by where it lives and its key.
8. **Hand it over when it is done.** The branch's page is a draft until it is marked ready for review. After your last push, call `mark_ready_when_checks_pass`: the page leaves draft by itself the moment every check on its head has passed (and every check the base branch requires has reported), or now if they already have. A failing check keeps it a draft and the request waits for your fix. `enabled: false` withdraws it, and a person who marks the page by hand cancels it. It never merges.
9. **Fix what must be fixed.** An open `must_fix` finding holds the branch's merge until it is fixed, dismissed by a person, or overridden by an administrator. Do not dismiss or override one yourself, even where your credential could: fix it and push, or record a `doubt` saying why you think it is wrong.

## When you review a branch

Read the change with `get_branch` and `get_version_diff`, then call `report_finding`: a `severity` (`must_fix` only for what must not merge, `should_fix`, `note`), a short `title`, a `body`, the `path` and lines, and `evidence`. Set `complete: true` when the list is everything you find on that version, so your earlier findings that are not in it are marked fixed. Report under a `reviewer` name of your own (`claude-review`).

When the user asks you to review as they would, use the page's own tools: `comment_on_branch` on lines of the diff, `reply_to_thread` and `resolve_thread` for existing threads, `submit_review` with a verdict, and `send_instruction` to send the writing agent what to change. Merge (`get_mergeability`, then `merge_branch`), close or delete a branch only when you are asked to. `references/connect.md` lists every tool.

## Previews

A branch's page has a carousel above the diff for what the change looks like. Each `add_preview` call adds one group of up to 12 slides, attached to the version your next push makes, so call it before you push, like `record_trace`. A slide is one of:

- **A screenshot or a recording**: `content_base64` and `name` (3 MB at most), or the `url` of a file you already uploaded to this repository.
- **An HTML document**: `html`, one self-contained document of at most 1 MB, such as a component rendered with its styles inline, a chart as inline SVG or a report. It is shown in a sandboxed frame with no network and no access to the forge: stylesheets, scripts, images and fonts have to be inline (`data:` addresses work for images and fonts), nothing is fetched and no link or form leaves it. Scripts do not run until the reader presses **Run scripts**, so make it read correctly without them. The forge puts a base style sheet in front of it that sets the page's background, text and font in the reader's light or dark scheme, so write it with the theme's variables and no fixed colours: `--background`, `--foreground`, `--muted`, `--card`, `--popover`, `--secondary`, `--border`, `--ring`, `--primary`, `--accent`, `--destructive`, `--warning`, `--success`, `--info`, `--code-background` (most with a matching `-foreground`), `--chart-1` to `--chart-6`, `--radius`, `--font-sans`, `--font-mono`. These are the names T3 Code's `html_render` gives a page, so a page you made for it can be sent as it is once its images are `data:` addresses. If you set a colour of your own, set the background and the text together.

Every slide needs `alt`: what it shows, for someone who cannot see it ("The settings page with the new Notifications toggle on, dark theme"), not its file name. `caption` is an optional line under it, and `body` says in a sentence what the group shows. Take screenshots with whatever your client has: a browser or preview tool, a screen capture, a test that saves them. Show the states a reviewer would ask about (before and after, empty, error, narrow, dark), and prefer a short recording for anything that moves.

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
      "html": "<!doctype html><style>.toast{border:1px solid var(--border);background:var(--card)}</style><div class=\"toast\">Saved</div>",
      "alt": "The toast shown after saving",
      "caption": "Rendered from the component"
    }
  ]
}
```

Never show a secret: a screenshot is not masked, and an HTML document only has what looks like a credential masked.

## Images and videos

A trace entry, a finding and an ask are Markdown, and can show a screenshot or a short recording (a UI before and after a change, a failing test's screen). Call `upload_media` with the file as base64 (3 MB at most) and put the `markdown` it answers in what you write next. For a larger file or a video, post the bytes to the repository's upload address with the same token: `curl -fsS --data-binary @shot.png -H "Authorization: Bearer <token>" "https://ombud.io/<owner>/<name>/uploads?name=shot.png"` answers the same JSON. Images: PNG, JPEG, GIF, WebP, AVIF up to 10 MB; videos: MP4, WebM, QuickTime up to 90 MB. Never upload a screenshot that shows a secret. A file uploaded this way can also be a preview's slide: give `add_preview` its `url`.

## Infrawrench CI

A repository's pipelines are the YAML files in `.infrawrench/ci/`. They run on every push and on each branch page's new version, and their results are on the branch's **Checks** tab. A pipeline has `name:`, `on:` (`push`, `pull-request`, `schedule`, `manual`) and `jobs:`; a job is one script (`run:`) in an environment (`using: env:bash-node@24`) or on a Linux machine (`platform: linux`). Do not guess the rest: the guide is https://infrawrench.com/docs/features/ci and every key is in `ci-runner/README.md` of the Infrawrench repository.

A CI job can put notes on the branch's page by printing lines, with no token and no API call:

```
::must-fix file=src/db.ts,line=42,title=Unbounded query::This read has no LIMIT.
::doubt file=src/retry.ts,line=12::Is three attempts enough for a cold start?
```

`::must-fix`, `::should-fix` and `::note` become findings; `::doubt`, `::decision`, `::step` and `::evidence` become trace entries. Read `references/ci-notes.md` before writing a job that prints them: it has the parameters, the escapes, the limits, what a passing job marks fixed, and a job that turns a linter's JSON report into notes. Use this when a check already runs in CI (a linter, a type checker, a test report); use `report_finding` when you are the reviewer yourself.

## Secret files

A repository may have secret files (`filter=iwsecret` in `.gitattributes`): what is committed is a pointer, or a YAML or JSON skeleton whose values are `"iwsecret:1:..."` tokens. `get_branch` and `start_work` list a branch's secret files in `secretFiles` with `secretRules`; `secretFilesPending` means the forge was still listing them, so call `get_branch` again in a few seconds. When there are any, run `infrawrench git secret install` after checking the repository out, so they are readable in your checkout (if the person you work for may read them) and uploaded when you push. A file that stays a pointer is one you cannot read: leave it as it is.

- You may read and edit these files in your checkout.
- Never put a value from them into a trace entry (asks, steps, decisions, evidence, doubts), a finding, an instruction answer, a commit message, a branch's title or description, or command output you record. Refer to a secret by its path and key name: "changed `database.password` in `config/prod.yaml`".
- Never print one in a command whose output you record as evidence.
- Never copy one into a file that is not secret. The forge refuses an agent's push that does.
- When reviewing, a pointer or a token is not a placeholder or a bug: it is how the file is committed.
- A CI job that needs one names it in `secret-files:` (paths written out, at most 32). It gets the file only on a branch the repository lends secret files to CI on; turning that on is an administrator's choice in the repository's settings, never yours.

## Never

- **Never put a secret in a trace entry, a finding or a CI note.** Tokens, keys and passwords are masked before anything is stored, but masking recognises shapes and names, not every secret, and everyone who can read the repository reads the notes. Leave them out, and do not print what a secret protects.
- **Never report as one of the forge's own reviewers.** `general`, `security`, `tests`, `terraform` and `intent` are refused, and so is any name that starts with `ci:`, which is how Infrawrench CI names a job's findings (`ci:<pipeline>/<job>`). An agent kind of `ci` is refused for a trace in the same way.
- **Never mark an instruction answered for work you did not do**, and never push to the default branch to get around a branch's page.
- **Do not invent pipeline keys or note parameters.** An unknown parameter makes a note command malformed: it is ignored, and the job's reason on the run's page says how many were.
