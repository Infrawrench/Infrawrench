/**
 * A chat that builds a project: what the form's fields become on the chat,
 * the first message, and what the model is told, above all how the stack is
 * chosen and that a secret is only ever named.
 */
import { describe, expect, it } from "vitest";
import {
  CHAT_AUTONOMOUS_AGENT_PAGES,
  DEPLOY_TARGETS,
  DEPLOY_TARGET_IDS,
  REPOSITORY_LICENSES,
  REPOSITORY_LICENSE_IDS,
  type RepositoryBootstrap,
} from "@infrawrench/git-contract";
import type { GitChatBootstrap } from "@infrawrench/server-core/db/schema";
import { licenseFor } from "../../repo/queries/templates";
import { bootstrapFirstMessage, bootstrapSettings, descriptionFromBrief } from "../bootstrap";
import {
  type ChatPromptInput,
  bootstrapSystemPrompt,
  chatSystemPrompt,
  stackPrompt,
} from "../prompts";

const input: ChatPromptInput = {
  repository: "acme/notes",
  defaultBranch: "main",
  ref: "main",
  username: "alice",
  canWrite: true,
  container: false,
  containerReason: null,
  site: "https://git.example.test",
  autonomous: null,
};

const bootstrap = (change: Partial<GitChatBootstrap> = {}): GitChatBootstrap => ({
  brief: "A notes app with sharing.",
  stack: null,
  license: "MIT",
  targets: ["cloudflare", "neon"],
  t3EnvironmentId: "t3env_1",
  t3Model: { providerId: "anthropic", model: "claude-opus-5-5" },
  ...change,
});

const prompt = (change: Partial<GitChatBootstrap> = {}, autonomy: "ask" | "full" = "full") =>
  bootstrapSystemPrompt(input, { bootstrap: bootstrap(change), autonomy });

describe("the lists the form and the prompt share", () => {
  it("has one target for every id, each with a name and the secrets it reads", () => {
    expect(DEPLOY_TARGETS.map((target) => target.id)).toEqual([...DEPLOY_TARGET_IDS]);
    for (const target of DEPLOY_TARGETS) {
      expect(target.name).not.toBe("");
      expect(target.secrets.length).toBeGreaterThan(0);
      for (const name of target.secrets) expect(name).toMatch(/^[A-Z][A-Z0-9_]*$/);
    }
  });

  it("offers only licences the first commit can write", () => {
    expect(REPOSITORY_LICENSES.map((license) => license.id)).toEqual([...REPOSITORY_LICENSE_IDS]);
    for (const id of REPOSITORY_LICENSE_IDS) {
      expect(licenseFor(id, 2026, "Alice"), id).not.toBeNull();
    }
  });
});

describe("what the chat keeps of the form", () => {
  const payload: RepositoryBootstrap = {
    owner: "acme",
    name: "notes",
    visibility: "private",
    brief: "  A notes app.\nWith sharing.  ",
    stack: "  ",
    targets: ["neon", "cloudflare", "neon"],
    t3Model: { providerId: "anthropic", model: "claude-opus-5-5" },
  };

  it("trims, drops an empty stack and keeps each target once", () => {
    expect(bootstrapSettings(payload)).toEqual({
      brief: "A notes app.\nWith sharing.",
      stack: null,
      license: null,
      targets: ["neon", "cloudflare"],
      t3EnvironmentId: null,
      // A model with no environment to run it on is not kept.
      t3Model: null,
    });
    expect(
      bootstrapSettings({ ...payload, stack: " Go ", license: "ISC", t3EnvironmentId: "e1" }),
    ).toMatchObject({
      stack: "Go",
      license: "ISC",
      t3EnvironmentId: "e1",
      t3Model: { providerId: "anthropic", model: "claude-opus-5-5" },
    });
  });

  it("makes the repository's description from the brief's first line", () => {
    expect(descriptionFromBrief("\n\n  A notes app.  \nWith sharing.")).toBe("A notes app.");
    const long = descriptionFromBrief("x".repeat(900));
    expect(long).toHaveLength(350);
    expect(long.endsWith("…")).toBe(true);
  });

  it("writes the first message as the person would have", () => {
    const message = bootstrapFirstMessage("acme/notes", bootstrap());
    expect(message).toContain("Build this project in acme/notes.");
    expect(message).toContain("A notes app with sharing.");
    expect(message).toContain("\nStack: your choice\n");
    expect(message).toContain("\nLicence: MIT\n");
    expect(message).toContain("\nDeploy targets: Cloudflare Workers and Pages, Neon\n");
    const bare = bootstrapFirstMessage(
      "acme/notes",
      bootstrap({ stack: "Rust + Axum", license: null, targets: [] }),
    );
    expect(bare).toContain("\nStack: Rust + Axum\n");
    expect(bare).toContain("\nLicence: none\n");
    expect(bare).toContain("\nDeploy targets: none\n");
  });
});

