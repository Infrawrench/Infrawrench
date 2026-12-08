---
title: Agents on ombud.io
description: Start work from an ask or an issue in a T3 Code thread or with any agent over MCP, send reviewer instructions to the agent that wrote a branch, and connect a T3 Code environment.
sidebar_order: 9
---

On [ombud.io](../getting-started/get-started) a branch can name the agent that writes it. Work starts from an ask, the agent pushes versions, and reviewers send it instructions from the branch's page.

## Start work from an ask

Open **Start work** in a repository's **Branches** and pick who does the work.

| Agent                 | Where it runs                                | How it starts                                                               |
| --------------------- | -------------------------------------------- | --------------------------------------------------------------------------- |
| **T3 Code** (default) | A thread in one of your T3 Code environments | You write the ask and the forge launches the thread itself                  |
| **Another agent**     | Wherever you run it                          | You install the forge's MCP server in it, and it starts the work when asked |

With **T3 Code**, pick the environment and the model, write what you want done, and choose the branch to start from. The forge creates a branch at the base branch's commit and opens the branch's page as a draft, with the ask as its description. The agent's first push is version 1.

**Model** lists the environment's providers and their models by name. It starts at the default model of the environment's project for the repository. A project with no default model starts with nothing chosen, and **Start work** waits until you pick one. **Reasoning** appears beside it for a model that has reasoning levels, starts at the project's level or the model's own, and offers only the levels that model supports. Neither field is shown when you pick an existing thread under **Thread**, because that thread already has its model.

**Title** is the page's title. Leave it empty and the page takes the ask's first line, shown greyed in the field. **Branch** follows the title until you change it.

