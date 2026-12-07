---
title: Email notifications
description: Get an email when someone mentions you, assigns you, reviews your branch, comments on a thread you take part in or closes or merges your work on git.infrawrench.com. Covers each kind, the settings page, who is mailed and unsubscribing.
sidebar_order: 9
---

[git.infrawrench.com](./git-getting-started.md) emails you when something happens on an [issue or a branch](./git-branches.md) that concerns you. The mail goes to the address on your Infrawrench account. Everything is on until you change it.

## What you are emailed about

| Kind                  | When it is sent                                                                                                                        |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| **Mentions**          | A description, a comment or a review names you with `@your-username`.                                                                  |
| **Assignments**       | Someone assigns you an issue or a branch.                                                                                              |
| **Reviews**           | Someone approves, requests changes on or reviews a branch you proposed.                                                                |
| **Closed and merged** | Someone else closes, reopens or merges an issue or a branch that you opened or are assigned to.                                        |
| **Comments**          | Someone comments on an issue or a branch you take part in: one you opened, are assigned to, or have commented on or reviewed yourself. |

You are never emailed about something you did yourself. A change that gives you more than one reason sends one email, under the first kind in the table that you have left on. A comment that mentions you on your own issue is sent as a mention, or as a comment if you turned mentions off.

Every email about one issue or branch has the same subject and answers the same thread, so your mail client shows them as one conversation. Each quotes the comment, links to the page, and says at the bottom why you got it.

## Change what you get

Open the account menu, go to **Settings > Notifications**, and:

- Switch **Email notifications** off to stop every email. The kinds you chose are kept for when you switch it back on.
- Untick a kind under **Send an email when** to stop that one.

Each change is saved as you make it, and it applies to email that has not been sent yet.

<insert [Settings > Notifications on git.infrawrench.com: the Notifications entry with a bell icon selected in the settings sidebar, the Email panel showing "Email notifications", "Sent to mara@acme.example", an On badge and a Switch off button, and under "Send an email when" five ticked checkboxes with "Someone comments on an issue or a branch you take part in" unticked] here>

The page shows the address the mail goes to. It is the address you sign in to Infrawrench with, and it is changed on your Infrawrench account, not here. [Commit emails](./git-getting-started.md#who-a-commit-is-by) are a different thing: they decide whose name a commit is shown under, and no notification is sent to them.

## Unsubscribe from an email

Every email has an unsubscribe link in its headers, which mail clients show as an **Unsubscribe** button. Pressing it switches **Email notifications** off for your account without signing in. Switch it back on under **Settings > Notifications**.

The link at the bottom of each email opens the same settings page.

## Who is emailed

- **Only people who can read the repository.** An email quotes the comment it is about, so nobody is sent one about a private repository they cannot open. This is checked when the change is made.
- **A public repository emails only the people it has something to do with.** If you opened an issue or commented on one in somebody's public repository, you hear back about it. Being mentioned or assigned there emails you only if you work on that repository: you own it, are a member of the organization that does, or are a collaborator. Nobody can use a public repository of their own to send email to people who have nothing to do with it.
- **At most 50 people for one change.** The people a change names come first.

An email that cannot be sent within an hour is dropped, not sent late.

## What sends no email

- A branch that is merged or closed by a push instead of with the buttons, and an issue closed by a commit message.
- Edits to a description or a comment.
- Comments and issues that arrive from [GitHub sync](./git-github-sync.md) or an [issue import](./git-branches.md#import-issues-from-github).
- CI results and findings from review agents. Those are on the [branch page](./git-branches.md).

The [Mentions, Reviews and Changes lists](./git-home.md) on the home page show your work whether or not email is on.
