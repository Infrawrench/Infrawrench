const assert = require("node:assert/strict");
const samples = require("./tools.json");
const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

module.exports = () => {
  const data = structuredClone(samples);
  const calls = [];
  let active = false,
    retry = true,
    releasePreview,
    failSend = true;
  const refuse = (error) => Response.json({ error }, { status: 409 });
  const last = (key) => calls.findLast(([k]) => k === key)?.[1];
  const count = (key) => calls.filter(([k]) => k === key).length;
  const previewPath = "/managed-accounts/assignments/preview";
  const customer = "/managed-accounts",
    profiles = "/billing-profiles";
  data["/accounts"] = [{ id: "prod", displayName: "Production", pluginId: "aws" }];
  data["/cost-centres"].push({
    ...data["/cost-centres"][0],
    id: "compute",
    name: "Compute",
    parentId: "platform",
  });
  data["/invoices/draft"].lines[0].effects = [{ key: "margin", amount: 60 }];
  data["/invoices/draft"].derivation.effects = [
    { key: "margin", label: "Operations", totals: { GBP: 60 } },
  ];
  data["/managed-accounts/unassigned"].rows.push({
    kind: "unallocated",
    id: null,
    name: null,
    amounts: { GBP: 3 },
  });
  async function route(req) {
    if (!active) return;
    const url = new URL(req.url);
    if (!url.pathname.startsWith("/api/org/green/")) return;
    const path = url.pathname.replace(/^\/api\/org\/green/, "");
    if (
      !/^\/(managed-accounts|invoices|billing-profiles|cost-centres|accounts|costs\/dimensions|billing-rules\/preview)(\/|$)/.test(
        path,
      )
    )
      return;
    const key = req.method + " " + path;
    const body =
      req.method === "GET" || req.method === "DELETE" || path.endsWith("/approve")
        ? null
        : await req.json();
    calls.push([key, body, url.search]);
    if (key === "GET /costs/dimensions") {
      return Response.json({
        values:
          url.searchParams.get("dimension") === "service"
            ? [{ value: "db", label: "Database" }]
            : [{ value: "aws", label: "AWS" }],
      });
    }
    if (req.method === "GET" && Object.hasOwn(data, path)) return Response.json(data[path]);
    if (key === "POST " + previewPath) {
      if (count(key) === 1) {
        await new Promise((resolve) => {
          releasePreview = resolve;
        });
        return refuse("Stale assignment");
      }
      return Response.json(data[key]);
    }
    if (key === "POST /managed-accounts/assignments") return Response.json({ ok: true });
    if (key === "POST /billing-rules/preview") return Response.json(data[key]);
    for (const base of [customer, profiles]) {
      if (key === "POST " + base && base === customer && retry) {
        retry = false;
        return refuse("Name already in use");
      }
      if (key === "POST " + base || key === "PUT " + base + "/created") {
        const entry = {
          ...(data[base].find((x) => x.id === "created") ?? data[base].at(-1)),
          ...body,
          id: "created",
          managedAccountIds: [],
          invoiceCount: 0,
        };
        data[base] = [entry, ...data[base].filter((x) => x.id !== "created")];
        return Response.json(entry);
      }
      if (key === "DELETE " + base + "/created") {
        data[base] = data[base].filter((x) => x.id !== "created");
        return Response.json({ ok: true });
      }
    }
    const raised = "/invoices/raised";
    if (key === "POST /invoices") {
      data[raised] = { ...data["/invoices/draft"], ...body, id: "raised" };
      return Response.json(data[raised]);
    }
    if (key === "GET " + raised + "/pdf")
      return new Response("%PDF-test", { headers: { "Content-Type": "application/pdf" } });
    if (key === "GET " + raised + "/export") return new Response("label,amount\nPlatform,1200");
    if (key === "POST " + raised + "/approve") {
      data[raised] = { ...data["/invoices/issued"], id: "raised" };
      return Response.json(data[raised]);
    }
    if (key === "POST " + raised + "/send") {
      if (failSend) {
        failSend = false;
        return refuse("Recipient refused");
      }
      data[raised] = { ...data["/invoices/sent"], id: "raised" };
      return Response.json(data[raised]);
    }
    if (key === "POST " + raised + "/void") {
      data[raised] = { ...data[raised], status: "void", voidReason: body.reason };
      return Response.json({ invoice: data[raised], replacement: data["/invoices/draft"] });
    }
    if (key === "DELETE /invoices/draft") {
      data["/invoices"] = data["/invoices"].slice(1);
      return Response.json({ ok: true });
    }
    return refuse("Unexpected request " + key);
  }
  async function replay(evaluate, wait) {
    const { has, button, click, close } = require("./web-cards.cjs")(evaluate, wait);
    const dialog = 'document.querySelector("[role=dialog]")';
    const modal = (label) => click(label, dialog);
    const text = (label) => wait(has(label), "Missing " + label);
    const closed = () => wait("!" + dialog, "Dialog stayed open");
    const field = (name, index = 0) =>
      `[...(document.querySelector("[role=dialog]")??document).querySelectorAll("input,select,textarea")].filter(el=>el.getAttribute("aria-label")===${JSON.stringify(name)})[${index}]`;
    const fill = async (name, value, index = 0) => {
      const selector = field(name, index);
      await wait(selector + "?.disabled===false", "Missing field " + name);
      await evaluate(
        `{const el=${selector};el.focus();el.value=${JSON.stringify(value)};el.dispatchEvent(new Event(el.tagName==="SELECT"?"change":"input",{bubbles:true}));}`,
      );
    };
    const toggle = async (name) => {
      const selector = field(name);
      await wait(selector + "?.disabled===false", "Missing checkbox " + name);
      await evaluate(selector + ".click()");
    };
    const focusLabel = async (name) => {
      const input = field(name);
      await wait(input + "?.labels?.length===1", "Missing linked label for " + name);
      await evaluate(input + ".labels[0].click()");
      await wait(input + "===document.activeElement", "Label did not focus " + name);
    };
    const blocked = async (label, scope = dialog) =>
      assert.equal(await evaluate(button(label, scope) + "?.disabled"), true, label);
    active = true;
    if (!(await evaluate("!!" + button("Invoices")))) await click("Costs");
    await click("Invoices");
    await text("New customer");
    await click("New customer");
    await text("Cost basis");
    await blocked("Save");
    await focusLabel("Name");
    await focusLabel("Billing address");
    await focusLabel("Cost basis");
    assert.equal(await evaluate(field("Billing currency") + ".maxLength"), 3);
    assert.match(await evaluate(field("Cost basis") + ".title"), /spread across the days/);
    await fill("Name", "Northwind");
    await fill("Contact email", " billing@example.invalid ");
    await fill("Billing address", "3 Example Road\nLondon");
    await fill("Billing profile", "north");
    await text("Invoices will be issued in GBP");
    await fill("Billing currency", "gbp");
    await fill("Cost basis", "cash");
    assert.match(await evaluate(field("Cost basis") + ".title"), /What the providers charged/);
    await toggle("Production");
    await toggle("Data");
    await toggle("Re-rate usage to the providers’ public on-demand list prices");
    await fill("Provider", "aws");
    await fill("Service", "db");
    await modal("Add");
    await text("AWS · db");
    await fill("Credits", "partial");
    await fill("% to the customer, Credits", "100");
    await text("needs a share between");
    await blocked("Save");
    await fill("% to the customer, Credits", "25");
    await modal("Save");
    await text("Name already in use");
    await modal("Save");
    await closed();
    await text("Northwind");
    const saved = last("POST " + customer);
    assert.equal(saved.contactEmail, "billing@example.invalid");
    assert.equal(saved.billingCurrency, "GBP");
    assert.equal(saved.costBasis, "cash");
    assert.equal(saved.billingProfileId, "north");
    assert.deepEqual(saved.costCentreIds, ["data"]);
    assert.deepEqual(saved.accountIds, ["prod"]);
    assert.deepEqual(saved.pricing.credits, { mode: "partial", passThroughPercent: 25 });
    assert.deepEqual(saved.pricing.rerate.scope, [{ pluginId: "aws", service: "db" }]);
    await click("Edit");
    await modal("Preview against that month");
    await text("Nothing was saved");
    assert.equal(last("POST /billing-rules/preview").managedAccountId, "created");
    await fill("Preview month", "2026-03");
    await wait("!" + has("Nothing was saved"), "Quote survived a new period");
    await fill("Contact name", "Harper");
    await modal("Save");
    await closed();
    assert.equal(last("PUT " + customer + "/created").contactName, "Harper");
    await click("Retire");
    await modal("Cancel");
    assert.equal(count("DELETE " + customer + "/created"), 0);
    await click("Retire");
    await modal("Retire");
    await closed();
    await wait("!" + has("Northwind"), "Retired account still listed");

    await click("Billing profiles");
    await text("UK services");
    await blocked("Delete", "document");
    await click("New profile");
    await text("Profile name");
    await blocked("Save");
    await focusLabel("Number prefix");
    assert.equal(await evaluate(field("Number prefix") + ".maxLength"), 16);
    assert.equal(
      await evaluate(field("Invoice currency (blank: each customer's own)") + ".maxLength"),
      3,
    );
    const terms = field("Payment terms, days (blank: no due date, 0: due on receipt)");
    assert.equal(await evaluate(terms + ".min"), "0");
    assert.equal(await evaluate(terms + ".max"), "365");
    assert.equal(await evaluate(field("First number") + ".min"), "1");
    await fill("Profile name (only shown to you)", "South office");
    await fill("To", "pay@example.invalid, sales@example.invalid");
    await fill("Cc", "billing@example.invalid");
    await fill("SWIFT / BIC", "EXAMPLE1");
    await fill("Number prefix", "SOUTH");
    await modal("Add tax");
    await fill("Tax name", "VAT");
    await fill("Rate in percent", "20");
    await text("SOUTH-");
    // Supply in-memory files via the browser's real FileReader.
    await evaluate(`{
      window.__choose=HTMLInputElement.prototype.click;
      window.__files=["oversize","bad","${png}"];
      HTMLInputElement.prototype.click=function(){
        if(this.type!=="file")return window.__choose.call(this);
        const payload=window.__files.shift();
        const bytes=payload==="oversize"?new Uint8Array(102401):payload==="bad"?new Uint8Array(12):Uint8Array.from(atob(payload),c=>c.charCodeAt(0));
        const files=new DataTransfer();
        files.items.add(new File([bytes],"logo.png",{type:"image/png"}));
        this.files=files.files;
        this.dispatchEvent(new Event("change"));
      };void 0
    }`);
    try {
      await modal("Upload logo");
      await text("must be 100 KB or smaller");
      await modal("Upload logo");
      await text("Choose a PNG or JPEG");
      await modal("Upload logo");
      await text("Remove logo");
      await wait(
        "document.querySelector('img[alt=\"Logo preview\"]')?.naturalWidth===1",
        "Logo did not decode",
      );
    } finally {
      await evaluate("HTMLInputElement.prototype.click=window.__choose;void 0");
    }
    await modal("Save");
    await closed();
    await text("South office");
    const profile = last("POST " + profiles);
    assert.deepEqual(profile.toEmails, ["pay@example.invalid", "sales@example.invalid"]);
    assert.deepEqual(profile.taxRates, [{ name: "VAT", rate: 20 }]);
    assert.equal(profile.bank.bic, "EXAMPLE1");
    assert.equal(profile.logo, "data:image/png;base64," + png);
    await click("Edit");
    await modal("Save");
    await closed();
    assert.equal(Object.hasOwn(last("PUT " + profiles + "/created"), "logo"), false);
    await click("Edit");
    await modal("Remove logo");
    await modal("Remove");
    await modal("Save");
    await closed();
    assert.deepEqual(last("PUT " + profiles + "/created").taxRates, []);
    assert.equal(last("PUT " + profiles + "/created").logo, null);
    await click("Delete");
    await modal("Delete");
    await closed();
    await wait("!" + has("South office"), "Removed profile still shown");
    await click("Invoices and customers");
    await click("Review");
    await text("Not attributable to a connected account");
    await toggle("Select every row");
    await click("Assign 1 selected…");
    await text("Working it out");
    for (let n = 0; !releasePreview && n < 100; n++) await new Promise((r) => setTimeout(r, 20));
    assert.ok(releasePreview);
    await blocked("Assign 1 to Acorn Labs");
    await fill("From", "2026-10-01");
    await text("Spend in period");
    releasePreview();
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(await evaluate(has("Stale assignment")), false);
    assert.equal(last("POST " + previewPath).periodFrom, "2026-10-01");
    await modal("Assign 1 to Acorn Labs");
    await closed();
    assert.deepEqual(last("POST /managed-accounts/assignments"), {
      managedAccountId: "customer",
      costCentreIds: ["data"],
      accountIds: [],
    });
    await click("Invoices and customers");
    await click("Assign in bulk");
    await text("Select cost centres or accounts");
    await focusLabel("Assign to");
    await focusLabel("From");
    await focusLabel("To");
    const platform = field("Platform, billed to Acorn Labs"),
      compute = field("Platform → Compute");
    await wait("!!" + platform + " && !!" + compute, "Missing cost centre labels");
    const left = (selector) => evaluate(selector + ".getBoundingClientRect().left");
    const rootX = await left(platform);
    assert.equal((await left(compute)) - rootX, 12);
    const ownerClick = () =>
      evaluate(
        `[...${platform}.closest("label").querySelectorAll("span")].find(el=>el.innerText==="Acorn Labs").click()`,
      );
    await ownerClick();
    await text("Spend in period");
    assert.equal(await evaluate(platform + ".checked"), true);
    assert.deepEqual(last("POST " + previewPath).costCentreIds, ["platform"]);
    await ownerClick();
    await text("Select cost centres or accounts");
    assert.equal(await evaluate(platform + ".checked"), false);
    await fill("Filter cost centres and accounts", "Compute");
    await text("Platform → Compute");
    assert.equal(await left(compute), rootX);
    await fill("Filter cost centres and accounts", "Prod");
    await text("No cost centres match.");
    await toggle("Production");
    await fill("Assign to", "");
    await text("Spend in period");
    assert.equal(last("POST " + previewPath).managedAccountId, null);
    assert.deepEqual(last("POST " + previewPath).accountIds, ["prod"]);
    await modal("Cancel");
    assert.equal(count("POST /managed-accounts/assignments"), 1);

    await closed();
    await click("Raise invoice");
    await fill("Period from", "2026-12-02");
    await fill("Period to", "2026-12-01");
    await modal("Raise draft");
    await text("Choose a valid period.");
    assert.equal(count("POST /invoices"), 0);
    await fill("Period to", "2026-12-15");
    await fill("Notes (printed on the invoice)", "December");
    await modal("Raise draft");
    await closed();
    await text("Draft invoice");
    assert.deepEqual(last("POST /invoices"), {
      managedAccountId: "customer",
      periodFrom: "2026-12-02",
      periodTo: "2026-12-15",
      notes: "December",
    });
    await blocked("Send", "document");
    await blocked("Void", "document");
    const operationCount = await evaluate("document.body.innerText.split('Operations').length");
    await click("Show what changed this line");
    await wait(
      "document.body.innerText.split('Operations').length===" + (operationCount + 1),
      "Pricing details did not expand",
    );
    await evaluate(`{
      window.__invoiceDownloads=[];
      window.__saveInvoice=HTMLAnchorElement.prototype.click;
      HTMLAnchorElement.prototype.click=async function(){
        if(this.href.startsWith("blob:"))window.__invoiceDownloads.push([this.download,await (await fetch(this.href)).text()]);
      };void 0
    }`);
    try {
      await click("Download CSV");
      await wait("__invoiceDownloads.length===1", "Missing CSV");
      await click("Download PDF");
      await wait("__invoiceDownloads.length===2", "Missing PDF");
      assert.deepEqual(await evaluate("__invoiceDownloads"), [
        ["draft-raised.csv", "label,amount\nPlatform,1200"],
        ["draft-raised.pdf", "%PDF-test"],
      ]);
    } finally {
      await evaluate("HTMLAnchorElement.prototype.click=window.__saveInvoice;void 0");
    }
    await click("Approve");
    await text("Not sent yet.");
    await blocked("Approve", "document");
    assert.equal(await evaluate("!!" + button("Delete draft")), false);
    await click("Send");
    await text("Recipient refused");
    assert.deepEqual(last("POST /invoices/raised/send"), { resend: false });
    await click("Send");
    await text("Send again");
    await click("Send again");
    await text("Send another copy?");
    await modal("Cancel");
    assert.equal(count("POST /invoices/raised/send"), 2);
    await click("Send again");
    await modal("Send again");
    await closed();
    assert.deepEqual(last("POST /invoices/raised/send"), { resend: true });
    await click("Void");
    await text("Reason (required)");
    await blocked("Void invoice");
    await fill("Reason (required)", "Replace scope");
    await modal("Void invoice");
    await closed();
    await text("Draft invoice");
    assert.deepEqual(last("POST /invoices/raised/void"), {
      reason: "Replace scope",
      supersede: true,
    });
    await click("Delete draft");
    await modal("Delete draft");
    await closed();
    await text("New customer");
    assert.equal(count("DELETE /invoices/draft"), 1);
    await close();
    active = false;
    console.log(
      "Browser invoice controls, assignment previews, profiles, pricing, lifecycle and downloads passed",
    );
  }
  return { route, replay };
};
