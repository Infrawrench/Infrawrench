const assert = require("node:assert/strict");
const fixture = require("./access-settings-fixture.cjs");
const compare = require("./access-settings-replay.cjs");

module.exports = () => {
  let active = false;
  const { route, fail, reads, writes, hold, resume, pending } = fixture();
  const latest = (method, path, body = null) =>
    assert.deepEqual(writes.at(-1), { method, path, body });
  async function replay(evaluate, waitFor, debug, page) {
    const { atSize, pointerClick } = require("./web-input.cjs")(evaluate, debug);
    const { run, field, press, check, wait, delay } = require("./ui-replay.cjs")(
      evaluate,
      "access-settings",
    );
    const value = (id) => run((id) => document.getElementById(id)?.value, id);
    const checked = (id) => run((id) => document.getElementById(id)?.checked, id);
    const centered = async () => {
      const offset = await run(() => {
        const card = document.querySelector('[role="dialog"] > div').getBoundingClientRect();
        return Math.max(
          Math.abs(card.x + card.width / 2 - innerWidth / 2),
          Math.abs(card.y + card.height / 2 - innerHeight / 2),
        );
      });
      assert.ok(offset < 3, "Dialog is displaced from the window center by " + offset + "px");
    };
    // Inspect these synthetic values inside the disposable page. Never write
    // a recording to Downloads or replace the user's clipboard.
    const copied = async (button, expected) => {
      await run(() => {
        document.execCommand = (action) => {
          if (action !== "copy") return false;
          window.fixtureCopy = document.activeElement.value;
          return true;
        };
      });
      try {
        await press(button);
        assert.equal(await run(() => window.fixtureCopy), expected);
      } finally {
        await run(() => {
          delete document.execCommand;
          delete window.fixtureCopy;
        });
      }
    };
    const downloaded = async () => {
      await run(() => {
        const click = HTMLAnchorElement.prototype.click;
        const create = URL.createObjectURL;
        window.endCapture = () => {
          HTMLAnchorElement.prototype.click = click;
          URL.createObjectURL = create;
          delete window.fixtureFile;
          delete window.fixtureBlob;
          delete window.endCapture;
        };
        URL.createObjectURL = (blob) => {
          window.fixtureBlob = blob;
          return create(blob);
        };
        HTMLAnchorElement.prototype.click = function () {
          window.fixtureFile = this.download;
        };
      });
      try {
        await press("download .cast");
        await waitFor("!!window.fixtureFile", "Recording export");
        assert.equal(
          await run(() => window.fixtureFile),
          "ssh-2026-12-01T10-00-00Z-ops-at-build.example.invalid.cast",
        );
        const contents = await evaluate("window.fixtureBlob.text()");
        assert.ok(contents.includes("Build finished"));
        assert.ok(contents.includes("annotation"));
      } finally {
        await run(() => window.endCapture());
      }
    };
    const retention = async (v) => {
      await run(() => document.getElementById("recording-retention").focus());
      await field("recording-retention", v);
      await run(() => document.getElementById("recording-retention").blur());
      await delay(150);
    };
    active = true;
    try {
      await evaluate(
        '[...document.querySelectorAll("button")].findLast(el=>el.innerText.trim()==="Settings").click()',
      );
      await waitFor("document.body.innerText.includes('Trusted SSH Hosts')", "Settings navigation");
      fail("GET /ssh-host-keys", "Could not read pins");
      await press("Trusted SSH Hosts");
      await check("pin-error", "Could not read pins");
      assert.equal(reads.filter((url) => url === "/ssh-host-keys").length, 1);
      await press("Retry");
      await compare(evaluate, "settings-ssh-host-keys");
      await centered();
      await check("pin-review", "build.example.invalid:2222");
      await press("Cancel");
      assert.equal(writes.length, 0);
      await copied("Copy fingerprint", "SHA256:FixtureOnly");
      await press("Revoke");
      fail("DELETE /ssh-host-keys/pin%2Fexample", "Could not revoke pin");
      await press("Revoke pin");
      await check("pin-retry", "Could not revoke pin");
      await press("Revoke pin");
      latest("DELETE", "/ssh-host-keys/pin%2Fexample");
      await check("pins-empty", "No SSH hosts trusted yet", "SHA256:FixtureOnly");

      await press("Bastions");
      await check("agents", "Test gateway");
      await compare(evaluate, "settings-bastions");
      await centered();
      await field("bastion-name", "  ");
      await press("Create bastion");
      await check("name", "Name is required");
      assert.equal(writes.length, 2);
      await field("bastion-name", '  Build "gateway"  ');
      fail("POST /bastions", "Registration failed");
      await press("Create bastion");
      await check("agent-retry", "Registration failed");
      assert.equal(await value("bastion-name"), '  Build "gateway"  ');
      await press("Create bastion");
      latest("POST", "/bastions", { name: 'Build "gateway"' });
      await check("agent-created", "Copy command to clipboard");
      const command = await value("bastion-command");
      assert.match(command, /BASTION_TOKEN=iwb_fixture_only/);
      assert.ok(command.includes("wss://app.infrawrench.com/api/bastions/agent"));
      await copied("Copy command to clipboard", command);
      await press("Close");
      await check("agent-pending", "Awaiting first connect", "Copy command to clipboard");
      assert.equal(await value("bastion-command"), undefined);
      assert.equal(
        await evaluate('JSON.stringify(localStorage).includes("iwb_fixture_only")'),
        false,
      );
      await press("Revoke");
      await check("review", "direct egress");
      await press("Cancel");
      assert.equal(writes.length, 4);
      await press("Revoke");
      await press("Revoke");
      latest("DELETE", "/bastions/new%2Froute");
      await check("agent-revoked", "Test gateway", "Awaiting first connect");

      await press("Audit Log");
      await check("audit-pages", "26 events");
      await press("Next");
      await check("audit-next", "Invited member");
      assert.ok(reads.includes("/audit-logs?page=2&pageSize=25"));
      await press("Previous");
      await check("audit-first", "Owned by Casey");
      await run(() => document.querySelector('button[title="Show only this API key"]').click());
      await check("audit-deleted-key", "Deleted key", "26 events");
      assert.equal(await value("audit-api-key-filter"), "deleted/key");
      assert.ok(reads.includes("/audit-logs?page=1&pageSize=25&apiKeyId=deleted%2Fkey"));
      await field("Filter by API key", "metrics");
      await check("audit-key", "Release metrics", "Deleted key");
      await field("Filter by type", "member");
      await check("audit-filter", "No audit events found.");
      assert.ok(
        reads.includes("/audit-logs?page=1&pageSize=25&entityType=member&apiKeyId=metrics"),
      );
      await field("Filter by API key", "");
      await check("audit-clear", "Invited member");

      hold("/audit-logs?page=1&pageSize=25&entityType=resource");
      await field("Filter by type", "resource");
      await wait("Pending audit page", pending);
      await field("Filter by type", "member");
      await check("latest-filter", "Invited member");
      resume();
      await delay(150);
      await check("stale-page-ignored", "Invited member", "Owned by Casey");

      await press("Session Recordings");
      await check("recordings", "ops@build.example.invalid");
      await check("summary", "1 recording stored");
      assert.ok(await run(() => document.getElementById("recording-input").disabled));
      for (const url of ["/session-recordings", "/session-recordings/settings"]) {
        assert.equal(reads.filter((request) => request === url).length, 1);
      }
      const n = writes.length;
      await retention("3651");
      assert.equal(await value("recording-retention"), "30");
      assert.equal(writes.length, n);
      await retention("45");
      latest("PUT", "/session-recordings/settings", { retentionDays: 45 });
      fail("PUT /session-recordings/settings", "Policy rejected");
      await field("recording-enabled");
      await check("rollback", "Policy rejected");
      assert.equal(await checked("recording-enabled"), false);
      await field("recording-enabled");
      latest("PUT", "/session-recordings/settings", { enabled: true });
      assert.equal(await checked("recording-enabled"), true);
      await field("Filter by status", "abandoned");
      await check("filter", "No sessions recorded yet.");
      assert.ok(reads.includes("/session-recordings?status=abandoned"));
      await field("Filter by status", "complete");
      await check("session", "1 jump host");
      const path = "/session-recordings/tape%2Fexample/cast";
      assert.equal(reads.includes(path), false);
      await press("Watch");
      await check("viewer", "5 events");
      await wait("Terminal ready", () =>
        run(() => document.getElementById("recording-position")?.disabled === false),
      );
      const terminal = page.mainFrame.framesInSubtree.find((frame) =>
        frame.url.endsWith("/pog-terminal.html"),
      );
      assert.ok(terminal);
      const screen = () =>
        terminal.executeJavaScript("document.querySelector('.xterm-rows')?.innerText ?? ''");
      // xterm skips painting while the entire recording is below the fold.
      await run(() => {
        document.getElementById("recording-position").scrollIntoView({ block: "center" });
      });
      await wait("First frame", async () => (await screen()).includes("Start"));
      // The recording is drawn in a fixed iframe outside the settings scroller.
      // Scroll its top under the tab bar without resizing or reloading the grid.
      await atSize(1140, 436, async () => {
        await run(() => {
          document.getElementById("recording-position").scrollIntoView({ block: "start" });
        });
        await wait("Recording clipped below the workspace tabs", () =>
          run(() => {
            const tabs = document.querySelector('[aria-label="Workspace tabs"]');
            const frame = document.querySelector("iframe");
            const rect = frame.getBoundingClientRect();
            const x = rect.left + rect.width / 2;
            const y = tabs.getBoundingClientRect().bottom;
            return (
              rect.top < y - 5 &&
              tabs.contains(document.elementFromPoint(x, y - 5)) &&
              document.elementFromPoint(x, y + 5) === frame
            );
          }),
        );
      });
      await atSize(805, 675, async () => {
        const { button } = require("./web-cards.cjs")(evaluate, waitFor);
        await run(() => {
          document.getElementById("recording-position").scrollIntoView({ block: "center" });
        });
        await pointerClick(button("2×"), "Playback speed");
        await waitFor(`${button("2×")}.ariaPressed === "true"`, "Playback speed selection");
      });
      await press("Play");
      await check("playing", "Pause");
      await press("Pause");
      await field("Playback position", "6");
      await wait("Seek forward", async () => (await screen()).includes("Build finished"));
      await field("Playback position", "1");
      await wait("Seek backward", async () => !(await screen()).includes("Build finished"));
      await field("Playback position", "12");
      await check("end", "Replay");
      await press("Replay");
      await check("restart", "Pause");
      await press("Pause");
      await downloaded();
      assert.ok(reads.includes(path + "?download=1"));
      await press("Close");
      await waitFor('!document.querySelector("iframe")', "Terminal disposed");
      assert.equal(reads.filter((uri) => uri === path).length, 1);
      hold(path);
      await press("Watch");
      await wait("Pending cast", pending);
      await press("Close");
      resume();
      await delay(180);
      await check("late-cast-ignored", "Watch", "5 events");
      assert.equal(await run(() => document.querySelector("iframe") === null), true);
      fail("DELETE /session-recordings/tape%2Fexample", "Could not delete this session");
      await press("Delete");
      await check("delete-retry", "Could not delete this session");
      await check("session-kept", "ops@build.example.invalid");
      await press("Delete");
      latest("DELETE", "/session-recordings/tape%2Fexample");
      await check("deleted", "0 recordings stored", "ops@build.example.invalid");
      await press("Home");
      console.log(
        "Audit filters, bastion enrollment, host revocation, recording policy and read-only playback passed",
      );
    } finally {
      resume();
      active = false;
    }
  }
  return { route: (req) => (active ? route(req) : undefined), replay };
};