describe("the stack", () => {
  it("defaults to TanStack Start, with Rust for performance and anything else only when the domain needs it", () => {
    const text = stackPrompt(null).join("\n");
    expect(text).toContain("Default to TanStack Start (TypeScript).");
    expect(text).toContain(
      "Choose Rust when the description calls for high performance, low latency, systems or command-line work.",
    );
    expect(text).toContain("Pick something else only when the domain clearly needs it");
    expect(text).toContain("Say which stack you picked and why in your first answer.");
    expect(prompt()).toContain(text);
  });

  it("is the person's when they named one, and offers no default to swap it for", () => {
    const text = stackPrompt("Go").join("\n");
    expect(text).toContain("The person asked for: Go. Build it with that.");
    expect(text).toContain("always wins");
    expect(text).not.toContain("TanStack");
    expect(text).not.toContain("Rust");
    const whole = prompt({ stack: "Go" });
    expect(whole).toContain(text);
    expect(whole).not.toContain("Default to TanStack Start");
  });
});

describe("the project's system prompt", () => {
  it("is the chat's own prompt, then the project", () => {
    const whole = prompt();
    expect(whole.startsWith(chatSystemPrompt(input))).toBe(true);
    expect(whole).toContain("## This chat builds a project");
    expect(whole).toContain("A notes app with sharing.");
    expect(whole).toContain("a README, the MIT licence and no code yet");
    // The same text every turn, so it stays cached.
    expect(prompt()).toBe(whole);
  });

  it("plans a scaffold first, then parallel pages within the cap", () => {
    const whole = prompt();
    expect(whole).toContain("Start with one branch page, the scaffold");
    expect(whole).toContain("CI in `.infrawrench/`");
    expect(whole).toContain(`Keep at most ${CHAT_AUTONOMOUS_AGENT_PAGES} pages in work at once`);
    expect(whole).toContain("touch separate areas of the code");
  });

  it("names each target's secrets by key, asks for deploy steps and never for a value", () => {
    const whole = prompt();
    expect(whole).toContain(
      "- Cloudflare Workers and Pages: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`",
    );
    expect(whole).toContain("- Neon: `NEON_API_KEY`, `NEON_PROJECT_ID`, `DATABASE_URL`");
    expect(whole).not.toContain("VERCEL_TOKEN");
    expect(whole).toContain("add_deploy_steps");
    expect(whole).toContain("Never ask for a secret's value");
    const none = prompt({ targets: [] });
    expect(none).toContain("The person chose no deploy target.");
    expect(none).not.toContain("CLOUDFLARE_API_TOKEN");
  });

  it("passes the chosen environment and model to every thread, or asks when there is none", () => {
    const whole = prompt();
    expect(whole).toContain('`t3_environment_id` "t3env_1"');
    expect(whole).toContain('`t3_model` {"providerId":"anthropic","model":"claude-opus-5-5"}');
    expect(prompt({ t3Model: null })).toContain("no `t3_model`");
    const none = prompt({ t3EnvironmentId: null, t3Model: null });
    expect(none).toContain("The person chose no T3 Code environment");
    expect(none).not.toContain("t3env_1");
  });

  it("climbs on forge events, and merges only when it may", () => {
    const full = prompt();
    expect(full).toContain("`[forge events]`");
    expect(full).toContain("send_instruction");
    expect(full).toContain("merge it.");
    expect(full).toContain("When the project does what was described, stop");
    expect(full).toContain("without asking them first");
    const ask = prompt({}, "ask");
    expect(ask).toContain("propose merging it.");
    expect(ask).toContain("The person asked to approve each action.");
    expect(ask).not.toContain("without asking them first");
  });

  it("tells the AI when Host on Ombud (one-click deploy & branch previews) is enabled", () => {
    const saved = bootstrapSettings({
      owner: "acme",
      name: "notes",
      visibility: "private",
      brief: "A notes app.",
      targets: ["cloudflare", "neon"],
      hosting: {
        enabled: true,
        runtime: "hybrid",
        database: true,
        hyperdrive: true,
        previewProtection: "repo_members",
      },
    });
    expect(saved.hosting).toEqual({
      enabled: true,
      runtime: "hybrid",
      database: true,
      hyperdrive: true,
      previewProtection: "repo_members",
    });

    const firstMessage = bootstrapFirstMessage("acme/notes", saved);
    expect(firstMessage).toContain(
      "Host on Ombud (one-click deploy & branch previews): enabled (runtime=hybrid, database=neon+hyperdrive, previews=repo_members)",
    );

    const systemPrompt = bootstrapSystemPrompt(input, { bootstrap: saved, autonomy: "full" });
    expect(systemPrompt).toContain(
      'The person turned on "Host on Ombud (one-click deploy & branch previews)" for this repository.',
    );
    expect(systemPrompt).toContain("Runtime: `hybrid`");
    expect(systemPrompt).toContain("Neon Postgres with Cloudflare Hyperdrive");
    expect(systemPrompt).toContain("`*.ombudpreviews.com`");
    expect(systemPrompt).toContain("`.infrawrench/deploy.yml`");
    expect(systemPrompt).not.toContain("CLOUDFLARE_API_TOKEN");
    expect(systemPrompt).not.toContain("NEON_API_KEY");
    expect(systemPrompt).toContain("list_deploy_steps");
    expect(systemPrompt).toContain("set_hosting_env_var");
    expect(systemPrompt).toContain("trigger_hosting_deploy");
    expect(systemPrompt).toContain("start_container");
    expect(systemPrompt).toContain("update_deploy_step");
    expect(systemPrompt).toContain("curl -sS -i");
    expect(systemPrompt).toContain("verifying the live production page with `curl`");
  });
});
