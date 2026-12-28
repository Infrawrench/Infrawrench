const assert = require("node:assert/strict");

module.exports = () => {
  let active = false;
  let nextId = 1;
  let refuseRemoval = true;
  let refuseImport = true;
  let iterations = 0;
  let reads = 0;
  const writes = [];
  const unexpected = [];
  const { csv, preview } = require("./currency.json");
  const data = structuredClone(require("./organization.json")["/currency"]);
  data.feed = {
    latestRateDate: "2026-11-26",
    earliestRateDate: "1999-01-04",
    currencies: ["EUR", "GBP", "JPY", "USD"],
    lastError: "Feed delayed",
    sourceUrl: "https://example.test/feed",
  };
  const reject = (error) => Response.json({ error }, { status: 400 });
  async function route(req) {
    if (!active) return;
    const path = new URL(req.url).pathname.replace(/^\/api\/org\/green/, "");
    if (!/^\/currency\b/.test(path)) return;
    const method = req.method;
    if (method === "GET" && path === "/currency") {
      reads++;
      return Response.json(data);
    }
    const body = method === "DELETE" ? null : await req.json();
    writes.push({ method, path, body });
    if (method === "PUT" && path === "/currency") {
      if (body.displayCurrency === "ERR") return reject("Unknown display currency");
      const { displayCurrency, autoRates, rateBasis } = Object.assign(data, body);
      return Response.json({ displayCurrency, autoRates, rateBasis });
    }
    if (method === "PUT" && path === "/currency/rates") {
      if (body.rate === "99") return reject("Rate update failed");
      if (body.rate === "98") return Response.json({ id: "unconfirmed" });
      let row = data.rates.find(
        (r) =>
          r.fromCurrency === body.fromCurrency &&
          r.toCurrency === body.toCurrency &&
          r.effectiveFrom === body.effectiveFrom,
      );
      if (!row) {
        row = { id: "rate/" + nextId++ };
        data.rates.push(row);
      }
      Object.assign(row, body, { rate: Number(body.rate).toFixed(10) });
      return Response.json(row);
    }
    if (method === "DELETE") {
      const index = data.rates.findIndex(
        (r) => path === "/currency/rates/" + encodeURIComponent(r.id),
      );
      if (index >= 0) {
        if (refuseRemoval && data.rates.length === 1) {
          refuseRemoval = false;
          return reject("Cannot delete a locked rate");
        }
        data.rates.splice(index, 1);
        return Response.json({ ok: true });
      }
    }
    if (method === "POST" && path === "/currency/rates/import") {
      if (body.csv === "bad-file") return reject("The file is missing a header");
      if (body.csv === csv) {
        if (body.dryRun) return Response.json(preview);
        if (refuseImport) {
          refuseImport = false;
          return reject("Please try again");
        }
        const updated = structuredClone(preview);
        updated.counts.update = 1;
        updated.counts.create = 0;
        updated.rows[0].action = "update";
        updated.rows[0].previousRate = "100.0000000000";
        if (iterations++ === 0) return Response.json(updated);
        data.rates.push({ ...updated.rows[0].rate, id: "imported" });
        return Response.json({ ...updated, applied: true });
      }
    }
    unexpected.push(method + " " + path);
    return reject("Unexpected currency request");
  }

  async function replay(evaluate, waitFor) {
    const { press, field, check, run, wait } = require("./ui-replay.cjs")(evaluate, "currency");
    const value = (id) => run((id) => document.getElementById(id)?.value, id);
    const disabled = (label) =>
      run(
        (label) =>
          [...document.querySelectorAll("button")].find((b) => b.innerText.trim() === label)
            ?.disabled,
        label,
      );
    const last = (method, path, body = null) =>
      assert.deepEqual(writes.at(-1), { method, path, body });
    active = true;
    try {
      await evaluate(
        '[...document.querySelectorAll("button")].findLast(el=>el.innerText.trim()==="Settings").click()',
      );
      await waitFor('document.body.innerText.includes("Break-glass Access")', "Settings");
      await press("Currency");
      await check("feed", "The last fetch failed: Feed delayed.");
      await check("coverage", "Covered: EUR, GBP, JPY, USD.");
      assert.equal(reads, 1);
      await field("display-currency", "$1a");
      assert.equal(await disabled("Save"), true);
      await field("display-currency", "eur");
      assert.equal(await value("display-currency"), "EUR");
      await field("currency-auto");
      last("PUT", "/currency", { displayCurrency: "USD", autoRates: true });
      assert.equal(await value("display-currency"), "USD");
      await field("currency-month_end");
      last("PUT", "/currency", { displayCurrency: "USD", rateBasis: "month_end" });
      await field("display-currency", "err");
      await press("Save");
      await check("rejected", "Unknown display currency");
      assert.equal(await value("display-currency"), "ERR");
      await field("display-currency", "gbp");
      await press("Save");
      await check("saved", "Converting into GBP", "Unknown display currency");
      assert.equal(await value("rate-to"), "GBP");
      await field("rate-to", "cad");
      await press("Turn conversion off");
      last("PUT", "/currency", { displayCurrency: null });
      await check("off", "Conversion is off.", "Turn conversion off");
      await field("currency-daily");
      last("PUT", "/currency", { displayCurrency: null, rateBasis: "daily" });
      await field("display-currency", "USD");
      await press("Save");
      await check("on", "Converting into USD.");
      assert.equal(await value("rate-to"), "CAD");
      assert.equal(reads, 1);
      await field("rate-from", "eur");
      await field("rate-value", "1.085");
      await field("rate-start", "2026-01-15");
      await field("rate-until", "2026-01-14");
      await check("range", "The end date must be on or after the start date.");
      assert.equal(await disabled("Add rate"), true);
      await field("rate-until", "2026-02-01");
      await press("Add rate");
      await check("stale", "One rate is not used");
      assert.deepEqual(
        await run(() => {
          const rates = document.querySelector('[role="table"][aria-label="Exchange rates"]');
          const values = (role) =>
            [...rates.querySelectorAll('[role="' + role + '"]')].map((field) =>
              field.textContent.trim(),
            );
          return [values("columnheader").slice(0, 5), values("cell").slice(0, 5)];
        }),
        [
          ["From", "To", "Rate", "Effective from", "Until"],
          ["EUR", "CADunused", "1.0850000000", "2026-01-15", "2026-02-01"],
        ],
      );
      const original = {
        fromCurrency: "EUR",
        toCurrency: "CAD",
        rate: "1.085",
        effectiveFrom: "2026-01-15",
        effectiveTo: "2026-02-01",
      };
      last("PUT", "/currency/rates", original);
      assert.equal(await value("rate-from"), "");
      await press("Edit");
      assert.equal(await value("rate-value"), "1.085");
      await press("Cancel");
      assert.equal(await value("rate-to"), "USD");
      await press("Edit");
      await field("rate-value", "2.");
      await press("Save rate");
      await check("replace", "2.0000000000");
      last("PUT", "/currency/rates", { ...original, rate: "2" });
      assert.equal(data.rates.length, 1);
      await press("Edit");
      await field("rate-to", "usd");
      await field("rate-value", "99");
      await press("Save rate");
      await check("error", "Rate update failed");
      assert.equal(await value("rate-from"), "EUR");
      assert.equal(await value("rate-value"), "99");
      assert.equal(await value("rate-to"), "USD");
      await field("rate-value", "98");
      await press("Save rate");
      await check("unconfirmed", "Couldn’t confirm the currency change.");
      assert.equal(data.rates[0].id, "rate/1");
      await field("rate-value", "1.27");
      await field("rate-until", "");
      await press("Save rate");
      await check("moved", "open-ended", "One rate is not used");
      assert.deepEqual(writes.at(-2), {
        method: "PUT",
        path: "/currency/rates",
        body: { ...original, rate: "1.27", toCurrency: "USD", effectiveTo: null },
      });
      last("DELETE", "/currency/rates/rate%2F1");
      const before = writes.length;
      await press("Remove");
      await check("confirm", "No spend is lost.");
      assert.equal(
        await run(() => document.querySelector('[role="alertdialog"] span')?.textContent),
        "Delete the EUR → USD rate effective 2026-01-15?\n\nIts days fall back to the next-older rate, then automatic rates, or show unconverted. No spend is lost.",
      );
      assert.equal(await run(() => document.activeElement?.innerText), "Cancel");
      await run(() =>
        document.activeElement.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
        ),
      );
      await check("cancel-keyboard", "open-ended", "No spend is lost.");
      assert.equal(writes.length, before);
      await press("Remove");
      await press("Cancel");
      assert.equal(writes.length, before);
      await press("Remove");
      await press("Delete rate");
      await check("reject-delete", "Cannot delete a locked rate");
      await press("Delete rate");
      await check("deleted", "No rates yet.", "Cannot delete a locked rate");
      last("DELETE", "/currency/rates/rate%2F2");

      await run((csv) => {
        const choose = HTMLInputElement.prototype.click;
        const save = HTMLAnchorElement.prototype.click;
        const files = [
          new Uint8Array(2097153),
          new Uint8Array([255]),
          "bad-file",
          csv,
          null,
          csv,
          csv,
        ];
        window.restoreCurrency = () => {
          HTMLInputElement.prototype.click = choose;
          HTMLAnchorElement.prototype.click = save;
          delete window.currencyDownload;
          delete window.currencyAccept;
          delete window.completeCurrencyPicker;
          delete window.restoreCurrency;
        };
        HTMLInputElement.prototype.click = function () {
          if (this.type !== "file") return choose.call(this);
          window.currencyAccept = this.accept;
          const next = files.shift();
          if (next === null) return this.dispatchEvent(new Event("cancel"));
          const list = new DataTransfer();
          list.items.add(new File([next ?? csv], "rates.csv", { type: "text/csv" }));
          this.files = list.files;
          const complete = () => this.dispatchEvent(new Event("change", { bubbles: true }));
          if (next === undefined) window.completeCurrencyPicker = complete;
          else complete();
        };
        HTMLAnchorElement.prototype.click = function () {
          window.currencyDownload = this.download;
        };
      }, csv);
      await press("Download template");
      assert.equal(await evaluate("window.currencyDownload"), "exchange-rates-template.csv");
      const beforeFiles = writes.length;
      await press("Upload CSV…");
      await check("too-large", "larger than 512 KB");
      assert.equal(
        await evaluate("window.currencyAccept"),
        ".csv,text/csv,.tsv,text/tab-separated-values,.txt",
      );
      await press("Upload CSV…");
      await check("unreadable", "Couldn’t read the file");
      assert.equal(writes.length, beforeFiles);
      await press("Upload CSV…");
      await check("file-error", "The file is missing a header");
      const upload = "/currency/rates/import";
      await press("Upload CSV…");
      await check("preview", "Rate must be positive.", "missing a header");
      last("POST", upload, { csv, dryRun: true });
      assert.equal(await disabled("Import 1 rates"), true);
      await field("currency-skip-invalid");
      assert.equal(await disabled("Import 1 rates"), false);
      await press("Upload CSV…");
      await check("picker-cancelled", "Rate must be positive.");
      assert.equal(await disabled("Import 1 rates"), false);
      await press("Upload CSV…");
      await check("new-file", "Rate must be positive.");
      assert.equal(await disabled("Import 1 rates"), true);
      await press("Cancel");
      await check("cancel", "Upload CSV…", "Rate must be positive.");
      assert.equal(data.rates.length, 0);
      await press("Upload CSV…");
      await check("preview-again", "rates.csv");
      await field("currency-skip-invalid");
      await press("Import 1 rates");
      await check("refused", "Please try again");
      last("POST", upload, { csv, skipInvalid: true });
      await press("Import 1 rates");
      await check("reclassified", "(was 100)", "Please try again");
      assert.equal(data.rates.length, 0);
      await press("Import 1 rates");
      await check("done", "Imported: 0 new, 1 replaced, 0 unchanged.", "Skip the rows with errors");
      await wait(
        "Imported rate",
        (text) => text.includes("1.08") && !text.includes("No rates yet."),
      );
      // A native file picker may resolve after navigation, even after returning
      // to the same section. Its previous visit cannot submit into this one.
      const beforeNavigation = writes.length;
      await press("Upload CSV…");
      await check("picking", "Checking…");
      await press("Team");
      await check("left", "Members (", "Checking…");
      await press("Currency");
      await check("returned", "Upload CSV…", "Imported:");
      await evaluate("window.completeCurrencyPicker()");
      await check("late-picker", "Upload CSV…", "rates.csv");
      assert.equal(writes.length, beforeNavigation);
      assert.deepEqual(unexpected, []);
      await press("Home");
      console.log(
        "Browser Currency settings, feed, failed edits, moved rates, deletion and CSV imports passed",
      );
    } finally {
      await evaluate("window.restoreCurrency?.()");
      active = false;
    }
  }
  return { route, replay };
};