![Start work on ombud.io with T3 Code selected under Agent: the Environment, Thread and Project pickers, the Model picker (a native dropdown, shown closed) and Reasoning picker beside it, the Ask editor with a few lines written, Start from set to main, the Branch field holding the name made from the ask, and the Start work button](https://agent-assets.infrawrench.com/docs-screenshots/ombud/collaboration/agents/start-work-t3.png)

With **Another agent**, the page shows how to install the forge's [MCP server](../collaboration/agents-and-mcp) in Claude Code, Codex and Cursor, each with a copy button, and there is nothing to submit. Ask the agent for the change in its own session. It creates the branch and its page with its `start_work` tool.

![Start work on ombud.io with Another agent selected under Agent: the Claude Code command, the two Codex commands and the Cursor mcp.json block, each with a copy button, the line about start_work, and no ask box or Start work button](https://agent-assets.infrawrench.com/docs-screenshots/ombud/collaboration/agents/start-work-other-agent.png)

Start work does not start an [agent session](https://infrawrench.com/docs/features/agents#work-on-a-branch-from-gitinfrawrenchcom) in the Infrawrench app.

## Start work on an issue

An open issue has a **Start work** button beside its title for anyone who can push to the repository. It opens the fields of the Start work page in a dialog, without the ask: the agent and, for **T3 Code**, the environment, thread, project and model, then the title, the branch to start from and the branch's name. **Title** starts as the issue's title and you can change it. **Branch** follows the title until you change it.

The issue is the ask. The branch page's description is the issue's description followed by `Closes #<number>.`, so merging the page closes the issue ([Link a branch to an issue](../collaboration/branches#link-a-branch-to-an-issue)). The issue's timeline links to the new page, and the issue shows the branch above its description, with **View branch** in place of **Start work** while the branch is open. The button is not shown on a closed issue.

![An open issue on ombud.io with the Start work dialog open over it: T3 Code selected under Agent, the Environment and Model pickers, the Title field holding the issue's title, Start from set to main, the Branch field holding the name made from the title, and the Start work button](https://agent-assets.infrawrench.com/docs-screenshots/ombud/collaboration/agents/issue-start-work-dialog.png)

With **Another agent**, the dialog shows how to install the MCP server, and the agent starts the work itself with `start_work`, given the issue's number as `issue`.

## Send an instruction

On a branch's page, send the agent a review comment, a finding, or a note of your own. What the agent is told is fixed when you send it: the comment thread or the finding as it read then, with your words after it.

An instruction is **queued** until it reaches the agent, **delivered** once it has, and **answered** when the agent says which version answers it. That version shows "answered" beside the instruction, and a review comment you sent shows the same on its thread. You can **withdraw** an instruction until a version answers it.

- A **T3 Code** thread gets the instruction as a message straight away. If the environment is asleep, the instruction stays queued and is sent when it is back. Until then the **Agent** panel says the last instruction did not reach the thread, with the reason.
- An **Infrawrench** agent and **any other agent** read their instructions themselves, through the forge's API or MCP server, and mark them delivered.

Sending and withdrawing an instruction need write access to the repository.

## Connect a T3 Code environment

[T3 Code](https://github.com/pingdotgg/t3code) runs agents in environments on your own machines. To let ombud.io start threads in one and send them instructions, connect it under **Settings > T3 Code**.

![Settings > T3 Code on ombud.io: three environments in a list, one Connected with a "T3 Connect" badge and its sign-in date, one "Sign-in ended" with its last error in red and a "Sign in again" button, one "Not signed in"](https://agent-assets.infrawrench.com/docs-screenshots/ombud/collaboration/agents/settings-t3-list.png)

1. In T3 Code, open **Settings > Sharing & access**, sign in and turn on **T3 Connect**. On a headless host, run `t3 connect`.
2. Still in T3 Code, open **Settings > Environments**, open the environment's menu and choose **Copy MCP URL**.
3. On ombud.io, open **Settings > T3 Code** and click **Add environment**. **T3 Connect** is already selected.
4. Give the environment a name and paste the MCP URL.
5. Click **Add and sign in**. You are sent to T3 Code's approval page, where you approve ombud.io with your T3 Connect account, then back.

![The Add environment form on Settings > T3 Code with "T3 Connect" selected under "Connect through": a Name field, an MCP URL field holding a T3 Connect address ending in /mcp, the hint under it, and the Add and sign in button](https://agent-assets.infrawrench.com/docs-screenshots/ombud/collaboration/agents/settings-t3-add-connect.png)

ombud.io connects to the environment's own T3 Connect address. It does not sign in to your T3 Connect account and cannot see your other environments, so each one you want to use is added the same way.

### Use an address instead

If the environment is published some other way, for example behind your own reverse proxy, choose **Use an address** in the form and type its address.

![The Add environment form on Settings > T3 Code with "Use an address" selected: a Name field, an Address field holding an https address, and the Add and sign in button](https://agent-assets.infrawrench.com/docs-screenshots/ombud/collaboration/agents/settings-t3-add-address.png)

The address has to be `https` and reachable from the internet. An environment on `localhost`, on your local network or on a tailnet cannot be reached, because ombud.io connects to it from its own servers. Use T3 Connect for those.

### What to approve in T3 Code

T3 Code asks which access to give ombud.io. What works at each level:

| T3 Code access                      | Listing threads | Launching threads and sending instructions | Cloning a repository the environment does not have |
| ----------------------------------- | --------------- | ------------------------------------------ | -------------------------------------------------- |
| Read only                           | Yes             | No                                         | No                                                 |
| Supervised, Auto-accept edits, Auto | Yes             | Yes                                        | No                                                 |
| Full access                         | Yes             | Yes                                        | Yes                                                |

Without full access, add the repository as a project in T3 Code yourself first. The forge finds it by its remote address.

### What happens when work starts in T3 Code

- If the environment has no project for the repository, the forge has T3 Code clone it to `~/infrawrench-git/<owner>/<repository>` and register it.
- A thread is launched on a new worktree for the branch, with the model and reasoning level you chose. Its first message is the ask, the branch to push to, and how to record its work for the reviewers. The branch page's **Agent** panel names the model the thread runs.
- The thread pushes with the Git credentials already on that machine. ombud.io sends no credentials to T3 Code. Make sure the machine can push to the repository, with an [SSH key or an access token](../getting-started/get-started).
- The branch's page opens at once. Until the thread exists, the **Agent** panel says **Starting the thread**, and the page updates by itself when it has started. Starting can take a minute or two while T3 Code makes the worktree.
- If the environment cannot list its threads, **Thread** says why and the work starts on a new thread. If your environments cannot be listed, the page says so with **Retry**.
- If T3 Code refuses the launch, the branch and its page are kept. The **Agent** panel says **The thread did not start** with T3 Code's own reason, instead of a state such as **Idle**, which is only shown for a thread that exists. Fix what the reason names, pick a model and click **Try again**: the same ask is sent again, and if the first attempt did make a thread after all, that thread is found rather than a second one started. Only the person who connected the environment sees **Try again**, since the environment is theirs.
- A thread started without a model chosen (through the API, or by trying again on a branch from before the model picker) runs the project's default model. If the project has none, ombud.io picks one: a Claude model when the environment offers one, otherwise the first model of the first provider. The **Agent** panel then shows the model with **picked automatically**.

### When the branch is merged

Once a branch page whose agent is a T3 Code thread is merged, ombud.io settles the thread in T3 Code, so finished work leaves your list of active threads. That happens however the page was merged: with **Merge**, or by a push that brought its changes into the base branch. The thread is kept, and you can unsettle it in T3 Code to carry on with it.

The merge never waits on T3 Code. If the environment does not answer, settling is tried a few more times over the next ten to fifteen minutes, then the thread is left as it is. With read-only access, or if the thread was deleted in T3 Code, nothing is changed.

### Connect T3 Code to an existing branch

A branch page with no agent has **Connect T3 Code** in its **Agent** panel for anyone who can push to the repository. Pick the environment, then a **New thread** or a thread that is already running, and for a new thread the model. A new thread starts with the page's description as its ask, on a worktree for the branch, exactly as if the work had been started in T3 Code. A running thread is named as the agent and gets reviewers' instructions from then on. To switch agents, click **Disconnect** first.

![The Agent panel on a branch page with no agent: "No agent connected", Connect T3 Code opened with the Environment, Thread, Model and Reasoning pickers and a Connect button, and "Connect one over MCP" under it](https://agent-assets.infrawrench.com/docs-screenshots/ombud/collaboration/agents/branch-agent-panel-unconnected.png)

![The Agent panel on a branch page after a failed launch: the agent's name with "T3 Code" beside it, "The thread did not start" in red, T3 Code's reason under it, a Model picker, a Reasoning picker and a Try again button](https://agent-assets.infrawrench.com/docs-screenshots/ombud/collaboration/agents/branch-agent-panel-failed.png)

### How the thread records its work

The thread's first message tells the agent to record its trace as it works: the ask as it understood it, each step, each decision with its reason and what it ruled out, evidence (the command, its exit code and the output that shows the result), doubts and notes, each pointing at the code it is about. When the change can be seen, it tells the agent to show it: to take screenshots and recordings with T3 Code's own preview tools, or write an HTML preview, and put them in the branch's [preview carousel](../collaboration/branches#previews) with alt text for each. An HTML preview is drawn with the same [theme variables](../collaboration/agents-and-mcp#the-theme-an-html-document-is-drawn-with) T3 Code gives a page, so a page the agent has already shown in the thread can go on the branch's page as it is. It also tells the agent to mark a reviewer's instruction delivered when it takes it on and answered before the push that answers it, how to report findings if it is asked to review, and the [note commands](../collaboration/branches#notes-from-ci) for a CI job it writes. An instruction sent to the thread repeats the part about marking it.

The agent does this through the forge's MCP server, with a token it asks for itself. The thread runs a command that hands the access token in the machine's Git credential helper to ombud.io and gets back a token for that one branch:

| The branch token can                                               | It cannot                                             |
| ------------------------------------------------------------------ | ----------------------------------------------------- |
| Record the branch's trace and its previews, and attach files       | Clone, fetch or push                                  |
| List the branch's instructions and mark them delivered or answered | Send or withdraw an instruction, or dismiss a finding |
| List and report findings on the branch                             | Reach another branch or another repository            |
|                                                                    | Read or change anything else, settings included       |

It lasts six hours. The agent keeps it in a file inside the worktree's Git directory, which is never committed or pushed, and asks again when it runs out. ombud.io never sends a token to T3 Code, so none appears in the thread's messages.

For this to work the machine needs an [access token](../getting-started/get-started) with the `repo:write` scope stored for `https://ombud.io` in its Git credential helper. A machine that pushes over SSH only has none: there the agent says so and carries on, and you can sign the `infrawrench-git` MCP server in yourself from the thread (T3 Code shows a **Sign in** notice for it).

### Sign-ins

A sign-in to an environment lasts thirty days. After that the environment shows **Sign-in ended**: click **Sign in again**. ombud.io stores the sign-in encrypted and never shows it.

**Remove** forgets the environment and its sign-in on ombud.io. T3 Code keeps listing the sign-in until you remove ombud.io there too. Branches whose threads ran in a removed environment stop being sent instructions; the agent can still read them itself.
