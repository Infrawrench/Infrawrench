import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("@cli/platform.ts", async (original) => ({
  ...(await original()),
  cloudUrl: () => "http://localhost:3000",
}));
const tokens = vi.hoisted(() => ({
  getAccessToken: vi.fn(),
  forceRefreshAccessToken: vi.fn(),
  fetchCloudOrgs: vi.fn(),
  getAuthStatus: vi.fn(),
  clearStoredTokens: vi.fn(),
}));
vi.mock("@cli/session.ts", async () =>
  (await import("./bindings.mjs")).mockSession({
    ...tokens,
    createPkceChallenge: vi.fn(),
    buildAuthorizeUrl: vi.fn(),
    exchangeAuthorizationCode: vi.fn(),
  }),
);
import { run as execute } from "@cli/main.ts";
import { helpFor, children, child, command } from "@cli/help.ts";
import { parse } from "@cli/options.ts";
import { fetchJson, fetchText, listOrgs } from "@cli/cloud.ts";
import { json, plain, unwrap } from "./bindings.mjs";
import fs from "node:fs";
const HELP = fs.readFileSync(new URL("../src/help.txt", import.meta.url), "utf8").trimEnd();
const commandNames = children("").flatMap((name) =>
  [name, command(name).text("alias")].filter(Boolean),
);
const ORGS = [
  {
    id: "org_1",
    displayName: "Acme",
    role: "admin",
  },
  {
    id: "org_2",
    displayName: "Globex",
    role: "member",
  },
];
let stdout = "";
let stderr = "";
beforeEach(() => {
  stdout = "";
  stderr = "";
  vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    stdout += String(chunk);
    return true;
  });
  vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
    stderr += String(chunk);
    return true;
  });
  tokens.getAccessToken.mockResolvedValue("tok");
  tokens.forceRefreshAccessToken.mockResolvedValue(null);
  tokens.fetchCloudOrgs.mockResolvedValue(ORGS);
  tokens.getAuthStatus.mockResolvedValue({
    authenticated: true,
    email: "ada@example.com",
  });
  tokens.clearStoredTokens.mockResolvedValue();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const run = (...argv) => execute(argv, "9.9.9");
