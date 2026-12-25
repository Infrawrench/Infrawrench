const assert = require("node:assert/strict");
const { setTimeout: delay } = require("node:timers/promises");

const target = {
  accountId: "example",
  resourceId: "network",
  pluginId: "aws",
  resourceTypeId: "vpc",
};
const source = {
  accountId: "11111111-2222-4333-8444-555555555555",
  id: "storage",
  pluginId: "provider",
  resourceTypeId: "objectStore",
  outputKey: "address",
  outputValue: "test.invalid",
  label: "Storage",
};
const candidate = {
  resourceId: source.id,
  displayName: "Credential source",
  outputKey: "password",
  accountId: source.accountId,
  pluginId: source.pluginId,
  resourceTypeId: source.resourceTypeId,
};
function action(label, command) {
  return { kind: "action", label, action: command };
}
const fields = [
  {
    key: "fixed",
    kind: "text",
    hidden: true,
    defaultValue: "original",
    label: "Hidden",
    required: true,
  },
  {
    key: "mode",
    label: "Mode",
    kind: "select",
    required: true,
    defaultValue: "manual",
    options: [
      { id: "manual", label: "Custom value" },
      { id: "source", label: "Choose source" },
    ],
  },
  {
    key: "value",
    label: "Destination",
    kind: "text",
    required: true,
    showWhen: {
      allOf: [
        { fieldKey: "mode", fieldValuesNot: ["source"] },
        { fieldKey: "mode", fieldValues: ["manual"] },
      ],
    },
  },
  {
    key: "source",
    label: "Target",
    kind: "resource-picker",
    referenceMode: true,
    required: true,
    associationSources: [
      {
        pluginId: source.pluginId,
        resourceTypeId: source.resourceTypeId,
        outputKey: source.outputKey,
      },
    ],
    showWhen: { anyOf: [{ fieldKey: "mode", fieldValue: "source" }] },
  },
  {
    key: "limit",
    label: "Limit",
    kind: "number",
    defaultValue: "8",
    required: true,
    minValue: 1,
    maxValue: 12,
  },
];
module.exports = function resourceActions() {
  let loads = 0;
  const calls = [];
  return {
    detail(example) {
      loads++;
      return {
        ...example,
        detailSchema: {
          ...example.detailSchema,
          sections: [
            ...example.detailSchema.sections,
            {
              kind: "section",
              title: "Management",
              children: [
                action("Reload details", { type: "refresh-resource" }),
                action("Recompute", {
                  type: "plugin-action",
                  actionId: "refresh",
                  successMessage: "Recomputed",
                }),
                action("Drop cache", {
                  type: "plugin-action",
                  actionId: "purge",
                  destructive: true,
                  confirmMessage: "Remove all cached entries?",
                  successMessage: "Cache purged.",
                }),
                action("Run query", {
                  type: "prompt-nosql-command",
                  command: "connect",
                  title: "Create a connection",
                  submitLabel: "Send query",
                  fields,
                }),
                action("Configure", {
                  type: "prompt-nosql-command",
                  command: "unavailable",
                  description: "No available settings.",
                  blocked: true,
                  descriptionVariant: "error",
                  fields: [],
                }),
                {
                  kind: "key-value-list",
                  items: [
                    { key: "User", value: "test-login", sensitive: true },
                    {
                      key: "Password",
                      value: {
                        kind: "secret-placeholder",
                        fieldKey: "auth",
                        resolution: { kind: "literal" },
                      },
                    },
                  ],
                },
              ],
            },
          ],
        },
      };
    },
    async route(action, req) {
      if (action === "GET /associations/candidates") {
        assert.deepEqual(Object.fromEntries(new URL(req.url).searchParams), {
          resourceId: "network",
          fieldKey: "auth",
        });
        return Response.json([candidate]);
      }
      if (action === "POST /resources/picker-resources") {
        assert.deepEqual(await req.json(), {
          accountId: "example",
          sources: fields[3].associationSources,
          crossAccount: true,
        });
        return Response.json([source]);
      }
      if (
        [
          "POST /resources/invoke-action",
          "POST /resources/nosql-command",
          "POST /associations",
          "POST /associations/literal",
        ].includes(action)
      ) {
        const body = await req.json();
        calls.push({ action, body });
        if (body.actionId === "purge" && calls.length === 2)
          return Response.json({ error: "Change freeze in effect." }, { status: 423 });
        return Response.json(body.command ? { result: { success: true } } : { ok: true });
      }
    },
    async replay({ evaluate, wait, press, text, field }) {
      const refresh = async (trigger) => {
        const prev = loads;
        await trigger();
        for (let i = 0; i < 55 && prev === loads; i++) await delay(40);
        assert.equal(loads, prev + 1, "expected a single detail refresh");
        await text("Reload details");
      };
      await press("Overview");
      await refresh(() => press("Reload details"));
      const chart = 'document.querySelector(\'[role="img"][aria-label^="Network traffic chart"]\')';
      await wait("!!" + chart, "Missing metric chart");
      const label = await evaluate(chart + '.getAttribute("aria-label")');
      assert.match(label, /latest: Inbound 104.*KiB.*Outbound 68.*KiB/);
      await evaluate(
        chart +
          '.dispatchEvent(new KeyboardEvent("keydown",{key:"Home",bubbles:true,cancelable:true}))',
      );
      await text("Inbound 32");
      await evaluate(
        chart +
          '.dispatchEvent(new KeyboardEvent("keydown",{key:"End",bubbles:true,cancelable:true}))',
      );
      await text("Outbound 68");
      await evaluate(
        chart +
          '.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true,cancelable:true}))',
      );
      await wait("!document.body.innerText.includes('Outbound 68')", "Chart tooltip stayed open");
      assert.equal(await evaluate("document.body.innerText.includes('test-login')"), false);
      await press("Reveal value");
      await text("test-login");
      await press("Hide value");
      assert.equal(await evaluate("document.body.innerText.includes('test-login')"), false);
      await press("Configure");
      await text("No available settings.");
      assert.equal(
        await evaluate('document.querySelector("[role=dialog]")?.innerText.includes("Submit")'),
        false,
      );
      await press("Close");
      await press("Drop cache");
      await text("Remove all cached entries?");
      await press("Cancel");
      assert.deepEqual(calls, []);
      await refresh(() => press("Recompute"));
      assert.deepEqual(calls[0], {
        action: "POST /resources/invoke-action",
        body: { ...target, actionId: "refresh" },
      });
      await press("Drop cache");
      await press("Confirm");
      await text("Change freeze in effect.");
      await refresh(() => press("Confirm"));
      assert.deepEqual(calls[1], {
        action: "POST /resources/invoke-action",
        body: { ...target, actionId: "purge" },
      });
      assert.deepEqual(calls[1], calls[2]);
      await press("Run query");
      await text("Create a connection");
      await press("Send query");
      await text("Destination is required");
      await field("resource-field-value", "discarded");
      await field("resource-field-limit", "13");
      await press("Send query");
      await text("Limit must be at most 12");
      assert.equal(calls.length, 3);
      await field("resource-field-limit", "6");
      await press("Choose source");
      await wait("!document.getElementById('resource-field-value')", "hidden field still mounted");
      await press("Storage");
      await refresh(() => press("Send query"));
      const ref =
        "\0outref:" +
        JSON.stringify({
          pluginId: source.pluginId,
          resourceTypeId: source.resourceTypeId,
          resourceId: source.id,
          accountId: source.accountId,
          outputKey: source.outputKey,
          value: source.outputValue,
        });
      assert.deepEqual(calls[3], {
        action: "POST /resources/nosql-command",
        body: {
          ...target,
          command: "connect",
          args: [JSON.stringify({ fixed: "original", mode: "source", source: ref, limit: "6" })],
        },
      });
      await press("Reroll");
      await press("Credential source");
      await refresh(() => press("Confirm"));
      assert.deepEqual(calls[4], {
        action: "POST /associations",
        body: {
          consumerResourceId: "network",
          consumerFieldKey: "auth",
          providerResourceId: candidate.resourceId,
          providerPluginId: candidate.pluginId,
          providerResourceTypeId: candidate.resourceTypeId,
          providerAccountId: candidate.accountId,
          providerOutputKey: candidate.outputKey,
        },
      });
      await press("Reroll");
      await evaluate(
        'document.getElementById("association-provider").dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowRight",bubbles:true,cancelable:true}))',
      );
      await field("association-value", "  line 1\nline 2  ");
      await refresh(() => press("Confirm"));
      assert.deepEqual(calls[5], {
        action: "POST /associations/literal",
        body: { resourceId: "network", fieldKey: "auth", plaintextValue: "  line 1\nline 2  " },
      });
      assert.equal(calls.length, 6);
      console.log(
        "Browser provider confirmations, freeze retry, conditional fields, live output refs and association writes passed",
      );
    },
  };
};
