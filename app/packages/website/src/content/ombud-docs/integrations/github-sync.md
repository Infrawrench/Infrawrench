---
title: GitHub sync
description: Link a repository on ombud.io to one on GitHub and keep them in step both ways. Covers connecting your GitHub account, branches and tags, issues and comments, pull requests and branch pages, commit statuses, conflicts and limits.
sidebar_order: 12
---

GitHub sync links a repository on [ombud.io](../getting-started/get-started) to a repository on GitHub and keeps the two in step, both ways:

- **Branches and tags.** A push to either side reaches the other, with the same commit ids.
- **Issues and their comments.** Opened, edited, closed, reopened, labelled or commented on either side, the other follows.
- **Pull requests and branch pages.** A pull request on GitHub is the [branch page](../collaboration/branches) of its branch here, and a branch page here that is ready for review opens a pull request on GitHub. Their titles, descriptions, state, labels and comments follow each other.
- **Commit statuses.** Statuses reported here, such as [Infrawrench CI](https://infrawrench.com/docs/features/ci)'s, are shown on GitHub, and GitHub's statuses and check runs, such as GitHub Actions', are shown here.

Use it while a team works from both places, or to move from GitHub to here gradually. A [push mirror](../integrations/mirrors) is the one-way alternative: it only pushes, and works with any Git host.

## Connect your GitHub account

GitHub sync acts through the ombud.io GitHub App. Connecting your account lets you pick a repository to link, and lets what you write here appear on GitHub as written by you.

1. Go to **Settings > GitHub** and click **Connect GitHub**.
2. GitHub asks you to authorize the app. Accept, and you come back to the page with your GitHub login shown.

![Personal Settings > GitHub on ombud.io showing a connected account: the GitHub login in monospace, "Connected 3 days ago", and the Install the GitHub App link, Reconnect and Disconnect buttons](https://agent-assets.infrawrench.com/docs-screenshots/ombud/integrations/github-sync/settings-github-connected.png)

To link a repository, the app also has to be installed on the GitHub account or organization that owns it. **Install the GitHub App** opens GitHub's install page, where you choose the account and the repositories the app may reach. Installing it on an organization needs an owner of that organization.

**Disconnect** deletes your tokens. Links you made keep working, since they act through the app; what you write afterwards is posted by the app with your name on it.

## Link a repository

An administrator of the repository here opens **Settings > GitHub**.

1. If you have not connected your GitHub account, click **Connect GitHub** first.
2. Pick the GitHub repository from the list. It shows every repository the app is installed on that your GitHub account reaches. You can link one you administer on GitHub; one linked to another repository here already is shown as **Linked**.
3. Choose what to keep in step, and click **Link**.

![A repository's Settings > GitHub page before linking: a Filter box above a list of GitHub repositories with radio buttons, one marked Private, one marked Not an admin and greyed out, the Add repositories to the GitHub App link, the checkboxes Branches and tags, Issues and comments, Pull requests as branch pages, Commit statuses and check runs, and Let changes on GitHub move branches protected here, an Exclude box, and the Link button](https://agent-assets.infrawrench.com/docs-screenshots/ombud/integrations/github-sync/repo-settings-github-before-link.png)

| Option                                                 | What it does                                                                                                                               |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| **Branches and tags**                                  | Brings each side's new commits, branches and tags to the other.                                                                            |
| **Issues and comments**                                | Keeps issues and their comments in step.                                                                                                   |
| **Pull requests as branch pages**                      | Keeps GitHub's pull requests and the branch pages here in step, with their comments.                                                       |
| **Commit statuses and check runs**                     | Sends statuses reported here to GitHub, and shows GitHub's statuses and check runs here.                                                   |
| **Let changes on GitHub move branches protected here** | Off by default: a change pushed or merged on GitHub to a [protected branch](../collaboration/branches#protected-branches) is not taken.    |
| **Exclude**                                            | Optional. Branches and tags left alone on both sides, one pattern a line, as for [push mirrors](../integrations/mirrors#exclude-patterns). |

The first sync starts at once. Either repository may start empty: linking an empty repository here to a GitHub repository brings its whole history, issues and pull requests here, and the other way round.

## Branches and tags

Each sync compares three things for every branch and tag: what it is here, what it is on GitHub, and what both had the last time they agreed.

- **Changed on one side only**: the other side follows, whether the change was a new commit, a rewritten history, a new branch or a deleted one.
- **Changed on both sides**, and one side's commit already contains the other's: the side that is behind is moved forward.
- **Changed on both sides differently**: it is a conflict. Neither side is touched, and the branch is listed under the link with the reason. Make the two agree, for example by pulling one side's commits into the other and pushing, and the next sync carries on.

Commits are never rewritten, so every commit and tag has the same id on both sides. What arrives from GitHub is checked as a push here is, including [secret files](../security-and-automation/secret-files): a plaintext file at a secret path is refused and listed. A push brought from GitHub starts branch pages, reviews and CI here like any other push.

Anyone who can push to the GitHub repository can therefore push here: their pushes arrive like any other and start [Infrawrench CI](https://infrawrench.com/docs/features/ci) here with this repository's settings and secrets. Pull requests from forks are not brought here. Link only a GitHub repository whose writers you would let write here.

A branch or tag GitHub refuses, such as one a [ruleset](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/about-rulesets) blocks, is listed under the link with GitHub's reason, and the sync carries on with everything else: issues, pull requests and statuses still sync, and the link still shows **In sync**. It is tried again on every sync. For a ruleset, add the ombud.io GitHub App to the ruleset's bypass list on GitHub, or leave the branch out of the ruleset.

An archived repository is not kept in step until it is unarchived. When private storage is over its quota, nothing new is brought from GitHub, and the branches that would have moved are listed with the reason.

A pull request merged on GitHub moves its base branch on GitHub, and that change comes here like any other. If the base branch is protected here, it is listed as a conflict unless **Let changes on GitHub move branches protected here** is on.

## Issues and comments

- An issue opened on GitHub is copied here once, with its number when that number is free here, its labels and its dates. Its author is shown as the person here when they have connected that GitHub account; otherwise as their GitHub login, even when someone here has the same username.
- An issue or comment GitHub will not take, such as one longer than GitHub allows (65,536 characters), stays here and is counted under the link's last result.
- An issue opened here after the link was made is opened on GitHub. Issues that were here before the link stay here.
- After that, a change on one side is made on the other: the title, the description, closing or reopening (with its reason) and the labels. When the same issue was changed on both sides between two syncs, the later change wins.
- Comments follow the same rules, and a comment deleted on one side is deleted on the other. An issue deleted here stays on GitHub.

What you write here goes to GitHub with your own GitHub account when you have connected it. Otherwise the app posts it, ending with a line that says who wrote it here.

<insert [An issue on GitHub opened from ombud.io by the GitHub App: the issue body ending in the small line "Written by mara on ombud.io", with the link on the site name] here>

Milestones, assignees, reactions and locking are not kept in step.

## Pull requests and branch pages

- A pull request opened on GitHub from a branch of the linked repository becomes the branch page of that branch here, once the branch has arrived. Its title and description are taken from GitHub the first time.
- A branch page here becomes a pull request on GitHub when it is marked ready for review. A draft is not opened there, and branch pages that were here before the link stay here.
- After that their titles, descriptions, state, labels and comments follow each other like an issue's.
- Pull requests from forks stay on GitHub: their branches are not in the linked repository.

Draft state is not kept in step, because GitHub only changes it through another API. A branch page merged here with **Squash** or **Rebase** closes its pull request on GitHub rather than marking it merged, since GitHub sees new commits on the base branch, not the pull request's.

## Commit statuses

Statuses reported here are sent to GitHub on the same commit, under the same name, once the commit is on GitHub. GitHub's statuses and check runs (GitHub Actions jobs among them) are shown here on the commit and its branch page, and are never sent back. A check run GitHub skipped, such as a job whose `if:` was false, shows as skipped, and counts as passed for a required check. A skipped check here is sent to GitHub as a success, since GitHub's statuses have no skipped state. When both sides report a status under the same name, the one reported here is kept here.

## Infrawrench CI and a linked GitHub repository

When the repository here runs [Infrawrench CI](https://infrawrench.com/docs/features/ci) and the GitHub repository is one your organization also runs CI for, the GitHub copy starts no runs while the link keeps branches and tags in step: every push there reaches here within seconds and CI runs on the same commit here, and its statuses are sent back to GitHub. GitHub's own workflows still run there. Turn **Branches and tags** off, switch CI off here, or unlink, and the GitHub repository runs CI again from its next push.

## When it syncs

- Seconds after a push here, and seconds after GitHub tells the app about a change there.
- When you click **Sync now**.
- Once an hour, as a check, which also catches anything GitHub did not report.

The link shows its state and what its last sync did, with any conflicts. While a sync runs, the page follows it: which part it is on (branches and tags, then issues, pull requests, comments and statuses) and what it has written so far. Once it is past branches and tags, the conflicts shown are its own, so a branch that has just gone through drops off the list before the sync ends.

![A repository's Settings > GitHub page with a link: the GitHub repository name linking to GitHub, an In sync badge, "Keeps branches and tags, issues, pull requests, statuses in step", the sync summary line, and Sync now, Edit, Turn off and Unlink buttons](https://agent-assets.infrawrench.com/docs-screenshots/ombud/integrations/github-sync/repo-settings-github-linked.png)

| State       | Meaning                                                                                        |
| ----------- | ---------------------------------------------------------------------------------------------- |
| **In sync** | The last sync finished.                                                                        |
| **Waiting** | Something changed on either side and a sync is about to start.                                 |
| **Syncing** | A sync is under way. The link shows what it is on and what it has done so far, live.           |
| **Failed**  | The last sync did not finish. The message says why, and when the next try is.                  |
| **Off**     | The link is turned off, or the app lost access to the GitHub repository. Turn it on to resume. |

A failed sync is tried again after a minute, then after twice as long each time, up to once an hour. When GitHub's rate limit is reached, the sync waits until GitHub says it may carry on.

If the app is uninstalled from the GitHub account, or the repository is taken out of its installation, the link is turned off and says so. Install it again, or add the repository back, and turn the link on.

**Unlink** stops the sync. Both repositories keep everything they have.

## Limits

- One link a repository, and one repository here per GitHub repository.
- One sync brings at most 2 GiB from GitHub, and sends at most 1 GiB a push; a long history is pushed in parts.
- Each sync makes at most 300 requests to GitHub and carries on in the next one, so a first sync of a repository with many issues takes several.
