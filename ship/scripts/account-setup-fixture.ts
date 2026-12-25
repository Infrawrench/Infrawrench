// Loaded only by the comparison renderer. No credential values leave the form:
// the local RPC and the cloud HTTP response are both simulated in this window.
type AccountInput = {
  pluginId: string;
  displayName: string;
  credentials: Record<string, string>;
  products?: string[];
};

type AccountScene = "account-new" | "org-account-new";
const scene = sessionStorage.getItem("fixture-account-setup");
const state = window as Window & {
  __accountFixture?: { scene: AccountScene; attempts: number; saved: boolean };
};

// The driver refuses to press Add until the corresponding write interceptor
// has registered itself. An outdated renderer cannot submit a fixture form.
export function armAccountFixture(name: AccountScene) {
  if (scene !== name) return false;
  state.__accountFixture = { scene: name, attempts: 0, saved: false };
  return true;
}

function validate(input: AccountInput, name: AccountScene) {
  const run = state.__accountFixture;
  if (
    !run ||
    run.scene !== name ||
    run.saved ||
    input.pluginId !== "aws" ||
    input.displayName !== "Example account" ||
    Object.keys(input.credentials).length !== 3 ||
    input.credentials.accessKeyId !== "fixture-id" ||
    input.credentials.secretAccessKey !== "fixture-only" ||
    input.credentials.region !== "us-east-2" ||
    (name === "org-account-new" && JSON.stringify(input.products) !== '["costs"]')
  )
    throw Error("Unexpected comparison account input");
  run.attempts++;
  return run;
}

export async function saveLocalExample(input: AccountInput) {
  validate(input, "account-new").saved = true;
}

export function localExampleRows(sql: string) {
  if (
    scene !== "account-new" ||
    !/^SELECT id, plugin_id, display_name.* FROM accounts ORDER BY display_name$/.test(sql)
  )
    return undefined;
  return state.__accountFixture?.saved
    ? [
        {
          id: "local-example",
          plugin_id: "aws",
          display_name: "Example account",
          oauth_status: null,
        },
      ]
    : [];
}

export function saveCloudExample(body: string) {
  const input: AccountInput = JSON.parse(body);
  const run = validate(input, "org-account-new");
  if (run.attempts === 1) {
    return { status: 403, body: JSON.stringify({ error: "Account creation failed" }) };
  }
  const account = { id: "cloud-account", pluginId: input.pluginId, displayName: input.displayName };
  sessionStorage.setItem("fixture-accounts", JSON.stringify([account]));
  run.saved = true;
  return { status: 200, body: JSON.stringify({ id: account.id }) };
}
