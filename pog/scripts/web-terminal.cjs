const assert = require("node:assert/strict");

module.exports = () => {
  let active = false;
  let tickets = 0;
  const trusted = [];
  const db = require("./tools.json");
  const prefix = "/api/org/green";
  async function route(req) {
    if (!active) return;
    const url = new URL(req.url);
    if (!url.pathname.startsWith(prefix + "/")) return;
    const path = url.pathname.slice(prefix.length);
    if (req.method === "GET" && path.startsWith("/agents/")) return Response.json(db[path] ?? []);
    if (req.method === "POST" && path === "/agents/sessions/agent-1/open") {
      return Response.json({
        command: "agent connect",
        cwd: "/code/One Two",
        sshKeyId: "agent-key",
        sshKeyName: "managed",
      });
    }
    if (path === "/resources/ssh-install/accounts") return Response.json([]);
    if (path === "/accounts/acct-aws/detail")
      return Response.json({ account: { id: "acct-aws", pluginId: "aws", displayName: "AWS" } });
    if (path === "/resources/aws/ec2/detail" && url.searchParams.get("resourceId") === "vm-1") {
      return Response.json({
        accountId: "acct-aws",
        pluginId: "aws",
        resourceId: "vm-1",
        resourceTypeId: "ec2",
        sshHost: "test.invalid",
        defaultSshUsername: "ops",
        resourceDisplayName: "Example VM",
        detailSchema: {},
      });
    }
    if (req.method === "POST" && path === "/ws-token")
      return Response.json({ token: "fixture-" + ++tickets });
    if (req.method === "POST" && path === "/ssh-host-keys/trust") {
      trusted.push(await req.json());
      return Response.json({ ok: true });
    }
  }
  async function replay(evaluate, wait, debug, page) {
    const { atSize, pointerClick } = require("./web-input.cjs")(evaluate, debug);
    const { button, click } = require("./web-cards.cjs")(evaluate, wait);
    const answer = (label) =>
      pointerClick(button(label, "document.querySelector('[role=alertdialog]')"), label);
    active = true;
    if (!(await evaluate("!!" + button("Agents")))) await click("Automation");
    await click("Agents");
    await wait("document.body.innerText.includes('Invoice retry')", "agent to open");
    await click("Open");
    const title = "codex · Invoice retry";
    await wait(
      "document.querySelector('iframe')?.title==='SSH terminal for ops@test.invalid'||!!document.querySelector('iframe')",
      "terminal mount",
    );
    await wait("document.body.innerText.includes('SHA256:DEMO')", "host key confirmation");
    assert.equal(tickets, 1);
    assert.equal(await evaluate("document.querySelector('iframe').hidden"), true);
    assert.equal(
      await evaluate(
        "location.href.includes('connect')||JSON.stringify(localStorage).includes('agent connect')",
      ),
      false,
    );
    await answer("Trust and continue");
    await wait(
      "document.querySelector('[role=application] [role=status]')?.textContent==='Connected'",
      "live SSH session",
    );
    assert.deepEqual(trusted, [{ host: "test.invalid", port: 22, fingerprint: "SHA256:DEMO" }]);
    assert.equal(tickets, 2);
    await wait(
      "document.querySelector('iframe')?.offsetWidth>600",
      "terminal visible after host verification",
    ).catch(async (error) => {
      console.error(
        await evaluate(
          "Array.from(document.querySelectorAll('iframe,[role=application],.right-2')).map(e=>[e.tagName,e.hidden,e.className,e.offsetWidth,e.offsetHeight,e.parentElement?.className])",
        ),
      );
      throw error;
    });
    const frame = await evaluate(
      `(()=>{const el=document.querySelector("iframe");return [el.title,el.sandbox.value,el.offsetWidth,el.offsetHeight]})()`,
    );
    assert.match(frame[0], /ops@test\.invalid/);
    assert.equal(frame[1], "allow-scripts");
    assert.ok(frame[2] > 600 && frame[3] > 350, "terminal dimensions " + frame);
    const terminal = page.mainFrame.framesInSubtree.find((f) =>
      f.url.endsWith("/pog-terminal.html"),
    );
    assert.ok(terminal, "sandboxed renderer frame");
    const screen = async (text) => {
      let value = "";
      for (let i = 0; i < 80; i++) {
        value =
          (await terminal.executeJavaScript("document.querySelector('.xterm-rows')?.innerText")) ??
          "";
        if (value.includes(text)) return;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      throw new Error("Missing " + text + " on terminal screen " + value.slice(0, 320));
    };
    await screen("Agent connected");
    await terminal.executeJavaScript("document.querySelector('textarea').focus()");
    await terminal.executeJavaScript(`{
      const data=new DataTransfer();
      data.setData("text/plain","hello π");
      document.querySelector("textarea").dispatchEvent(new ClipboardEvent("paste",{clipboardData:data,bubbles:true,cancelable:true}));
    }`);
    await screen("echo hello π");
    await evaluate("document.querySelector('[role=tab][aria-selected=false]').click()");
    await wait("document.querySelector('iframe')?.hidden", "hidden SSH tab");
    await click(title);
    await wait("document.querySelector('iframe')?.hidden===false", "restored terminal");
    await screen("Agent connected");
    await screen("echo hello π");
    assert.equal(tickets, 2);
    await click("Close tab " + title);
    await wait("!document.querySelector('iframe')", "terminal cleanup");
    await click("Open");
    await wait("document.body.innerText.includes('SHA256:CHANGED')", "changed host key");
    await atSize(578, 430, async () => {
      assert.ok(
        await evaluate(`(() => {
        const prompt = document.querySelector('[role="alertdialog"]');
        return prompt.scrollWidth === prompt.clientWidth;
      })()`),
        "The full fingerprint must fit in the prompt",
      );
      await answer("Reject");
    });
    await wait(
      "document.querySelector('[role=application] [role=status]')?.textContent.includes('not accepted')",
      "host key rejection",
    );
    assert.equal(tickets, 3, "Reject must not request another ticket");
    assert.equal(trusted.length, 1, "Reject must not replace the stored key");
    await click("Close tab " + title);
    await wait("!document.querySelector('iframe')", "rejected terminal cleanup");
    active = false;
    console.log(
      "Agent terminal opens in a sandbox, verifies the host, sends a launch and keystrokes, survives tab switches and closes",
    );
  }
  return { replay, route };
};

// Resource shells have scrollback. Agent sessions deliberately do not.
module.exports.checkShell = async (evaluate, wait, page) => {
  const { pointerClick } = require("./web-input.cjs")(evaluate, page.debugger);
  const { button } = require("./web-cards.cjs")(evaluate, wait);
  const ui = require("./ui-replay.cjs")(evaluate, "resource-shell");
  await wait(
    "document.querySelector('[role=application] [role=status]')?.textContent === 'Connected'",
    "Connected resource console",
  );
  const frame = page.mainFrame.framesInSubtree.find((f) => f.url.endsWith("/pog-terminal.html"));
  assert.ok(frame);
  const screen = () => frame.executeJavaScript("document.querySelector('.xterm-rows').innerText");
  await ui.wait("Latest shell output", async () => (await screen()).includes("Last line"));
  await ui.wait("Scrollback ready", () =>
    frame.executeJavaScript(`(() => {
    const viewport = document.querySelector(".xterm-viewport");
    return viewport.scrollTop > 0 && viewport.scrollTop + viewport.clientHeight >= viewport.scrollHeight - 1;
  })()`),
  );
  const track = await frame.executeJavaScript(`(() => {
    const style = getComputedStyle(document.querySelector(".xterm-viewport"));
    return { width: style.scrollbarWidth, color: style.scrollbarColor };
  })()`);
  assert.equal(track.width, "thin");
  assert.match(track.color, /rgba\(0, 0, 0, 0\)$/);
  const center = await evaluate(`(() => {
    const box = document.querySelector("iframe").getBoundingClientRect();
    return {x: box.left + box.width / 2, y: box.top + box.height / 2};
  })()`);
  await page.debugger.sendCommand("Input.dispatchMouseEvent", {
    type: "mouseWheel",
    ...center,
    deltaX: 0,
    deltaY: -5000,
  });
  await ui.wait("Earlier shell output", async () => (await screen()).includes("First line"));
  await pointerClick(button("Share"), "Share console");
  const dialog = "document.querySelector('[aria-label=\"Share this console\"]')";
  await wait(`${dialog} && document.querySelector('iframe').hidden`, "Share panel above the shell");
  await pointerClick(button("Close", dialog), "Close sharing");
  await wait("document.querySelector('iframe')?.hidden === false", "Restored shell");
  await ui.wait("Restored scroll position", async () => (await screen()).includes("First line"));
};

// Loaded only by the offline Electron test session, inside the compiled
// channel worker. No replacement of app handlers, WASM or the xterm renderer.
module.exports.gateway =
  "self.WebSocket=" +
  class Gateway {
    addEventListener(type, callback) {
      this["on" + type] = callback;
    }
    bufferedAmount = 0;
    readyState = 0;
    constructor(url) {
      this.ticket = new URL(url).searchParams.get("token");
      queueMicrotask(() => {
        this.readyState = 1;
        this.onopen();
      });
    }
    close() {
      this.readyState = 3;
      this.onclose();
    }
    emit(data) {
      this.onmessage({ data: JSON.stringify(data) });
    }
    fail() {
      this.emit({ type: "ssh:error", error: "Bad gateway handshake" });
    }
    send(line) {
      const msg = JSON.parse(line);
      if (msg.type === "ssh:open") {
        if (this.ticket === "resource-shell") {
          if (msg.sshHost !== "test.invalid" || msg.sshKeyId !== "review-key") return this.fail();
          this.emit({ type: "ssh:connected", liveConsoleId: "fixture-shell" });
          return this.emit({
            type: "ssh:data",
            data: btoa("First line\r\n" + "History\r\n".repeat(160) + "Last line"),
          });
        }
        if (
          msg.sshKeyId !== "agent-key" ||
          msg.accountId !== "acct-aws" ||
          msg.resourceId !== "vm-1" ||
          msg.sshHost !== "test.invalid" ||
          msg.sshUsername !== "ops" ||
          !msg.cols ||
          !msg.rows ||
          msg.command
        )
          return this.fail();
        if (this.ticket === "fixture-1" || this.ticket === "fixture-3")
          return this.emit({
            type: "ssh:error",
            code: "ssh_host_key_trust_required",
            host: msg.sshHost,
            port: 22,
            presentedFingerprint:
              this.ticket === "fixture-1" ? "SHA256:DEMO" : "SHA256:CHANGED" + "a".repeat(36),
            storedFingerprint: this.ticket === "fixture-3" ? "SHA256:DEMO" : null,
          });
        if (this.ticket !== "fixture-2") return this.fail();
        return this.emit({ type: "ssh:connected" });
      }
      if (msg.type === "ssh:data") {
        const text = new TextDecoder().decode(
          Uint8Array.from(atob(msg.data), (c) => c.charCodeAt(0)),
        );
        if (!this.launched && text !== "cd '/code/One Two' && agent connect\n") return this.fail();
        const result = this.launched ? "echo " + text : "\x1b[32mAgent connected\x1b[0m\r\n";
        this.launched = true;
        this.emit({
          type: "ssh:data",
          data: btoa(String.fromCharCode(...new TextEncoder().encode(result))),
        });
      }
    }
  }.toString() +
  ";";
