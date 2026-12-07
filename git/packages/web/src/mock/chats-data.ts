/**
 * The dev mock's chats: each person's conversations with a repository, and
 * a turn that streams NDJSON the way the worker's `chat/route.ts` does. The
 * model is a script: some text, one read-only tool call, and for a message
 * that mentions a branch, a `start_work` call waiting for approval (in a chat
 * set to `full` it runs at once, marked as run automatically). One
 * seeded chat has an answer with three such calls: as on the worker, only
 * the first waits on the person (`pending`), the others are `queued` behind
 * it, and an answer that names any other call is refused. Another was in
 * `full` until it reached its budget: one call ran by itself, and the next
 * waits with the reason. A fifth was woken by the forge: it opened a page,
 * and heard of the page's push, its checks and its review in rows of their
 * own.
 */
import type {
  Chat,
  ChatAvailability,
  ChatItem,
  ChatSummary,
  ChatTurnEvent,
  ChatTurnRequest,
  RepoRef,
} from "@infrawrench/git-contract";
import type { ChatTurnTransport } from "../features/chat/turn";
import { accessTo, currentUser, findRepository, repositories, type RepositoryRecord } from "./db";

interface ChatRecord {
  id: string;
  userId: string;
  repositoryId: string;
  title: string;
  ref: string;
  status: Chat["status"];
  container: boolean;
  autonomy: Chat["autonomy"];
  autonomyNote: string | null;
  costMicros: number;
  createdAt: string;
  updatedAt: string;
  items: ChatItem[];
  /** When the forge starts the chat's next turn. Left out: none is owed. */
  wakeAt?: string | null;
  /** The open pages the chat watches. Left out: none. */
  watching?: number;
  /** A chat that builds a project (the new-repository page's "Start with an agent"). */
  bootstrap?: { readonly stack: string | null };
}

const minutesAgo = (minutes: number): string =>
  new Date(Date.now() - minutes * 60_000).toISOString();

let nextId = 6;
export const newChatId = (): string => `chat_${String(nextId++).padStart(4, "0")}`;

const MARA = "user_mara";

/** What the worker says when a chat in `full` reaches its budget (`chat/autonomy.ts`). */
const BUDGET_NOTE =
  "Autonomous mode is off: this chat has cost $10, the most it may before it asks. It asks before each change from here.";

