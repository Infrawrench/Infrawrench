// Run with desktop's Electron binary and a disposable profile.
const { app, nativeTheme } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const out = process.env.PARITY_OUT;
const profile = fs.mkdtempSync(path.join(process.env.HOME, "electron-profile-"));
fs.symlinkSync(path.resolve(process.env.DESKTOP_BUILD), path.join(profile, "out"));
if (JSON.parse(process.env.PARITY_ROUTES)["workflow-pins"]) {
  fs.copyFileSync(path.join(process.env.HOME, "pins.db"), path.join(profile, "infrawrench.db"));
}
app.getAppPath = () => profile;
app.setPath("userData", profile);
app.setPath("sessionData", profile);
app.setAsDefaultProtocolClient = () => false;
const background = process.env.PARITY_BACKGROUND === "1";
if (background && process.platform === "darwin") app.setActivationPolicy("prohibited");
nativeTheme.themeSource = "dark";
async function capture(page, name) {
  const info = await page.executeJavaScript(`({
    route:location.hash, text:document.body.innerText, requests:window.__parityRequests,
    // Capture layout for intrinsic-width tables, including cells with no controls.
    tables:Array.from(document.querySelectorAll("table")).filter(t=>t.getClientRects().length)
      .map(t=>({rect:t.getBoundingClientRect().toJSON(),
        columns:Array.from(t.rows[0]?.cells??[],cell=>cell.getBoundingClientRect().width),
        heights:Array.from(t.rows,row=>row.getBoundingClientRect().height)})),
    controls:Array.from(document.querySelectorAll("button,input,a,select,textarea,[role=button],[role=radio],[role=checkbox],[role=switch],[role=tab],[role=tablist],[role=radiogroup]"))
      .filter(e=>e.getClientRects().length)
      .map(e=>{
        const rect=e.getBoundingClientRect();
        const hit=document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2);
        // A wrapping label's accessible name excludes the control's content.
        // In particular, a select does not announce every option as its name.
        const associated=Array.from(e.labels||[],l=>{
          const clone=l.cloneNode(true);
          clone.querySelectorAll("select,input,textarea,button,[aria-hidden=true]").forEach(child=>child.remove());
          return clone.textContent.trim();
        }).join(" ").trim();
        const ownText=(()=>{
          if (e.localName==="select"||e.localName==="input"||e.localName==="textarea") return "";
          const clone=e.cloneNode(true);
          clone.querySelectorAll("[aria-hidden=true]").forEach(child=>child.remove());
          return (clone.textContent||"").replace(/\s+/g," ").trim();
        })();
        const label=e.ariaLabel||e.title||e.placeholder||ownText||e.innerText||"";
        return {label,rect:rect.toJSON(),className:e.className,
          role:e.getAttribute("role")||e.localName,
          name:e.ariaLabel||associated||ownText||label,
          text:e.localName==="button"||e.localName==="a"?(ownText||e.innerText):"",
          disabled:e.matches(":disabled")||e.ariaDisabled==="true",
          hidden:!hit||!e.contains(hit)||getComputedStyle(e).visibility!=="visible"};
      })
  })`);
  const base = path.join(out, name + ".electron");
  fs.writeFileSync(base + ".json", JSON.stringify(info, null, 2));
  fs.writeFileSync(base + ".png", (await page.capturePage()).toPNG());
  return info;
}

// Chromium paints platform menus and window.confirm outside capturePage.
// Record the real control data and its outcome separately from pixels.
async function selectEvidence(page, key, selector, labels, chosen) {
  const result = await page.executeJavaScript(`(() => {
    const picker = document.querySelector(${JSON.stringify(selector)});
    if (!picker || picker.disabled) throw Error("Missing picker");
    const options = Array.from(picker.options, o => ({label:o.text, value:o.value, disabled:o.disabled}));
    const before = picker.value;
    picker.value = ${JSON.stringify(chosen)};
    picker.dispatchEvent(new Event("change", {bubbles:true}));
    return {route: location.hash, kind:"select", before, options};
  })()`);
  await delay(150);
  result.after = await page.executeJavaScript(
    `document.querySelector(${JSON.stringify(selector)}).value`,
  );
  const assert = require("node:assert/strict");
  assert.deepEqual(
    result.options.map((o) => o.label),
    labels,
  );
  assert.equal(result.options.find((o) => o.value === chosen)?.disabled, false);
  assert.equal(result.after, chosen);
  fs.writeFileSync(path.join(out, key + ".electron-popup.json"), JSON.stringify(result, null, 2));
}

async function pinReplay(page) {
  await loadLocalEditor(page);
  const drive = async () => {
    const button = (text) =>
      Array.from(document.querySelectorAll("button")).find(
        (b) => b.innerText.includes(text) && b.getClientRects().length,
      );
    const row = button("Release counter");
    const home = Array.from(document.querySelectorAll("button")).find(
      (b) => b.innerText.includes("Home") && b.innerText.includes("⊞"),
    );
    if (!row || !home) throw Error("Expected a saved workflow and default dashboard");
    const start = row.getBoundingClientRect(),
      end = home.getBoundingClientRect();
    const pointer = (type, x, y) => {
      document.elementFromPoint(x, y).dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          cancelable: true,
          isPrimary: true,
          button: 0,
          buttons: type === "pointerup" ? 0 : 1,
          clientX: x,
          clientY: y,
          pointerId: 1,
          pointerType: "mouse",
          view: window,
        }),
      );
    };
    const pause = () => new Promise((resolve) => setTimeout(resolve, 90));
    const x = start.x + 60,
      y = start.y + 17,
      left = end.x + 62,
      top = end.y + 12;
    pointer("pointerdown", x, y);
    await pause();
    pointer("pointermove", x - 12, y);
    await pause();
    pointer("pointermove", left + 8, top);
    await pause();
    pointer("pointermove", left, top);
    await pause();
    pointer("pointerup", left, top);
  };
  await page.executeJavaScript("(" + drive.toString() + ")()");
  await delay(600);
  await capture(page, "workflow-pins-dropped");
  await page.executeJavaScript(
    'Array.from(document.querySelectorAll("button")).find(b=>b.innerText.includes("Home") && b.innerText.includes("⊞")).click()',
  );
  await delay(700);
  const card = await capture(page, "workflow-pin");
  if (!card.text.includes("Release counter") || !card.text.includes("never run"))
    throw Error("Electron drop did not create a workflow card");
  const click = async (text) => {
    const drive = (label) =>
      Array.from(document.querySelectorAll("button"))
        .find((b) => b.innerText.trim() === label || b.ariaLabel === label)
        .click();
    await page.executeJavaScript("(" + drive.toString() + ")(" + JSON.stringify(text) + ")");
    await delay(650);
  };
  await click("Run");
  for (let i = 0; i < 25; i++) {
    if (await page.executeJavaScript('document.body.innerText.includes("4 queued")')) break;
    await delay(120);
  }
  const result = await capture(page, "workflow-pin-run");
  if (!result.text.includes("4 queued") || !result.text.includes("no"))
    throw Error("Electron workflow metrics were not refreshed");
  await click("Release counter");
  const pinnedEditor = () =>
    document.querySelector('input[aria-label="Workflow name"]')?.value === "Release counter" &&
    document.body.innerText.includes("Run history") &&
    document.querySelector(".monaco-editor .view-line");
  for (let i = 0; i < 50; i++) {
    if (await page.executeJavaScript("Boolean((" + pinnedEditor.toString() + ")())")) break;
    if (i === 49) throw Error("Opening the pinned workflow did not select its editor");
    await delay(100);
  }
  await capture(page, "workflow-pin-open");
  await page.executeJavaScript(
    'Array.from(document.querySelectorAll("button")).find(b=>b.innerText.includes("Home") && b.innerText.includes("⊞")).click()',
  );
  await delay(600);
  await click("Remove from dashboard");
  const removed = await capture(page, "workflow-pin-removed");
  if (removed.text.includes("Release counter")) throw Error("Electron failed to unpin");
}