describe("the CLI: routing", () => {
  it("knows every command", () => {
    expect([...commandNames].sort()).toEqual([
      "access",
      "accounts",
      "agents",
      "ai-spend",
      "alerts",
      "billing-rules",
      "blast-radius",
      "budgets",
      "canvas",
      "canvases",
      "carbon",
      "changes",
      "cli",
      "commitments",
      "compliance",
      "config",
      "cost-visibility",
      "costs",
      "credits",
      "crypto",
      "currency",
      "dashboards",
      "declared-incidents",
      "diff",
      "dns",
      "dora",
      "env",
      "estimate",
      "expiring",
      "export",
      "exports",
      "extended-support",
      "git",
      "github-issues",
      "graph",
      "heartbeats",
      "help",
      "hygiene",
      "idle-rules",
      "incidents",
      "invoices",
      "issues",
      "jit",
      "k8s-efficiency",
      "k8s-network",
      "leaks",
      "leases",
      "login",
      "logout",
      "metrics",
      "migrate-estimate",
      "moment",
      "network-reports",
      "offboard",
      "orgs",
      "orphans",
      "oversized",
      "ownership",
      "page",
      "paging",
      "posture",
      "pr-check",
      "prices",
      "probes",
      "recordings",
      "reports",
      "resource",
      "resource-reports",
      "resources",
      "routing",
      "runway",
      "savings",
      "scenarios",
      "schedules",
      "scorecards",
      "search",
      "seats",
      "services",
      "showback",
      "slos",
      "ssh-fanout",
      "starred",
      "status-pages",
      "tag-keys",
      "tags",
      "tui",
      "unit-costs",
      "virtual-tags",
      "vulnerabilities",
      "vulns",
      "webhooks",
      "whoami",
    ]);
  });
  it("resolves every command name and alias", () => {
    for (const name of commandNames) {
      const path = child("", name);
      expect([path, command(path).text("alias")]).toContain(name);
      expect(helpFor(path)).toContain("infrawrench " + path + " ");
    }
  });
  it("keeps command names in values and after -- as data", () => {
    const parseArgs = (...args) => unwrap(parse(args, "9.9.9"));
    expect(parseArgs("--version").flags.text("value")).toBe("9.9.9");
    expect(parseArgs("--json", "whoami").path).toBe("whoami");
    const costs = parseArgs("costs", "--where", "tags", "--org", "x");
    expect(costs.path).toBe("costs");
    expect(costs.flags.text("where")).toBe("tags");
    const ssh = parseArgs("ssh-fanout", "-y", "--", "whoami");
    expect(ssh.path).toBe("ssh-fanout");
    expect(plain(ssh.flags.get("command"))).toEqual(["whoami"]);
  });
});
describe("the CLI: bare infrawrench, tui and help", () => {
  const realStdoutTTY = process.stdout.isTTY;
  const realStdinTTY = process.stdin.isTTY;
  afterEach(() => {
    process.stdout.isTTY = realStdoutTTY;
    process.stdin.isTTY = realStdinTTY;
  });
  it.each([
    [[]],
    [["tui"]],
    [["help"]],
    [["help", "costs"]],
    [["--help"]],
    [["-h"]],
    [["--org", "acme"]],
  ])("prints the root help for %j off a terminal", async (argv) => {
    process.stdout.isTTY = false;
    expect(await run(...argv)).toBe(0);
    expect(stdout).toBe(`${HELP}\n`);
    expect(stderr).toBe("");
  });
  it("refuses the TUI when only stdout is a terminal", async () => {
    process.stdout.isTTY = true;
    process.stdin.isTTY = false;
    expect(await run("--no-color")).toBe(1);
    expect(stdout).toBe("");
    expect(stderr).toBe(
      "The TUI needs an interactive terminal. Use `infrawrench accounts --json` for scripts.\n",
    );
  });
  it("answers an unknown command with the sentence it always has, exit 2", async () => {
    expect(await run("frobnicate")).toBe(2);
    expect(stdout).toBe("");
    expect(stderr).toBe('Unknown command "frobnicate". Run `infrawrench help`.\n');
  });
  it("answers an unknown root flag with the error and where the list is, exit 2", async () => {
    expect(await run("--bogus")).toBe(2);
    expect(stdout).toBe("");
    expect(stderr).toContain("Unrecognized flag: --bogus");
    expect(stderr).toContain("Run `infrawrench help` for the commands and their flags.");
  });
  it("prints the version alone at the root", async () => {
    expect(await run("--version")).toBe(0);
    expect(stdout).toBe("9.9.9\n");
    stdout = "";
    expect(await run("-v")).toBe(0);
    expect(stdout).toBe("9.9.9\n");
  });
});
describe("the CLI: global flags", () => {
  it.each([
    [["--json", "whoami"]],
    [["whoami", "--json"]],
    [["whoami", "--output=json"]],
    [["-o", "json", "whoami"]],
    [["--org", "acme", "whoami", "-a", "prod", "--json"]],
    [["whoami", "--org=acme", "--account=prod", "--no-color", "--json"]],
  ])("parses %j", async (argv) => {
    expect(await run(...argv)).toBe(0);
    expect(JSON.parse(stdout)).toMatchObject({
      authenticated: true,
    });
    expect(stderr).toBe("");
  });
  it("keeps the legacy sentence for contradictory flags, wherever they sit", async () => {
    stderr = "";
    expect(await run("whoami", "--text", "--json")).toBe(2);
    expect(stderr).toBe("--json and --text are mutually exclusive\n");
    expect(stdout).toBe("");
  });
});
describe("the CLI: auth commands", () => {
  it("prints whoami as JSON with the session's orgs", async () => {
    expect(await run("whoami", "--json")).toBe(0);
    expect(JSON.parse(stdout)).toEqual({
      authenticated: true,
      email: "ada@example.com",
      orgs: ORGS,
    });
  });
  it("prints whoami as text", async () => {
    expect(await run("whoami")).toBe(0);
    expect(stdout).toBe("Signed in as ada@example.com\nOrganizations: Acme, Globex\n");
  });
  it("prints orgs as JSON and as a table", async () => {
    expect(await run("orgs", "--json")).toBe(0);
    expect(JSON.parse(stdout)).toEqual(ORGS);
    stdout = "";
    expect(await run("orgs")).toBe(0);
    expect(stdout.split("\n")[0]).toMatch(/^ID\s+NAME\s+ROLE\s*$/);
  });
  it("signs out with --json", async () => {
    expect(await run("logout", "--json")).toBe(0);
    expect(JSON.parse(stdout)).toEqual({
      signedOut: true,
    });
    expect(tokens.clearStoredTokens).toHaveBeenCalledOnce();
  });
});
describe("the CLI: exit codes and rendering", () => {
  it("prints the version alone", async () => {
    expect(await run("whoami", "--version")).toBe(0);
    expect(stdout).toBe("9.9.9\n");
  });
  it("shows a command's own help on stdout", async () => {
    expect(await run("resources", "--help")).toBe(0);
    expect(stdout).toContain("infrawrench resources");
    expect(stdout).toContain("--type");
    expect(stderr).toBe("");
  });
  it("answers an unknown flag with the command's help and an error on stderr, exit 2", async () => {
    expect(await run("whoami", "--bogus")).toBe(2);
    expect(stdout).toBe("");
    expect(stderr).toContain("Unrecognized flag: --bogus");
    expect(stderr).toContain("infrawrench whoami");
  });
  it("exits 2 for an unknown subcommand", async () => {
    expect(await run("git", "frobnicate")).toBe(2);
    expect(stdout).toBe("");
  });
  it("renders a typed failure as one line, exit 1", async () => {
    tokens.getAccessToken.mockResolvedValue(null);
    expect(await run("orgs")).toBe(1);
    expect(stderr).toBe("Not signed in to Infrawrench Cloud. Run `infrawrench login`.\n");
  });
  it("renders a CliError thrown underneath as one line with its exit code", async () => {
    tokens.getAuthStatus.mockRejectedValue(
      Object.assign(new Error("Keychain is locked."), {
        status: 3,
      }),
    );
    expect(await run("whoami")).toBe(3);
    expect(stderr).toBe("Keychain is locked.\n");
  });
  it("renders a UserFacingError as one line, exit 1", async () => {
    tokens.getAuthStatus.mockRejectedValue(new Error("No master key."));
    expect(await run("whoami")).toBe(1);
    expect(stderr).toBe("No master key.\n");
  });
  it("prints the stack for anything else, exit 1", async () => {
    tokens.getAuthStatus.mockRejectedValue(new TypeError("boom"));
    expect(await run("whoami")).toBe(1);
    expect(stderr).toMatch(/^TypeError: boom\n\s+at /);
  });
});
describe("CloudApi's sentences", () => {
  const respond = (body, init) =>
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(body, init)),
    );
  const api = {
    org: json({
      id: "org_1",
    }),
  };
  const failure = async (pending) => {
    const result = await pending;
    expect(result.ok).toBe(false);
    return result.error.message;
  };
  it("decodes JSON", async () => {
    respond('{"ok":true}', {
      status: 200,
    });
    expect(plain(unwrap(await fetchJson(api, "/x")))).toEqual({
      ok: true,
    });
  });
  it("keeps the failed-request sentence", async () => {
    respond('{"error":"nope"}', {
      status: 500,
    });
    expect(await failure(fetchJson(api, "/x"))).toBe(
      'Cloud request failed: 500 /x {"error":"nope"}',
    );
  });
  it("names a web page answering for a missing route", async () => {
    respond("<!doctype html><html></html>", {
      status: 200,
    });
    expect(await failure(fetchText(api, "/rec", json({})))).toBe(
      "/rec is not available on http://localhost:3000.\nThe server answered with a web page instead of data, which usually means it is running a version without this endpoint.",
    );
  });
  it("reports a malformed body", async () => {
    respond("not json", {
      status: 200,
    });
    expect(await failure(fetchJson(api, "/x"))).toBe(
      "Cloud request returned a malformed response for /x not json",
    );
  });
  it("says so when signed out", async () => {
    tokens.getAccessToken.mockResolvedValue(null);
    expect(await failure(listOrgs())).toMatch(/^Not signed in to Infrawrench Cloud\./);
  });
});
