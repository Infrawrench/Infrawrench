// Loaded only by the disposable comparison binary. Keep just an ID and a
// version in the fixture directory, and refuse any non-fixture value.
const fs = require("node:fs");
const path = require("node:path");
const dir = process.env.PARITY_VAULT;
if (!dir || !fs.existsSync(path.join(dir, "test-vault"))) throw Error("Missing fixture vault");
const values = ["first-test-value", "replacement-test-value"];
function file({ service, name }) {
  if (service === "Infrawrench Ship local accounts" && /^[0-9a-f-]{36}$/.test(name)) {
    return path.join(dir, "account-" + name);
  }
  if (service !== "Infrawrench Ship workflow secrets" || !/^[0-9a-f-]{36}$/.test(name)) {
    throw Error("Unexpected fixture account");
  }
  return path.join(dir, "version-" + name);
}
const vault = {
  async get(options) {
    if (options.service === "Infrawrench Ship local accounts")
      fs.writeFileSync(path.join(dir, "vault-read"), "");
    const key = file(options);
    return fs.existsSync(key) ? values[Number(fs.readFileSync(key, "utf8"))] : null;
  },
  async set(options) {
    if (options.service === "Infrawrench Ship local accounts") {
      const entry = JSON.parse(options.value);
      require("node:assert/strict").deepEqual(entry, {
        id: "ship-local-" + options.name,
        pluginId: "aws",
        version: 1,
        credentials: {
          accessKeyId: "fixture-id",
          secretAccessKey: "fixture-only",
          region: "us-east-2",
        },
      });
      fs.writeFileSync(file(options), "ok");
      return;
    }
    const version = values.indexOf(options.value);
    if (version === -1) throw Error("Unexpected fixture value");
    fs.writeFileSync(file(options), String(version));
  },
  async delete(options) {
    fs.rmSync(file(options), { force: true });
    return true;
  },
};
Bun.secrets = vault;
if (Bun.secrets !== vault) throw Error("Could not isolate the fixture vault");
fs.writeFileSync(path.join(dir, "test-vault-ready"), "");

// Provider lookups in the desktop fixture must never reach a network.
const offline = () => {
  throw Error("Network disabled in the parity fixture");
};
globalThis.fetch = offline;
if (fs.existsSync(path.join(dir, "local-agent-test"))) require("./local-agent-fixture.cjs");
for (const protocol of ["node:http", "node:https"]) {
  const client = require(protocol);
  client.request = offline;
  client.get = offline;
}
