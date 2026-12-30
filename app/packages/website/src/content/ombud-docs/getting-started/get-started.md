---
title: Get started on ombud.io
description: Sign in to ombud.io, choose a username and the organization your own repositories run CI in, add an SSH key or create an access token, create a repository, and clone and push it over SSH or HTTPS.
sidebar_order: 7
---

[ombud.io](https://ombud.io) hosts Git repositories with issues, a page for every branch, [CI](https://infrawrench.com/docs/features/ci) and [Terraform state](../security-and-automation/terraform). This page takes you from signing in to your first push. For what an organization sets in the app (its namespace, default visibility and plan limits), see [Git in the app](https://infrawrench.com/docs/features/git).

## Sign in and choose a username

1. Open [ombud.io](https://ombud.io) and click **Sign in**. You sign in with your Infrawrench account, the same one as the app.
2. The first time, you are asked to **Choose a username**. It becomes your personal namespace: your own repositories live at `ombud.io/<username>/<repository>`.

3. Under **Run CI and review agents in**, pick one of your organizations, or **None**. Your own repositories then run [CI](https://infrawrench.com/docs/features/ci) and [review agents](../collaboration/branches#review-agents) in that organization; see [Where your own repositories run](#where-your-own-repositories-run). When exactly one of your organizations is on a paid plan it is already selected; otherwise you choose. If you are not in an organization, the page offers to [set up a workspace](#set-up-a-workspace) instead, or you can click **Not now**.

Usernames use letters, digits, dots, dashes and underscores, are at most 39 characters, and cannot end in `.git`. The field tells you whether a name is available as you type.

A username of 6 characters or fewer costs $50, paid once. Longer usernames are free. When you type a short one the page shows the price and the button becomes **Continue to payment ($50)**. The name is kept for you for 30 minutes while you pay by card, and you come back to ombud.io with the username yours. If someone else gets the name before your payment goes through, the payment is refunded automatically.

![The Choose a username page with a four-letter username typed: "Available" and "$50, paid once" under the field, and the button reading "Continue to payment ($50)"](https://agent-assets.infrawrench.com/docs-screenshots/ombud/getting-started/get-started/choose-username-short.png)

You can change your username later under **Settings > Profile**. Addresses of your repositories change with it and the old ones stop working, so update your remotes afterwards. Changing to a username of 6 characters or fewer costs $50 as well; keeping the one you have, or changing only its capitalization, costs nothing. Organization names are never charged for, whatever their length.

![The Choose a username page on ombud.io after the first sign-in: the Username field filled in with "Available" under it, the "Run CI and review agents in" menu set to an organisation, and the Continue button](https://agent-assets.infrawrench.com/docs-screenshots/ombud/getting-started/get-started/choose-username-org.png)

### Usernames given by an operator

The site's operators can keep a username back and give it to someone at no charge, whatever its length. A username that is kept back reads as taken to everyone else, on the **Choose a username** page and everywhere a name is claimed.

When an operator gives you a username it is yours at once: as your first username if you had none, or in place of the one you have. A change of username moves the addresses of your repositories like any other, so update your remotes afterwards.

**Self-hosting:** the operators are the platform admins, the addresses in `INFRAWRENCH_PLATFORM_ADMIN_EMAILS`. Signed in to the forge in a browser, they see **Settings > Usernames**:

1. Type a username and, if you like, who it is kept for, then click **Reserve**. Names that are part of the site's own addresses, such as `settings`, cannot be reserved.
2. Click **Give to a person** beside the username, find the person by email address, name or current username, and click **Give username**. The dialog says whether it becomes their first username or replaces one, and nothing is charged either way. Nobody is notified, so tell a person who already has a username before you replace it: their old addresses stop working.
3. Click **Release** to let a username go: anyone can claim it again, at the usual price if it is short.

Usernames that were given stay listed under **Given**, with who received each and who gave it. Reserving and giving work only from a signed-in browser, never with an access token.

![Settings > Usernames on the forge as a platform admin: the Username and "Kept for" fields with the Reserve button, the Reserved usernames table with "Give to a person" and "Release" on each row, and the Given table below it](https://agent-assets.infrawrench.com/docs-screenshots/ombud/getting-started/get-started/settings-usernames-admin.png)

### Set up a workspace

CI and review agents run in an Infrawrench organization. If you do not belong to one, the username page offers to create one for you, without leaving ombud.io:

1. Under **Set up a workspace**, type an **Organisation name**. It starts as your own name followed by "workspace"; change it to whatever you like, up to 100 characters.
2. Click **Continue to payment ($50 a month)**. You confirm your card on Stripe's page for one seat of the [Pro plan](https://infrawrench.com/docs/team-and-billing/billing-and-plans), starting with a 1-month free trial.
3. You come back to ombud.io with the organization created, you as its owner, your username claimed and your own repositories running in it.

Nothing is created until the payment goes through. If you leave the payment page, you are back on the username page with the name you typed, no organization exists and nothing is charged. **Not now** skips the offer: you get your username and your repositories run nowhere until you connect them to an organization.

The organization is an ordinary Infrawrench organization: sign in to the app with the same account to invite people, connect cloud accounts or [manage billing](https://infrawrench.com/docs/team-and-billing/billing-and-plans). If you also chose a username of 6 characters or fewer, you pay for the workspace first and for the username when you come back.

![The Choose a username page for someone in no organization: the Username field with "Available" under it, the "Set up a workspace" section with the line "CI and review agents run in it. Pro, $20 a month." and the Organisation name field filled in, and the buttons "Continue to payment ($20 a month)" and "Not now"](https://agent-assets.infrawrench.com/docs-screenshots/ombud/getting-started/get-started/choose-username-solo.png)

If you skipped it, the same offer is under **Settings > Organisations** for as long as you are in no organization. Paying there creates the organization and connects your own repositories to it.

![Settings > Organisations on ombud.io for someone in no organization: "You are not in an organisation", the "Set up a workspace" section with the Organisation name field and the "Continue to payment ($20 a month)" button](https://agent-assets.infrawrench.com/docs-screenshots/ombud/getting-started/get-started/settings-organisations-solo.png)

### Where your own repositories run

A repository in your own namespace belongs to you, not to an organization, so on its own it has no plan to run CI on and no AI budget for review agents. Connecting your namespace to an organization you belong to gives it both:

- **CI** runs for your repositories on that organization's plan, which must be a paid one. The runs count toward its [CI usage](https://infrawrench.com/docs/features/ci#usage-and-billing) and appear in its **CI** tab in the app, where members who can see CI there can read them and their logs, including those of your private repositories.
- **Review agents** can be turned on in your repositories, and what they use counts toward that organization's [AI usage](https://infrawrench.com/docs/team-and-billing/billing-and-plans#ai-usage).
- **Secrets and variables** are your namespace's and your repositories' own. The organization's secrets never reach your repositories. They are edited in the organization's **CI** tab in the app, which the repository's **Settings > CI** links to.
- **Connections, SSH keys and resources** the organization lends to CI for every repository are not lent to yours. An administrator there can lend one to a repository of yours by adding it by name, `ombud.io/<username>/<repository>`, under [CI access](https://infrawrench.com/docs/features/ci#ci-access).

Nothing else changes: the repositories stay yours, members of the organization get no access to them, and your [private repository and storage allowance](https://infrawrench.com/docs/features/git#usage-and-plan-limits) is the same.

Change it at any time under **Settings > Profile**, in the **Infrawrench account** section: pick another organization, or **None** to stop. If you leave the organization, or are removed from it, your repositories stop running there at once.

![Settings > Profile on ombud.io: the Infrawrench account section with the "Run CI and review agents in" row (a native dropdown, shown closed)](https://agent-assets.infrawrench.com/docs-screenshots/ombud/getting-started/get-started/settings-profile-runs-in.png)

## Namespaces

A repository belongs to a namespace:

| Namespace         | Who it belongs to                                                                                                                                                                                                                                                                                      |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Your username     | You. Created when you choose a username.                                                                                                                                                                                                                                                               |
| An organization's | An Infrawrench organization. Someone with `git:admin` claims it once, on the forge under **Settings > Organisations** or in the app under [**Settings > Git**](https://infrawrench.com/docs/features/git#claim-a-namespace), and it shows on the forge as an owner you can pick. It needs a paid plan. |

Members of an organization get access to its repositories from their [role](https://infrawrench.com/docs/team-and-billing/roles-and-permissions): `git:read` reads all of them, `git:write` pushes and creates, `git:admin` changes repository settings.

### Profiles

Every namespace has a page at `ombud.io/<name>` with its repositories and a short profile: a name, a bio, a website and a location. Anyone who can open the forge can read it.

- **Your own**: open the account menu, go to **Settings > Profile** and save the form under your username. Your picture is the one on your Infrawrench account; change it in the app.
- **An organization's**: someone with `git:admin` opens the organization's page and chooses **Edit profile**. The same form opens with the organization's picture above it. **Upload a picture** takes a PNG, JPEG or WebP image, crops it to a square and saves it at once; **Remove** goes back to the organization's initials.

A bio is plain text of up to 280 characters. Web addresses in it become links; nothing else in it is formatted. A picture can be up to 1 MB after cropping, and animated images are refused.

Profiles are edited in a signed-in browser. An access token cannot change one.

![An organisation's page on ombud.io with the Edit profile dialog open: the Picture row with Upload a picture and Remove, then the Name, Bio (with its "101 of 280 characters" count), Website and Location fields and the Save profile button](https://agent-assets.infrawrench.com/docs-screenshots/ombud/getting-started/get-started/org-edit-profile-dialog.png)

![A person's page on ombud.io: their picture, name and username, a bio with a linked web address, then location, website and the date they joined, beside their repositories](https://agent-assets.infrawrench.com/docs-screenshots/ombud/getting-started/get-started/person-profile-page.png)

## Create a repository

1. Open the workspace menu at the top of the sidebar and choose to create a repository.
2. Pick the **Owner** (your username, or an organization you can create repositories in) and type a **Name**.
3. Choose the **Visibility**:
   - **Public**: anyone can read and clone it, signed in or not.
   - **Private**: only people with access can see it. To everyone else it does not exist: its pages, its API and its clone address all answer as a repository that is not there.
4. Leave **Initialise with a README** ticked to start with a first commit, or untick it to push an existing repository. An empty repository's page shows the commands to push to it.
5. Or tick **Start with an agent** to describe a project and have a chat build it: see [Start a repository with an agent](../collaboration/chat#start-a-repository-with-an-agent).

![The New repository page: Owner set to an organization, a name typed in, Private selected, and Initialise with a README ticked](https://agent-assets.infrawrench.com/docs-screenshots/ombud/getting-started/get-started/new-repository.png)

Public repositories are free and unlimited. Private repositories and private storage count against the owner's plan; the numbers are in [Usage and plan limits](https://infrawrench.com/docs/features/git#usage-and-plan-limits). A personal namespace includes 5 private repositories and 1 GiB of private storage.

## Credentials for Git

Git reaches ombud.io over SSH with an SSH key, or over HTTPS with an access token as the password. Add either, or both. The password of your Infrawrench account is never used for Git.

### Add an SSH key

1. Open the account menu and go to **Settings > SSH keys**.
2. Click **Add key**, paste your **public** key (the contents of `~/.ssh/id_ed25519.pub`, for example) and give it a title.

Ed25519, ECDSA and RSA keys are accepted. A key identifies you everywhere you have access, so it can do whatever you can do. The list shows each key's fingerprint and when it was last used; **Delete** stops it working at once.

SSH has a host of its own, `ssh.ombud.io`. To check a key:

```
ssh -T git@ssh.ombud.io
```

The first time, SSH asks you to accept the server's host key. Its fingerprint is `SHA256:2Qaip542IpnBTMuc8X7ez7CSY3Uw5x8RzjIvH/1qy0Q` (Ed25519); if SSH shows anything else, do not connect. It then answers with your username and says that there is no shell access.

![Settings > SSH keys with one key listed: its title, SHA256 fingerprint, key type, when it was added and last used, and the Delete button](https://agent-assets.infrawrench.com/docs-screenshots/ombud/getting-started/get-started/settings-ssh-keys.png)

### Create an access token

A personal access token is what Git over HTTPS takes as a password. It is also what the [Terraform state backend](../security-and-automation/terraform#state) takes.

1. Go to **Settings > Access tokens** and click **New token**.
2. Give it a name, tick its scopes and choose when it expires. To clone and push, tick both.
3. Copy the token. It starts with `iwg_` and is shown once.

| Scope        | Allows                                                                                                                                                       |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `repo:read`  | Clone and fetch the repositories you can read.                                                                                                               |
| `repo:write` | Push to the repositories you can push to. For an administrator of a repository, also use its [Terraform state](../security-and-automation/terraform#access). |

A token never does more than you can, and never administers a repository: a rule that only binds non-administrators still binds a push made with a token. **Revoke** stops a token working at once.

#### Revoke a token you found

Anyone holding a token can revoke it, without signing in. If one turns up somewhere it should not be, send it to `/oauth/revoke`:

```sh
curl -X POST https://ombud.io/oauth/revoke --data-urlencode "token=<the token>"
```

This takes an access token (`iwg_`), a connected application's refresh token, or an Infrawrench [API key](https://infrawrench.com/docs/team-and-billing/api-keys#revoke-a-key-you-found) (`iwk_`). The answer is `200` whatever it was given, so it does not say whether the token existed.

![Settings > Access tokens right after creating a token: the new token shown once with a copy button and the note that it is the only time it is shown, above the list of tokens with scopes, expiry and last use](https://agent-assets.infrawrench.com/docs-screenshots/ombud/getting-started/get-started/settings-access-tokens-created.png)

An organization's Infrawrench [API key](https://infrawrench.com/docs/team-and-billing/api-keys) (`iwk_`) is also accepted as the password, for that organization's repositories and with the key's own role.

### Save the token in Git

The first time Git needs credentials for ombud.io it asks for a username and a password: type your username and paste the token. A credential helper stores them so Git does not ask again.

| System  | Helper                                                                                                                                     |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| macOS   | `git config --global credential.helper osxkeychain` (Git from Xcode or Homebrew already uses it). The token is kept in the login keychain. |
| Windows | Git for Windows comes with Git Credential Manager, which is on by default and keeps the token in Windows Credential Manager.               |
| Linux   | Git Credential Manager, or `git config --global credential.helper libsecret` where the libsecret helper is installed.                      |

To set the token without being asked, for example on a server or in a script:

```
printf 'protocol=https\nhost=ombud.io\nusername=<username>\npassword=<token>\n\n' | git credential approve
```

To replace a revoked or expired token, remove the stored one and push again; Git asks for the new one:

```
printf 'protocol=https\nhost=ombud.io\n\n' | git credential reject
```

A CI job or another automated client can also send the token as a header instead of storing it: `git -c http.extraHeader="Authorization: Bearer <token>" clone https://ombud.io/<owner>/<repository>.git`.

## Clone and push

The **Clone** button on a repository's page shows its addresses, over SSH and over HTTPS.

### Clone

Over SSH:

```
git clone git@ssh.ombud.io:<owner>/<repository>.git
```

Over HTTPS:

```
git clone https://ombud.io/<owner>/<repository>.git
```

A public repository clones over HTTPS without credentials. A private one needs an SSH key, or a token with `repo:read`.

### Push an existing repository

```
git remote add origin https://ombud.io/<owner>/<repository>.git
git push -u origin main
```

Over SSH the remote is `git@ssh.ombud.io:<owner>/<repository>.git`. If the repository already has a remote pointing elsewhere, `git remote set-url origin <address>` points it here instead.

Branches and tags are what you can push. When a push is refused, Git prints the reason after `remote:` or beside the ref, for example a [protected branch](../collaboration/branches#protected-branches) or a [storage limit](https://infrawrench.com/docs/features/git#usage-and-plan-limits).

### Push a long history

One push over HTTPS carries at most 100 MB. A push over SSH can carry up to 4 GiB, so the simplest way to bring over a long history is to push it over SSH. Over HTTPS, to bring over a repository with a long history, push it in parts, oldest first, each part a commit further along the branch:

```
git push origin <older-commit>:refs/heads/main
git push origin <later-commit>:refs/heads/main
git push -u origin main
```

`git rev-list --reverse main | awk 'NR % 2000 == 0'` lists every 2,000th commit, which is usually a good size for each part. Tags go last: `git push origin --tags`.

## Browse a repository

![A repository's Code tab: the branch picker, the file table with each entry's last commit, the README rendered below, and the About panel with stars, forks and size](https://agent-assets.infrawrench.com/docs-screenshots/ombud/getting-started/get-started/repo-code-tab.png)

- **Code** lists files with the last commit that touched each one, and renders the README. Open a file for syntax highlighting, **Raw**, **Blame** and its **History**. Ombud highlights Pog in `.pog` files, diffs and Markdown code blocks marked `pog`. The language bar counts Pog source bytes on the default branch and skips documentation, dependencies and build output.
- The branch picker switches between branches and tags. **Branches** lists each branch by its [page](../collaboration/branches#branches), and **Tags** lists the tags.
- **Commits** shows history, with each commit's [author and co-authors](#who-a-commit-is-by). A commit's page shows its diff, unified or split.
- **Compare** shows what one branch or tag has that another does not.
- **Clone > Download ZIP** or **TAR.GZ** downloads the files at the branch or tag you are looking at.
- **Star** keeps a repository in your stars, under your name at the foot of the sidebar. **Explore** and the sidebar's search find public repositories and the private ones you can read.

![A file's page on the Code tab: the path, the last commit, line numbers with syntax highlighting, and the Raw, Blame and History buttons](https://agent-assets.infrawrench.com/docs-screenshots/ombud/getting-started/get-started/repo-file-view.png)

### Checks on a commit

When [CI](https://infrawrench.com/docs/features/ci) or anything else reports on a commit, a small icon appears beside it wherever the commit is summarised: a turning ring while checks run, a green tick when all passed, a red cross when one failed. A commit with no checks shows nothing.

You see it on the line above the file list and above a file, on each row of **Commits**, on a commit's page, beside each branch under **Branches > All branches**, on each row of the branch pages list, and at the top of a branch page.

Click the icon to list the checks: each one's name, its state, what it said, and **Details**, which opens the run's page under the repository's **CI** tab. Failed checks are listed first. The list on the page you are reading updates on its own while a check is still running.

![A repository's Code tab on ombud.io with the checks icon beside the last commit pressed: a box under it headed "3 checks" with "1 failed, 2 passed", then one row per check with its icon, name, "Failed" or "Passed" and a Details link](https://agent-assets.infrawrench.com/docs-screenshots/ombud/getting-started/get-started/repo-code-checks-popover.png)

## Who a commit is by

A commit carries a name and an email address, written by whoever made it. The forge shows the person behind the address instead of the written name, with their picture and a link to their page, wherever a commit is listed: the **Commits** tab, a commit's page, **Blame**, a file's last commit and a branch page. It reads the author, the committer and every `Co-authored-by:` line at the end of the message, and shows co-authors beside the author.

An address is matched in this order:

1. **A bot account.** Commits made with a coding tool carry the tool's own address, and are shown as that tool's account whatever name the commit wrote:

   | Account    | Address                  |
   | ---------- | ------------------------ |
   | **Claude** | `noreply@anthropic.com`  |
   | **Cursor** | `cursoragent@cursor.com` |

   A bot account has a page (`ombud.io/claude`, `ombud.io/cursor`) with a **Bot** badge and nothing else. Nobody can sign in as one, take its username, add it as a collaborator or mention it.

2. **The address on your Infrawrench account**, everywhere on the forge, once you have a username.
3. **A commit email added for the repository's owner**, described below: in an organization's repository, one a member added in that organization; in a person's own repository, one that person added for their own repositories. It does not have to be verified.

An address that matches none of these is shown with the name the commit wrote.

![A repository's Commits tab on ombud.io: one commit by a person with Claude as co-author showing both pictures and "jonas and Claude", one by Cursor alone, and one with two co-authors reading "mara and 2 others"](https://agent-assets.infrawrench.com/docs-screenshots/ombud/getting-started/get-started/repo-commits-coauthors.png)

![The Claude bot account's page on ombud.io: the Claude icon, the name with a Bot badge, the username under it, and the line "Commits made with Claude are attributed to this account."](https://agent-assets.infrawrench.com/docs-screenshots/ombud/getting-started/get-started/bot-claude-page.png)

### Commit emails in an organization

If some of your commits in an organization's repositories were made with another address, such as an old work address or the one on a laptop you no longer use, add it as a commit email in that organization:

1. Open the account menu and go to **Settings > Organisations**.
2. Under the organization, in **Commit emails**, type the address and click **Add**.

That is all. Commits with that address are shown as yours in that organization's repositories straight away. No message is sent and nothing has to be confirmed. A few rules:

- **It applies in that organization only.** The same address in another organization's repositories, in your own namespace or in anyone else's is unaffected, and someone else can add the same address in a different organization. A repository in your own namespace that [runs in the organization](#where-your-own-repositories-run) does not count as the organization's.
- **One member per address.** An address that is on another member's account, or that another member has verified, is refused. A bot account's address is refused too.
- **It stops when you leave.** If you leave the organization or are removed from it, your commit emails there stop applying at once.
- You can have up to 10 in each organization. The bin icon beside an address removes it, after asking.

Commit emails in an organization need an organization with a [namespace](#namespaces). They are set from a signed-in browser, not with an access token.

![Settings > Organisations on ombud.io: an organisation's row with its "Commit emails" panel under the name, one address with the green Verified check, one with the Verify action, a bin icon on each row, and the field to add another address at the bottom](https://agent-assets.infrawrench.com/docs-screenshots/ombud/getting-started/get-started/settings-organisations-commit-emails.png)

#### Verifying an address

Verifying is optional. It proves the address is yours, with a code sent to it:

1. Click **Verify** beside the address. A message with a code is sent to the address, usually within a minute. It names you and the organization.
2. Type the code in the field that opens in that row and click **Verify**. The address now shows **Verified**.

The code works once, for 24 hours, and for five wrong tries. **Send again** sends a new one, at most once a minute. **Cancel** closes the field, and the address goes on applying as before.

What verifying adds in an organization:

- **Nobody else can add the address.** An address a member has only added can be added by another member too, as described next. A verified one cannot.
- **It takes the address over.** If another member added the address before you, yours is listed with the line **Another member added this address. It counts for you once verified.** and a code is sent to it straight away. Until you enter the code, commits with that address stay with the member who added it first. Once you do, they are shown as yours and the other member's entry is removed.

If the member who had the address removes it or leaves the organization before you verify, yours starts applying without the code.

### Commit emails in your own repositories

The repositories in your own namespace take commit emails too, kept apart from any organization's:

1. Open the account menu and go to **Settings > Profile**.
2. Under **Commit emails**, type the address and click **Add**.

Commits with that address are shown as yours in the repositories of your own namespace straight away. **Verify**, **Send again** and removing work as they do in an organization, and you can have up to 10. What differs:

- **It applies in your own repositories only.** Not in an organization's repositories, even one you own, and not in anyone else's own repositories. To have the same address count in an organization, add it there as well.
- **An address on someone else's account is refused**, whoever they are, so nobody's commits are shown as yours by claiming the address they sign in with. Your own account's address already counts everywhere, and a bot account's address is refused.
- **It is separate from every organization.** An address here does not stop a member adding or verifying it in an organization, and an address in an organization can still be added here.
- **Verifying only marks it.** Nobody else adds addresses for your repositories, so there is nothing to take over: a verified address shows **Verified** and applies exactly as it did.

![Settings > Profile on ombud.io: the Commit emails section under the profile form, a panel headed "Your own repositories" with one address showing the green Verified check, one with the Verify action, a bin icon on each row, and the field to add another address at the bottom](https://agent-assets.infrawrench.com/docs-screenshots/ombud/getting-started/get-started/settings-profile-commit-emails.png)

## Repository settings

Administrators of a repository get a **Settings** tab:

| Section                    | What it holds                                                                                                              |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| **General**                | Name, description, topics, default branch, whether issues are on, merge methods, visibility, archive, transfer, delete.    |
| **Collaborators**          | People added to this repository alone, each with a role: **Read**, **Triage**, **Write** or **Admin**.                     |
| **Branches**               | [Protected branches](../collaboration/branches#protected-branches).                                                        |
| **Deploy keys**            | SSH keys that reach this one repository, for a server or a deploy script. Each reads only, unless pushes are allowed.      |
| **Hooks**                  | [Push hooks](../security-and-automation/hooks): checks run on the files a push changes, before it lands.                   |
| **Mirrors**                | [Push mirrors](../integrations/mirrors): other Git hosts kept equal to this repository.                                    |
| **GitHub**                 | [GitHub sync](../integrations/github-sync): a GitHub repository kept in step both ways, issues and pull requests included. |
| **Import**                 | [Import issues from GitHub](../collaboration/branches#import-issues-from-github).                                          |
| **Labels**, **Milestones** | What issues and branch pages can be filed under.                                                                           |
| **CI**                     | Whether [Infrawrench CI](https://infrawrench.com/docs/features/ci) runs for this repository, and its pipelines.            |

Renaming or transferring a repository changes its address. Archiving makes it read-only for everyone until it is unarchived.

![A repository's Settings > General page: the name and description fields, the default branch picker, the merge method checkboxes, and the danger zone with Make private, Archive, Transfer and Delete](https://agent-assets.infrawrench.com/docs-screenshots/ombud/getting-started/get-started/repo-settings-general.png)

## Skills for your coding agent

Two skills teach a coding agent to work here. Add them from their cards: **Add it to your agent** shows the files for Claude Code, Cursor, GitHub Copilot and Codex.

- **ombud.io and CI** covers connecting the [MCP server](../collaboration/agents-and-mcp), working on a branch page, recording its work, answering reviewers, and the [notes a CI job can leave](https://infrawrench.com/docs/features/ci#notes-on-a-branch-page) on a branch page.

<skill id="infrawrench-git" />

- **Migrate from GitHub Actions** moves a repository's workflows to [Infrawrench CI](https://infrawrench.com/docs/features/ci); see [Migrate from GitHub Actions](https://infrawrench.com/docs/features/ci-migrate-from-github-actions).

<skill id="migrate-github-actions" />

## Next

- [Home and your work](../getting-started/home): the sidebar, the home page, and the Changes, Reviews and Mentions lists.
- [Issues and branches](../collaboration/branches): branch pages, reviews, merging, protected branches and forks.
- [CI](https://infrawrench.com/docs/features/ci): pipelines in `.infrawrench/ci/` run on every push to an organization's repositories.
- [Terraform](../security-and-automation/terraform): state, plans on branches and applies on merge.