async function accountReplay(page, name) {
  async function click(label) {
    const found = await page.executeJavaScript(`(() => {
      const button = Array.from(document.querySelectorAll("button")).find(
        e => e.innerText.trim() === ${JSON.stringify(label)} && !e.disabled && e.getClientRects().length
      );
      button?.click();
      return !!button;
    })()`);
    if (!found) throw Error("Missing account control " + label);
    await delay(500);
  }
  await click("Manage accounts");
  await capture(page, name);
  await click("Add account");
  await capture(page, name + "-plugins");
  async function input(selector, value) {
    const changed = await page.executeJavaScript(`(() => {
      const input = document.querySelector(${JSON.stringify(selector)});
      if (!input) return false;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input,${JSON.stringify(value)});
      input.dispatchEvent(new Event("input", {bubbles:true}));
      return true;
    })()`);
    if (!changed) throw Error("Missing account field " + selector);
    await delay(100);
  }
  await input('[aria-label="Search plugins"]', "no-matching-provider");
  await capture(page, name + "-no-matches");
  await input('[aria-label="Search plugins"]', "Amazon Web");
  await capture(page, name + "-filtered");
  await click("Amazon Web Services");
  await capture(page, name + "-credentials");
  await page.executeJavaScript(
    'document.getElementById("add-account-name").closest(".overflow-y-auto").scrollTop=5000',
  );
  await delay(350);
  await capture(page, name + "-policy");
  await page.executeJavaScript(
    'document.getElementById("add-account-name").closest(".overflow-y-auto").scrollTop=0',
  );
  await input("#add-account-name", "Example account");
  await input("#add-account-field-accessKeyId", "fixture-id");
  await input("#add-account-field-secretAccessKey", "fixture-only");
  await input('[aria-label="Search Home Region"]', "Ohio");
  await capture(page, name + "-region");
  await page.executeJavaScript(`(() => {
    const group = document.getElementById("add-account-name").closest(".overflow-y-auto");
    group.querySelector('[role=option]').click();
    const apps = group.querySelectorAll("fieldset input");
    apps[0].click();
    apps[2].click();
    group.scrollTop = 5000;
  })()`);
  await delay(500);
  await capture(page, name + "-scoped");
  await click("Generate least-privilege AWS IAM policy (JSON)");
  await delay(450);
  await page.executeJavaScript(
    'document.getElementById("add-account-name").closest(".overflow-y-auto").scrollTop=5000',
  );
  await delay(350);
  await capture(page, name + "-template");
  await require("./account-setup-replay.cjs").submit(page, name, capture);
}

async function toggleApps(page) {
  await page.executeJavaScript('location.hash="/settings?section=apps"');
  await delay(850);
  const captureApps = async (key) => {
    const scroll = (end) =>
      page.executeJavaScript(`(() => {
      const apps = [...document.querySelectorAll("button")].find(button => {
        const x = button.getBoundingClientRect().x;
        return x >= 240 && x < 432 && button.innerText.trim() === "Apps";
      });
      for (let el = apps?.parentElement; el; el = el.parentElement) {
        if (el.scrollHeight > el.clientHeight && /auto|scroll/.test(getComputedStyle(el).overflowY)) {
          el.scrollTop = ${end ? "el.scrollHeight" : "0"};
          return el.scrollTop;
        }
      }
      throw Error("Missing settings scroll container");
    })()`);
    await capture(page, key);
    if ((await scroll(true)) <= 0) throw Error("Settings did not scroll");
    await delay(130);
    await capture(page, key + "-end");
    if ((await scroll(false)) !== 0) throw Error("Settings did not return to the top");
    await delay(130);
  };
  await captureApps("settings-enabled");
  const switches = "document.querySelectorAll('[role=\"switch\"]')";
  if ((await page.executeJavaScript(switches + ".length")) !== 6)
    throw Error("Expected six configurable apps");
  for (const turnOn of [false, true]) {
    for (let i = 0; i < 6; i++) {
      const index = turnOn ? 5 - i : i;
      const control = switches + "[" + index + "]";
      await page.executeJavaScript(control + ".click()");
      await delay(360);
      if (
        (await page.executeJavaScript(control + '.getAttribute("aria-checked")')) !== String(turnOn)
      )
        throw Error("Policy change failed for switch " + index);
      if (!turnOn) await captureApps("off-" + index);
    }
    if (!turnOn) {
      await page.executeJavaScript('location.hash="/home"');
      await delay(500);
      await capture(page, "home-disabled");
      await page.executeJavaScript('location.hash="/settings?section=apps"');
      await delay(700);
    }
  }
  await captureApps("apps-restored");
  await require("./app-shortcuts.cjs")(page, capture);
}

async function replay(page) {
  async function snapshot(name) {
    await delay(350);
    const info = await capture(page, name);
    const field = await page.executeJavaScript(`(() => {
      const el = document.activeElement;
      if (!(el instanceof HTMLInputElement) || el.type === "password") return {};
      return { field: el.placeholder, value: el.value, start: el.selectionStart, end: el.selectionEnd };
    })()`);
    Object.assign(info, field);
    fs.writeFileSync(path.join(out, name + ".electron.json"), JSON.stringify(info, null, 2));
    return info;
  }
  await page.executeJavaScript('location.hash="/home"');
  await delay(600);
  await page.executeJavaScript("document.querySelector(\"input[placeholder*='Search']\").focus()");
  await page.insertText("logs");
  await page.executeJavaScript("document.activeElement.select()");
  let selected = await snapshot("selection");
  if (selected.start !== 0 || selected.end !== 4) throw Error("Home selection failed");
  function press(keyCode, modifiers = []) {
    for (const type of ["keyDown", "keyUp"]) page.sendInputEvent({ type, keyCode, modifiers });
  }
  press("Backspace");
  if ((await snapshot("cleared")).value !== "") throw Error("Backspace failed");
  const empty = await snapshot("caret");
  if (empty.start !== 0 || empty.end !== 0) throw Error("Lost caret on deletion");
  await page.insertText("logs");
  const point = await page.executeJavaScript(`(() => {
    const el = document.activeElement;
    const rect = el.getBoundingClientRect();
    return { x: Math.round(rect.left + parseFloat(getComputedStyle(el).paddingLeft)),
      y: Math.round(rect.top + rect.height / 2) };
  })()`);
  page.sendInputEvent({ type: "mouseDown", ...point, button: "left", clickCount: 1 });
  for (let i = 1; i <= 8; ++i)
    page.sendInputEvent({
      type: "mouseMove",
      ...point,
      x: point.x + i * 6,
      modifiers: ["leftButtonDown"],
    });
  page.sendInputEvent({
    type: "mouseUp",
    ...point,
    x: point.x + 48,
    button: "left",
    clickCount: 1,
  });
  const drag = await snapshot("drag-selection");
  if (drag.start !== 0 || drag.end !== 4)
    throw Error("Home drag selected " + drag.start + ":" + drag.end);
  press("Backspace");
  await delay(200);
  await page.executeJavaScript(
    `Array.from(document.querySelectorAll('button,a')).find(e=>e.innerText.startsWith("Infrastructure")&&e.getBoundingClientRect().x>240).click()`,
  );
  await snapshot("opened-infrastructure");
  press("K", ["meta"]);
  await snapshot("palette");
  await page.insertText("logs");
  await snapshot("palette-search");
  press("Enter");
  const result = await snapshot("palette-result");
  if (!result.route.startsWith("#/logs")) throw Error("Logs navigation failed: " + result.route);
}