/** Chats seeded for `mara` on `acme/infra`, by repository name. */
const seeds: Array<Omit<ChatRecord, "repositoryId"> & { repo: RepoRef }> = [
  {
    id: "chat_0001",
    repo: { owner: "acme", repo: "infra" },
    userId: MARA,
    title: "Where do the peering routes live?",
    ref: "main",
    status: "idle",
    container: false,
    autonomy: "ask",
    autonomyNote: null,
    costMicros: 41_200,
    createdAt: minutesAgo(180),
    updatedAt: minutesAgo(170),
    items: [
      { kind: "user", text: "Where do the VPC peering routes live?" },
      {
        kind: "tool",
        id: "toolu_seed_1",
        name: "search_code",
        title: "Search the code",
        input: '{"query":"aws_route"}',
        state: "ok",
        summary: "modules/network/main.tf:41\nmodules/network/main.tf:58",
        acts: false,
        auto: false,
        reason: null,
      },
      {
        kind: "assistant",
        text: "The routes are in `modules/network/main.tf`: one `aws_route` per private route table, both added after the peering connection.",
      },
    ],
  },
  {
    id: "chat_0002",
    repo: { owner: "acme", repo: "infra" },
    userId: MARA,
    title: "Raise the backup retention",
    ref: "main",
    status: "awaiting_approval",
    container: true,
    autonomy: "ask",
    autonomyNote: null,
    costMicros: 96_800,
    createdAt: minutesAgo(40),
    updatedAt: minutesAgo(35),
    items: [
      { kind: "user", text: "Open a branch that raises the database backup retention to 14 days." },
      {
        kind: "assistant",
        text: "The retention is `backup_retention_period = 7` in `modules/database/main.tf`. I will start a branch for the change.",
      },
      {
        kind: "tool",
        id: "toolu_seed_2",
        name: "start_work",
        title: "Start a branch",
        input:
          '{"branch":"chat/backup-retention","ask":"Raise the database backup retention to 14 days"}',
        state: "pending",
        summary: null,
        acts: true,
        auto: false,
        reason: null,
      },
    ],
  },
  {
    id: "chat_0003",
    repo: { owner: "acme", repo: "infra" },
    userId: MARA,
    title: "Split the network change into three branches",
    ref: "main",
    status: "awaiting_approval",
    container: false,
    autonomy: "ask",
    autonomyNote: null,
    costMicros: 141_300,
    createdAt: minutesAgo(12),
    updatedAt: minutesAgo(9),
    items: [
      {
        kind: "user",
        text: "Split the network change into three branches and start an agent on each.",
      },
      {
        kind: "assistant",
        text: "The change falls into three parts that do not touch the same files, so I will start one branch for each. Each start waits for your approval.",
      },
      {
        kind: "tool",
        id: "toolu_seed_3a",
        name: "start_work",
        title: "Start work from an ask",
        input:
          '{"branch":"chat/peering-routes","ask":"Add the routes for the peering connection to both private route tables"}',
        state: "pending",
        summary: null,
        acts: true,
        auto: false,
        reason: null,
      },
      {
        kind: "tool",
        id: "toolu_seed_3b",
        name: "start_work",
        title: "Start work from an ask",
        input:
          '{"branch":"chat/flow-logs","ask":"Turn on VPC flow logs and send them to the audit bucket"}',
        state: "queued",
        summary: null,
        acts: true,
        auto: false,
        reason: null,
      },
      {
        kind: "tool",
        id: "toolu_seed_3c",
        name: "start_work",
        title: "Start work from an ask",
        input:
          '{"branch":"chat/nat-per-zone","ask":"Give each availability zone its own NAT gateway"}',
        state: "queued",
        summary: null,
        acts: true,
        auto: false,
        reason: null,
      },
    ],
  },
  {
    id: "chat_0004",
    repo: { owner: "acme", repo: "infra" },
    userId: MARA,
    title: "Land the flow logs work",
    ref: "main",
    status: "awaiting_approval",
    container: false,
    autonomy: "ask",
    autonomyNote: BUDGET_NOTE,
    costMicros: 10_020_000,
    createdAt: minutesAgo(300),
    updatedAt: minutesAgo(4),
    items: [
      { kind: "user", text: "Review the flow logs branch and merge it when it is ready." },
      {
        kind: "tool",
        id: "toolu_seed_4a",
        name: "submit_review",
        title: "Submit a review",
        input: '{"repository":"acme/infra","branch":"chat/flow-logs","event":"approve"}',
        state: "ok",
        summary: "Approved version 3",
        acts: true,
        auto: true,
        reason: null,
      },
      {
        kind: "assistant",
        text: "Its checks pass and the review found nothing that blocks, so I am merging it.",
      },
      {
        kind: "tool",
        id: "toolu_seed_4b",
        name: "merge_branch",
        title: "Merge a branch",
        input: '{"repository":"acme/infra","branch":"chat/flow-logs"}',
        state: "pending",
        summary: null,
        acts: true,
        auto: false,
        reason: BUDGET_NOTE,
      },
    ],
  },
];

const chats: ChatRecord[] = [];
let seeded = false;

const PEERING = {
  repository: "acme/infra",
  key: "feature/vpc-peering",
  number: 12,
  title: "Peer with the shared services VPC",
};

seeds.push({
  id: "chat_0005",
  repo: { owner: "acme", repo: "infra" },
  userId: MARA,
  title: "Finish the peering branch",
  ref: "main",
  status: "idle",
  container: false,
  autonomy: "ask",
  autonomyNote: null,
  costMicros: 212_400,
  createdAt: minutesAgo(95),
  updatedAt: minutesAgo(4),
  watching: 1,
  items: [
    {
      kind: "user",
      text: "Hand the peering branch to an agent and tell me when it is ready to merge.",
    },
    {
      kind: "tool",
      id: "toolu_seed_5a",
      name: "set_branch_agent",
      title: "Hand a branch to an agent",
      input: '{"branch":"feature/vpc-peering","agent_name":"Peering agent"}',
      state: "ok",
      summary: "The branch's agent is Peering agent",
      acts: true,
      auto: false,
      reason: null,
    },
    {
      kind: "assistant",
      text: "The branch has an agent now. I will look at the page again when something happens to it.",
    },
    {
      kind: "events",
      woke: true,
      events: [
        { kind: "version_pushed", at: minutesAgo(31), page: PEERING, version: 4 },
        {
          kind: "checks_finished",
          at: minutesAgo(27),
          page: PEERING,
          passed: false,
          failed: 1,
          errored: 0,
        },
      ],
    },
    {
      kind: "tool",
      id: "toolu_seed_5b",
      name: "get_branch",
      title: "Read a branch page",
      input: '{"branch":"feature/vpc-peering"}',
      state: "ok",
      summary: "Version 4, draft, 1 failing check: terraform validate",
      acts: false,
      auto: false,
      reason: null,
    },
    {
      kind: "assistant",
      text: "Version 4 fails `terraform validate`: the new route names a route table that is not declared. The agent has been sent the failure and is on it.",
    },
    {
      kind: "events",
      woke: true,
      events: [
        { kind: "version_pushed", at: minutesAgo(9), page: PEERING, version: 5 },
        { kind: "checks_finished", at: minutesAgo(6), page: PEERING, passed: true },
        {
          kind: "review_done",
          at: minutesAgo(5),
          page: PEERING,
          mustFix: 0,
          shouldFix: 1,
          notes: 2,
        },
        { kind: "ready_for_review", at: minutesAgo(5), page: PEERING },
      ],
    },
    {
      kind: "assistant",
      text: "Version 5 is green and ready for review. The review left one should-fix (the route key is repeated in two modules) and nothing that blocks a merge.",
    },
  ],
});

