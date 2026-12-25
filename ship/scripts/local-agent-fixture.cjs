// This preload runs only in the disposable local Agents scene. No provider,
// file transfer, SSH server, or OS Keychain is accessible from this worker.
const fs = require("node:fs");
const path = require("node:path");
const { mock } = require("bun:test");
const root = process.env.PARITY_VAULT;
const fixture = path.join(root, "local-agent-test");
if (!fs.existsSync(fixture)) throw Error("Missing isolated agent scene");
process.env.HOME = root;
const id = "ship-local-00000000-0000-4000-8000-000000000001";
const resourceId = id + ":vm:demo";
const row = {
  accountId: id,
  id: resourceId,
  resourceTypeId: "vm",
  pluginId: "example",
  displayName: "Agent VM",
  fields: { state: "running" },
  resolvedOutputs: { host: "vm.example.invalid" },
  secretStates: [],
};
const src = path.resolve(__dirname, "../dist/infrawrench__ship-providers/src");
const { ClientReply } = require("../dist/infrawrench__ship-plugin-base/src/types.ts");
const { verifyHost } = require(path.join(src, "ssh/trust.ts"));
// The runtime the compiled providers themselves load.
const runtime = path.dirname(
  /from "([^"]+\/json\.ts)"/.exec(fs.readFileSync(path.join(src, "registry.ts"), "utf8"))[1],
);
const { jsonValue } = require(path.join(runtime, "json.ts"));
const { dict } = require(path.join(runtime, "dict.ts"));
const plugin = {
  manifest: jsonValue({ id: "example", displayName: "Example Cloud" }),
  resourceTypes: [
    jsonValue({
      id: "vm",
      displayName: "Instance",
      pluralDisplayName: "Instances",
      supportsCreate: true,
      agentVm: {
        sshKeyFieldKey: "publicKey",
        defaultUsername: "ops",
        defaultFields: { region: "demo" },
      },
      sshEndpoint: { hostOutputKey: "host", defaultUsername: "ops" },
      outputs: [],
      fields: [],
    }),
  ],
  createClient() {
    return {
      createResource(type, owner, fields) {
        if (type !== "vm" || owner !== id || !fields.text("publicKey").startsWith("ssh-ed25519 "))
          throw Error("Unexpected creation");
        fs.writeFileSync(path.join(root, "provisioned"), "1", { flag: "wx" });
        return ClientReply.Ok(jsonValue(row));
      },
      listResources: () => ClientReply.Ok(jsonValue([])),
      getResource: () => ClientReply.Ok(jsonValue(row)),
      renderDetail: (resource) => ClientReply.Ok(resource),
      deleteResource(type, key) {
        if (type !== "vm" || key !== resourceId) throw Error("Unexpected deletion");
        fs.appendFileSync(path.join(root, "deleted"), "1\n");
        return ClientReply.Void;
      },
    };
  },
};
const plugins = () => {
  const found = dict();
  found.put("example", plugin);
  return found;
};
mock.module(path.join(src, "registry.ts"), () => ({
  accountPlugins: plugins,
  installedPlugins: plugins,
  registry: plugins,
  enabledTypes: (value) => value,
  installedPlugin: (name) => (name === "example" ? plugin : null),
}));
const reject = () => {
  throw Error("Unexpected network request or file transfer");
};
mock.module(path.join(src, "ssh/exec.ts"), () => ({
  Command: {},
  execute: async (database, config, review, request) => {
    if (config.text("host") !== "vm.example.invalid") throw Error("Unexpected host");
    const key = Buffer.from("temporary fixture key").toString("base64");
    const issue = await verifyHost(database, config, key, review, () => false);
    if (issue) return jsonValue({ error: issue });
    await request.progress?.("INFRAWRENCH_AGENT_STEP:Bootstrap complete.\n");
    return jsonValue({
      stdout: request.command.startsWith("printf") ? "/home/ops" : "",
      stderr: "",
      code: 0,
    });
  },
}));
const keys = new Map();
Bun.secrets = {
  async get({ service, name }) {
    if (service === "Infrawrench Ship local accounts" && "ship-local-" + name === id)
      return JSON.stringify({
        version: 1,
        id,
        pluginId: "example",
        credentials: { fixture: "yes" },
      });
    if (service === "Infrawrench Ship local agent storage" && /^[a-f0-9-]{36}$/.test(name))
      return fs.readFileSync(path.join(root, "test-store-" + name), "utf8");
    return keys.get(name) ?? null;
  },
  async set({ service, name, value }) {
    if (service === "Infrawrench Ship local agent storage" && /^[a-f0-9-]{36}$/.test(name)) {
      fs.writeFileSync(path.join(root, "test-store-" + name), value, { mode: 0o600 });
    } else if (service === "Infrawrench Ship SSH keys") keys.set(name, value);
    else throw Error("Unexpected fixture store");
  },
  async delete({ name }) {
    return keys.delete(name);
  },
};
require("node:net").Socket.prototype.connect = reject;