app.once("browser-window-created", (_, window) => {
  const page = window.webContents;
  page.session.webRequest.onBeforeRequest({ urls: ["https://*/*", "http://*/*"] }, (_, cb) =>
    cb({ cancel: true }),
  );
  if (background) {
    page.setBackgroundThrottling(false);
    window.on("show", () => {
      console.error("Unexpected visible reference window");
      app.exit(1);
    });
  }
  page.on("console-message", (details) => {
    if (details.level === "error") console.error(details.message.slice(0, 1200));
  });
  page.once("did-finish-load", async () => {
    try {
      window.setContentSize(1280, 820);
      await page.executeJavaScript('localStorage.setItem("infrawrench:onboarding-complete","1")');
      const examples = Object.keys(JSON.parse(process.env.PARITY_ROUTES)).some(
        (n) => n.startsWith("org-tool-") || n === "settings-jit-access" || n === "settings-paging",
      );
      const toolResponses = examples ? JSON.stringify(require("./tools.json")) : "";
      if (examples)
        await page.executeJavaScript(
          "sessionStorage.setItem('tool-responses'," + JSON.stringify(toolResponses) + ")",
        );
      page.reload();
      await new Promise((resolve) => page.once("did-finish-load", resolve));
      await delay(1600);
      for (const [name, route] of Object.entries(JSON.parse(process.env.PARITY_ROUTES))) {
        const tree = name === "account-tree" ? require("./account-tree.json") : null;
        const accounts = tree
          ? JSON.stringify(tree["/accounts"])
          : name === "org-tool-account"
            ? JSON.stringify([require("./tools.json")["/accounts/example/detail"].account])
            : name === "org-tool-environments"
              ? JSON.stringify(require("./environment-accounts.json"))
              : name === "org-tool-environment-diff"
                ? JSON.stringify(require("./comparison-accounts.json"))
                : "";
        const widget = ["org-tool-widgets", "org-tool-spend", "org-tool-cards"].includes(name);
        const dashboard = widget ? "widgets" : name === "org-dashboard" ? "1" : "";
        const chatCase = ["org-chat-list", "org-chat-empty"].includes(name) ? name : "";
        // Every scene runner starts in a fresh workspace. Recreate that starting
        // point in the disposable Electron profile, even for non-tool pages.
        const initialRoute = ["roles-readonly", "allocation-readonly"].includes(name)
          ? "/home"
          : ["org-tool-moment", "moment"].includes(name)
            ? "/changes"
            : route;
        const savedCostReports = name === "org-cost-saved-reports";
        const costSections =
          name === "org-cost-sections" || savedCostReports
            ? JSON.stringify({
                ...require("./cost-sections.json"),
                ...(savedCostReports ? require("./cost-saved-reports.json") : {}),
              })
            : "";
        const issues = name === "org-tool-issues" ? JSON.stringify(require("./issues.json")) : "";
        await page.executeJavaScript(`{
          const reset = () => {
            for (const key of Object.keys(localStorage)) {
              if (key.startsWith("infrawrench-recent-tools") || [
                "infrawrench-palette-recents", "infrawrench-workspace-tabs",
                "infrawrench-sidebar-apps-open",
              ].includes(key)) localStorage.removeItem(key);
            }
            for (const key of Object.keys(sessionStorage)) {
              if (key.startsWith("fixture-")) sessionStorage.removeItem(key);
            }
            if (${Boolean(issues)}) sessionStorage.setItem("fixture-issues", ${JSON.stringify(issues)});
            if (${Boolean(costSections || toolResponses)}) sessionStorage.setItem("tool-responses", ${JSON.stringify(costSections || toolResponses)});
            else sessionStorage.removeItem("tool-responses");
            if (${Boolean(costSections)}) sessionStorage.setItem("cost-sections", ${JSON.stringify(costSections)});
            else sessionStorage.removeItem("cost-sections");
            sessionStorage.setItem("fixture-accounts", ${JSON.stringify(accounts)});
            if (${name === "local-agents"}) sessionStorage.setItem("fixture-local-agents", "local-agents");
            if (${Boolean(tree)}) sessionStorage.setItem("tool-responses", ${JSON.stringify(JSON.stringify(tree))});
            if (${name === "account-new" || name === "org-account-new"})
              sessionStorage.setItem("fixture-account-setup", ${JSON.stringify(name)});
            sessionStorage.setItem("fixture-dashboard", ${JSON.stringify(dashboard)});
            if (${name === "org-dashboard"}) {
              // Start with the same selected organization as the native fixture.
              // Otherwise SidebarDashboards races a local read against its cloud list.
              localStorage.setItem("infrawrench-workspace-tabs", JSON.stringify({
                version: 2, state: { activeCloudOrgId: "fixture", workspaceTabs: [], activeWorkspaceTabId: null },
              }));
            }
            if (${name === "workflows" || name === "workflow-cloud"})
              sessionStorage.setItem("fixture-workflow", ${JSON.stringify(name)});
            sessionStorage.setItem("parity-chats", ${JSON.stringify(chatCase)});
          };
          addEventListener("pagehide", reset, {once:true});
          history.replaceState(null, "", "#" + ${JSON.stringify(initialRoute)});
          reset();
        }`);
        const loaded = new Promise((resolve) => page.once("did-finish-load", resolve));
        page.reload();
        await loaded;
        await delay(widget ? 3200 : 1200);
        if (name === "roles-readonly") {
          await require("./team-replay.cjs").readonly(
            (code) => page.executeJavaScript(code),
            route,
          );
        }
        if (name === "allocation-readonly") {
          await require("./tag-policy-replay.cjs").readOnly(
            (code) => page.executeJavaScript(code),
            route,
          );
        }
        if (name === "moment") {
          // Moment is a transient page. Reloading its URL restores the current
          // workspace tab first. Navigate once the shell has finished restoring it.
          await page.executeJavaScript('location.hash = "#/moment"');
          await delay(650);
        }
        if (name === "org-tool-moment") {
          const changes = require("./ui-replay.cjs")((code) => page.executeJavaScript(code), name);
          await changes.press("Investigate a moment");
          await changes.wait("Moment", (body) => body.includes("Around now"));
          await changes.field("moment-at", "2026-12-15T10:00");
          await changes.wait("Timestamp", () =>
            page.executeJavaScript(
              "new URLSearchParams(location.hash.split('?')[1]).get('at') === '2026-12-15T10:00:00.000Z'",
            ),
          );
        }
        for (let retry = 0; retry < 30; retry++) {
          if (
            !(await page.executeJavaScript('document.body.innerText.trim().endsWith("Loading…")'))
          )
            break;
          await delay(150);
        }
        if (
          await page.executeJavaScript('document.body.innerText.includes("Something went wrong!")')
        ) {
          page.reload();
          await new Promise((resolve) => page.once("did-finish-load", resolve));
          await delay(1400);
        }
        await page.executeJavaScript(
          `Array.from(document.querySelectorAll("button")).find(e=>e.innerText==="Show Error" && document.body.innerText.includes("Something went wrong!"))?.click()`,
        );
        if (name.startsWith("settings-")) {
          await page.executeJavaScript(
            "for(const e of document.querySelectorAll('div,main')) if(e.scrollTop>0) e.scrollTop=0",
          );
          await delay(120);
        }
        if (name === "account-new" || name === "org-account-new") {
          await accountReplay(page, name);
          continue;
        }
        if (name === "account-tree") {
          await require("./account-setup-replay.cjs").tree(page, capture);
          continue;
        }
        if (name === "org-tool-wallboard") {
          await page.executeJavaScript(
            "window.wallRealClock=Date.now; Date.now=()=>" +
              Date.parse("2026-12-15T10:00:01Z") +
              ";void 0",
          );
          await delay(1100);
        }
        const reference = await capture(page, name);
        if (reference.text.includes("Something went wrong!")) continue;
        if (name === "costs") await require("./replays/local_costs.cjs")(page, capture);
        if (name === "org-budget-actions") {
          await require("./replays/budget_actions.cjs")(page, capture, selectEvidence, out);
        }
        if (savedCostReports) {
          await require("./replays/cost_saved_reports.cjs")(
            (code) => page.executeJavaScript(code),
            name,
            (key) => capture(page, key),
          );
        }
        if (name === "org-cost-sections") {
          await require("./replays/cost_sections.cjs")(
            (code) => page.executeJavaScript(code),
            name,
            (key) => capture(page, key),
          );
        }
        if (name === "org-tool-cost-canvases") {
          await require("./canvas-replay.cjs")(
            (code) => page.executeJavaScript(code),
            (key) => capture(page, key),
            (point) => page.sendInputEvent({ type: "mouseMove", ...point }),
            (width) => window.setContentSize(width, 820),
          );
        }
        if (name === "org-tool-incidents") {
          await require("./incidents-replay.cjs")(
            (code) => page.executeJavaScript(code),
            (key) => capture(page, key),
          );
        }
        if (name === "org-tool-probes") {
          await require("./probes-replay.cjs")(
            (code) => page.executeJavaScript(code),
            (key) => capture(page, key),
          );
        }
        if (name === "org-tool-status-pages") {
          await require("./status-pages-replay.cjs")(
            (code) => page.executeJavaScript(code),
            (key) => capture(page, key),
          );
        }
        if (name === "org-tool-metric-alerts") {
          await require("./metric-alerts-replay.cjs")(
            (code) => page.executeJavaScript(code),
            (key) => capture(page, key),
          );
        }
        if (name === "org-tool-slos") {
          await require("./slos-replay.cjs")(
            (code) => page.executeJavaScript(code),
            (key) => capture(page, key),
          );
        }
        if (name === "org-tool-query-monitors") {
          await require("./query-monitors-replay.cjs")(
            (code) => page.executeJavaScript(code),
            (key) => capture(page, key),
          );
        }
        if (name === "org-tool-wallboard") {
          await require("./wallboard-replay.cjs")(
            (code) => page.executeJavaScript(code),
            (key) => capture(page, key),
          );
        }
        if (name === "org-tool-logs") {
          await require("./logs-replay.cjs")(
            (code) => page.executeJavaScript(code),
            (key) => capture(page, key),
          );
        }
        if (name === "org-tool-runbooks") {
          await require("./runbooks-replay.cjs")(
            (code) => page.executeJavaScript(code),
            (key) => capture(page, key),
          );
        }
        if (name === "org-tool-calendar") {
          await require("./calendar-replay.cjs")(
            (code) => page.executeJavaScript(code),
            (key) => capture(page, key),
          );
        }
        if (name === "org-tool-changes") {
          await require("./changes-replay.cjs")(
            (code) => page.executeJavaScript(code),
            (key) => capture(page, key),
          );
        }
        if (name === "org-tool-moment") {
          await require("./moment-replay.cjs")(
            (code) => page.executeJavaScript(code),
            (key) => capture(page, key),
          );
        }
        if (name === "org-tool-iac") {
          await require("./iac-replay.cjs")(
            (code) => page.executeJavaScript(code),
            (key) => capture(page, key),
          );
        }
        if (name === "org-tool-quotas") {
          await require("./quotas-replay.cjs")(
            (code) => page.executeJavaScript(code),
            (key) => capture(page, key),
          );
        }
        if (name === "org-tool-dns") {
          await require("./dns-replay.cjs")(
            (code) => page.executeJavaScript(code),
            (key) => capture(page, key),
          );
        }
        if (name === "org-tool-issues") {
          await require("./issues-replay.cjs")(
            (code) => page.executeJavaScript(code),
            (key) => capture(page, key),
          );
        }
        if (name === "org-tool-posture") {
          await require("./posture-replay.cjs")(
            (code) => page.executeJavaScript(code),
            (key) => capture(page, key),
          );
        }
        if (name === "org-tool-expiring") {
          await require("./expiring-replay.cjs")(
            (code) => page.executeJavaScript(code),
            (key) => capture(page, key),
          );
        }
        if (name === "org-tool-vulnerabilities") {
          await require("./vulnerabilities-replay.cjs")(
            (code) => page.executeJavaScript(code),
            (key) => capture(page, key),
          );
        }
        if (name === "org-tool-compliance") {
          await require("./compliance-replay.cjs")(
            (code) => page.executeJavaScript(code),
            (key) => capture(page, key),
          );
        }
        if (name === "org-tool-access-review") {
          await require("./access-review-replay.cjs")(
            (code) => page.executeJavaScript(code),
            (key) => capture(page, key),
          );
        }
        if (name === "org-tool-jit-access") {
          await require("./jit-access-replay.cjs")(
            (code) => page.executeJavaScript(code),
            (key) => capture(page, key),
          );
          await require("./jit-policies-replay.cjs")(
            (code) => page.executeJavaScript(code),
            (key) => capture(page, key),
          );
        }
        if (name === "org-tool-offboarding") {
          await require("./offboarding-replay.cjs")(
            (code) => page.executeJavaScript(code),
            (key) => capture(page, key),
          );
        }
        if (name === "org-tool-backups") {
          await require("./backups-replay.cjs")(
            (code) => page.executeJavaScript(code),
            (key) => capture(page, key),
          );
        }
        if (name === "org-tool-delivery") {
          await require("./delivery-replay.cjs")(
            (code) => page.executeJavaScript(code),
            (key) => capture(page, key),
          );
        }
        if (name === "org-tool-environment-diff") {
          await require("./environment-diff-replay.cjs")(
            (code) => page.executeJavaScript(code),
            (key) => capture(page, key),
          );
        }
        if (name === "org-tool-environments") {
          await require("./environments-replay.cjs")(
            (code) => page.executeJavaScript(code),
            (key) => capture(page, key),
          );
        }
        if (name === "org-tool-env-files") {
          await require("./env-files-replay.cjs")(
            (code) => page.executeJavaScript(code),
            (key) => capture(page, key),
          );
        }
        if (name === "org-tool-ci") {
          await require("./ci-replay.cjs")(
            (code) => page.executeJavaScript(code),
            (key) => capture(page, key),
          );
        }
        if (name === "local-agents") {
          const evidence = await require("./local-agent-replay.cjs")(
            (code) => page.executeJavaScript(code),
            (key) => capture(page, key),
          );
          fs.writeFileSync(
            path.join(out, "local-agents-delete.electron-popup.json"),
            JSON.stringify(evidence, null, 2),
          );
        }
        if (name === "org-tool-agents") {
          await require("./agents-replay.cjs")(
            (code) => page.executeJavaScript(code),
            (key) => capture(page, key),
          );
        }
        if (name === "org-tool-account") {
          await require("./account-replay.cjs")(
            (code) => page.executeJavaScript(code),
            (key) => capture(page, key),
          );
        }
        if (name === "org-tool-heartbeats") {
          await require("./heartbeats-replay.cjs")(
            (code) => page.executeJavaScript(code),
            (key) => capture(page, key),
          );
        }
        if (name === "org-tool-price-catalog") {
          await require("./catalog-replay.cjs")(
            (code) => page.executeJavaScript(code),
            (key) => capture(page, key),
          );
        }
        if (name === "org-tool-invoices") {
          await require("./invoices-replay.cjs")(
            (code) => page.executeJavaScript(code),
            (key) => capture(page, key),
          );
        }
        if (name === "org-tool-k8s-efficiency") {
          await require("./efficiency-replay.cjs")(
            (code) => page.executeJavaScript(code),
            (key) => capture(page, key),
          );
        }
        if (name === "org-tool-cost-reports") {
          await require("./cost-report-replay.cjs")(
            (code) => page.executeJavaScript(code),
            (key) => capture(page, key),
          );
        }
        if (name === "org-tool-cards") {
          await require("./cards-replay.cjs")(
            (code) => page.executeJavaScript(code),
            (key) => capture(page, key),
          );
        }
        if (name === "org-tool-spend") {
          await require("./spend-replay.cjs")(
            (code) => page.executeJavaScript(code),
            (key) => capture(page, key),
          );
        }
        if (name === "org-tool-widgets") {
          await loadLocalEditor(page);
          await require("./widgets-replay.cjs")(
            (code) => page.executeJavaScript(code),
            (key) => capture(page, key),
          );
        }
        if (name === "org-tool-resource-options" || name === "org-tool-resource-job") {
          await require("./resource-options.cjs")(
            (code) => page.executeJavaScript(code),
            (key) => capture(page, key),
            name,
          );
        }
        if (name === "org-tool-resource") {
          await require("./resource-replay.cjs")(
            (code) => page.executeJavaScript(code),
            (key) => capture(page, key),
          );
        }
        if (name === "org-tool-resource-reports") {
          await require("./reports-replay.cjs")(
            (code) => page.executeJavaScript(code),
            (key) => capture(page, key),
          );
        }
        if (name === "org-tool-migration-estimates") {
          await require("./migration-replay.cjs")(
            (code) => page.executeJavaScript(code),
            (key) => capture(page, key),
          );
        }
        if (name === "org-tool-services") {
          await require("./services-replay.cjs")(
            (code) => page.executeJavaScript(code),
            (key) => capture(page, key),
          );
        }
        if (name === "org-tool-ssh-fanout") {
          await require("./fanout-replay.cjs")(
            (code) => page.executeJavaScript(code),
            (key) => capture(page, key),
          );
        }
        if (name === "org-tool-graph") {
          await require("./graph-replay.cjs")(
            (code) => page.executeJavaScript(code),
            (key) => capture(page, key),
          );
        }
        if (name === "org-dashboard") await require("./dashboard-electron.cjs")(page, capture, out);
        if (name === "workflow-pins") await pinReplay(page);
        if (name === "workflows" || name === "workflow-cloud") {
          await require("./workflow-replay.cjs")(
            page,
            name,
            capture,
            loadLocalEditor,
            selectEvidence,
          );
        }
        if (chatCase) {
          if (!(await page.executeJavaScript("window.__simulatedChat === true")))
            throw Error("Expected simulated chat");
          if (name === "org-chat-list") {
            await page.executeJavaScript(
              `Array.from(document.querySelectorAll("button")).find(b=>b.innerText.trim()==="Archive").click()`,
            );
            await delay(450);
            if ((await page.executeJavaScript("window.__archived")) !== "sample-1")
              throw Error("Wrong archive target");
            await capture(page, "chat-archived");
            await selectEvidence(
              page,
              "chat-models",
              'select[aria-label="Model for new chats"]',
              ["Claude Sonnet 5.5", "Claude Opus 5.5"],
              "claude-opus-5-5",
            );
            await page.executeJavaScript(
              `Array.from(document.querySelectorAll("button")).find(b=>b.innerText.trim()==="New chat").click()`,
            );
          } else {
            await page.executeJavaScript(
              `document.querySelector('button[aria-label="Start new chat"]').click()`,
            );
          }
          await delay(650);
          const expected = name === "org-chat-list" ? "claude-opus-5-5" : "claude-sonnet-5-5";
          if ((await page.executeJavaScript("window.__createdModel")) !== expected)
            throw Error("Wrong chat model");
          const created = await capture(
            page,
            name === "org-chat-list" ? "chat-created" : "chat-default",
          );
          if (!created.text.includes("New chat") || !created.route.includes("conversation=created"))
            throw Error("New chat did not open");
          if (name === "org-chat-list") {
            await page.executeJavaScript(`(() => {
              const picker = document.querySelector('select[aria-label="Model"]');
              picker.value = "claude-sonnet-5-5";
              picker.dispatchEvent(new Event("change",{bubbles:true}));
            })()`);
            await delay(450);
            const change = await page.executeJavaScript("window.__modelChange");
            if (change.id !== "created" || change.model !== "claude-sonnet-5-5")
              throw Error("Model change failed");
            await capture(page, "chat-switched");
            await page.executeJavaScript(
              `Array.from(document.querySelectorAll("button")).find(b=>b.innerText.trim()==="All chats…").click()`,
            );
            await delay(500);
            await capture(page, "chat-all");
          } else {
            await page.executeJavaScript(
              `document.querySelector('button[aria-label="Archive chat"]').click()`,
            );
            await delay(500);
            if ((await page.executeJavaScript("window.__archived")) !== "created")
              throw Error("Sidebar archive failed");
            await capture(page, "chat-closed");
          }
        }
        if (name === "org-chat") {
          if (!(await page.executeJavaScript("window.__simulatedChat === true")))
            throw Error("Expected the simulated chat client");
          await page.executeJavaScript(`(() => {
            const field = document.querySelector("footer textarea");
            Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(field,"send me a long poem");
            field.dispatchEvent(new Event("input",{bubbles:true}));
          })()`);
          await delay(200);
          await page.executeJavaScript('document.querySelector("footer button").click()');
          await delay(550);
          const partial = await capture(page, "chat-partial");
          if (partial.text.includes("End of shift."))
            throw Error("Chat ended before the first checkpoint");
          await page.executeJavaScript("window.__resumeReply()");
          const chat = require("./ui-replay.cjs")((code) => page.executeJavaScript(code), "chat");
          // React starts smooth scrolling after it renders each delta. Wait for
          // the actual end of the scroll without changing the scroll position.
          const settledReply = async (streaming) => {
            await chat.wait(
              "chat scroll to final stanza",
              async (text) =>
                text.includes("End of shift.") &&
                (await chat.run((streaming) => {
                  const thread = [...document.querySelectorAll("main")].find(
                    (el) =>
                      el.innerText.includes("End of shift.") &&
                      el.scrollHeight > el.clientHeight &&
                      ["auto", "scroll"].includes(getComputedStyle(el).overflowY),
                  );
                  return (
                    thread &&
                    thread.scrollHeight - thread.clientHeight - thread.scrollTop <= 1 &&
                    document.querySelector("footer textarea")?.disabled === streaming
                  );
                }, streaming)),
            );
          };
          await settledReply(true);
          await delay(160);
          await capture(page, "chat-streamed");
          await page.executeJavaScript("window.__finishReply()");
          await settledReply(false);
          await delay(160);
          const finished = await capture(page, "chat-poem");
          if (!finished.text.includes("End of shift.")) throw Error("Completed chat is missing");
          await page.executeJavaScript(
            "for(const e of document.querySelectorAll('main,div')) if(e.scrollTop>0) e.scrollTop=0",
          );
          await delay(350);
          await capture(page, "chat-top");
        }
        if (name === "settings-billing") {
          await require("./replays/billing.cjs")(
            (code) => page.executeJavaScript(code),
            (key) => capture(page, key),
          );
        }
        if (
          [
            "settings-cost-centres",
            "settings-virtual-tags",
            "settings-cost-exports",
            "settings-billing-rules",
            "settings-custom-cost-sources",
          ].includes(name)
        ) {
          await require("./cost-settings-replay.cjs")(
            (code) => page.executeJavaScript(code),
            (key) => capture(page, key),
            name,
            (...args) => selectEvidence(page, ...args),
          );
        }
        if (
          [
            "settings-bastions",
            "settings-session-recordings",
            "settings-audit-log",
            "settings-ssh-host-keys",
          ].includes(name)
        ) {
          await require("./access-settings-replay.cjs")(
            (code) => page.executeJavaScript(code),
            name,
            (key) => capture(page, key),
          );
        }
        if (
          [
            "settings-access-requests",
            "settings-on-call",
            "settings-credential-hygiene",
            "settings-approvals",
          ].includes(name)
        ) {
          await require("./organization-settings-replay.cjs")(
            (code) => page.executeJavaScript(code),
            (key) => capture(page, key),
            name,
          );
        }
        if (["settings-team", "settings-roles"].includes(name)) {
          await require("./team-replay.cjs")(
            (code) => page.executeJavaScript(code),
            name,
            (key) => capture(page, key),
            out,
          );
        }
        if (
          [
            "settings-jira",
            "settings-linear",
            "settings-github-issues",
            "settings-pr-checks",
          ].includes(name)
        ) {
          await require("./tracker-settings-replay.cjs")(
            (code) => page.executeJavaScript(code),
            name,
            (key) => capture(page, key),
            (...args) => selectEvidence(page, ...args),
          );
        }
        if (name === "settings-api-keys" || name === "settings-ssh-keys") {
          if (!(await page.executeJavaScript("window.__comparisonSettings === true")))
            throw Error("Expected simulated keys");
          const { press, field, check } = require("./ui-replay.cjs")(
            (code) => page.executeJavaScript(code),
            name,
            (step) => capture(page, step),
          );
          if (name === "settings-api-keys") {
            await press("Create API Key");
            await check("create", "Scopes (0 selected)");
            await field("Filter scopes", "costs:write");
            await check("filter", "costs:write");
            await press("Create key");
            await check("validation", "Name is required");
          } else {
            await press("Import Key");
            await check("import", "Import SSH Key");
            await press("Close");
            await press("Generate Key");
            await check("generate", "Generate SSH Key");
            await press("Close");
            await press("Use in CI jobs");
            await check("lend", "Name in pipelines");
          }
        }
        if (name === "settings-paging") {
          for (const [key, title] of Object.entries({
            teams: "Microsoft Teams",
            email: "Email",
            mobile: "Mobile app",
            sms: "SMS & voice",
            routing: "Routing",
            events: "Event subscriptions",
            alerts: "Alerts & digest",
          })) {
            await page.executeJavaScript(
              'Array.from(document.querySelectorAll("button")).find(e=>e.innerText.split("\\n")[0]===' +
                JSON.stringify(title) +
                ").click()",
            );
            await delay(500);
            await page.executeJavaScript(
              "for(const e of document.querySelectorAll('div,main')) if(e.scrollTop>0) e.scrollTop=0",
            );
            await delay(120);
            await capture(page, "notifications-" + key);
            if (key === "email") {
              if (!(await page.executeJavaScript("window.__comparisonSettings === true")))
                throw Error("Email replay requires simulated settings");
              const mail = require("./ui-replay.cjs")(
                (code) => page.executeJavaScript(code),
                "email",
                (key) => capture(page, key),
              );
              const enter = () =>
                mail.run(() => {
                  const domain = document.querySelector('input[aria-label="Domain to allow"]');
                  domain.dispatchEvent(
                    new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
                  );
                });
              const error = "That doesn't look like a domain name.";
              await mail.field("Domain to allow", "invalid domain");
              await enter();
              await mail.wait("invalid domain", (text) => text.includes(error));
              await mail.field("Domain to allow", "@Partner.Example");
              await enter();
              await mail.check("domain-added", "partner.example", error);
            }
            if (key === "alerts") {
              await page.executeJavaScript(`(() => {
                const digest = Array.from(document.querySelectorAll("h2")).find(e=>e.innerText==="Weekly digest");
                if (!digest) throw Error("Missing digest");
                digest.scrollIntoView({block:"end"});
                for(let el=digest.parentElement; el; el=el.parentElement) {
                  if(getComputedStyle(el).overflowY === "auto" && el.scrollHeight > el.clientHeight) {
                    el.scrollTop = el.scrollHeight;
                    return;
                  }
                }
                throw Error("Missing digest scroll container");
              })()`);
              await delay(350);
              await capture(page, "notifications-digest");
              const alerts = require("./ui-replay.cjs")(
                (code) => page.executeJavaScript(code),
                "notifications",
                (key) => capture(page, key),
              );
              await alerts.press("change timeline");
              await alerts.check("changes", "Annotate cost graph");
            }
          }
        }
        if (name === "settings-hosting") {
          await page.executeJavaScript(`(() => {
            let container = Array.from(document.querySelectorAll("h3")).find(e=>e.innerText==="Hosted repositories");
            while (container && !(container.scrollHeight > container.clientHeight && ["auto","scroll"].includes(getComputedStyle(container).overflowY))) container = container.parentElement;
            if (!container) throw new Error("Hosting scroll container not found");
            container.scrollTop = container.scrollHeight;
          })()`);
          await delay(300);
          await capture(page, "hosting-usage");
          await require("./hosting-replay.cjs")(
            (code) => page.executeJavaScript(code),
            (key) => capture(page, key),
          );
        }
        if (name === "settings-freezes") {
          if (!(await page.executeJavaScript("window.__comparisonSettings === true")))
            throw Error("Freeze replay requires simulated settings");
          const press = async (label) => {
            await page.executeJavaScript(
              'Array.from(document.querySelectorAll("button")).find(e=>e.innerText===' +
                JSON.stringify(label) +
                ").click()",
            );
            await delay(450);
          };
          await press("Declare freeze");
          await capture(page, "freeze-new");
          await press("Declare freeze");
          await capture(page, "freeze-required");
          await page.executeJavaScript(`(() => {
            const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set;
            const form = document.querySelector('input[placeholder="Holiday freeze"]').closest("div");
            ["Release", "Maintenance", "2030-01-03T09:30"].forEach((value,i)=>{
              const input = form.querySelectorAll("input")[i];
              set.call(input,value);
              input.dispatchEvent(new Event("input",{bubbles:true}));
            });
          })()`);
          await delay(250);
          await capture(page, "freeze-filled");
          await press("Declare freeze");
          await capture(page, "freeze-scheduled");
          await press("End now");
          await capture(page, "freeze-ended");
          await press("Delete");
          await capture(page, "freeze-deleted");
        }
        if (name === "settings-agents") {
          if (!(await page.executeJavaScript("window.__comparisonSettings === true")))
            throw Error("Agent replay requires simulated settings");
          const press = async (label) => {
            await page.executeJavaScript(
              'Array.from(document.querySelectorAll("button")).find(e=>e.innerText===' +
                JSON.stringify(label) +
                ").click()",
            );
            await delay(400);
          };
          await page.executeJavaScript('sessionStorage.setItem("fixture-agents","1")');
          await press("Roles");
          await press("Agent Credentials");
          await capture(page, "agents-linked");
          await press("Edit scopes");
          await capture(page, "agents-edit");
          await page.executeJavaScript(
            'Array.from(document.querySelectorAll("label")).find(e=>e.innerText.trim()==="AWS").click()',
          );
          await delay(250);
          await capture(page, "agents-limited");
          await page.executeJavaScript('sessionStorage.removeItem("fixture-agents")');
        }
        if (name === "settings-currency") {
          if (!(await page.executeJavaScript("window.__comparisonSettings === true")))
            throw Error("Currency replay needs fixtures");
          const down = async (key) => {
            await delay(300);
            await page.executeJavaScript(`Array.from(document.querySelectorAll("button")).find(b=>b.innerText==="Download template").scrollIntoView({block:"end"});
              for (const el of document.querySelectorAll("main,div")) if (el.scrollTop > 0) el.scrollTop=el.scrollHeight`);
            await delay(250);
            await capture(page, key);
          };
          const press = async (label) => {
            await page.executeJavaScript(
              `Array.from(document.querySelectorAll('button')).find(b=>b.innerText===${JSON.stringify(label)}).click()`,
            );
            await delay(300);
          };
          const fill = async (label, value) => {
            await page.executeJavaScript(`(() => {
              const field = Array.from(document.querySelectorAll("label")).find(l=>l.innerText.trim()===${JSON.stringify(label)}).querySelector("input");
              Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(field,${JSON.stringify(value)});
              field.dispatchEvent(new Event("input",{bubbles:true}));
            })()`);
          };
          await page.executeJavaScript(`document.querySelector('input[type="checkbox"]').click()`);
          await delay(300);
          await page.executeJavaScript(
            `document.querySelectorAll('input[type="radio"]')[1].click()`,
          );
          await delay(300);
          await capture(page, "currency-automatic");
          await down("currency-rates");
          await fill("From", "eur");
          await fill("Rate", "1.085");
          await fill("Effective from", "2026-01-01");
          await fill("Until (optional)", "2025-12-31");
          await down("currency-range");
          await fill("Until (optional)", "2026-01-31");
          await press("Add rate");
          await down("currency-added");
          await press("Edit");
          await fill("From", "gbp");
          await fill("Rate", "99");
          await down("currency-edit");
          await press("Save rate");
          await down("currency-error");
          await fill("Rate", "1.27");
          await press("Save rate");
          await down("currency-moved");
          const rows = await page.executeJavaScript("window.__currency.rates");
          require("node:assert/strict").deepEqual(
            rows.map((r) => r.fromCurrency),
            ["GBP"],
          );
          const prompt =
            "Delete the GBP → USD rate effective 2026-01-01?\n\nIts days fall back to the next-older rate, then automatic rates, or show unconverted. No spend is lost.";
          await page.executeJavaScript(`(() => {
            window.__currencyConfirm = window.confirm;
            window.__rateDecisions = [];
            window.confirm = message => {
              if (message !== ${JSON.stringify(prompt)}) return false;
              window.__rateDecisions.push(message);
              return window.__rateDecisions.length === 2;
            };
          })()`);
          try {
            const assert = require("node:assert/strict");
            await press("Remove");
            assert.deepEqual(await page.executeJavaScript("window.__rateDecisions"), [prompt]);
            assert.deepEqual(await page.executeJavaScript("window.__currency.rates"), rows);
            await press("Remove");
            assert.deepEqual(await page.executeJavaScript("window.__rateDecisions"), [
              prompt,
              prompt,
            ]);
            assert.deepEqual(await page.executeJavaScript("window.__currency.rates"), []);
            const evidence = {
              route: await page.executeJavaScript("location.hash"),
              kind: "confirm",
              prompt,
              outcomes: [
                { confirmed: false, rates: rows.length },
                { confirmed: true, rates: 0 },
              ],
            };
            fs.writeFileSync(
              path.join(out, "currency-confirm.electron-popup.json"),
              JSON.stringify(evidence, null, 2),
            );
          } finally {
            await page.executeJavaScript(
              "window.confirm = window.__currencyConfirm; delete window.__currencyConfirm; delete window.__rateDecisions",
            );
          }
          await down("currency-removed");
          const csv = require("./currency.json").csv;
          await page.executeJavaScript(`(() => {
            const input = document.querySelector('input[type=file]');
            const files = new DataTransfer();
            files.items.add(new File([${JSON.stringify(csv)}],"rates.csv",{type:"text/csv"}));
            input.files = files.files;
            input.dispatchEvent(new Event("change",{bubbles:true}));
          })()`);
          await down("currency-preview");
          await page.executeJavaScript(
            `Array.from(document.querySelectorAll("label")).find(l=>l.innerText.includes("Skip the rows")).click()`,
          );
          await press("Import 1 rates");
          await down("currency-imported");
        }
        if (name === "settings-cost-visibility") {
          await require("./cost-visibility-replay.cjs")(
            (code) => page.executeJavaScript(code),
            (key) => capture(page, key),
            (...args) => selectEvidence(page, ...args),
          );
        }
        if (name === "settings-git") {
          if (!(await page.executeJavaScript("window.__comparisonSettings === true")))
            throw Error("Git replay requires simulated settings");
          const setName = async (slug) => {
            await page.executeJavaScript(`(() => {
              const field = document.querySelector("#git-namespace");
              Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(field,${JSON.stringify(slug)});
              field.dispatchEvent(new Event("input", {bubbles:true}));
            })()`);
            await delay(250);
          };
          const saveName = async () => {
            await page.executeJavaScript(
              'document.querySelector("#git-namespace").form.requestSubmit()',
            );
            await delay(450);
          };
          await setName("short");
          await capture(page, "git-short");
          await setName("example-team");
          await saveName();
          await capture(page, "git-claimed");
          await setName("renamed-team");
          await capture(page, "git-rename");
          await saveName();
          await capture(page, "git-renamed");
          await selectEvidence(
            page,
            "git-options",
            "#git-default-visibility",
            ["Private", "Public"],
            "public",
          );
          await delay(350);
          await capture(page, "git-public");
          await page.executeJavaScript(
            'Array.from(document.querySelectorAll("button")).find(b=>b.innerText==="Upgrade").click()',
          );
          await delay(700);
          await capture(page, "git-upgrade");
        }
        if (name === "settings-config") {
          const simulated = await page.executeJavaScript("window.__comparisonSettings === true");
          if (!simulated) throw Error("Config replay requires the simulated settings client");
          const press = (label) =>
            page.executeJavaScript(
              'Array.from(document.querySelectorAll("button")).find(e=>e.innerText===' +
                JSON.stringify(label) +
                ").click()",
            );
          await page.executeJavaScript(`(() => {
            const field = document.querySelector('textarea[aria-label="Configuration document"]');
            const boxes = document.querySelectorAll('section input[type="checkbox"]');
            boxes[0].click();
            Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(field,'{"version":1,"budgets":[{"name":"Monthly"}]}');
            field.dispatchEvent(new Event("input", { bubbles: true }));
          })()`);
          await delay(250);
          await capture(page, "config-input");
          await press("Preview changes");
          await delay(300);
          await capture(page, "config-preview");
          await page.executeJavaScript(
            `document.querySelector("textarea").closest("section").querySelector('input[type="checkbox"]').click()`,
          );
          await delay(200);
          await press("Preview changes");
          await delay(250);
          await press("Apply 1 change");
          await delay(300);
          await capture(page, "config-applied");
          const config = require("./ui-replay.cjs")(
            (code) => page.executeJavaScript(code),
            "config",
            (key) => capture(page, key),
          );
          await page.executeJavaScript(
            `document.querySelector("textarea").closest("section").querySelector('input[type="checkbox"]').click()`,
          );
          await config.field("Configuration document", "[]");
          await config.press("Preview changes");
          await config.check(
            "error",
            "Expected a config document object at the top level.",
            "Applied.",
          );
        }
        if (name === "settings-tag-keys") {
          await page.executeJavaScript(`(() => {
            const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
            const type = (label, value) => {
              const field = document.querySelector('input[aria-label="' + label + '"]');
              setValue.call(field, value);
              field.dispatchEvent(new Event("input", { bubbles: true }));
              return field;
            };
            const pattern = type("Key or prefix pattern to hide", "env");
            pattern.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
            type("Search keys", "ENV");
          })()`);
          await delay(250);
          await capture(page, "tag-keys-hidden");
        }
        if (name === "settings-tag-policy") {
          if (!(await page.executeJavaScript("window.__comparisonSettings === true")))
            throw Error("Expected fixture settings");
          for (const [key, end] of [
            ["tag-dragged", true],
            ["tag-restored", false],
          ]) {
            const offset = await page.executeJavaScript(`(() => {
              let node = document.querySelector('input[aria-label="Tag key"]');
              while (node && !(node.scrollHeight > node.clientHeight && /auto|scroll/.test(getComputedStyle(node).overflowY))) {
                node = node.parentElement;
              }
              if (!node) throw Error("Expected a scrollable policy panel");
              node.scrollTop = ${end} ? node.scrollHeight : 0;
              return node.scrollTop;
            })()`);
            if (end ? offset <= 0 : offset !== 0)
              throw Error("Unexpected tag policy scroll offset");
            await delay(380);
            await capture(page, key);
          }
          await page.executeJavaScript(
            'Array.from(document.querySelectorAll("button")).find(e=>e.innerText==="+ Add required tag").click()',
          );
          await delay(250);
          await capture(page, "tag-add");
          const setTag = (label, value) =>
            page.executeJavaScript(`(() => {
            const field = document.querySelectorAll('input[aria-label="' + ${JSON.stringify(label)} + '"]')[1];
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(field,${JSON.stringify(value)});
            field.dispatchEvent(new Event("input",{bubbles:true}));
          })()`);
          const savePolicy = async () => {
            await page.executeJavaScript(
              'Array.from(document.querySelectorAll("button")).find(e=>e.innerText==="Save policy").click()',
            );
            await delay(350);
          };
          await setTag("Tag key", "rejected");
          await setTag("Allowed values", "prod, staging");
          await page.executeJavaScript(`document.querySelector('input[type="checkbox"]').click()`);
          await savePolicy();
          await capture(page, "tag-error");
          await setTag("Tag key", "env");
          await savePolicy();
          require("node:assert/strict").deepEqual(
            await page.executeJavaScript("window.__savedTags"),
            {
              requiredTags: [
                { key: "owner", allowedValues: ["ops", "platform"] },
                { key: "env", allowedValues: ["prod", "staging"] },
              ],
              enforceOnCreate: true,
            },
          );
          await capture(page, "tag-saved");
          await page.executeJavaScript(
            `Array.from(document.querySelectorAll("button")).filter(e=>e.innerText==="Remove")[1].click()`,
          );
          await delay(180);
          await page.executeJavaScript(
            `Array.from(document.querySelectorAll("button")).find(e=>e.innerText==="Saved. Save again").click()`,
          );
          await delay(350);
          require("node:assert/strict").deepEqual(
            await page.executeJavaScript("window.__savedTags"),
            {
              requiredTags: [{ key: "owner", allowedValues: ["ops", "platform"] }],
              enforceOnCreate: true,
            },
          );
          await capture(page, "tag-resaved");
          await page.executeJavaScript('sessionStorage.setItem("fixture-allocation","1")');
          page.reload();
          await new Promise((resolve) => page.once("did-finish-load", resolve));
          await delay(1500);
          const bottom = async (key) => {
            await delay(350);
            await page.executeJavaScript(
              `document.querySelector('select[aria-label="Cost centre"]').scrollIntoView({block:"end"})`,
            );
            await page.executeJavaScript(
              `for (const el of document.querySelectorAll("main,div")) if (el.scrollTop > 0) el.scrollTop = el.scrollHeight`,
            );
            await delay(250);
            await capture(page, key);
          };
          await bottom("allocation");
          await page.executeJavaScript(
            `document.querySelector('button[aria-label="Move rule down"]').click()`,
          );
          await bottom("allocation-swapped");
          const pick = async (name, value) => {
            await page.executeJavaScript(`(() => {
              const el = document.querySelector('select[aria-label="' + ${JSON.stringify(name)} + '"]');
              el.value = ${JSON.stringify(value)};
              el.dispatchEvent(new Event("change",{bubbles:true}));
            })()`);
            await delay(180);
          };
          await pick("Tag key", "owner");
          await bottom("allocation-keys");
          await pick("Tag key", "");
          await pick("Virtual tag", "team");
          await bottom("allocation-selected");
          await pick("Virtual tag value", "ops");
          await bottom("allocation-match");
          await page.executeJavaScript(
            `Array.from(document.querySelectorAll('button')).find(e=>e.innerText==="Add rule").click()`,
          );
          await bottom("allocation-added");
          await page.executeJavaScript(
            `Array.from(document.querySelectorAll('button')).filter(e=>e.innerText==="Remove").at(-1).click()`,
          );
          await bottom("allocation-removed");
          const actions = await page.executeJavaScript(
            `[window.__swapped,window.__added,window.__removed]`,
          );
          require("node:assert/strict").deepEqual(actions, [
            { aId: "first", bId: "second" },
            {
              costCentreId: "eng",
              priority: 6,
              match: { virtualTagKey: "team", virtualTagValue: "ops" },
            },
            "created",
          ]);
          await page.executeJavaScript('sessionStorage.removeItem("fixture-allocation")');
        }
        if (name === "settings-ai-attribution") {
          if (!(await page.executeJavaScript("window.__comparisonSettings === true")))
            throw Error("AI replay needs fixtures");
          const { field } = require("./ui-replay.cjs")(
            (script) => page.executeJavaScript(script),
            "ai",
          );
          const assert = require("node:assert/strict");
          for (const [title, key] of [
            ["Add source", "ai-source"],
            ["Add dimension", "ai-dimension"],
          ]) {
            const press = (label) =>
              page.executeJavaScript(
                'Array.from(document.querySelectorAll("button")).find(e=>e.innerText===' +
                  JSON.stringify(label) +
                  ").click()",
              );
            await press(title);
            await delay(300);
            await capture(page, key);
            if (key === "ai-source") {
              await selectEvidence(
                page,
                "ai-options",
                "#ai-source-kind",
                ["Choose a source…", "LiteLLM"],
                "litellm::litellm",
              );
              await capture(page, "ai-proxy");
              await field("ai-source-url", "https://proxy.example.test");
              await field("ai-source-key", "fixture-only");
              await field("ai-source-lookback", "31");
              assert.equal(
                await page.executeJavaScript(
                  "document.getElementById('ai-source-lookback').validity.rangeOverflow",
                ),
                true,
              );
              await field("ai-source-lookback", "14");
              await field("Collect daily");
              const ready = await capture(page, "ai-proxy-ready");
              assert.equal(ready.controls.find((c) => c.text === "Add source")?.disabled, false);
              assert.equal(
                await page.executeJavaScript("document.getElementById('ai-source-lookback').value"),
                "14",
              );
            }
            if (key === "ai-dimension") {
              await field("ai-dim-label", "Cost Center");
              assert.equal(
                await page.executeJavaScript("document.getElementById('ai-dim-key').value"),
                "cost-center",
              );
              await capture(page, "ai-slug");
              await field("ai-dim-key", "TEAM");
              assert.equal(
                await page.executeJavaScript("document.getElementById('ai-dim-key').value"),
                "team",
              );
              await page.executeJavaScript(
                'Array.from(document.querySelectorAll("section button")).find(e=>e.innerText==="Team").click()',
              );
              await delay(250);
              await capture(page, "ai-team");
            }
            await press("Cancel");
            await delay(250);
          }
        }
        if (name === "settings-general") {
          await require("./profile-replay.cjs")(
            (code) => page.executeJavaScript(code),
            (key) => capture(page, key),
          );
        }
        if (name === "settings-roles") {
          const dialogs = [
            ["New role", "role-new"],
            ["Edit", "role-edit"],
          ];
          for (const [label, key] of dialogs) {
            await page.executeJavaScript(
              'Array.from(document.querySelectorAll("button")).find(e=>e.innerText===' +
                JSON.stringify(label) +
                ").click()",
            );
            await delay(400);
            await capture(page, key);
            for (const type of ["keyDown", "keyUp"])
              page.sendInputEvent({ type, keyCode: "Escape" });
            await delay(350);
          }
        }
        if (
          name === "settings-general" &&
          (await page.executeJavaScript("window.__comparisonSettings === true"))
        ) {
          await page.executeJavaScript(
            'sessionStorage.setItem("fixture-avatar","1"); location.hash="/settings?section=roles"',
          );
          await delay(400);
          await page.executeJavaScript('location.hash="/settings"');
          await delay(600);
          await capture(page, "profile-avatar");
          await page.executeJavaScript(
            'sessionStorage.removeItem("fixture-avatar"); location.hash="/settings?section=roles"',
          );
          await delay(400);
          await page.executeJavaScript('location.hash="/settings"');
          const { press, check, field, wait, scrollPanelEnd } = require("./ui-replay.cjs")(
            (code) => page.executeJavaScript(code),
            "profile",
            (key) => capture(page, key),
          );
          await wait("Sessions", (text) => text.includes("Firefox on Linux"));
          await scrollPanelEnd("Delete account");
          await check("security", "Test authenticator");
          await press("Delete account");
          await check("delete", "This action cannot be undone");
          await field("confirm-delete-input", "wrong@example.test");
          if (
            !(await page.executeJavaScript(
              `[...document.querySelectorAll('dialog[open] button, [role=dialog] button')].some(b=>b.innerText.trim()==="Delete account" && b.disabled)`,
            ))
          )
            throw Error("Deletion should require an exact match");
          await press("Cancel");
          await press("Add authenticator app");
          await check("enroll", "Six-digit code");
          await press("Close");
          await wait("Cancelled setup", async () =>
            page.executeJavaScript("window.__cancelledSetup === true"),
          );
        }
        if (name === "org-costs" || name === "settings-team") {
          const budget = name === "org-costs";
          const label = budget ? "New budget" : "Apps";
          await page.executeJavaScript(
            'Array.from(document.querySelectorAll("button")).find(e=>e.innerText===' +
              JSON.stringify(label) +
              ").click()",
          );
          await delay(450);
          await capture(page, budget ? "new-budget" : "team-to-apps");
          if (budget) {
            for (const [step, title] of [
              ["usage", "Usage quantity"],
              ["spend", "Spend"],
              ["cadence", "Custom cadence"],
              ["periods", "Explicit periods"],
              ["monthly", "Calendar month"],
            ]) {
              await page.executeJavaScript(
                'Array.from(document.querySelectorAll("button")).find(e=>e.innerText===' +
                  JSON.stringify(title) +
                  ").click()",
              );
              await delay(180);
              if (step !== "spend" && step !== "monthly") await capture(page, "budget-" + step);
            }
            await page.executeJavaScript(`(() => {
              let panel = Array.from(document.querySelectorAll("button")).find(e => e.innerText === "Cancel");
              while (panel && getComputedStyle(panel).overflowY !== "auto") panel = panel.parentElement;
              if (!panel) throw new Error("Missing scrollable budget dialog");
              panel.scrollTop = panel.scrollHeight;
            })()`);
            await delay(250);
            await capture(page, "budget-bottom");
            const filterTab = (label) =>
              page.executeJavaScript(
                'Array.from(document.querySelectorAll("button[aria-pressed]")).find(e => e.innerText === ' +
                  JSON.stringify(label) +
                  ").click()",
              );
            const setQuery = (value) =>
              page.executeJavaScript(`(() => {
              const field = document.querySelector('textarea[aria-label="Cost filter query"]');
              Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(field, ${JSON.stringify(value)});
              field.dispatchEvent(new Event("input", { bubbles: true }));
            })()`);
            await filterTab("Query");
            await delay(220);
            await capture(page, "budget-query");
            await setQuery("provider =");
            await delay(220);
            if (
              !(await page.executeJavaScript(
                `document.querySelector('textarea[aria-label="Cost filter query"]').getAttribute("aria-invalid") === "true"`,
              ))
            )
              throw Error("Budget editor accepted an incomplete query");
            await capture(page, "budget-query-error");
            await setQuery("provider = 'aws' AND tag['env'] IS SET");
            await delay(220);
            await capture(page, "budget-query-valid");
            await filterTab("Rows");
            await delay(500);
            await capture(page, "budget-query-rows");
            const openValues = () =>
              page.executeJavaScript(
                `document.querySelector('button[aria-label="Filter values"]').click()`,
              );
            await openValues();
            await delay(250);
            await capture(page, "budget-query-options");
            await openValues();
            await page.executeJavaScript(`(() => {
              const button = Array.from(document.querySelectorAll("button")).find(e => e.innerText === "Save these rows as a filter…");
              const prompt = window.prompt;
              try {
                window.prompt = () => "Cloud scope";
                button.click();
              } finally {
                window.prompt = prompt;
              }
            })()`);
            await delay(300);
            const saved = await page.executeJavaScript("window.__comparisonFilter");
            if (saved?.name !== "Cloud scope" || saved.filters.length !== 2)
              throw Error("Expected both inline rows in the saved filter");
            await capture(page, "budget-filter-saved");
            for (const type of ["keyDown", "keyUp"])
              page.sendInputEvent({ type, keyCode: "Escape" });
          } else {
            await page.executeJavaScript("history.back()");
          }
          await delay(500);
          await capture(page, budget ? "budget-closed" : "settings-back");
          if (budget) await require("./budget-replay.cjs")(page, capture);
        }
        if (name === "access-review") {
          await page.executeJavaScript(
            'Array.from(document.querySelectorAll("button")).find(e=>e.innerText==="180d").click()',
          );
          await delay(320);
          await capture(page, "review-180");
        }
      }
      if (process.env.PARITY_ORG === "1") await toggleApps(page);
      if (process.env.PARITY_EVENTS === "1") await replay(page);
      app.exit(0);
    } catch (error) {
      console.error(error);
      app.exit(1);
    }
  });
});
require(
  path.resolve(process.env.PARITY_MAIN || path.join(process.env.DESKTOP_BUILD, "main"), "index.js"),
);

async function loadLocalEditor(page) {
  // Use the installed peer of @monaco-editor/react in the disposable profile.
  // Wait for actual lines so a CDN loading placeholder never becomes a reference.
  const ui = path.resolve(process.env.DESKTOP_BUILD, "../../ui");
  const react = require.resolve("@monaco-editor/react", { paths: [ui] });
  const loader = require.resolve("monaco-editor/min/vs/loader.js", { paths: [react] });
  const vs = require("node:url").pathToFileURL(path.dirname(loader)).href;
  await page.executeJavaScript(`new Promise((resolve,reject) => {
    if (window.monaco?.editor) return resolve(true);
    const vs = ${JSON.stringify(vs)};
    const script = document.createElement("script");
    script.src = vs + "/loader.js";
    script.onerror = () => reject(Error("Could not load local Monaco"));
    script.onload = () => {
      window.require.config({paths:{vs}});
      window.require(["vs/editor/editor.main"], () => resolve(true), reject);
    };
    document.head.appendChild(script);
  })`);
}