function all(): ChatRecord[] {
  if (!seeded) {
    seeded = true;
    for (const { repo, ...seed } of seeds) {
      const record = repositories.find(
        (each) => each.owner.slug === repo.owner && each.name === repo.repo,
      );
      if (record !== undefined) chats.push({ ...seed, repositoryId: record.id });
    }
  }
  return chats;
}

export const toChatSummary = (chat: ChatRecord): ChatSummary => ({
  id: chat.id,
  title: chat.title,
  ref: chat.ref,
  status: chat.status,
  container: chat.container,
  autonomy: chat.autonomy,
  autonomyNote: chat.autonomyNote,
  costMicros: chat.costMicros,
  createdAt: chat.createdAt,
  updatedAt: chat.updatedAt,
  wakeAt: chat.wakeAt ?? null,
});

export const toChat = (chat: ChatRecord): Chat => ({
  ...toChatSummary(chat),
  items: chat.items.map((item) => ({ ...item })),
  watching: chat.watching ?? 0,
});

export function availabilityFor(repo: RepositoryRecord): ChatAvailability {
  const writes = ["write", "admin"].includes(accessTo(repo));
  return {
    chat: true,
    reason: null,
    container: writes,
    containerReason: writes ? null : "Running commands needs write access to the repository",
  };
}

