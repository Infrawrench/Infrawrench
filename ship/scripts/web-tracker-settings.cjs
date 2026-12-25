const assert = require("node:assert/strict");
const newFixture = require("./tracker-settings-fixture.cjs");
const initialDraft = require("./tracker-settings-replay.cjs");

module.exports = () => {
  let active = false;
  const fixture = newFixture();
  const { fail, hold, resume, pending, writes, reads } = fixture;
  const route = (req) => (active ? fixture.route(req) : undefined);
  const latest = (method, path, body) => assert.deepEqual(writes.at(-1), { method, path, body });
  const count = (path) => reads.filter((p) => p === path).length;
  async function replay(evaluate, waitFor) {
    const { press, field, check, run, wait, delay } = require("./ui-replay.cjs")(
      evaluate,
      "tracker",
    );
    const ready = (id, value) =>
      wait("Picker " + id + " loading", () =>
        run(
          (id, value) => {
            const el = document.getElementById(id);
            return el && !el.disabled && [...el.options].some((option) => option.value === value);
          },
          id,
          value,
        ),
      );
    const value = (id) => run((id) => document.getElementById(id)?.value, id);
    const disabled = (label) =>
      run(
        (label) =>
          [...document.querySelectorAll("button")].find((el) => el.innerText.trim() === label)
            ?.disabled,
        label,
      );
    const absent = (id) => run((id) => !document.getElementById(id), id);
    async function selectedOnFocus(id) {
      await run((id) => document.getElementById(id).focus(), id);
      await wait("Read-only field should select its whole value", () =>
        run((id) => {
          const input = document.getElementById(id);
          return (
            input.readOnly &&
            input.value.length > 0 &&
            input.selectionStart === 0 &&
            input.selectionEnd === input.value.length
          );
        }, id),
      );
    }
    async function externalAction(name, url) {
      // Capture the synchronous action in memory, without opening a browser.
      const calls = await run((label) => {
        const action = [...document.querySelectorAll("button")].find(
          (b) => b.innerText.trim() === label,
        );
        if (!action || action.disabled) throw Error("No enabled control for " + label);
        const original = window.open;
        const calls = [];
        try {
          window.open = (...args) => {
            calls.push(args);
            return null;
          };
          action.click();
          return calls;
        } finally {
          window.open = original;
        }
      }, name);
      assert.deepEqual(calls, [[url, "_blank", "noopener,noreferrer"]]);
    }
    const choose = async (picker, label) => {
      await press(picker);
      const selector = "#" + picker + "-list [role=option]";
      await wait("Option " + label, () =>
        run(
          (selector, label) =>
            [...document.querySelectorAll(selector)].some((el) => el.textContent.trim() === label),
          selector,
          label,
        ),
      );
      await run(
        (selector, label) =>
          [...document.querySelectorAll(selector)]
            .find((el) => el.textContent.trim() === label)
            .click(),
        selector,
        label,
      );
      await delay(100);
      await press(picker);
    };
    const confirmAfterCancel = async (button, question, method, path) => {
      const n = writes.length;
      await press(button);
      await check("confirm", question);
      assert.equal(await run(() => document.activeElement?.innerText), "Cancel");
      await run(() =>
        document.activeElement.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
        ),
      );
      await wait("Escape should close the confirmation", (text) => !text.includes(question));
      assert.equal(writes.length, n);
      await press(button);
      await press("Cancel");
      assert.equal(writes.length, n);
      await press(button);
      await press(button);
      latest(method, path, null);
    };
    const disconnect = async (name) => {
      await confirmAfterCancel(
        "Disconnect",
        "Disconnect " + name + "? Issues already filed keep their links.",
        "DELETE",
        "/" + name.toLowerCase(),
      );
      await check("disconnected", name + " disconnected.", "Live status");
      await check("empty", "Connect " + name + " to start filing findings.");
    };
    const refresh = async (path) => {
      await press("Refresh statuses");
      await check("checked", "Checked 1 issues; 1 changed.");
      await check("links", "Released");
      latest("POST", path + "/links/refresh", null);
    };
    const repo = { installationId: 17, fullName: "example/checkout" };
    const review = { installationId: 18, fullName: "review/catalog" };
    const address = {
      siteUrl: "https://fixture.invalid",
      accountEmail: "reviewer@example.invalid",
    };
    const credential = "fixture-only";
    active = true;
    try {
      await evaluate(
        '[...document.querySelectorAll("button")].findLast(el=>el.innerText.trim()==="Settings").click()',
      );
      await waitFor("document.body.innerText.includes('GitHub Issues')", "Settings menu");
      fail("GET", "/jira", "Cannot read Jira");
      await press("Jira");
      await check("load-failure", "Cannot read Jira");
      await press("Retry");
      await initialDraft(evaluate, "jira");
      await externalAction(
        "Create an API token",
        "https://id.atlassian.com/manage-profile/security",
      );
      fail("POST", "/jira/verify", "Invalid Jira token");
      await press("Verify");
      await check("verify-failure", "Invalid Jira token");
      latest("POST", "/jira/verify", { ...address, apiToken: credential });
      assert.equal(await value("jira-token"), credential);
      await press("Verify");
      await check("verification", "Connected to Jira as Ops reviewer.", "Invalid Jira token");
      fail("PUT", "/jira", "Connection change denied");
      await press("Connect Jira");
      await check("jira-rejected", "Connection change denied");
      assert.equal(await value("jira-token"), credential);
      assert.equal(await value("jira-site"), address.siteUrl);
      hold("/jira");
      await press("Connect Jira");
      await wait("Pending Jira connection", pending);
      assert.equal(await disabled("Saving…"), true);
      assert.equal(await disabled("Verify"), true);
      resume();
      await check("connected", "Jira connection saved.");
      latest("PUT", "/jira", {
        ...address,
        apiToken: credential,
        defaultProjectKey: null,
        defaultIssueTypeId: null,
        acknowledgeOnDone: true,
      });
      assert.equal(await value("jira-token"), "");
      await check("hint", "(stored: …1234)");
      await check("issues", "OPS-1");
      await externalAction("OPS-1", "https://example.invalid/ops/1");
      await press("Verify");
      latest("POST", "/jira/verify", {});
      await ready("jira-project", "OPS");
      hold("/jira/projects/OPS/issue-types");
      await field("Project", "OPS");
      await wait("Pending Jira issue types", pending);
      await field("Project", "SEC");
      await ready("jira-issue-type", "task");
      await field("Issue type", "task");
      resume();
      await delay(200);
      assert.equal(
        await value("jira-issue-type"),
        "task",
        "Stale issue types replaced the selected project",
      );
      await press("Save changes");
      await check("defaults", "Jira connection saved.");
      latest("PUT", "/jira", {
        ...address,
        defaultProjectKey: "SEC",
        defaultIssueTypeId: "task",
        acknowledgeOnDone: true,
      });
      await ready("jira-project", "OPS");
      await field("Project", "OPS");
      await ready("jira-issue-type", "bug");
      assert.equal(
        await value("jira-issue-type"),
        "",
        "Changing projects keeps an invalid issue type",
      );
      await press("Set up webhook");
      await check("manual", "Needs a Jira admin");
      latest("POST", "/jira/webhook", { mode: "auto" });
      assert.equal(await value("issue-webhook-secret"), "synthetic-once");
      await selectedOnFocus("issue-webhook-url");
      await selectedOnFocus("issue-webhook-secret");
      await press("Done");
      assert.ok(await absent("issue-webhook-secret"));
      await confirmAfterCancel(
        "Remove webhook",
        "Remove the status webhook?",
        "DELETE",
        "/jira/webhook",
      );
      await check("removed", "Webhook removed.", "Webhook on");
      await press("Add it by hand");
      await check("manual-again", "Needs a Jira admin");
      latest("POST", "/jira/webhook", { mode: "manual" });
      await press("Done");
      fail("POST", "/jira/links/refresh", "Cannot refresh Jira statuses");
      await press("Refresh statuses");
      await check("refresh-denied", "Cannot refresh Jira statuses");
      await refresh("/jira");
      assert.equal(
        await value("jira-project"),
        "OPS",
        "Refreshing statuses reset the unsaved project",
      );
      hold("/jira/webhook");
      await press("Recreate webhook");
      await wait("Pending webhook recreation", pending);
      await press("Linear");
      await check("other-tracker", "Connect Linear");
      resume();
      await delay(200);
      assert.ok(await absent("issue-webhook-secret"));
      assert.equal(await value("linear-token"), "");
      const previousProjects = count("/jira/projects");
      fail("GET", "/jira/projects", "Cannot list projects");
      fail("GET", "/jira/links", "Cannot read filed issues");
      await press("Jira");
      await check("reopened", "Webhook on", "Needs a Jira admin");
      assert.ok(await absent("issue-webhook-secret"), "A previous webhook secret reappeared");
      await check("failed-links", "Cannot read filed issues");
      await wait("Project list requested", () => count("/jira/projects") > previousProjects);
      assert.ok(await run(() => document.getElementById("jira-project").disabled));
      assert.equal(await disabled("Save changes"), false);
      await press("Retry");
      await check("links-retry", "OPS-1", "Cannot read filed issues");
      await press("Save changes");
      await check("preserve-defaults", "Jira connection saved.");
      latest("PUT", "/jira", {
        ...address,
        defaultProjectKey: "SEC",
        defaultIssueTypeId: "task",
        acknowledgeOnDone: true,
      });
      await ready("jira-project", "SEC");
      assert.equal(await value("jira-project"), "SEC");
      await disconnect("Jira");

      await press("Linear");
      await initialDraft(evaluate, "linear");
      await externalAction("Create an API key", "https://linear.app/settings/account/security");
      await press("Verify");
      await check("verification", "Connected to Linear as engineer@example.invalid.");
      latest("POST", "/linear/verify", { apiKey: credential });
      await press("Connect Linear");
      await check("connected", "Linear connection saved.");
      latest("PUT", "/linear", {
        apiKey: credential,
        defaultTeamId: null,
        acknowledgeOnDone: true,
      });
      assert.equal(await value("linear-token"), "");
      await ready("linear-team", "team-1");
      await check("linear-filed", "ENG-7");
      await externalAction("ENG-7", "https://example.invalid/ops/1");
      await field("Team", "team-1");
      await press("Save changes");
      latest("PUT", "/linear", { defaultTeamId: "team-1", acknowledgeOnDone: true });
      await press("Add it by hand");
      await check("manual", "Signing secret");
      await selectedOnFocus("issue-webhook-url");
      assert.equal(await disabled("Save webhook"), true);
      await field("Signing secret", "  synthetic-signing  ");
      fail("POST", "/linear/webhook", "Signing secret rejected");
      await press("Save webhook");
      await check("retry", "Signing secret rejected");
      await press("Save webhook");
      await check("saved", "Webhook saved.", "Signing secret rejected");
      latest("POST", "/linear/webhook", { mode: "manual", signingSecret: "synthetic-signing" });
      assert.ok(await absent("issue-webhook-secret"));
      await press("Recreate webhook");
      await check("recreated", "Webhook created. Statuses now update live.");
      latest("POST", "/linear/webhook", { mode: "auto" });
      fail("DELETE", "/linear", "Cannot disconnect Linear");
      await press("Disconnect");
      await press("Disconnect");
      await check("disconnect-denied", "Cannot disconnect Linear");
      assert.equal(await value("linear-team"), "team-1");
      await disconnect("Linear");

      await press("GitHub Issues");
      await check("issue-list", "PR #21");
      await ready("github-repo", "17:example/checkout");
      const before = writes.length;
      await field("github-enabled");
      await press("Save changes");
      await check("default-required", "Choose a default repository before enabling");
      await field("github-repo", "17:example/checkout");
      await field("github-resolution", "close");
      await choose("github-labels", "security");
      await choose("github-assignees", "demo");
      await press("Add route");
      await field("github-route-0-kind", "tag");
      await press("Save changes");
      await check("tag-required", "A tag route needs a key");
      await field("github-route-0-key", "env");
      await field("github-route-0-value", "live");
      await field("github-route-0-repo", "18:review/catalog");
      await choose("github-route-0-labels", "operations");
      await press("Add route");
      await field("github-route-1-centre", "data");
      await press("Move down");
      assert.equal(await value("github-route-0-kind"), "cost_centre");
      assert.equal(await value("github-route-1-key"), "env");
      await field("github-pulls");
      await check("permissions", "contents, pull_requests write access");
      const addMap = "Map a Terraform state to a repository";
      await press(addMap);
      await ready("github-source-0-branch", "main");
      await field("github-source-0-branch", "main");
      await field("github-source-0-repo", "18:review/catalog");
      await ready("github-source-0-branch", "stable");
      assert.equal(await value("github-source-0-branch"), "");
      await field("github-source-0-branch", "stable");
      await field("github-source-0-directory", "iac/../prod");
      await press("Save changes");
      await check("unsafe", "Directory paths cannot contain ..");
      await field("github-source-0-directory", "infra/prod");
      await press(addMap);
      assert.equal(await disabled(addMap), true, "Repeated IaC scopes should not be mapped twice");
      const account = await value("github-source-1-scope");
      assert.ok(account);
      await field("github-source-1-scope", "");
      await press("Save changes");
      await check("duplicate", "Each IaC state scope can map to one repository");
      await field("github-source-1-scope", account);
      await field("github-acknowledge");
      assert.equal(writes.length, before, "Invalid GitHub settings were submitted");
      fail("PUT", "/github-issues/settings", "Issue settings rejected");
      await press("Save changes");
      await check("rejected", "Issue settings rejected");
      assert.equal(await value("github-source-0-directory"), "infra/prod");
      await press("Save changes");
      await check("saved", "GitHub issue settings saved.", "Issue settings rejected");
      latest("PUT", "/github-issues/settings", {
        enabled: true,
        defaultRepo: repo,
        labels: ["security"],
        assignees: ["demo"],
        resolveAction: "close",
        pullRequestsEnabled: true,
        acknowledgeOnDone: true,
        routes: [
          { match: { kind: "cost_centre", costCentreId: "data" }, repo, labels: [], assignees: [] },
          {
            match: { kind: "tag", tagKey: "env", tagValue: "live" },
            repo: review,
            labels: ["operations"],
            assignees: [],
          },
        ],
        iacSources: [
          { iacAccountId: null, repo: review, baseBranch: "stable", directory: "infra/prod" },
          { iacAccountId: account, repo, baseBranch: null, directory: "" },
        ],
      });
      await press("Remove");
      await press("Save changes");
      assert.deepEqual(
        writes.at(-1).body.routes.map((row) => row.id),
        ["r1"],
      );
      await refresh("/github-issues");

      await press("Pull Request Checks");
      await initialDraft(evaluate, "pr-checks");
      await ready("pr-checks-repo", "17:example/checkout");
      await field("pr-checks-repo", "17:example/checkout");
      await press("Turn on checks");
      await check("added", "Checks turned on.");
      const added = {
        installationId: 17,
        repo: repo.fullName,
        enabled: true,
        commentEnabled: false,
        costThreshold: null,
        thresholdConclusion: "neutral",
        directories: [],
      };
      latest("POST", "/pr-checks/repositories", added);
      assert.ok(await run(() => document.getElementById("pr-checks-checkout-conclusion").disabled));
      assert.ok(
        !(await run(() =>
          [...document.getElementById("pr-checks-repo").options].some(
            (option) => option.value === "17:example/checkout",
          ),
        )),
      );
      const n = writes.length;
      await field("Cost threshold (per month)", "-1");
      await press("Save");
      await check("negative", "The cost threshold must be zero or more.");
      await field("Cost threshold (per month)", "0");
      await field("Above the threshold, the check is", "failure");
      await field("pr-checks-checkout-comment");
      await field("Only these directories (comma-separated)", "infra/../test");
      await press("Save");
      await check("path", "Directories cannot contain '..'.");
      assert.equal(writes.length, n);
      await field("Only these directories (comma-separated)", " /infra/prod/, //terraform// , ");
      fail("PUT", "/pr-checks/repositories/checkout", "Could not save repository");
      await press("Save");
      await check("save-failure", "Could not save repository");
      await press("Save");
      await check("saved", "Saved example/checkout.");
      latest("PUT", "/pr-checks/repositories/checkout", {
        ...added,
        commentEnabled: true,
        costThreshold: 0,
        thresholdConclusion: "failure",
        directories: ["infra/prod", "terraform"],
      });
      await check("access", "pull_requests write access");
      await field("Pull request number", "2.5");
      await press("Preview");
      await check("positive", "Pick a repository and enter a pull request number.");
      await field("Pull request number", "21");
      fail("POST", "/pr-checks/preview", "Not available for preview");
      await press("Preview");
      await check("failed", "Not available for preview");
      await press("Preview");
      await check("result", "Review deployment", "Not available for preview");
      latest("POST", "/pr-checks/preview", { repositoryId: "checkout", pullNumber: 21 });
      for (const label of [
        "−$12.50",
        "2 dependent services",
        "Missing owner tag",
        "not priced",
        "One file skipped",
      ])
        await wait(label, (text) => text.includes(label));
      const previous = count("/pr-checks/runs");
      await press("Refresh");
      await check("run", "at least +$30.25/month");
      assert.equal(count("/pr-checks/runs"), previous + 1);
      await press("Turn off and remove");
      await check(
        "removed",
        "No repository has pull request checks yet.",
        "Preview a pull request",
      );
      latest("DELETE", "/pr-checks/repositories/checkout", null);
      await wait("Removed checks", (text) => text.includes("No checks have been posted yet."));
      assert.equal(
        await evaluate(
          'JSON.stringify(localStorage).includes("fixture-only")||JSON.stringify(localStorage).includes("synthetic-once")||JSON.stringify(localStorage).includes("synthetic-signing")',
        ),
        false,
      );
      await press("Home");
      console.log(
        "Tracker credentials, webhook setup, stale project response, GitHub routing, IaC mappings and PR checks passed",
      );
    } finally {
      resume();
      active = false;
    }
  }
  return { route, replay };
};
