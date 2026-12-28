const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const assert = require("node:assert/strict");

// The Chromium network service writes into the profile during shutdown.
// Launch the browser as a child so removal happens after the last write.
const newProfile = () => fs.mkdtempSync(path.join(os.tmpdir(), "pog-budget-"));
const cleanup = (dir) => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
if (!process.versions.electron) {
  const browser = require(
    require.resolve("electron", { paths: [path.resolve(__dirname, "../../app/packages/desktop")] }),
  );
  const dir = newProfile();
  let code = 1;
  try {
    const result = require("node:child_process").spawnSync(
      browser,
      [__filename, ...process.argv.slice(2)],
      {
        stdio: "inherit",
        env: { ...process.env, POG_TEST_PROFILE: dir },
      },
    );
    if (result.error) throw result.error;
    code = result.status ?? 1;
  } finally {
    cleanup(dir);
  }
  process.exit(code);
}
const { app, BrowserWindow } = require("electron");
const profile = process.env.POG_TEST_PROFILE || newProfile();
app.setPath("userData", profile);
if (process.platform === "darwin") app.setActivationPolicy("prohibited");

async function replay() {
  const wait = async (predicate, label) => {
    for (let i = 0; i < 100; i++) {
      if (predicate()) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw Error(label + " — " + document.body.innerText.slice(-850));
  };
  const field = (id) => document.getElementById(id);
  const query = () => field("budget-query");
  const input = (id, value) => {
    const el = field(id);
    el.focus();
    el.value = value;
    el.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const click = (label) => {
    const button = [...document.querySelectorAll("button")].find(
      (el) => el.textContent.trim() === label,
    );
    if (!button) throw Error("Missing " + label + " in " + document.body.innerText);
    button.click();
  };
  await wait(() => field("budget-title"), "Missing modal");
  const select = (id, value) => {
    const control = field(id);
    if (!(control instanceof HTMLSelectElement) || control.disabled)
      throw Error("Unavailable selector " + id);
    control.value = value;
    if (control.value !== value) throw Error("Missing option " + value);
    control.dispatchEvent(new Event("change", { bubbles: true }));
  };
  click("Usage quantity");
  await wait(() => field("budget-unit") && !field("budget-unit").disabled, "Units did not load");
  select("budget-unit", "GB");
  if (field("budget-unit").options.length !== 3) throw Error("Units are not unique");
  click("Spend");
  click("Custom cadence");
  select("budget-interval-unit", "month");
  click("Calendar month");
  select("budget-parent", "parent");
  select("budget-parent", "");
  select("threshold-kind-low", "forecast");
  select("threshold-kind-low", "actual");
  if (!field("budget-cost-basis").disabled) throw Error("Missing cost basis should stay disabled");
  select("budget-member", "ada");
  await wait(() => field("budget-member").disabled, "Member was not selected");
  input("budget-address", "ada@example.test");
  click("Add");
  await wait(() => !field("budget-address").value, "Duplicate was not resolved");
  if (document.querySelectorAll('button[aria-label="Remove Ada"]').length !== 1)
    throw Error("Duplicated member");
  document.querySelector('button[aria-label="Remove Ada"]').click();
  input("budget-title", "Storage");
  click("Query");
  await wait(query, "Missing query");
  if (getComputedStyle(query()).color !== getComputedStyle(document.body).color) {
    throw Error("Query text does not inherit the app foreground");
  }
  input("budget-query", "provider =");
  await wait(
    () => document.body.innerText.includes("Expected a quoted value"),
    "Missing annotation",
  );
  if (
    query().getAttribute("aria-invalid") !== "true" ||
    ![...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Rows")?.disabled
  )
    throw Error("Invalid query was not exposed to assistive technology");
  click("Rows");
  click("Save");
  if (!query() || window.saved) throw Error("Invalid filter accepted");
  const valid = "provider = 'aws' AND tag['env'] IS SET";
  const editor = query();
  input("budget-query", valid);
  await wait(() => {
    if (query() !== editor || document.activeElement !== editor)
      throw Error("Parse replaced active query");
    click("Rows");
    return !query();
  }, "Cannot switch to rows");
  await wait(() => /aws/i.test(document.body.innerText), "Missing provider");
  const tag = () => document.querySelector('input[aria-label="Tag key"]');
  tag().focus();
  tag().value = "envx";
  tag().setSelectionRange(1, 3, "backward");
  tag().dispatchEvent(new Event("input", { bubbles: true }));
  if (
    document.activeElement !== tag() ||
    tag().selectionStart !== 1 ||
    tag().selectionEnd !== 3 ||
    tag().selectionDirection !== "backward"
  )
    throw Error("Lost tag selection on edit");
  input(tag().id, "env");
  const picker = () => document.querySelector('button[aria-label="Filter values"]');
  const search = () => document.querySelector('input[aria-label="Filter values"]');
  picker().click();
  await wait(search, "Missing value search");
  input(search().id, "azure");
  await wait(() => document.body.innerText.includes("Azure"), "Matching value not found");
  const key = (key) =>
    search().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  const activeOption = () => field(search().getAttribute("aria-activedescendant"));
  await wait(
    () => activeOption()?.innerText.trim() === "Azure",
    "Search has no live active option",
  );
  key("Enter");
  const removeAzure = () => document.querySelector('button[aria-label="Remove Azure"]');
  await wait(removeAzure, "Selection failed");
  removeAzure().click();
  await wait(() => !removeAzure(), "Removal failed");
  key("Escape");
  const operator = () => document.querySelector('select[aria-label="Filter operator"]');
  const pattern = () => document.querySelector('input[aria-label="Filter text"]');
  const removed = (value) => document.querySelector('button[aria-label="Remove ' + value + '"]');
  select(operator().id, "contains");
  await wait(() => pattern() && removed("aws"), "Operator switch dropped a selected value");
  await wait(() => pattern()?.list?.options.length === 2, "Missing known value suggestions");
  input(pattern().id, "az");
  // Hidden Electron windows never own OS focus, so Chromium skips the
  // blur event on .blur() even when activeElement is the input.
  if (document.hasFocus()) pattern().blur();
  else pattern().dispatchEvent(new FocusEvent("blur"));
  await wait(
    () => removed("az") && document.body.innerText.includes("Matches 2 known values"),
    "Blur did not commit a matching text pattern",
  );
  pattern().focus();
  pattern().dispatchEvent(
    new KeyboardEvent("keydown", { key: "Backspace", bubbles: true, cancelable: true }),
  );
  await wait(() => !removed("az") && removed("aws"), "Backspace did not peel off the last value");
  input(pattern().id, "no-match");
  input(pattern().id, "no-match,");
  await wait(() => removed("no-match") && pattern().value === "", "Comma did not commit a pattern");
  removed("no-match").click();
  select(operator().id, "in");
  await wait(picker, "Exact values did not return");
  click("Query");
  await wait(() => query()?.value === valid, "Query did not round trip");
  click("Rows");
  click("Save these rows as a filter…");
  input("saved-filter-name", "Cloud scope");
  click("Save filter");
  const selected = () => document.querySelector('button[aria-label="Remove saved filter"]');
  await wait(selected, "Missing saved filter");
  selected().click();
  const savedPicker = document.querySelector('select[aria-label="Apply saved filter"]');
  if (!savedPicker || savedPicker.options[1].text !== "Cloud scope")
    throw Error("Saved filter missing");
  savedPicker.value = "saved-test";
  savedPicker.dispatchEvent(new Event("change", { bubbles: true }));
  await wait(selected, "Cannot reapply saved filter");
  click("Query");
  await wait(() => query()?.value === "", "Named rows were duplicated");
  // The Pog parser runs in the input handler. Save must see the latest edit
  // even if the next click occurs before the browser paints another frame.
  input("budget-query", "provider =");
  click("Save");
  if (window.saved) throw Error("Saved incomplete query after applying a filter");
  input("budget-query", "service IN ('a,b', 'storage') AND virtual_tag['team'] IS NOT SET");
  click("Rows");
  const virtual = () => document.querySelector('select[aria-label="Virtual tag"]');
  await wait(() => virtual()?.value === "team", "Saved tag omitted from refreshed options");
  click("Query");
  await wait(() => query()?.value.includes("virtual_tag['team']"), "Hidden key was lost");
  click("Save");
  await wait(() => window.saved, "Cannot save the current valid query");
  return window.saved;
}

async function main() {
  const dist = path.resolve(__dirname, "../dist/infrawrench__pog-web");
  const suite = process.argv.slice(2).find((arg) => arg.startsWith("--"));
  if (suite && suite !== "--budget")
    return require("./web-session.cjs")(dist, suite === "--session" ? "" : suite.slice(2));
  const source = fs.readFileSync(path.join(dist, "src/main.ts"), "utf8");
  // Keep the compiler's runtime bindings. Mount just the modal with local data.
  const end = source.indexOf("import { InfrawrenchApp }");
  assert.ok(end > 0, "Cannot locate the generated web app import");
  const entry = source.slice(0, end);
  assert.ok(
    !entry.includes("__pog_web_task(") && !entry.includes("__pog_web_worker("),
    "Rebuild the Pog-only web workspace first",
  );
  const modal = path.resolve(
    dist,
    "../infrawrench__pog-ui/src/components/dashboard/NewBudgetModal.ts",
  );
  const billing = path.resolve(
    dist,
    "../infrawrench__pog-ui/src/components/settings/BillingSection.ts",
  );
  const plans = require("./billing-plans.json");
  const promptPath = path.resolve(dist, "../infrawrench__pog-ui/src/components/WorkflowPrompt.ts");
  const secrets = path.resolve(dist, "../infrawrench__pog-ui/src/components/WorkflowSecrets.ts");
  const removal = path.resolve(dist, "../infrawrench__pog-ui/src/dialogs/WorkflowRemoval.ts");
  const account = path.resolve(dist, "../infrawrench__pog-ui/src/components/AddAccountModal.ts");
  const runtime = entry.match(/from "([^"]+\/runtime\.ts)"/)?.[1];
  assert.ok(runtime, "Cannot locate the Pog JSON runtime");
  const jsonModule = path.join(path.dirname(runtime), "json.ts");
  const fixture = path.join(profile, "fixture.ts");
  fs.writeFileSync(
    fixture,
    entry +
      `
    import { Json as FixtureJson } from ${JSON.stringify(jsonModule)};
    import { NewBudgetModal } from ${JSON.stringify(modal)};
    import { WorkflowPrompt } from ${JSON.stringify(promptPath)};
    import { WorkflowSecrets } from ${JSON.stringify(secrets)};
    import { RemovalPrompt } from ${JSON.stringify(removal)};
    import { AddAccountModal, credentialDefaults, editCredential } from ${JSON.stringify(account)};
    import { BillingSettingsSection } from ${JSON.stringify(billing)};
    if (location.hash==="#billing") {
      const status = ${JSON.stringify(plans["billing-prepaid"])};
      const program = { criteria:{}, githubAppConfigured:true, githubOrganizations:[
        {installationId:42, login:"example"}, {installationId:67,login:null}
      ]};
      window.billingCalls = [];
      render(__pog_component(BillingSettingsSection, {
        raw:JSON.stringify({status,program}), grants:[JSON.stringify("billing:write")], busy:false,
        onAction(method,path,body){window.billingCalls.push({method,path,body:JSON.parse(body)});}
      }), "#app");
    } else if (location.hash==="#review") {
      const type=new URLSearchParams(location.search).get("type");
      const network=type==="network";
      const writing=type==="write";
      const question={kind:"provider-review",id:"once",network,writing,
        provider:network?"HTTP":"Fixture",account:network?"https://example.org":"Development",
        operation:network?"GET":writing?"Delete resource":"Read resource",
        resourceType:network?"Network request":"Machine",accountId:network?"":"account-one",
        details:JSON.stringify({items:Array.from({length:60},(_,i)=>"field"+i)},null,2)};
      render(__pog_component(WorkflowPrompt,{question:JSON.stringify(question),
        onAnswer(value){window.answer=JSON.parse(value);}
      }),"#app");
    } else if (location.hash === "#providers") {
      window.requests = [];
      window.fetch = async (url, init) => {
        if (!url.endsWith("/api/org/sandbox/accounts/credential-options") ||
            init.method !== "POST" || init.headers.get("Authorization") !== "Bearer fixture") {
          throw Error("Invalid lookup route");
        }
        const data = JSON.parse(init.body);
        window.requests.push(data.fieldKey);
        if (data.credentials.apiKey === "old") {
          await new Promise(res => { window.release = res });
          return Response.json({options:[{id:"old",label:"Stale"}]});
        }
        if (data.credentials.apiKey !== "new" || data.pluginId !== "qdrant-cloud")
          return Response.json({error:"Fixture rejected"}, {status:400});
        if (data.fieldKey === "accountId")
          return Response.json({options:[{id:"one",label:"Account One"}]});
        if (data.fieldKey !== "clusterHosts" || data.credentials.accountId !== "one")
          return Response.json({error:"Missing dependency"},{status:400});
        if (window.requests.filter(key => key === "clusterHosts").length === 1)
          return Response.json({error:"A provider might put a credential here"},{status:502});
        return Response.json({options:[{id:"eu",label:"Paris",description:"EU"},{id:"ca",label:"Toronto"}]});
      };
      function Fixture() {
        const rows = __pog_state("rows", () => credentialDefaults("qdrant-cloud"));
        const revision = __pog_state("revision", () => 0);
        return __pog_dyn_text(() => __pog_component(AddAccountModal, {
          connection:FixtureJson.read("{}"),
          request(){ throw Error("Unexpected connection request"); },
          scope:"fixture", editRevision:revision.get(), accounts:[], desktop:false, org:"sandbox",
          token:"fixture", disabledProducts:[], selectedPluginId:"qdrant-cloud",
          pluginSearch:"", newAccountName:"Example", credentials:rows.get(), saving:false, issue:"",
          onSearchChange(){},onSelectPlugin(){},onNameChange(){},onClose(){},
          onCredentialChange(session,key,value) {
            if (session!=="fixture") throw Error("Wrong session");
            rows.set(editCredential(rows.get(),key,value));
            revision.set(revision.get()+1);
          },
          onSave(payload){window.account=JSON.parse(payload)}
        }));
      }
      render(__pog_component(Fixture,{}),"#app");
    } else if (location.hash === "#secrets") {
      window.actions = [];
      function SecretsFixture() {
        const pending = __pog_state("pending", () => null);
        return __pog_dyn_text(() => {
          const target = pending.get();
          if (target) return __pog_component(RemovalPrompt, {
            name:target.name, secret:true,
            answer(confirmed) {
              pending.set(null);
              if (confirmed) window.actions.push(["delete",target.id,""]);
            }
          });
          return __pog_component(WorkflowSecrets, {
            scope: "test", assigned: '["one"]', locked: false, issue: "",
            items: [JSON.stringify({id:"one",name:"API_TOKEN",hasValue:true})],
            action: (kind,id,name,value) => {
              if ((kind === "create" && value !== "synthetic initial") ||
                  (kind === "rotate" && value !== "synthetic rotated") ||
                  (kind === "delete" && value !== "")) throw Error("Incorrect action payload");
              if (kind === "delete") pending.set({id,name});
              else window.actions.push([kind,id,name]);
            }
          });
        });
      }
      render(__pog_component(SecretsFixture, {}), "#app");
    } else render(__pog_component(NewBudgetModal, {
      instance:"new", initial:"{}", saving:false, problem:"", scenarios:[], accounts: [], parents: [JSON.stringify({id:"parent",currency:"USD",name:"Parent"})], saved: [],
      emailOptions: JSON.stringify({emailAvailable:true,members:[{userId:"ada",name:"Ada",email:"ada@example.test"}],memberDomains:[],settings:{allowedDomains:[],externalPolicy:"any"}}),
      load: (dimension) => JSON.stringify({values:dimension==="usage-units" ? [{value:"GB"},"GB","hours"] : [{value:"aws",label:"AWS"},{value:"azure",label:"Azure"}]}),
      createFilter: payload => JSON.stringify({...JSON.parse(payload), id:"saved-test"}),
      onSave: payload => { window.saved = JSON.parse(payload) }, onClose: () => {}
    }), "#app");
  `,
  );
  execFileSync("bun", [
    "build",
    fixture,
    "--target",
    "browser",
    "--outfile",
    path.join(profile, "main.js"),
  ]);
  const html = path.join(profile, "index.html");
  // The deployed page loads /main.js from the origin. Under file: that
  // would address the filesystem root. Keep both pages in the test profile.
  const appDir = path.join(profile, "app");
  fs.cpSync(path.join(dist, "web"), appDir, { recursive: true });
  const appHtml = path.join(appDir, "index.html");
  const localPage = fs.readFileSync(appHtml, "utf8").replace('src="/main.js"', 'src="./main.js"');
  fs.writeFileSync(appHtml, localPage);
  fs.writeFileSync(html, localPage);
  const win = new BrowserWindow({
    show: false,
    width: 1280,
    height: 820,
    webPreferences: {
      sandbox: true,
      nodeIntegration: false,
      contextIsolation: true,
      backgroundThrottling: false,
    },
  });
  const page = win.webContents;
  page.session.webRequest.onBeforeRequest({ urls: ["http://*/*", "https://*/*"] }, (_, cb) =>
    cb({ cancel: true }),
  );
  const errors = [];
  page.on("console-message", (event) => {
    if (event.level === "error") {
      errors.push(event.message);
      console.error(event.message);
    }
  });
  await win.loadFile(appHtml);
  assert.ok(
    await page.executeJavaScript('document.querySelector("#app").innerText.trim()'),
    "Blank web app",
  );
  const checkAccount = require("./web-accounts.cjs");
  await page.executeJavaScript(
    "window.addEventListener('error', e=>console.error(e.error?.stack))",
  );
  assert.equal(await page.executeJavaScript(`(${checkAccount.toString()})()`), true);
  console.log("Browser account fields replay passed");
  await win.loadFile(html);
  await page.executeJavaScript(
    "window.addEventListener('error', e=>console.error(e.error?.stack))",
  );
  const saved = await page.executeJavaScript(`(${replay.toString()})()`);
  assert.equal(saved.savedFilterId, "saved-test");
  assert.equal(saved.name, "Storage");
  assert.equal(saved.amountCents, 100000);
  assert.deepEqual(saved.filters, [
    { dimension: "service", op: "in", values: ["a,b", "storage"] },
    { dimension: "virtual_tag", tagKey: "team", op: "is_not_set", values: [] },
  ]);
  assert.deepEqual(errors, []);
  if (!suite && process.argv[2])
    fs.writeFileSync(process.argv[2], (await page.capturePage()).toPNG());
  console.log("Browser budget query replay passed");
  await win.loadFile(html, { hash: "billing", query: { view: "billing" } });
  const checkBilling = require("./web-billing.cjs");
  const requests = await page.executeJavaScript(`(${checkBilling.toString()})()`);
  assert.deepEqual(requests, [
    { method: "POST", path: "/billing/capacity/checkout", body: { quantity: 3 } },
    { method: "POST", path: "/billing/open-source/verify", body: { installationId: 67 } },
  ]);
  assert.deepEqual(errors, []);
  console.log("Browser billing slot controls and organization picker passed");
  if (suite === "--budget") return;
  const checkSecrets = require("./web-workflow-secrets.cjs");
  await win.loadFile(html, { hash: "secrets", query: { view: "workflow" } });
  const actions = await page.executeJavaScript(`(${checkSecrets.toString()})()`);
  assert.deepEqual(actions, [
    ["create", "", "stripe.apiKey"],
    ["rotate", "one", "API_TOKEN"],
    ["delete", "one", ""],
  ]);
  assert.deepEqual(errors, []);
  console.log("Browser workflow secrets replay passed");
  for (const type of ["read", "write", "network"]) {
    await win.loadFile(html, { hash: "review", query: { type } });
    const review = await page.executeJavaScript(`(() => {
      const dialog=document.querySelector('[role="alertdialog"]');
      const buttons=[...dialog.querySelectorAll("button")];
      const title=dialog.getAttribute("aria-label");
      const warning=dialog.innerText;
      const scroll=dialog.querySelector("pre").closest(".overflow-y-auto");
      buttons[0].click();
      const denied=window.answer;
      buttons[1].click();
      return {title,warning,labels:buttons.map(b=>b.innerText),denied,allowed:window.answer,
        overflow:scroll.scrollHeight>scroll.clientHeight};
    })()`);
    assert.equal(
      review.title,
      type === "network" ? "Review network request" : "Review provider request",
    );
    assert.equal(review.denied, null);
    assert.equal(review.allowed, "once");
    assert.equal(review.overflow, true);
    assert.deepEqual(review.labels, [
      "Deny",
      type === "network"
        ? "Allow request once"
        : type === "write"
          ? "Allow change once"
          : "Allow read once",
    ]);
    assert.ok(
      review.warning.includes(
        type === "network" ? "hidden headers" : type === "write" ? "charges" : "returned data",
      ),
    );
  }
  console.log("Browser workflow read, write and network approvals passed");
  await win.loadFile(html, { hash: "providers" });
  const checkProviders = require("./web-providers.cjs");
  const result = await page.executeJavaScript(`(${checkProviders.toString()})()`);
  assert.deepEqual(result, ["accountId", "accountId", "clusterHosts", "clusterHosts"]);
  assert.deepEqual(errors, []);
  console.log("Browser provider picker replay passed");
  await require("./web-session.cjs")(dist);
}

app
  .whenReady()
  .then(main)
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => {
    for (const win of BrowserWindow.getAllWindows()) win.destroy();
    if (!process.env.POG_TEST_PROFILE) {
      try {
        cleanup(profile);
      } catch (e) {
        console.error(e);
        process.exitCode = 1;
      }
    }
    app.exit(process.exitCode || 0);
  });