export function chatsOf(userId: string, repo: RepositoryRecord): ChatRecord[] {
  return all()
    .filter((chat) => chat.userId === userId && chat.repositoryId === repo.id)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function findChat(
  userId: string,
  repo: RepositoryRecord,
  chatId: string,
): ChatRecord | null {
  return chatsOf(userId, repo).find((chat) => chat.id === chatId) ?? null;
}

export function addChat(chat: ChatRecord): ChatRecord {
  all().push(chat);
  return chat;
}

export function removeChat(chat: ChatRecord): void {
  const list = all();
  const index = list.indexOf(chat);
  if (index !== -1) list.splice(index, 1);
}

// ---- A turn ------------------------------------------------------------------

const words = (text: string): string[] => text.match(/\S+\s*/g) ?? [text];

/** What the scripted model does with a turn, as the events it streams. */
function script(chat: ChatRecord, request: ChatTurnRequest): ChatTurnEvent[] {
  const events: ChatTurnEvent[] = [];
  const say = (text: string) => {
    for (const delta of words(text)) events.push({ type: "text", delta });
  };
  // What the chat waits on, and the calls of the same answer still to run.
  const waiting = chat.items.find((item) => item.kind === "tool" && item.state === "pending");
  const queued = chat.items.filter((item) => item.kind === "tool" && item.state === "queued");
  const turnedDown = (summary: string) => {
    for (const item of waiting === undefined ? [] : [waiting, ...queued]) {
      if (item.kind !== "tool") continue;
      events.push({
        type: "tool_result",
        id: item.id,
        state: "declined",
        summary: item === waiting ? summary : "Not run",
      });
    }
  };
  if (!("message" in request)) {
    const named = "approve" in request ? request.approve : request.decline;
    if (waiting?.kind !== "tool" || waiting.id !== named) {
      events.push({
        type: "error",
        message:
          waiting === undefined
            ? "There is nothing waiting for an answer."
            : "That is not the call waiting for an answer.",
      });
      return events;
    }
  }
  if ("approve" in request) {
    const tool = waiting;
    const title = tool?.kind === "tool" ? tool.title : "Start a branch";
    const input = tool?.kind === "tool" ? tool.input : "{}";
    events.push({
      type: "tool",
      id: request.approve,
      name: "start_work",
      title,
      input,
      acts: true,
    });
    events.push({
      type: "tool_result",
      id: request.approve,
      state: "ok",
      summary: "Opened the branch's page",
    });
    // The next call of the same answer that needs the person stops the turn again.
    const next = queued[0];
    if (next?.kind === "tool") {
      events.push({
        type: "approval",
        id: next.id,
        name: next.name,
        title: next.title,
        input: next.input,
      });
      return events;
    }
    say("Done. The branch has its page now; an agent picks the ask up from there.");
    return events;
  }
  if ("decline" in request) {
    turnedDown(request.reason ?? "Declined");
    say("Understood, I left the repository as it was.");
    return events;
  }
  // A message while a call waits declines it, and those after it do not run.
  turnedDown("Declined");
  const message = request.message;
  if (
    chat.bootstrap !== undefined &&
    chat.items.filter((item) => item.kind === "user").length <= 1
  ) {
    // A project's first turn: the stack, the plan, and the scaffold's page.
    const { stack } = chat.bootstrap;
    say(
      stack === null
        ? "I will build this with **TanStack Start (TypeScript)**: nothing in the description calls for anything lower level.\n\n"
        : `I will build this with **${stack}**, as you asked.\n\n`,
    );
    say(
      "The plan:\n\n1. **Scaffold**: the skeleton, tooling, a test, CI and the deploy configuration.\n2. Then the features, in parallel, each on its own page.\n\n",
    );
    const id = `toolu_${Math.random().toString(36).slice(2, 10)}`;
    const input = JSON.stringify({ title: "Scaffold the project", branch: "scaffold" });
    if (chat.autonomy === "ask") {
      say("The scaffold's page waits for your approval.");
      events.push({ type: "approval", id, name: "start_work", title: "Start a branch", input });
      return events;
    }
    events.push({
      type: "tool",
      id,
      name: "start_work",
      title: "Start a branch",
      input,
      acts: true,
      auto: true,
    });
    events.push({ type: "tool_result", id, state: "ok", summary: "Opened the branch's page" });
    say("The scaffold's page is open and a thread has started on it.");
    return events;
  }
  say("Let me look at the repository first.");
  const readId = `toolu_${Math.random().toString(36).slice(2, 10)}`;
  events.push({
    type: "tool",
    id: readId,
    name: "read_file",
    title: "Read a file",
    input: '{"path":"modules/network/main.tf"}',
    acts: false,
  });
  events.push({
    type: "tool_result",
    id: readId,
    state: "ok",
    summary: 'resource "aws_vpc" "main" {',
  });
  if (/\b(run|test|container)\b/i.test(message)) {
    const runId = `toolu_${Math.random().toString(36).slice(2, 10)}`;
    events.push({ type: "container", running: true });
    events.push({
      type: "tool",
      id: runId,
      name: "run_command",
      title: "Run a command",
      input: '{"command":"terraform init -backend=false && terraform validate"}',
      acts: false,
    });
    for (const chunk of [
      "Initializing modules...\n",
      "- network in modules/network\n",
      "Initializing provider plugins...\n",
      '- Finding hashicorp/aws versions matching "~> 5.0"...\n',
      "- Installing hashicorp/aws v5.80.0...\n",
      "- Installed hashicorp/aws v5.80.0 (signed by HashiCorp)\n",
      "\nTerraform has been successfully initialized!\n",
      "Success! The configuration is valid.\n",
    ]) {
      // Empty pieces stand for time passing: the mock sends one event a step.
      for (let pause = 0; pause < 6; pause += 1) {
        events.push({ type: "tool_output", id: runId, chunk: "" });
      }
      events.push({ type: "tool_output", id: runId, chunk });
    }
    events.push({
      type: "tool_result",
      id: runId,
      state: "ok",
      summary:
        "exit code 0\nTerraform has been successfully initialized!\nSuccess! The configuration is valid.",
    });
  }
  say(
    `\n\nThe network module defines **one VPC** with public and private subnets per zone. You asked:\n\n> ${message.split("\n")[0]}\n\n`,
  );
  if (/branch/i.test(message)) {
    const id = `toolu_${Math.random().toString(36).slice(2, 10)}`;
    const input = JSON.stringify({ branch: "chat/network-change", ask: message.slice(0, 200) });
    if (chat.autonomy === "full") {
      // An autonomous chat does not ask: the call runs, and says that it ran by itself.
      say("That needs a branch, so I am starting one.");
      events.push({
        type: "tool",
        id,
        name: "start_work",
        title: "Start a branch",
        input,
        acts: true,
        auto: true,
      });
      events.push({ type: "tool_result", id, state: "ok", summary: "Opened the branch's page" });
      say("\n\nThe branch has its page now; an agent picks the ask up from there.");
    } else {
      say("That needs a branch, so I will start one. It waits for your approval.");
      events.push({ type: "approval", id, name: "start_work", title: "Start a branch", input });
    }
  } else {
    say("Ask me to open a branch when you want the change made.");
  }
  return events;
}

/** The stored conversation after an event, as the worker keeps it. */
function store(chat: ChatRecord, event: ChatTurnEvent): void {
  const items = chat.items;
  switch (event.type) {
    case "text": {
      const last = items.at(-1);
      if (last?.kind === "assistant")
        items[items.length - 1] = { ...last, text: last.text + event.delta };
      else items.push({ kind: "assistant", text: event.delta });
      return;
    }
    case "tool":
    case "approval": {
      const item: ChatItem = {
        kind: "tool",
        id: event.id,
        name: event.name,
        title: event.title,
        input: event.input,
        state: event.type === "approval" ? "pending" : "ok",
        summary: null,
        acts: event.type === "approval" ? true : event.acts,
        auto: event.type === "tool" && event.auto === true,
        reason: event.type === "approval" ? (event.reason ?? null) : null,
      };
      const index = items.findIndex((each) => each.kind === "tool" && each.id === event.id);
      if (index === -1) items.push(item);
      else items[index] = item;
      if (event.type === "approval") chat.status = "awaiting_approval";
      return;
    }
    case "tool_result": {
      const index = items.findIndex((each) => each.kind === "tool" && each.id === event.id);
      const found = items[index];
      if (found?.kind === "tool")
        items[index] = { ...found, state: event.state, summary: event.summary };
      return;
    }
    case "container":
      chat.container = event.running;
      return;
    default:
      return;
  }
}

const json = (status: number, error: string, code?: string): Response =>
  new Response(JSON.stringify({ error, ...(code === undefined ? {} : { code }) }), {
    status,
    headers: { "content-type": "application/json" },
  });

const STEP_MS = 45;

/** The worker's turn route, in the browser. */
export const mockChatTurn: ChatTurnTransport = async (repo, chatId, request, signal) => {
  const user = currentUser();
  if (user === null) return json(401, "Sign in to chat");
  let record: RepositoryRecord;
  try {
    record = findRepository(repo.owner, repo.repo);
  } catch {
    return json(404, "Not found");
  }
  const chat = findChat(user.id, record, chatId);
  if (chat === null) return json(404, "No such chat");
  if (chat.status === "running") {
    return json(409, "This chat is answering in another window", "chat_busy");
  }
  if ("message" in request) {
    chat.items.push({ kind: "user", text: request.message });
    // A chat that builds a project was titled from what to build when it was made.
    if (chat.items.length === 1 && chat.bootstrap === undefined) {
      chat.title = request.message.split("\n")[0]!.slice(0, 80);
    }
  }
  const events = script(chat, request);
  chat.status = "running";
  chat.updatedAt = new Date().toISOString();
  const encoder = new TextEncoder();
  let index = 0;
  const finish = (status: Chat["status"]) => {
    chat.status = status;
    chat.costMicros += 12_400;
    chat.updatedAt = new Date().toISOString();
  };
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      await new Promise((resolve) => setTimeout(resolve, STEP_MS));
      if (signal.aborted) {
        if (chat.status === "running") finish("idle");
        controller.error(new DOMException("Aborted", "AbortError"));
        return;
      }
      const event = events[index++];
      if (event === undefined) {
        const status = chat.items.some((item) => item.kind === "tool" && item.state === "pending")
          ? "awaiting_approval"
          : "idle";
        finish(status);
        const done: ChatTurnEvent = { type: "done", status, costMicros: chat.costMicros };
        // Split across two chunks, as a network may cut a line anywhere.
        const line = encoder.encode(`${JSON.stringify(done)}\n`);
        controller.enqueue(line.slice(0, 7));
        controller.enqueue(line.slice(7));
        controller.close();
        return;
      }
      store(chat, event);
      controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
    },
    cancel() {
      if (chat.status === "running") finish("idle");
    },
  });
  return new Response(stream, { status: 200, headers: { "content-type": "application/x-ndjson" } });
};
