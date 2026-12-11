/**
 * The MCP server: `tools.ts`'s definitions registered with the SDK, for one
 * request and one caller. Stateless, like the protocol: a fresh instance per
 * request closes over that request's credential, so one connection can never
 * be handed another's.
 */
import { type JsonSchemaType, McpServer, fromJsonSchema } from "@modelcontextprotocol/server";
import { describeError } from "../http/log";
import { ToolFailure } from "./api";
import { TOOLS, type ToolContext } from "./tools";

export const MCP_SERVER_NAME = "infrawrench-git";
export const MCP_SERVER_TITLE = "Ombud (ombud.io)";
/** Bumped when a tool is added, removed or changes what it takes. */
export const MCP_SERVER_VERSION = "1.6.0";

/**
 * The agent skill for the forge and Infrawrench CI together, as one file an
 * agent can fetch. It is the website's (`app/packages/website/src/data/skills/infrawrench-git/`).
 */
export const MCP_SKILL_URL = "https://infrawrench.com/skills/infrawrench-git.md";

/** What a client shows the model about the server as a whole. */
export const MCP_INSTRUCTIONS = [
  "This is Ombud (ombud.io), a Git forge by Infrawrench where a branch is reviewed as a record of versions: every push to a branch makes a version, and what you record about your work is attached to it.",
  "",
  "If you write code on a branch here:",
  "1. Call record_trace as you work: the ask, each step, each decision, evidence for what you ran (command, exit code, the output that shows the result), and any doubt. Reviewers on ombud.io only see the branch page, never your chat thread, so record everything of importance you tell the user (root-cause findings, trade-offs, caveats, verification summaries) as trace entries too. Record before you push; entries are attached to the version the next push makes, or call mark_revision_done if you are finishing without pushing.",
  "2. After a push, call get_branch to see the branch's state, list_instructions for what reviewers sent back, and list_findings for what review agents found.",
  "3. For each instruction you take on: mark_instruction_delivered, do the work, record it, mark_instruction_answered, then push. If you decide not to push any commits, record your full reasoning and evidence with record_trace, call mark_instruction_answered, and then call mark_revision_done so the revision finishes without a push.",
  "4. When merging needs a person to do something by hand (run a migration, set a variable, apply Terraform), say so with add_deploy_steps: the steps show at the top of the branch page as a checklist the person ticks off.",
  "",
  "If you review code here: read the change with get_branch and get_version_diff, then report_finding.",
  "",
  "Everything a person does on a branch's page has a tool too: comment_on_branch and reply_to_thread, resolve_thread, submit_review with a verdict, set_draft, update_branch_page, send_instruction to the agent that writes the branch, dismiss_finding, and get_mergeability before merge_branch. Merge, close or delete only when you were asked to.",
  "",
  "If you are given a task and no branch exists yet: start_work makes the branch and its page from the ask.",
  "",
  "To have a T3 Code thread on one of the person's own machines do the work: list_t3_environments and list_t3_models, then start_work with `t3_environment_id`, or set_branch_agent for a branch that exists.",
  "",
  "When your change can be seen (a page, a component, a chart, a terminal's output), show it: add_preview puts screenshots, recordings and HTML previews, each with alt text, in a carousel at the top of the branch's page, which reviewers look at before the diff. Take them with whatever your client has for it (a browser or preview tool, a screen capture, a test that saves screenshots). An HTML preview is drawn with the forge's theme, under the variable names T3 Code's html_render gives a page (add_preview's `html` lists them).",
  "",
  "To show a screenshot or a recording inside something you write here (a trace entry, a finding, an ask): upload_media answers the Markdown to put in it.",
  "",
  `A check that runs in Infrawrench CI needs none of these tools to report: a job prints note commands (\`::must-fix file=src/a.ts,line=3::message\`, \`::doubt ...::...\`) and they appear on the branch's page under the job's name.`,
  "",
  `The skill for working here, with the trace kinds, the instruction flow and the CI note commands: ${MCP_SKILL_URL}`,
].join("\n");

export type ServerContext = Omit<ToolContext, "clientName"> & {
  /** What to call the client when it did not say (from its `User-Agent`). */
  readonly fallbackClientName: string | null;
};

export const buildMcpServer = (cx: ServerContext): McpServer => {
  const server = new McpServer(
    { name: MCP_SERVER_NAME, title: MCP_SERVER_TITLE, version: MCP_SERVER_VERSION },
    { instructions: MCP_INSTRUCTIONS },
  );
  const clientName = (): string | null => {
    try {
      return server.server.getClientVersion()?.name ?? cx.fallbackClientName;
    } catch {
      return cx.fallbackClientName;
    }
  };
  for (const tool of TOOLS) {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: fromJsonSchema<Record<string, unknown>>(tool.inputSchema as JsonSchemaType),
        outputSchema: fromJsonSchema<Record<string, unknown>>(tool.outputSchema as JsonSchemaType),
        annotations: {
          title: tool.title,
          readOnlyHint: tool.readOnly,
          // Most writes add to a record; merging, rewriting or deleting a branch says so.
          destructiveHint: tool.destructive === true,
          idempotentHint: tool.idempotent,
          // Every tool reads and writes this forge and nothing beyond it.
          openWorldHint: false,
        },
      },
      async (input) => {
        try {
          const result = await tool.run(input, {
            api: cx.api,
            upload: cx.upload,
            principal: cx.principal,
            origin: cx.origin,
            clientName: clientName(),
          });
          return {
            content: [{ type: "text" as const, text: JSON.stringify(result, null, 2) }],
            structuredContent: result,
          };
        } catch (error) {
          if (error instanceof ToolFailure) {
            return { content: [{ type: "text" as const, text: error.message }], isError: true };
          }
          console.error(`[git] mcp tool ${tool.name} failed: ${describeError(error)}`);
          return {
            content: [
              {
                type: "text" as const,
                text: `${tool.title}: the forge failed to answer. Nothing is known to have changed; try again.`,
              },
            ],
            isError: true,
          };
        }
      },
    );
  }
  return server;
};
