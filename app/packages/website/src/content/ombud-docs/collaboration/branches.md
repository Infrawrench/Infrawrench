---
title: Issues and branches
description: Track work with issues, review and merge each branch on its page, protect branches and propose changes from forks on ombud.io.
sidebar_order: 8
---

Every repository on [ombud.io](../getting-started/get-started) has **Issues** and **Branches**. Issues can be switched off under the repository's **Settings > General**.

## Issues

Click **New issue**, give it a title and describe it in Markdown (**Preview** shows how it renders). Images from other sites in Markdown are loaded through ombud.io, so the site hosting an image never sees who is reading. Anyone signed in can open an issue on a repository they can read, and comment on it.

The sidebar of an issue sets its **Assignees**, **Labels** and **Milestone**. Labels and milestones are created under the **Labels** and **Milestones** links at the top of the list. The list filters by author, label, milestone and assignee, and its search box takes the same filters as text, such as `is:closed`.

![A repository's Issues tab: the Open and Closed counts, the Author, Label, Milestone, Assignee and Sort filters, and two open issues with their numbers and comment counts](https://agent-assets.infrawrench.com/docs-screenshots/ombud/collaboration/branches/issues-tab.png)

### Close an issue from a commit

A commit message that names an issue after a closing word closes it when the commit reaches the default branch:

```
Document farewell

Fixes #12
```

`close`, `fix` and `resolve` work, with their `-s` and `-d` forms. The issue's timeline links to the commit.

### Link a branch to an issue

`Closes #12` (or `Fixes #12`, `Resolves #12`) in a branch page's description links the branch to issue 12. Merging the branch into the default branch closes the issue, whichever merge method you pick.

The issue shows each branch linked to it above its description, with the branch's state, its name, where it merges into and, while it is open, its checks. While one linked branch is open, the issue's **Start work** button becomes **View branch**. The branch page names the issues it closes beside its branch, in the line above its title.

![An issue on ombud.io with the Branch panel above its description: the open branch page "Peer with the shared services VPC", feature/vpc-peering → main, updated 2 days ago, a green check, and the View branch button beside the issue's title](https://agent-assets.infrawrench.com/docs-screenshots/ombud/collaboration/branches/issue-with-branch-panel.png)

### Mention an issue or a branch

`#12` in an issue, a comment, a review or a branch page's description names issue or branch page 12 of the same repository. It is shown as the thing it names: its state and title, and for an issue its number. A branch page is shown by its title and links to its branch page. The issue or branch you name gets a line in its timeline saying where it was mentioned. `#12` inside code is left as text.

Type `#` in any of those boxes to pick an issue or a branch without knowing its number: keep typing a number, words of a title or part of a branch's name, then use the arrow keys and **Enter** or **Tab** to pick one, or **Escape** to close the list. Picking a branch is how you mention a branch.

![The comment box of an issue on ombud.io with "This is being done on #peer" typed, and the list under the caret offering the branch "Peer with the shared services VPC" (feature/vpc-peering) and the issue "Document how the peering routes are laid out" #3](https://agent-assets.infrawrench.com/docs-screenshots/ombud/collaboration/branches/issue-comment-mention-autocomplete.png)

### Blocked by another thread

An issue or a branch page can wait on other issues and branch pages, in the same repository or another one you can read. Under **Blocked by** beside it, click **+** and name the one it waits on:

| You type                            | It names                              |
| ----------------------------------- | ------------------------------------- |
| `#12` or `12`                       | Issue 12 of this repository           |
| `acme/api#12`                       | Issue 12 of `acme/api`                |
| `feature/schema`                    | The page of that branch, here         |
| A link to an issue or a branch page | That issue or page, in its repository |

- **A branch page that waits on an open thread does not merge.** The merge box says how many it waits on, and the merge is refused until each is closed or merged. An administrator cannot merge past it: take the link away instead.
- **Both ends show it.** The thread that waits lists what it is **Blocked by**, the other lists what it is **Blocking**, and each timeline says who linked them and when.
- **Who can change it:** the thread's author and anyone who can triage the repository. A thread can wait on at most 50 others, and a link that would leave two threads waiting on each other, directly or through others, is refused.
- **A private repository stays private.** Someone who cannot read the repository a blocker is in sees only that the thread waits on an open thread they cannot see, and can still remove the link. Once that blocker is closed it is not listed to them at all.

Agents do the same through the [MCP server](../collaboration/agents-and-mcp) with `list_blockers`, `add_blocker` and `remove_blocker`.

![The column beside a branch page on ombud.io: the Blocked by section listing the open branch page "Add the schema version header" with acme/api under it and an x to remove it, a second row reading "An open thread you cannot see" with a lock, and the Blocking section below listing issue #7](https://agent-assets.infrawrench.com/docs-screenshots/ombud/collaboration/branches/branch-blocked-by-sidebar.png)

### Import issues from GitHub

An administrator of a repository can bring in the issues of a GitHub repository under **Settings > Import**. Enter the GitHub repository as `owner/name`, paste a token and click **Start**. The import runs in the background, and the page shows what it is reading and how much it has written. **Cancel** stops it and keeps what it has written so far.

![A repository's Settings > Import page: the GitHub repository field filled with "acme/widgets", the masked Token field with its hint, the Start button, and below it one import marked Running with "Reading comments" and its counts of issues, comments, labels and milestones, with a Cancel button](https://agent-assets.infrawrench.com/docs-screenshots/ombud/collaboration/branches/repo-settings-import.png)

**The token** only has to read. Create a fine-grained personal access token on GitHub with access to that one repository and the repository permissions **Issues: Read-only** and **Metadata: Read-only**. It is kept encrypted while the import runs, removed when the import ends (finished, failed or cancelled), and never shown again.

**What is imported**:

- Every issue, open and closed, with its title, its description as written, its labels, its milestone, whether it is locked, and when it was opened, last updated and closed. An issue closed as not planned or as a duplicate is closed as not planned here.
- Every comment on those issues, with when it was written.
- The repository's labels and milestones. A label this repository already has by that name is left as it is. A milestone is matched by its title and takes the state, due date and description it has on GitHub.

**Pull requests are not imported**, and neither are their comments. Merged ones are already in the history you pushed. Reactions and the events between comments (who labelled or closed an issue, and when) are not imported either.

**Numbers.** An issue keeps its GitHub number when nothing here has that number yet, so `#12` in an old description or commit message still points at the same issue. Issues and branch pages share one sequence of numbers, so if a number is already taken, the imported issue gets a new one, placed after the highest number the GitHub repository uses, and its page says **#12 on GitHub**. The numbers that were pull requests on GitHub stay unused: new issues and branch pages are numbered after everything that was imported.

**Authors.** An issue or a comment is shown as written by an account on ombud.io when either of these is true:

- The email address on the author's public GitHub profile is the address of an account here, or a [commit email](../getting-started/get-started#who-a-commit-is-by) that someone has verified for this repository's organization or, in a person's own repositories, for themselves.
- The author's GitHub username is the username of someone who already has access to the repository: its owner, a member of the organization that owns it, or a collaborator.

Assignees are matched the same way, and one with no account here is left off. Everything else is shown as **name on GitHub**, linked to the original, and every imported issue links to its page on GitHub. Nobody is notified by an import, and `@mentions` in imported text notify nobody.

**Run it again** whenever you like, with a new token each time. A second import of the same GitHub repository adds nothing twice: it reads what changed on GitHub since the last finished import began, updates those issues and comments to match GitHub, and adds the new ones. An issue keeps the number it was given the first time. Only one import runs in a repository at a time.

If GitHub's rate limit is reached, the import waits until the limit resets and carries on from the page it stopped at. If GitHub refuses the token or the repository cannot be found, the import fails and says so, and nothing it wrote is removed.

## Images and videos

Every box you write Markdown in takes images and videos: an issue and its comments, a branch's ask and its conversation, and review comments. Click the paperclip above the box, paste a screenshot, or drop files onto it. Each file shows as `Uploading…` while it goes up, then as the Markdown that shows it, which you can move or delete like any other text. A video plays where it is.

![A comment box on a branch page with a screenshot just attached: the paperclip button above the box, the Markdown line for the uploaded image, and the Preview tab beside Write](https://agent-assets.infrawrench.com/docs-screenshots/ombud/collaboration/branches/comment-box-pasted-screenshot.png)

- **Images**: PNG, JPEG, GIF, WebP and AVIF, up to 10 MB each.
- **Videos**: MP4, WebM and QuickTime (`.mov`, what a Mac's screen recording makes), up to 90 MB each.

What a file is comes from its contents, not its name: an SVG or anything else is refused, whatever it is called. A file is kept with the repository it was attached in and is as private as that repository: people who cannot read the repository cannot open the file, even with its link. Moving or renaming the repository keeps every link working. Deleting the repository deletes its files.

Agents attach files too, with the MCP server's `upload_media` tool or by posting the file to the repository's upload address ([Agents and MCP](../collaboration/agents-and-mcp#images-and-videos)). To show what a change looks like at the top of a branch's page, an agent adds the same files to the branch's [preview](#previews).

## Branches

Every branch of a repository other than its default branch has a page, where it is read, reviewed and merged. The first push of a branch opens its page as a draft against the default branch, titled after the commit when there is one, or after the branch's name. Edit its title and description and click **Ready for review** when it is. A page you close is not opened again by the next push.

To hand a draft over only once its tests are green, click **Ready when checks pass** instead, or have the agent working on the branch ask for it (the `mark_ready_when_checks_pass` tool, [Agents and MCP](../collaboration/agents-and-mcp)). The page then leaves draft by itself the moment every check reported on its newest commit has passed and every check the base branch requires has reported success, with "Marked ready for review once its checks passed" on its timeline. If they have already passed, it is marked at once. A failing check keeps it a draft and the request waits for the next push. **Keep as draft** withdraws the request, and so does marking the page a draft or ready by hand.

The **Branches** tab lists the pages of the repository, open, merged and closed, one line each: where its review stands, its title, its branch, its labels, the people on it and when it last moved. The search box and the filters work as they do for issues. The same tab is where the repository's branches themselves are managed.

![A repository's Branches tab on ombud.io: the top bar reading "acme / infra" with a lock and Branches current, the open, merged and closed filter, two one-line rows of open branches with their state icons, and one row marked "from fork"](https://agent-assets.infrawrench.com/docs-screenshots/ombud/collaboration/branches/repo-branches-tab.png)

A branch's page is at its name: `ombud.io/acme/infra/branches/feature/rate-limits`. From the top it shows the title, what the branch needs next, the ask it was started from, what has to be done by hand before merging, its versions (one for each push), a preview of what the change looks like, the notes on the picked version, and its changed files with a tree of them beside. Findings, the merge box and the conversation follow, with the agent, instructions, reviewers and labels beside them. The page has three tabs:

| Tab         | What it shows                                                                                  |
| ----------- | ---------------------------------------------------------------------------------------------- |
| **Review**  | The versions, the notes, the files, the merge box and the conversation.                        |
| **Commits** | The commits it would merge.                                                                    |
| **Checks**  | [CI](https://infrawrench.com/docs/features/ci) runs and commit statuses for its latest commit. |

![A branch's page on ombud.io: the title and the line under it with the branch and its base, the version strip with three versions, the notes with "Doubts and decisions" first, the list of files all closed with the file tree beside it, and below it the merge box showing "1 of 1 required approval" and "No conflicts with main"](https://agent-assets.infrawrench.com/docs-screenshots/ombud/collaboration/branches/branch-page-overview.png)

Each push to the branch makes a new version and updates the page: its commits, its diff and whether it still merges cleanly. The diff can show the whole change, what one version changed, or everything since the version you last marked as reviewed.

### Before merging

Some changes need a person to do something the branch cannot do by itself: run a database migration, set an environment variable or a secret, apply Terraform that CI does not apply, turn on a flag. Those are the branch's **deployment steps**, listed under the ask in a **Before merging** checklist, above the versions and the code, so they are read before anything else.

- **The agent writes them.** An agent working on the branch adds them through the MCP server (`add_deploy_steps`) or the API, one step for each thing to do, in order. It can reword or remove the steps an agent wrote, but never tick one off.
- **You tick them off.** Anyone who can write to the repository ticks a step off when it is done, and can add, edit or remove steps too. Editing a step that was ticked off unticks it, since it now asks for something else.
- **They do not block the merge.** The merge box says how many steps are not done yet; merging is still your call, since some steps are done as or after the branch is merged.

A step belongs to the page, not to one version: it stays through later pushes until someone removes it. Steps are masked like the rest of an agent's record, so a secret's value never shows in one.

![The top of a branch page: the ask, then a "Before merging" box with "1 of 2 done", the first step ticked and struck through with "done by mara", the second unticked, each marked with the agent that added it, and an "Add a step" link under them](https://agent-assets.infrawrench.com/docs-screenshots/ombud/collaboration/branches/branch-before-merging.png)

### Previews

When a change can be seen (a page, a component, a chart, a terminal's output), the agent that wrote it can show it. Under the versions, above the notes and the code, **Preview** is a carousel of what the agent recorded for the version: screenshots, recordings and HTML documents, one at a time.

- **Move** with the arrows on either side, the row of thumbnails under the slide, or the left and right arrow keys. The button in the slide's corner opens it as large as the window allows.
- **Every slide has alt text**, which the agent has to give: what the slide shows, for someone who cannot see it. It is under the slide, with the slide's caption when it has one, what the agent said about the group, and who recorded it.
- **An HTML document** is drawn in a frame of its own, with this site's theme in front of it: one written with the theme's variables follows your light or dark scheme like the page around it. As it opens, nothing in it runs. **Run scripts** loads it again with its own scripts allowed, for a document that needs them (a chart that draws itself, a component you can click), and pressing it again turns them off.
- **Which version**: the label beside the heading says where the previews are from. A version with none shows those of the nearest earlier version that has any (`from v2`), so a push that changes nothing visible keeps them. What the agent has recorded since the last push shows as **Not pushed yet** while you read the newest version.

![The Preview carousel on a branch page: the heading "Preview" with "v3" beside it and "2 / 4" at the right, a screenshot of a settings page as the current slide with round arrows on either side, a row of four thumbnails under it with the second outlined, then the caption, the alt text and the agent's name](https://agent-assets.infrawrench.com/docs-screenshots/ombud/collaboration/branches/branch-preview-carousel.png)

A branch that has an agent and shows nothing says **No preview**, with **Ask for a preview** for anyone who can write to the repository: it sends the agent an [instruction](../collaboration/agents) to add screenshots, a recording or an HTML preview. An agent is also reminded on its own: when it asks for the page to be marked ready and the branch changes files that look like a user interface, the answer tells it that nothing shows the change yet.

![A branch page with no preview: under the version strip, an image icon, the words "No preview" and an "Ask for a preview" button](https://agent-assets.infrawrench.com/docs-screenshots/ombud/collaboration/branches/branch-no-preview.png)

**What an HTML document can do.** It is someone else's page, so it is shut in. It is one self-contained file of up to 1 MB: its stylesheets, scripts, images and fonts are inline, and it loads nothing from the network, this site included. It has no access to the page around it, to your session or to anything stored for this site, and it cannot open a window, send a form, or take the page somewhere else. Its address shows the document only inside the branch's page: opened directly, it is the document's source as plain text. Like an uploaded file it is as private as its repository. A document is masked like the rest of an agent's record before it is kept, for the values of the branch's [secret files](../security-and-automation/secret-files) and for anything shaped like a credential; a screenshot is not, so an agent is told never to show a secret in one.

Previews are added with the MCP server's `add_preview` tool or as a `preview` entry of the trace ([Agents and MCP](../collaboration/agents-and-mcp#previews)).

### Notes before the code

Above the files, the page lists what there is to read about the version, so you can follow the change before opening any of it:

| Group                    | What it holds                                                                                                                        |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| **Doubts and decisions** | What the agent was unsure of, then the choices it made. They come first and are marked down the side.                                |
| **Findings**             | What reviewers and CI jobs found on this version, open ones first.                                                                   |
| **Comments**             | Review comments on lines of this diff.                                                                                               |
| **Steps**                | The rest of the agent's record, in the order it was written: the ask, steps, evidence and notes. Closed until you click its heading. |

A note about a file names it, with its lines when it has them: `modules/network/main.tf:101` or `modules/network/main.tf:97-103`. Click that to open the file at those lines.

A note a CI job printed is in the same groups, marked **CI** with the job's name: see [Notes from CI](#notes-from-ci).

A note shows the lines it is about under its text when the code is needed to follow it. An agent says so when it records the note; when it does not say, a note on a line shows its code and a note on a whole file or on nothing does not. Review comments always show their lines.

![The notes on a version of a branch page: under "Doubts and decisions" a doubt with only its text and the label "modules/network/main.tf:108-118", a doubt with three lines of code under it, and a decision marked in another colour with the lines 120 to 125 it is about](https://agent-assets.infrawrench.com/docs-screenshots/ombud/collaboration/branches/branch-notes-doubts-decisions.png)

### Files

Every file starts closed, as one line: its path, how many notes it has, and its added and removed lines. Files with something to settle come first: the ones with an open must-fix finding, then the files of the agent's record in the order it went through them, then other files with a finding or a comment, then the rest by path. The tree beside them puts a dot on a file with notes, red when one must be fixed.

Click a file's line to open it, or pick it in the tree. **Expand all** and **Collapse all** do it for every file. What you open stays open while you are on the page, across versions and layouts.

A file with notes opens on the lines they are about, with three lines around each. The rest is counted, not shown:

- The bar under the file's name says how much you are looking at, such as **Showing 52 of 77 changed lines**, and **Show full diff** shows all of it. **Show less** goes back.
- Between two parts, a row such as **25 more changed lines** stands for the changed lines left out there. Click it to show them.
- Every note about a file hangs in it too, whether or not its card shows code: an agent's entry above the lines it explains, a finding or a comment under its line, and a note on the whole file at the file's top.

A file with no notes opens whole. Commenting on a line never closes what you had open around it.

![A file opened on a branch page: the bar reading "Showing 52 of 77 changed lines" with the "Show full diff" button, an agent's step above line 131, a row reading "25 more changed lines" with "Show" between two parts of the diff, a finding marked CI under line 174, a doubt above line 181, and four more files closed below with their note counts](https://agent-assets.infrawrench.com/docs-screenshots/ombud/collaboration/branches/branch-file-opened-diff.png)

### Review

In the diff, click the button beside a line's number to comment on it, or drag it over several lines for a range. **Add single comment** posts it at once. **Start a review** keeps it pending with the comments that follow, until you click **Finish review** and choose a verdict:

- **Comment**: feedback with no verdict.
- **Approve**: counts toward the approvals a protected branch requires.
- **Request changes**: blocks the merge on a protected branch that requires approvals, until you approve or the review is dismissed.

**Review changes** submits a verdict without inline comments. You cannot approve or request changes on a branch you wrote. Each thread has **Reply** and **Resolve**, and the page counts the ones still unresolved.

### Review agents

A repository's administrator can turn on review agents in its settings. From then on, each push to an open branch is read by the reviewers the repository chose:

| Reviewer         | What it looks for                                                                                                                   |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| **General**      | Whether the change is correct. Also whether the authoring agent's own account matches the diff and the checks.                      |
| **Security**     | What the change makes exploitable, and how.                                                                                         |
| **Tests**        | Whether the tests exercise what changed, and whether CI ran them.                                                                   |
| **Terraform**    | What the plan would destroy, replace or expose.                                                                                     |
| **Intent**       | Whether the change does what the branch's description asked for.                                                                    |
| **Cryptography** | What the RSA and elliptic-curve cryptography in the change protects and how to migrate it. See [below](#the-cryptography-reviewer). |

A reviewer leaves findings on the lines they are about, each **must fix**, **should fix** or a **note**, with its evidence: the code, a command that reproduces it, or the failing check and its log line. A finding with no evidence is shown folded, as a question. Reviewers never approve or merge.

- An open must-fix finding holds the merge until it is fixed, dismissed, or an administrator overrides it with a reason. A repository can turn the hold off in its settings.
- Dismiss a finding with a reason and it stays dismissed on later pushes. A finding the next push resolves is marked fixed in that version.
- When an agent is named as the branch's author, a must-fix finding is sent back to it as an instruction.
- A branch proposed from a fork is not reviewed on its own: someone with write access asks for the review.

Review agents run for repositories an organization owns, and what they use counts toward that organization's [AI usage](https://infrawrench.com/docs/team-and-billing/billing-and-plans#ai-usage). A repository in a personal namespace gets them once its owner [connects the namespace to an organization](../getting-started/get-started#where-your-own-repositories-run), and they count toward that organization's usage in the same way. When the organization has reached its AI budget for the month, a review is skipped and says so. A reviewer of your own can report findings through the API under its own name, in any repository: its findings are listed on the branch's page whether or not review agents are turned on.

#### The cryptography reviewer

The **Cryptography** reviewer works on top of the [cryptography check](#static-checks), which has already listed what the version introduces. It is asked only when a version has such a finding or changes a file the check reads, and it does two things:

- It assesses each of the check's findings: whether the code is real, a test, documentation or vendored, what the key protects and for how long, whether the algorithm is set in configuration or written into the code, and one concrete step to migrate it. An assessment is a finding of its own that names the check's finding it is about.
- It looks in the changed files for uses the check missed, such as a wrapper around a cryptography library or an algorithm read from an environment variable. Each one quotes a line of the file, and the forge checks that the quoted text is on that line before it records anything. These are marked as found by a model at confidence **possible**, and are never must fix.

It cannot change, downgrade or dismiss one of the check's findings. When it calls a use a test fixture, that is shown as a note beside the check's finding, which stays where it was. Like every reviewer it is off until an administrator turns it on, runs on your organization's AI usage, and does not run by itself on a branch proposed from a fork.

### Static checks

A static check reads each version of a branch with no model. It costs nothing and does not depend on review agents: it runs for every repository, a personal one included, on every push to a branch that has a page, and on a branch proposed from a fork. Its findings are listed on the branch's page under **Static checks**, apart from **Review agents** and **CI**, and behave like any other finding: a must fix holds the merge, and you dismiss one with a reason.

The first check is **Cryptography**. It finds the RSA and elliptic-curve cryptography (RSA, Diffie-Hellman, ECDSA, ECDH, Ed25519, X25519) that a version introduces compared with the branch's base: key generation and signing calls, TLS and SSH settings, certificates and keys in the tree, and the algorithm set on a Terraform resource. Each finding names the algorithm, what it is used for and its [quantum status](https://infrawrench.com/docs/features/quantum-readiness#statuses).

- What the repository already uses is not reported on every branch. It is in the repository's [Cryptography tab](#cryptography).
- A finding the next push no longer has is marked fixed in that version. Moving code within a file, or renaming the file, is not a new finding.
- A private key committed to the branch is reported by its type and where it is. Nothing of the key is shown.
- Hybrid and post-quantum cryptography is not reported.

An administrator sets the check's severity under **Settings**, **Review**, **Static checks**: **Note**, **Should fix** (the default) or **Must fix**. A dependency on a cryptography library, and an algorithm the check could not read, are always notes. The same place turns the check off; a repository with the check off is not scanned for its Cryptography tab either.

### Notes from CI

A job in [Infrawrench CI](https://infrawrench.com/docs/features/ci) can put notes on the branch's page by printing a line for each. They land on the version its run was of, in the same cards and the same places in the diff as any other note, and the findings count in the page's tally.

```
::must-fix file=src/db.ts,line=42,title=Unbounded query::This read has no LIMIT.
::doubt file=src/retry.ts,line=12::Is three attempts enough for a cold start?
```

| Command        | What it becomes                                                                 |
| -------------- | ------------------------------------------------------------------------------- |
| `::must-fix`   | A **must fix** finding. While it is open it holds the merge, like any must-fix. |
| `::should-fix` | A **should fix** finding.                                                       |
| `::note`       | A **note** finding.                                                             |
| `::doubt`      | A doubt, under **Doubts and decisions**.                                        |
| `::decision`   | A decision, under **Doubts and decisions**.                                     |
| `::step`       | A step, under **Steps**.                                                        |
| `::evidence`   | Evidence, under **Steps**.                                                      |

`file`, `line`, `end_line`, `title` and `needs_code` say where a note goes and how it is shown. [Notes on a branch page](https://infrawrench.com/docs/features/ci#notes-on-a-branch-page) in the CI guide has the parameters, the escapes for line breaks, commas and colons, the limits, and a job that turns a linter's report into notes.

![The notes on a version of a branch page with two notes from CI: under "Doubts and decisions" a doubt marked "CI terraform/lint" beside the label "modules/network/main.tf:176", and under "Findings" a Should fix finding titled "DNS is allowed over UDP only" marked "CI terraform/lint" where a reviewer's name would be, with the label "modules/network/main.tf:165-174"](https://agent-assets.infrawrench.com/docs-screenshots/ombud/collaboration/branches/branch-notes-ci.png)

- **Where it came from.** A note from CI shows **CI** and `<pipeline>/<job>`. Click it to open the run's log at the line that printed the note.
- **Fixed by a passing job.** When the job passes without printing a finding it reported before, the finding is marked fixed in that version. A job that fails, is skipped or is cancelled leaves its findings open.
- **Dismissing and overriding** work as for a reviewer's finding: a dismissed finding stays dismissed when the job prints it again, and an administrator can let a merge past an open must-fix with a reason.
- **Sent to the agent.** A must-fix from CI on a branch an agent writes is sent to it as an instruction.
- **Forks.** A run of a branch proposed from a fork leaves findings only. It cannot mark another reviewer's findings fixed, since a job only ever answers for what it printed itself.
- **One repository.** A job writes on a page of the repository it ran for. A fork's own CI never writes on the page its branch has in the original repository.

The names are CI's own: a reviewer that reports through the API cannot call itself `ci:` anything, and an agent cannot record a trace as `ci`.

### Merge

The merge box lists what stands in the way: missing approvals, failing required checks, conflicts with the base branch, open must-fix findings, and open threads it is [blocked by](#blocked-by-another-thread). It also says how many [deployment steps](#before-merging) are not done yet, without holding the merge on them. When the base has moved on, **Update branch** brings it into the branch.

| Method           | What lands on the base branch                                           |
| ---------------- | ----------------------------------------------------------------------- |
| **Merge commit** | The branch's commits, joined by a merge commit.                         |
| **Squash**       | One commit with all the changes, titled with the page's title.          |
| **Rebase**       | The branch's commits replayed on top of the base, with no merge commit. |

You can edit the commit title and message before confirming a merge commit or a squash. **Delete branch after merge** removes the branch. An administrator chooses which methods a repository offers, and the default, under **Settings > General**.

### Merge conflicts

When a push to a branch or to the branch its page is against leaves the page conflicting with its base, the conflicts are sent to the branch's agent as an instruction: which files conflict, against which commit of the base, and to rebase onto the base (or merge it in), resolve them, and push. It is sent once for each conflict, and not again while the agent still has one. When a later push makes the page merge cleanly, the instruction is marked answered by that version. A page with no agent named gets nothing.

Next to the conflicting files in the merge box, **Send to agent** sends them by hand, with a note if you want to add one. A repository's administrator can stop the automatic ones with **Send merge conflicts to the agent** under **Settings > Review**. It is on by default.

![The merge box of a branch page that conflicts with main: the row "This branch has conflicts" listing two files, with the Send to agent button on its right, and the Instructions section beside it showing a queued instruction that starts "Merge conflicts: feature/rate-limits no longer merges cleanly into main"](https://agent-assets.infrawrench.com/docs-screenshots/ombud/collaboration/branches/branch-merge-box-conflicts.png)

### Failing checks

When the checks on a branch's newest commit fail, the failures are sent to the branch's agent as an instruction. It waits until no check on that commit is still running, so one instruction lists every check that failed, each with a link to its run, and any that were cancelled or did not run. The agent then does one of two things:

- **Fixes it.** When the branch caused the failure, it fixes the code (or the test, when the test is what is wrong), runs the check again, and pushes.
- **Leaves it.** When the branch did not cause it (a flaky test, an outage, a failure the base branch has too), it changes nothing, records a decision saying why on the branch's trace, and marks the instruction answered.

It is sent once for each commit. A check that was cancelled or did not run is not a failure of the code, so it does not send one by itself. When a later commit fails too, its instruction replaces the earlier one. When every check on a later commit passes, the instruction is marked answered by that version, and when a rerun of the same commit passes, it is withdrawn. A page with no agent named gets nothing.

Next to the checks in the merge box, **Send to agent** sends the failures by hand, with a note if you want to add one. A repository's administrator can stop the automatic ones with **Send failing checks to the agent** under **Settings > Review**. It is on by default.

![The merge box of a branch page whose checks failed: the row "Some checks failed" with the Send to agent button on its right, and the Instructions section beside it showing a queued instruction that starts "Checks failed: 2 checks on feature/rate-limits"](https://agent-assets.infrawrench.com/docs-screenshots/ombud/collaboration/branches/branch-merge-box-checks-failed.png)

### Merged without the merge box

A branch doesn't have to be merged from its page. When a push brings everything a branch changes into the branch its page is against, the page is marked merged and the branch is deleted, however the change got there: a squash, merge or rebase made on your machine, a cherry-pick, or a fast-forward. The forge goes by the content: the branch counts as merged when merging it again would change nothing, or when one commit makes the same change as the whole branch (the same files, the same lines removed and added), so a squash still counts after later commits edited around it. The page names who pushed and the commit that brought the change in, and keeps its versions, review comments and findings like any merged page.

The branch stays when:

- it was pushed to after the commits the forge checked,
- a protection rule doesn't allow deleting it,
- it is a fork's branch, which is the fork owner's to delete.

A squash that changed the branch on the way in (a conflict resolved differently, a fix-up added) is neither, so it reads as not merged. Merge or close that page yourself.

Deleting a branch ends its page too: merged if its changes are already in the base, closed if not. To carry on with a closed one, restore the branch from its page and reopen it.

### After a merge

A merged branch keeps its page, and the page keeps the record of the work: every version, the trace the agent recorded, the review comments, and every finding with how it was settled. A finding says whether it was fixed and in which version, dismissed and by whom with their reason, still open when the branch was merged, or merged past by an administrator with their reason.

The same record is on the default branch, where the code is:

| Where                 | What it shows                                                                                                                                          |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **The merged commit** | A **Review** section: the ask, how many versions the branch went through, and its findings by severity, each with how it was settled.                  |
| **Blame**             | A dot beside the lines a merged branch's findings were about. Hover it for the severity and how the finding was settled; click it to open the finding. |
| **A file**            | **Review history**: the findings merged branches left on that file, the most recent merge first.                                                       |

![A merged commit's page on ombud.io: the commit header, then the Review section with "2 versions", the ask, and findings grouped under Must fix, Should fix and Note, one marked "Fixed in v2", one "Merged past it" with the administrator's reason, one "Dismissed" with its reason](https://agent-assets.infrawrench.com/docs-screenshots/ombud/collaboration/branches/merged-commit-review.png)

Blame marks a line only when it can tell the line is the one the finding was about. A finding whose lines have changed since is counted in the file's header instead, and listed under **Review history**.

Thirty days after a branch is merged or deleted, the commits of its versions stop being kept. The versions stay in the strip with everything recorded on them. The newest version of a merged branch still shows the whole change, read from the commit it was merged as. An older version's own diff says that its commits are no longer kept.

## Cryptography

A repository's **Cryptography** tab is an inventory of the public-key cryptography on its default branch: each use by file and line, with its algorithm, what it is used for, its [quantum status](https://infrawrench.com/docs/features/quantum-readiness#statuses) and its [priority](https://infrawrench.com/docs/features/quantum-readiness#priorities), counts by status and by priority, and the NIST dates with their source. It is the [cryptography check's](#static-checks) scanner run over the whole tree, with no model.

- A push to the default branch scans it again, reading only the files that changed. Anyone with write access can press **Scan now**.
- The page says what a scan left out: the limits it reached and how many files it did not read, by reason (too large, binary, generated, lockfiles, dependency directories).
- The list starts without uses in test files: under a test or fixture directory (`__tests__`, `test`, `spec`, `testdata`, `fixtures`, ...) or named as a test (`auth.test.ts`, `keys_test.go`, `test_keys.py`, `KeysTest.java`). Test keys and algorithms are there on purpose. **Show tests** lists them. They are still scanned, and the counts and the CBOM still include them.
- **Dismiss** sets a use aside with a reason, and **Restore** brings it back. A dismissal is remembered when the code moves or the branch is scanned again. Both need write access.
- **CBOM** downloads the inventory as a [CycloneDX](https://cyclonedx.org/capabilities/cbom/) 1.7 cryptography bill of materials. It holds algorithms, sizes and places, and no key.
- Anyone who can read the repository can read its inventory. For a private repository, nobody else can tell that it has one.

Your profile and each organization have a **Cryptography** tab too, listing the repositories you can read with their counts.

### Assess with AI

**Assess with AI** asks a model to read the code around the quantum-vulnerable uses and the ones the scanner could not read, and to say for each: whether the code is real, a test, documentation or vendored, what the key protects and for how long, whether the algorithm is set in configuration or written into the code, and a step to migrate it. It needs write access, and review agents turned on for the repository; what it uses counts toward the organization's [AI usage](https://infrawrench.com/docs/team-and-billing/billing-and-plans#ai-usage).

An assessment is shown under the use it is about, marked **AI**, with the model and the date. It never changes the inventory: a use a model calls a test fixture is still listed, still counted and still in the CBOM, and only a person dismisses it.

While review agents are on, each scan of the default branch is followed by an assessment of the uses that have none yet, so a push is assessed for what it adds. An administrator turns that off under **Settings**, **Review**, **Review agents**, **Assess the cryptography inventory**; the button still works. A fork is never assessed by itself, only when someone presses the button there. A run reads a bounded number of files, so a large inventory is assessed over several runs, the most urgent uses first: pressing the button again continues with the uses that have no assessment, and once every use has one it assesses them all again.

## Protected branches

A rule under **Settings > Branches** protects every branch its pattern matches (`main`, or a glob such as `release/*`).

| Setting                                               | Effect                                                                                           |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| **Changes arrive through a branch page only**         | A direct push to the branch is refused.                                                          |
| **Required approvals**                                | 0 to 10 approving reviews before a merge. Requiring any also requires a branch page.             |
| **A push dismisses approvals of the older commits**   | New commits need a fresh approval.                                                               |
| **Required checks**                                   | Commit statuses that must pass or be skipped, such as `Infrawrench Terraform / prod`.            |
| **Allow force pushes**, **Allow deleting the branch** | Both are refused on a protected branch unless ticked.                                            |
| **Only chosen people may push or merge**              | Limits the branch to the people you pick.                                                        |
| **Administrators are bound by this rule too**         | Without it, an administrator of the repository can push to the branch and merge without waiting. |

A refused push says why, for example:

```
! [remote rejected] main -> main (protected branch: changes must arrive through a branch page)
```

Administrators are exempt unless **Administrators are bound by this rule too** is ticked: they see **Merge without waiting for the requirements** in the merge box and can push over SSH. An [access token](../getting-started/get-started#access-tokens) never administers, so a push over HTTPS with a token is bound by the rule even when the token is an administrator's.

![Settings > Branches with the Add rule form open: the pattern "main", Changes arrive through a branch page only ticked, Required approvals set to 1, and the Required checks picker](https://agent-assets.infrawrench.com/docs-screenshots/ombud/collaboration/branches/repo-settings-branches-add-rule.png)

## Forks

**Fork** copies a repository into a namespace you can create repositories in. The fork has its own branches and settings and shares nothing with the original afterwards. Its page links back to where it came from.

A fork's branches get no page of their own when they are pushed. To propose a change to the original repository:

1. Push a branch to your fork.
2. Open the branch in your fork and click **Propose to <original>**, where `<original>` is the repository the fork came from.

The branch's page then lives in the original repository, among its branches with a "from fork" marker, and is reviewed and merged like any other. Its address names the fork: `ombud.io/acme/infra/branches/you/infra:feature/a`.

![A branch of a fork (mara/infra) on ombud.io with the Propose to acme/infra button](https://agent-assets.infrawrench.com/docs-screenshots/ombud/collaboration/branches/fork-propose-branch.png)

A fork of a private repository stays private and within the reach of the same owner. A fork made under the same owner starts with the original's collaborators and their roles; after that, each repository's list changes on its own. A branch proposed from a fork never gets the original repository's CI secrets, and its Terraform changes are [never planned](../security-and-automation/terraform#plans-on-branches).

## CI and Terraform on branches

- Repositories of an organization on a paid plan run [Infrawrench CI](https://infrawrench.com/docs/features/ci) on every push from the pipelines in `.infrawrench/ci/`. Results show on a branch's **Checks** tab, beside each commit, and under the repository's **CI** tab. A job can also put [notes on the branch's page](#notes-from-ci). Repositories in a personal namespace run CI once their owner [connects the namespace to an organization](../getting-started/get-started#where-your-own-repositories-run) on a paid plan. When the organization is on the free plan, the repository's **CI** tab, its **Settings > CI** and a branch's **Checks** tab say **Infrawrench CI is part of Pro**, with an **Upgrade to Pro** link to the organization's billing page in the app for its members. A personal namespace that is connected to no organization is pointed to **Settings > Profile** instead.
- A repository with [Terraform workspaces](../security-and-automation/terraform) plans each branch that touches one and shows the plan on the branch's page.
- An agent that works in the repository can learn the branch workflow and the CI note commands from the [ombud.io and CI skill](../collaboration/agents-and-mcp#a-skill-for-your-agent).
