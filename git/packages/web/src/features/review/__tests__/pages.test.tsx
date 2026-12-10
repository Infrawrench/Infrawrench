/**
 * The branch pages against the dev mock, through the real router: a page by
 * its key (slashes, a fork's, an earlier page of a name), the version rail,
 * dismissing a finding, the old numbered addresses, proposing a fork's
 * branch, starting work (from an ask and from an issue), the inbox, a server that does not serve traces,
 * findings and instructions yet, findings in a repository whose review
 * agents are off, a merged branch whose versions are pruned, and a version's
 * preview: the carousel, its sandboxed frame, and asking the agent for one.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory, createRouter } from "@tanstack/react-router";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { PREVIEW_REQUEST, type TraceEntry } from "@infrawrench/git-contract";
import {
  ApiError,
  api,
  fillPath,
  setTransport,
  type ApiCall,
  type Transport,
} from "../../../api/client";
import { queryClient } from "../../../api/queries";
import { routeTree } from "../../../routeTree.gen";

/** The dev mock's handlers as a transport, without its artificial delay. */
function mockTransport(): Transport {
  const handlers = import.meta.glob<{ default: Record<string, Record<string, unknown>> }>(
    "../../../mock/handlers/*.ts",
    { eager: true },
  );
  const table = new Map<string, (request: unknown) => unknown>();
  for (const module of Object.values(handlers)) {
    for (const [group, endpoints] of Object.entries(module.default)) {
      for (const [endpoint, handler] of Object.entries(endpoints ?? {})) {
        table.set(`${group}.${endpoint}`, handler as (request: unknown) => unknown);
      }
    }
  }
  return async ({ group, endpoint, request }) => {
    const handler = table.get(`${group}.${endpoint}`);
    if (handler === undefined) throw new ApiError(501, `No mock handler for ${group}.${endpoint}`);
    const answer = await handler(request);
    return answer === undefined ? undefined : structuredClone(answer);
  };
}

const mock = mockTransport();
vi.setConfig({ testTimeout: 20_000 });

beforeAll(() => {
  // jsdom has no layout: dialogs open by attribute, and nothing scrolls.
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.removeAttribute("open");
  };
  window.scrollTo = () => {};
  // The diff and the file tree watch their own size, which jsdom never changes.
  class NoLayoutObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
    takeRecords() {
      return [];
    }
  }
  vi.stubGlobal("ResizeObserver", NoLayoutObserver);
  vi.stubGlobal("IntersectionObserver", NoLayoutObserver);
});

/** The URLs the client would have asked for, filled as `httpTransport` fills them. */
let asked: string[] = [];

/** Every call goes to the mock, unless `refuse` names its group: a server that does not serve it yet. */
function serve(refuse: ReadonlyArray<string> = []) {
  setTransport((call: ApiCall) => {
    asked.push(fillPath(call.path, call.request.params ?? {}));
    return refuse.includes(call.group)
      ? Promise.reject(new ApiError(503, "Not available yet", "not_implemented"))
      : mock(call);
  });
}

function open(path: string) {
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

afterEach(() => {
  cleanup();
  queryClient.clear();
  asked = [];
  serve();
});

const wait = { timeout: 5000 };
const PEERING = "/acme/infra/branches/feature/vpc-peering";
const pathOf = (router: ReturnType<typeof open>) =>
  decodeURIComponent(router.state.location.pathname);

// Before the branch page's tests: one of them marks the peering branch reviewed, which takes it out of the inbox.
describe("the inbox", () => {
  it("lists what waits on the reader, each opening on what is new", async () => {
    serve();
    open("/reviews");
    const list = await screen.findByRole("list", { name: "Reviews" }, wait);
    const first = within(list).getAllByRole("listitem")[0]!;
    expect(first.textContent).toContain("Peer with the shared services VPC");
    expect(first.textContent).toContain("1 must fix");
    expect(
      within(first)
        .getByRole("link", { name: /Peer with/ })
        .getAttribute("href"),
    ).toMatch(/^\/acme\/infra\/branches\/feature\/vpc-peering\?v=\d+&diff=since$/);
  });
});

describe("the issues a branch page closes", () => {
  it("are named beside its branch, and its ask draws each #12 as the issue", async () => {
    serve();
    open(PEERING);
    await screen.findByRole("heading", { name: "Peer with the shared services VPC" }, wait);
    const issue = "Document how the peering routes are laid out";
    // Once in the line above the title, once where the ask says `Closes #3.`
    await waitFor(
      () => expect(screen.getAllByRole("link", { name: new RegExp(issue) })).toHaveLength(2),
      wait,
    );
    for (const link of screen.getAllByRole("link", { name: new RegExp(issue) }))
      expect(link.getAttribute("href")).toBe("/acme/infra/issues/3");
    expect(screen.getByText("closes")).toBeTruthy();
  });
});

describe("a branch page's address", () => {
  it("is the branch, slashes and all, one encoded segment to the API", async () => {
    serve();
    const router = open("/acme/infra/branches/feature/budgets/staging-alarm");
    expect(
      await screen.findByRole("heading", { name: "Staging budget alarm at 80 percent" }, wait),
    ).toBeTruthy();
    expect(asked).toContain("/api/repos/acme/infra/branches/feature%2Fbudgets%2Fstaging-alarm");
    expect(pathOf(router)).toBe("/acme/infra/branches/feature/budgets/staging-alarm");
    // The page is named by its branch: no number on it or in the window's title.
    expect(within(screen.getByRole("main")).queryByText(/#1[78]\b/)).toBeNull();
    await waitFor(() => expect(document.title).not.toMatch(/#\d/), wait);
    expect(document.title).toContain("Staging budget alarm at 80 percent");
    // Its tabs are in the query: a splat has no room for a suffix.
    expect(screen.getByRole("link", { name: /^Commits/ }).getAttribute("href")).toBe(
      "/acme/infra/branches/feature/budgets/staging-alarm?tab=commits",
    );
  });

  it("names an earlier page of a reused name with ~n, and settles a longer key on the page's own", async () => {
    serve();
    const router = open("/acme/infra/branches/feature/budgets/staging-alarm~1");
    expect(
      await screen.findByRole("heading", { name: "Budget alarm for staging" }, wait),
    ).toBeTruthy();
    expect(pathOf(router)).toBe("/acme/infra/branches/feature/budgets/staging-alarm~1");
    expect(asked).toContain("/api/repos/acme/infra/branches/feature%2Fbudgets%2Fstaging-alarm~1");
    cleanup();
    queryClient.clear();

    // `~2` is the open page, whose own key is the bare name.
    const second = open("/acme/infra/branches/feature/budgets/staging-alarm~2?tab=commits");
    expect(
      await screen.findByRole("heading", { name: "Staging budget alarm at 80 percent" }, wait),
    ).toBeTruthy();
    await waitFor(
      () => expect(pathOf(second)).toBe("/acme/infra/branches/feature/budgets/staging-alarm"),
      wait,
    );
    expect(second.state.location.search).toEqual({ tab: "commits" });
  });

  it("names a fork's branch by the fork, and marks it in the list", async () => {
    serve();
    open("/acme/edge-router/branches/jonas/edge-router:fix/lowercase-hosts");
    expect(
      await screen.findByRole("heading", { name: "Match hosts case-insensitively" }, wait),
    ).toBeTruthy();
    expect(asked).toContain(
      "/api/repos/acme/edge-router/branches/jonas%2Fedge-router%3Afix%2Flowercase-hosts",
    );
    expect(screen.getAllByText("jonas/edge-router:fix/lowercase-hosts").length).toBeGreaterThan(0);
    cleanup();
    queryClient.clear();

    open("/acme/edge-router/branches");
    const list = within(await screen.findByRole("list", { name: "Branches" }, wait));
    const row = list
      .getByRole("link", { name: "Match hosts case-insensitively" })
      .closest("li") as HTMLElement;
    expect(decodeURIComponent(within(row).getAllByRole("link")[0]!.getAttribute("href")!)).toBe(
      "/acme/edge-router/branches/jonas/edge-router:fix/lowercase-hosts",
    );
    expect(row.textContent).toContain("from fork");
  });

  it("moves every old numbered address to the page, its tab and anchor kept", async () => {
    serve();
    const cases: Array<[string, string, string]> = [
      ["/acme/infra/pulls/12", PEERING, ""],
      ["/acme/infra/pulls/12/commits", PEERING, "?tab=commits"],
      ["/acme/infra/pulls/12/checks", PEERING, "?tab=checks"],
      ["/acme/infra/pulls/12/files#diff-main.tf", PEERING, ""],
      ["/acme/infra/issues/12", PEERING, ""],
      ["/acme/infra/pulls/6", "/acme/infra/issues/6", ""],
      ["/acme/infra/pulls/start", "/acme/infra/start", ""],
      ["/acme/infra/pulls/new", "/acme/infra/branches", ""],
      ["/acme/infra/pulls?q=is%3Aclosed", "/acme/infra/branches", "?q=is%3Aclosed"],
    ];
    for (const [from, to, query] of cases) {
      const router = open(from);
      await waitFor(() => expect(pathOf(router)).toBe(to), wait);
      expect(router.state.location.searchStr).toBe(query);
      if (from.includes("#")) expect(router.state.location.hash).toBe("diff-main.tf");
      cleanup();
      queryClient.clear();
    }
  });
});

/** The notes' steps start closed: open them. */
async function openSteps() {
  const group = await screen.findByRole("region", { name: "Steps" }, wait);
  fireEvent.click(within(group).getByRole("button", { name: /Steps/ }));
}

describe("the branch page", () => {
  it("is the rail, the ask, the trace and the merge block", async () => {
    serve();
    open(PEERING);
    const rail = await screen.findByRole("navigation", { name: "Versions" }, wait);
    expect(
      within(rail)
        .getAllByRole("button")
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual(["Version 1", "Version 2", "Version 3"]);
    // Where the reader last reviewed, the forced push, and what is new since.
    const [, v2, v3] = within(rail).getAllByRole("button");
    expect(v2!.textContent).toContain("Forced");
    expect(v2!.textContent).toContain("Reviewed");
    expect(v3!.textContent).toContain("New");
    expect(v3!.getAttribute("aria-current")).toBe("true");

    expect(screen.getByText("1 must-fix finding to settle")).toBeTruthy();
    // The page's own link, not the sidebar's Reviews.
    const page = within(screen.getByRole("main"));
    expect(page.getByRole("link", { name: /^Review/ }).getAttribute("href")).toBe(PEERING);
    expect(screen.queryByRole("link", { name: /Files changed/ })).toBeNull();
    expect(page.queryByText("#12")).toBeNull();
    // It opens on what changed since v2, with v3's trace above its lines.
    expect(await screen.findByText("v2 to v3", { exact: false }, wait)).toBeTruthy();
    await openSteps();
    expect(await screen.findByText("and the diagram redrawn", { exact: false }, wait)).toBeTruthy();
    // The merge box holds on the must-fix finding and offers an administrator the override.
    const merge = screen.getByRole("region", { name: "Merge" });
    expect(within(merge).getByText("1 must-fix finding open")).toBeTruthy();
    expect(within(merge).getByRole("button", { name: "Override" })).toBeTruthy();
    expect(within(merge).queryByRole("button", { name: /^Merge$/ })).toBeNull();
    expect(within(merge).getByRole("list", { name: "Blocked by" }).textContent).toContain(
      "1 must-fix finding is open",
    );
    // The agent and what was sent to it.
    expect(screen.getByRole("heading", { name: "Agent" }).parentElement!.textContent).toContain(
      "Infrawrench agent",
    );
    expect(screen.getAllByText("Answered by v3").length).toBeGreaterThan(0);
  });

  it("shows one step, the whole change, and says when a diff is not exact", async () => {
    serve();
    const router = open(`${PEERING}?v=2&diff=step`);
    expect(await screen.findByText("v1 to v2", { exact: false }, wait)).toBeTruthy();
    expect(await screen.findByRole("note", {}, wait)).toHaveProperty(
      "textContent",
      expect.stringContaining("rebased between v1 and v2"),
    );
    await openSteps();
    expect(
      await screen.findByText("Staging peers with shared services", { exact: false }, wait),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Whole change" }));
    await waitFor(
      () => expect(router.state.location.search).toEqual({ v: 2, diff: "whole" }),
      wait,
    );
    expect(await screen.findByText("v2 against its base", { exact: false }, wait)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Version 3" }));
    await waitFor(() => expect(router.state.location.search).toMatchObject({ v: 3 }), wait);
    // Marking it reviewed moves the mark and leaves nothing new.
    fireEvent.click(await screen.findByRole("button", { name: "Mark v3 reviewed" }, wait));
    expect(await screen.findByText("Reviewed up to v3", {}, wait)).toBeTruthy();
    const list = await api.versions.list({
      params: { owner: "acme", repo: "infra", branch: "feature/vpc-peering" },
    });
    expect(list.viewerReviewed).toBe(3);
  });

  it("has its commits and checks as tabs in the query", async () => {
    serve();
    open(`${PEERING}?tab=commits`);
    // Commits group by day, and the mock's dates are relative to now: late in the day there are two.
    expect((await screen.findAllByText(/^Commits on /, {}, wait)).length).toBeGreaterThan(0);
    expect(
      within(screen.getByRole("navigation", { name: "Branch" }))
        .getByRole("link", { name: /^Commits/ })
        .getAttribute("aria-current"),
    ).toBe("page");
    expect(screen.queryByRole("navigation", { name: "Versions" })).toBeNull();
    cleanup();
    queryClient.clear();
    open(`${PEERING}?tab=checks`);
    expect(await screen.findByText("Statuses", {}, wait)).toBeTruthy();
  });

  it("dismisses a finding with a reason, and reopens it", async () => {
    serve();
    open(`${PEERING}?v=3&diff=whole`);
    const panel = (await screen.findByRole("heading", { name: "Findings" }, wait)).closest(
      "#findings",
    ) as HTMLElement;
    const row = within(panel).getByText("The shared VPC's id is written out").closest("li")!;
    fireEvent.click(within(row).getByRole("button", { name: "Show finding" }));
    fireEvent.click(within(row).getByRole("button", { name: "Dismiss" }));
    const dialog = within(row)
      .getAllByRole("dialog", { hidden: true })
      .find((item) => item.textContent?.includes("Dismiss finding"))!;
    const confirm = within(dialog).getByRole("button", { name: "Dismiss", hidden: true });
    expect(confirm).toHaveProperty("disabled", true);
    fireEvent.change(within(dialog).getByLabelText("Reason"), {
      target: { value: "Tracked in a follow-up" },
    });
    fireEvent.click(confirm);
    await waitFor(
      () =>
        expect(
          within(panel).getByText("The shared VPC's id is written out").closest("li")!.textContent,
        ).toContain("Dismissed"),
      wait,
    );
    const after = within(panel).getByText("The shared VPC's id is written out").closest("li")!;
    expect(after.textContent).toContain("Tracked in a follow-up");
    fireEvent.click(within(after).getByRole("button", { name: "Reopen" }));
    await waitFor(
      () =>
        expect(
          within(panel).getByText("The shared VPC's id is written out").closest("li")!.textContent,
        ).not.toContain("Dismissed"),
      wait,
    );
  });

  it("puts the deployment steps above the change, and ticks them off", async () => {
    serve();
    open(`${PEERING}?v=3&diff=whole`);
    const steps = await screen.findByRole("region", { name: /Before merging/ }, wait);
    const ask = screen.getByRole("region", { name: "Ask" });
    const rail = await screen.findByRole("navigation", { name: "Versions" }, wait);
    // Read after the ask and before the versions and the change.
    expect(ask.compareDocumentPosition(steps) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(steps.compareDocumentPosition(rail) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(steps.textContent).toContain("1 of 2 done");
    expect(steps.textContent).toContain("Accept the peering request");
    const merge = screen.getByRole("region", { name: "Merge" });
    expect(within(merge).getByText("1 of 2 deployment steps not done")).toBeTruthy();

    const boxes = within(steps).getAllByRole("checkbox");
    expect(boxes.map((box) => (box as HTMLInputElement).checked)).toEqual([true, false]);
    fireEvent.click(boxes[1]!);
    await waitFor(() => expect(steps.textContent).toContain("2 of 2 done"), wait);
    await waitFor(
      () => expect(within(merge).getByText("Every deployment step is done")).toBeTruthy(),
      wait,
    );

    // A person adds one of their own.
    fireEvent.click(within(steps).getByRole("button", { name: "Add a step" }));
    fireEvent.change(within(steps).getByLabelText("New step"), {
      target: { value: "Tell the platform channel" },
    });
    fireEvent.click(within(steps).getByRole("button", { name: "Add step" }));
    await waitFor(() => expect(steps.textContent).toContain("2 of 3 done"), wait);
    expect(steps.textContent).toContain("Tell the platform channel");
  });

  it("leaves out what the server does not serve yet instead of failing", async () => {
    serve(["traces", "findings", "instructions", "deploySteps", "t3"]);
    open(`${PEERING}?v=3&diff=whole`);
    expect(await screen.findByRole("navigation", { name: "Versions" }, wait)).toBeTruthy();
    expect(await screen.findByText("v3 against its base", { exact: false }, wait)).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Findings" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Instructions" })).toBeNull();
    expect(screen.queryByRole("region", { name: /Before merging/ })).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("region", { name: "Merge" })).toBeTruthy();
  });
});

describe("findings from a reviewer outside the forge", () => {
  const HEALTH = "/acme/edge-router/branches/feature/health-checks";

  it("are listed where the repository's review agents are off", async () => {
    serve();
    const state = await api.versions.branchState({
      params: { owner: "acme", repo: "edge-router", branch: "feature/health-checks" },
    });
    expect(state.settings.reviewAgentsEnabled).toBe(false);

    open(HEALTH);
    const panel = (await screen.findByRole("heading", { name: "Findings" }, wait)).closest(
      "#findings",
    ) as HTMLElement;
    expect(within(panel).getAllByRole("listitem")).toHaveLength(3);
    expect(panel.textContent).toContain("Nothing asks whether an upstream is healthy");
    expect(panel.textContent).toContain("claude-review");
    expect(panel.textContent).toContain("1 must fix");
    // The forge's own agents are off, so there is nothing of theirs to ask again.
    expect(within(panel).queryByRole("button", { name: /Review again/ })).toBeNull();
    // The line under the title and the rail's card count them like any others.
    expect(screen.getByText("1 must-fix finding to settle")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Version 1" }).getAttribute("title")).toContain(
      "3 findings",
    );
  });

  it("leave no empty list where there are none and the agents are off", async () => {
    serve();
    open("/acme/edge-router/branches/jonas/edge-router:fix/lowercase-hosts");
    expect(await screen.findByRole("region", { name: "Merge" }, wait)).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Findings" })).toBeNull();
  });
});

describe("a merged branch whose versions are pruned", () => {
  const FLOW_LOGS = "/acme/infra/branches/feature/flow-logs";

  it("keeps its versions, trace and findings, and reads the whole change from the merge", async () => {
    serve();
    open(FLOW_LOGS);
    const rail = await screen.findByRole("navigation", { name: "Versions" }, wait);
    const cards = within(rail).getAllByRole("button");
    expect(cards.map((card) => card.getAttribute("aria-label"))).toEqual([
      "Version 1",
      "Version 2",
    ]);
    expect(cards[0]!.getAttribute("title")).toBe(
      "Pushed by Claude Code · 3 findings · Has a trace · Commits no longer kept",
    );
    // The newest version is what was merged, and the merge commit still has it.
    const note = await screen.findByRole("note", {}, wait);
    expect(note.textContent).toContain(
      "The commits of v2 are no longer kept. This is the change as it was merged",
    );
    expect(within(note).getByRole("link").getAttribute("href")).toBe(
      "/acme/infra/commit/28324628b9350fd4337ff45c37b7a89d40a5079b",
    );
    expect(await screen.findByText("v2 against its base", { exact: false }, wait)).toBeTruthy();
    // Merged long ago and the list is still there, each finding with an address of its own.
    const panel = (await screen.findByRole("heading", { name: "Findings" }, wait)).closest(
      "#findings",
    ) as HTMLElement;
    const rows = within(panel).getAllByRole("listitem");
    expect(rows).toHaveLength(4);
    expect(rows.every((row) => row.id.startsWith("finding-"))).toBe(true);
    expect(panel.textContent).toContain("Merge allowed past it");
  });

  it("says so plainly when a pruned version's own diff is gone, and still shows its trace", async () => {
    serve();
    open(`${FLOW_LOGS}?v=1&diff=whole`);
    const note = await screen.findByRole("note", {}, wait);
    expect(note.textContent).toContain(
      "The change at v1 cannot be shown: its commits were removed 30 days after the branch was merged.",
    );
    expect(note.textContent).toContain("The change as merged is commit 2832462");
    expect(screen.queryByRole("alert")).toBeNull();
    const recorded = screen.getByRole("list", { name: "Recorded for v1" });
    expect(recorded.textContent).toContain("Let an environment send its VPC flow logs");
    expect(recorded.textContent).toContain("One aws_flow_log with a count");

    cleanup();
    queryClient.clear();
    open(`${FLOW_LOGS}?v=2&diff=step`);
    expect((await screen.findByRole("note", {}, wait)).textContent).toContain(
      "What v2 changed since an earlier version cannot be shown",
    );
  });
});

describe("proposing a fork's branch", () => {
  it("opens its page in the parent and goes there; again goes to the same page", async () => {
    serve();
    const router = open("/mara/infra/branches?view=all");
    const cell = await screen.findByRole("link", { name: "docs/peering-notes" }, wait);
    const row = cell.closest("tr") as HTMLElement;
    fireEvent.click(within(row).getByRole("button", { name: "Propose to acme/infra" }));
    await waitFor(
      () => expect(pathOf(router)).toBe("/acme/infra/branches/mara/infra:docs/peering-notes"),
      wait,
    );
    expect(await screen.findByRole("heading", { name: "Peering notes" }, wait)).toBeTruthy();
    cleanup();
    queryClient.clear();

    // Proposed already: the same button lands on the page it has.
    const again = open("/mara/infra/branches?view=all");
    const second = (await screen.findByRole("link", { name: "docs/peering-notes" }, wait)).closest(
      "tr",
    ) as HTMLElement;
    fireEvent.click(within(second).getByRole("button", { name: "Propose to acme/infra" }));
    await waitFor(
      () => expect(pathOf(again)).toBe("/acme/infra/branches/mara/infra:docs/peering-notes"),
      wait,
    );
  });
});

/** The Model field once the environment's models are in, showing `selected`. */
async function modelField(
  scope: Pick<typeof screen, "getByLabelText">,
  selected: string,
): Promise<HTMLSelectElement> {
  return waitFor(() => {
    const field = scope.getByLabelText("Model") as HTMLSelectElement;
    expect(field.selectedOptions[0]?.textContent).toBe(selected);
    return field;
  }, wait);
}

describe("start work", () => {
  it("names the branch from the ask, offers the agents, and goes to the new branch's page", async () => {
    serve();
    const router = open("/acme/infra/start");
    await screen.findByPlaceholderText("What should change", {}, wait);
    const agents = screen.getAllByRole("radio").map((radio) => (radio as HTMLInputElement).value);
    expect(agents).toEqual(["t3", "mcp"]);
    expect((screen.getAllByRole("radio")[0] as HTMLInputElement).checked).toBe(true);
    expect(await screen.findByLabelText("Environment", {}, wait)).toBeTruthy();

    // Another agent starts work itself: how to install the server, and nothing to submit.
    fireEvent.click(screen.getByRole("radio", { name: /Another agent/ }));
    for (const snippet of [
      "claude mcp add --transport http infrawrench-git https://ombud.io/mcp",
      "codex mcp add infrawrench-git --url https://ombud.io/mcp",
      "codex mcp login infrawrench-git",
    ]) {
      expect(screen.getByText(snippet)).toBeTruthy();
    }
    expect(screen.getByText(/"url": "https:\/\/ombud\.io\/mcp"/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Copy the Cursor configuration" })).toBeTruthy();
    expect(screen.getByText("start_work")).toBeTruthy();
    expect(screen.queryByPlaceholderText("What should change")).toBeNull();
    expect(screen.queryByLabelText("Branch")).toBeNull();
    expect(screen.queryByLabelText("Environment")).toBeNull();
    expect(screen.queryByRole("button", { name: "Start work" })).toBeNull();

    fireEvent.click(screen.getByRole("radio", { name: /T3 Code/ }));
    const ask = await screen.findByPlaceholderText("What should change", {}, wait);
    expect(await screen.findByLabelText("Environment", {}, wait)).toBeTruthy();

    fireEvent.change(ask, { target: { value: "Tag every subnet with its tier" } });
    const branch = screen.getByLabelText("Branch") as HTMLInputElement;
    expect(branch.value).toBe("work/tag-every-subnet-with-its-tier");
    // The model is asked for, by name, starting at the project's default and its reasoning level.
    const model = await modelField(screen, "Claude Opus 5.5");
    expect(
      [...model.querySelectorAll("optgroup")].map((group) => [
        group.label,
        [...group.querySelectorAll("option")].map((option) => option.textContent),
      ]),
    ).toEqual([
      ["Codex", ["GPT-6 Astra"]],
      ["Claude", ["Claude Opus 5.5", "Claude Haiku 5.5"]],
    ]);
    const reasoning = screen.getByLabelText("Reasoning") as HTMLSelectElement;
    expect(reasoning.value).toBe("high");
    expect([...reasoning.options].map((option) => option.textContent)).toEqual([
      "Low",
      "Medium",
      "High",
      "Extra high",
    ]);
    // A model with no levels has no Reasoning field.
    fireEvent.change(model, { target: { value: "claudeAgent\nclaude-haiku-5-5" } });
    expect(screen.queryByLabelText("Reasoning")).toBeNull();
    fireEvent.change(model, { target: { value: "claudeAgent\nclaude-opus-5-5" } });
    fireEvent.change(screen.getByLabelText("Reasoning"), { target: { value: "xhigh" } });
    // A thread that already runs has its model: nothing to choose.
    fireEvent.change(screen.getByLabelText("Thread"), { target: { value: "t3thread_peering" } });
    expect(screen.queryByLabelText("Model")).toBeNull();
    fireEvent.change(screen.getByLabelText("Thread"), { target: { value: "" } });
    expect((screen.getByLabelText("Reasoning") as HTMLSelectElement).value).toBe("xhigh");
    fireEvent.click(screen.getByRole("button", { name: "Start work" }));
    await waitFor(
      () => expect(pathOf(router)).toBe("/acme/infra/branches/work/tag-every-subnet-with-its-tier"),
      wait,
    );
    expect(
      await screen.findByText("The agent is working on v1", { exact: false }, wait),
    ).toBeTruthy();
    const made = await api.branches.get({
      params: { owner: "acme", repo: "infra", branch: "work/tag-every-subnet-with-its-tier" },
    });
    expect(made).toMatchObject({
      draft: true,
      headRef: "work/tag-every-subnet-with-its-tier",
      body: "Tag every subnet with its tier",
    });
    // The thread was started with what was chosen, and the page says which model it runs.
    const { agent } = await api.agents.get({
      params: { owner: "acme", repo: "infra", branch: "work/tag-every-subnet-with-its-tier" },
    });
    expect(agent?.externalRefs).toMatchObject({
      modelProviderId: "claudeAgent",
      modelId: "claude-opus-5-5",
      reasoningLevel: "xhigh",
    });
    expect(agent?.externalRefs["modelPickedBy"]).toBeUndefined();
    expect(await screen.findByText("Claude Opus 5.5, extra high reasoning", {}, wait)).toBeTruthy();
  });

  it("waits for a model when the project has none, shows a launch that failed, and tries again", async () => {
    serve();
    const router = open("/acme/infra/start");
    const ask = await screen.findByPlaceholderText("What should change", {}, wait);
    fireEvent.change(ask, { target: { value: "Rotate the bastion keys" } });
    fireEvent.change(await screen.findByLabelText("Environment", {}, wait), {
      target: { value: "t3env_mini" },
    });
    // This environment's project has no default model: nothing is chosen, and Start waits.
    const model = await modelField(screen, "Choose a model");
    const start = screen.getByRole("button", { name: "Start work" }) as HTMLButtonElement;
    expect(start.disabled).toBe(true);
    expect(screen.queryByLabelText("Reasoning")).toBeNull();
    fireEvent.change(model, { target: { value: "codex\ngpt-6-astra" } });
    // The model's own level to begin with.
    expect((screen.getByLabelText("Reasoning") as HTMLSelectElement).value).toBe("medium");
    expect(start.disabled).toBe(false);
    fireEvent.click(start);
    await waitFor(
      () => expect(pathOf(router)).toBe("/acme/infra/branches/work/rotate-the-bastion-keys"),
      wait,
    );

    // The environment refused the launch: the panel says so in its words, and is not "Idle".
    const failed = await screen.findByText("The thread did not start", {}, wait);
    const panel = failed.closest("section") as HTMLElement;
    expect(
      within(panel).getByText(
        "The branch is already checked out in another worktree. No thread was created.",
      ),
    ).toBeTruthy();
    expect(within(panel).queryByText("Idle")).toBeNull();
    expect(within(panel).queryByText(/Working/)).toBeNull();

    // Try again asks for the model too, and the same ask starts the thread.
    const again = await modelField(within(panel), "Choose a model");
    const retry = within(panel).getByRole("button", { name: "Try again" }) as HTMLButtonElement;
    expect(retry.disabled).toBe(true);
    fireEvent.change(again, { target: { value: "codex\ngpt-6-astra" } });
    fireEvent.change(within(panel).getByLabelText("Reasoning"), { target: { value: "high" } });
    fireEvent.click(retry);
    expect(await within(panel).findByText("Idle", {}, wait)).toBeTruthy();
    expect(within(panel).getByText("Codex, GPT-6 Astra, high reasoning")).toBeTruthy();
    expect(within(panel).queryByText("The thread did not start")).toBeNull();
    expect(within(panel).queryByRole("button", { name: "Try again" })).toBeNull();
    const { agent } = await api.agents.get({
      params: { owner: "acme", repo: "infra", branch: "work/rotate-the-bastion-keys" },
    });
    expect(agent?.externalRefs["launchError"]).toBeUndefined();
    expect(agent?.externalRefs["threadId"]).toBeTruthy();
  });

  it("says when the forge picked the model, and when an instruction did not arrive", async () => {
    // The branch the test before this one made.
    serve();
    const params = { owner: "acme", repo: "infra", branch: "work/rotate-the-bastion-keys" };
    // An old branch tried again with nothing chosen: the forge picks, and the page says so.
    await api.agents.set({
      params,
      payload: { kind: "t3", displayName: "T3 Code on Mac mini", t3EnvironmentId: "t3env_mini" },
    });
    // The environment was away when a reviewer's instruction was sent.
    setTransport(async (call: ApiCall) => {
      const answer = (await mock(call)) as { agent?: { externalRefs: Record<string, string> } };
      if (call.group === "versions" && call.endpoint === "branchState" && answer.agent) {
        answer.agent.externalRefs["sendError"] = "The environment did not answer";
      }
      return answer;
    });
    open("/acme/infra/branches/work/rotate-the-bastion-keys");
    expect(
      await screen.findByText(
        "The last instruction did not reach the thread and will be sent again: The environment did not answer",
        {},
        wait,
      ),
    ).toBeTruthy();
    expect(
      await screen.findByText("Claude Opus 5.5, high reasoning (picked automatically)", {}, wait),
    ).toBeTruthy();
  });

  it("detects a failed T3 Code model invocation instead of spinning, and lets the owner switch models and retry", async () => {
    serve();
    const made = await api.agents.startWork({
      params: { owner: "acme", repo: "infra" },
      payload: {
        ask: "Add retry jitter to the egress proxy",
        base: "main",
        agent: {
          kind: "t3",
          displayName: "T3 Code",
          t3EnvironmentId: "t3env_studio",
          t3Model: {
            providerId: "claudeAgent",
            model: "claude-opus-5-5",
            reasoning: { optionId: "effort", level: "high" },
          },
        },
      },
    });
    let threadFailed = true;
    setTransport(async (call: ApiCall) => {
      if (call.group === "agents" && call.endpoint === "setModel") {
        threadFailed = false;
        return mock(call);
      }
      const answer = (await mock(call)) as {
        state?: string;
        workingOnVersion?: number | null;
        agent?: { externalRefs: Record<string, string> } | null;
      };
      if (call.group === "versions" && call.endpoint === "branchState") {
        // Simulate an open instruction leaving branch-state in agent_working while T3 failed.
        answer.state = "agent_working";
        answer.workingOnVersion = 2;
      }
      if (call.group === "agents" && call.endpoint === "get" && answer.agent && threadFailed) {
        answer.agent = {
          ...answer.agent,
          externalRefs: {
            ...answer.agent.externalRefs,
            threadStatus: "failed",
            threadError: "Usage limit exceeded for Claude Opus 5.5",
          },
        };
      }
      return answer;
    });
    open(`/acme/infra/branches/${made.page.key}`);
    // Both the header and the Agent panel surface the failure instead of spinning on Working on v2.
    const errors = await screen.findAllByText("Model invocation failed", {}, wait);
    expect(errors.length).toBeGreaterThanOrEqual(2);
    expect(screen.queryByText(/Working on v2/)).toBeNull();
    expect(screen.getByText("Usage limit exceeded for Claude Opus 5.5")).toBeTruthy();

    const heading = screen.getByRole("heading", { name: "Agent" });
    const panel = heading.closest("section") as HTMLElement;
    const model = await modelField(within(panel), "Claude Opus 5.5");
    // Unchanged model shows Retry; switching to Codex shows Switch model and retry.
    expect(within(panel).getByRole("button", { name: "Retry" })).toBeTruthy();
    fireEvent.change(model, { target: { value: "codex\ngpt-6-astra" } });
    fireEvent.change(within(panel).getByLabelText("Reasoning"), { target: { value: "high" } });
    const submit = within(panel).getByRole("button", { name: "Switch model and retry" });
    fireEvent.click(submit);

    expect(
      await within(panel).findByText("Codex, GPT-6 Astra, high reasoning", {}, wait),
    ).toBeTruthy();
    expect(within(panel).queryByText("Model invocation failed")).toBeNull();
    expect(within(panel).getByText("Working on v2")).toBeTruthy();
  });

  it("lets the owner change a healthy T3 Code thread's model from the agent panel", async () => {
    serve();
    const made = await api.agents.startWork({
      params: { owner: "acme", repo: "infra" },
      payload: {
        ask: "Audit the bastion ingress rules",
        base: "main",
        agent: {
          kind: "t3",
          displayName: "T3 Code",
          t3EnvironmentId: "t3env_studio",
          t3Model: {
            providerId: "claudeAgent",
            model: "claude-opus-5-5",
            reasoning: { optionId: "effort", level: "high" },
          },
        },
      },
    });
    open(`/acme/infra/branches/${made.page.key}`);
    expect(await screen.findByText("Claude Opus 5.5, high reasoning", {}, wait)).toBeTruthy();
    const panel = screen.getByRole("heading", { name: "Agent" }).closest("section") as HTMLElement;
    fireEvent.click(await within(panel).findByRole("button", { name: "Change model" }, wait));
    const model = await modelField(within(panel), "Claude Opus 5.5");
    const save = within(panel).getByRole("button", { name: "Save model" }) as HTMLButtonElement;
    // Disabled until the model or reasoning level actually changes.
    expect(save.disabled).toBe(true);
    fireEvent.change(model, { target: { value: "claudeAgent\nclaude-haiku-5-5" } });
    expect(within(panel).queryByLabelText("Reasoning")).toBeNull();
    expect(save.disabled).toBe(false);
    fireEvent.click(save);

    expect(await within(panel).findByText("Claude Haiku 5.5", {}, wait)).toBeTruthy();
    expect(within(panel).queryByLabelText("Model")).toBeNull();
    const { agent } = await api.agents.get({
      params: { owner: "acme", repo: "infra", branch: made.page.key },
    });
    expect(agent?.externalRefs).toMatchObject({
      modelProviderId: "claudeAgent",
      modelId: "claude-haiku-5-5",
      modelName: "Claude Haiku 5.5",
    });
    expect(agent?.externalRefs["reasoningLevel"]).toBeUndefined();
  });

  it("takes a title apart from the ask, and names the branch from it", async () => {
    serve();
    const router = open("/acme/infra/start");
    const ask = await screen.findByPlaceholderText("What should change", {}, wait);
    const title = screen.getByLabelText("Title") as HTMLInputElement;
    fireEvent.change(ask, { target: { value: "## Drain the old NAT gateway\n\nThen remove it." } });
    // Untitled, the page takes the ask's first line.
    expect(title.placeholder).toBe("Drain the old NAT gateway");
    expect((screen.getByLabelText("Branch") as HTMLInputElement).value).toBe(
      "work/drain-the-old-nat-gateway",
    );
    fireEvent.change(title, { target: { value: "chore(net): retire the NAT gateway" } });
    expect((screen.getByLabelText("Branch") as HTMLInputElement).value).toBe(
      "work/chore-net-retire-the-nat-gateway",
    );
    await modelField(screen, "Claude Opus 5.5");
    fireEvent.click(screen.getByRole("button", { name: "Start work" }));
    await waitFor(
      () =>
        expect(pathOf(router)).toBe("/acme/infra/branches/work/chore-net-retire-the-nat-gateway"),
      wait,
    );
    const made = await api.branches.get({
      params: { owner: "acme", repo: "infra", branch: "work/chore-net-retire-the-nat-gateway" },
    });
    expect(made).toMatchObject({
      title: "chore(net): retire the NAT gateway",
      body: "## Drain the old NAT gateway\n\nThen remove it.",
    });
  });
});

describe("start work when T3 Code is slow or refuses", () => {
  /** The mock, with these endpoints refused the way the forge passes an environment's refusal on. */
  const refusing = (refused: Record<string, string>) =>
    setTransport((call: ApiCall) => {
      const reason = refused[`${call.group}.${call.endpoint}`];
      return reason === undefined
        ? mock(call)
        : Promise.reject(new ApiError(422, reason, "unprocessable"));
    });

  it("says why when the environments cannot be listed, instead of loading for good", async () => {
    refusing({ "t3.list": "The database did not answer" });
    open("/acme/infra/start");
    expect(
      await screen.findByText(/T3 Code environments could not be listed/, {}, wait),
    ).toBeTruthy();
    expect(screen.getByText(/The database did not answer/)).toBeTruthy();
    expect((screen.getByRole("button", { name: "Start work" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    // Asked again once it answers.
    serve();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByLabelText("Environment", {}, wait)).toBeTruthy();
  });

  it("starts on a new thread when the environment cannot list its threads", async () => {
    refusing({ "t3.listThreads": "The environment did not answer" });
    const router = open("/acme/infra/start");
    const ask = await screen.findByPlaceholderText("What should change", {}, wait);
    fireEvent.change(ask, { target: { value: "Pin the provider versions" } });
    expect(
      await screen.findByText(/This environment did not list its threads/, {}, wait),
    ).toBeTruthy();
    const thread = screen.getByLabelText("Thread") as HTMLSelectElement;
    expect(thread.disabled).toBe(true);
    expect(thread.selectedOptions[0]?.textContent).toBe("New thread");
    // The model still comes, and nothing else holds Start back.
    await modelField(screen, "Claude Opus 5.5");
    const start = screen.getByRole("button", { name: "Start work" }) as HTMLButtonElement;
    expect(start.disabled).toBe(false);
    fireEvent.click(start);
    await waitFor(
      () => expect(pathOf(router)).toBe("/acme/infra/branches/work/pin-the-provider-versions"),
      wait,
    );
    const { agent } = await api.agents.get({
      params: { owner: "acme", repo: "infra", branch: "work/pin-the-provider-versions" },
    });
    expect(agent).toMatchObject({ kind: "t3", t3EnvironmentId: "t3env_studio" });
  });

  it("says a thread is starting while the forge launches it, and asks again until it has", async () => {
    serve();
    const made = await api.agents.startWork({
      params: { owner: "acme", repo: "infra" },
      payload: {
        ask: "Raise the NAT gateway's idle timeout",
        base: "main",
        agent: { kind: "t3", displayName: "T3 Code on Studio", t3EnvironmentId: "t3env_studio" },
      },
    });
    let launched = false;
    // The launch is a job on the worker: until it runs, the link says it is owed.
    setTransport(async (call: ApiCall) => {
      const answer = (await mock(call)) as {
        agent?: { externalRefs: Record<string, string> } | null;
      };
      if (call.group === "versions" && call.endpoint === "branchState" && answer.agent) {
        if (!launched) {
          delete answer.agent.externalRefs["threadId"];
          answer.agent.externalRefs["launchPending"] = new Date().toISOString();
        }
      }
      return answer;
    });
    open(`/acme/infra/branches/${made.page.key}`);
    const starting = await screen.findByText("Starting the thread", {}, wait);
    const panel = starting.closest("section") as HTMLElement;
    expect(within(panel).queryByText("Idle")).toBeNull();
    expect(within(panel).queryByText("The thread did not start")).toBeNull();
    expect(within(panel).queryByRole("button", { name: "Try again" })).toBeNull();
    launched = true;
    // The page asks again on its own while the thread starts.
    await waitFor(() => expect(within(panel).queryByText("Starting the thread")).toBeNull(), {
      timeout: 10_000,
    });
    expect(within(panel).getByText("Open thread")).toBeTruthy();
  });
});

describe("connecting an agent to a page that has none", () => {
  it("starts a T3 Code thread with the page's ask, from the branch page", async () => {
    serve();
    const made = await api.agents.startWork({
      params: { owner: "acme", repo: "infra" },
      payload: { ask: "Drop the unused security groups", base: "main" },
    });
    expect(made.agent).toBeNull();
    open(`/acme/infra/branches/${made.page.key}`);
    const none = await screen.findByText("No agent connected", {}, wait);
    const panel = none.closest("section") as HTMLElement;
    // Nothing is asked of the environment until the person opens it.
    expect(within(panel).queryByLabelText("Environment")).toBeNull();
    const summary = within(panel).getByText("Connect T3 Code");
    const details = summary.closest("details") as HTMLDetailsElement;
    details.open = true;
    fireEvent(details, new Event("toggle"));
    expect(await within(panel).findByLabelText("Environment", {}, wait)).toBeTruthy();
    await modelField(within(panel), "Claude Opus 5.5");
    fireEvent.click(within(panel).getByRole("button", { name: "Connect" }));
    expect(await within(panel).findByText("Idle", {}, wait)).toBeTruthy();
    expect(within(panel).queryByText("No agent connected")).toBeNull();
    const { agent } = await api.agents.get({
      params: { owner: "acme", repo: "infra", branch: made.page.key },
    });
    expect(agent).toMatchObject({
      kind: "t3",
      displayName: "T3 Code on Studio",
      t3EnvironmentId: "t3env_studio",
    });
    expect(agent?.externalRefs["threadId"]).toBeTruthy();
  });

  it("names a thread that already runs, and offers nothing to one who cannot change it", async () => {
    serve();
    const made = await api.agents.startWork({
      params: { owner: "acme", repo: "infra" },
      payload: { ask: "Tidy the route tables", base: "main" },
    });
    open(`/acme/infra/branches/${made.page.key}`);
    const panel = (await screen.findByText("No agent connected", {}, wait)).closest(
      "section",
    ) as HTMLElement;
    const details = within(panel).getByText("Connect T3 Code").closest("details")!;
    details.open = true;
    fireEvent(details, new Event("toggle"));
    const thread = (await within(panel).findByLabelText("Thread", {}, wait)) as HTMLSelectElement;
    await waitFor(() => expect(thread.disabled).toBe(false), wait);
    fireEvent.change(thread, { target: { value: "t3thread_peering" } });
    expect(within(panel).queryByLabelText("Model")).toBeNull();
    fireEvent.click(within(panel).getByRole("button", { name: "Connect" }));
    await waitFor(async () => {
      const { agent } = await api.agents.get({
        params: { owner: "acme", repo: "infra", branch: made.page.key },
      });
      expect(agent?.externalRefs["threadId"]).toBe("t3thread_peering");
    }, wait);
  });
});

describe("start work on an issue", () => {
  it("opens Start work's fields without an ask, the title the issue's, and the issue as the page's body", async () => {
    serve();
    const router = open("/acme/infra/issues/11");
    fireEvent.click(await screen.findByRole("button", { name: "Start work" }, wait));
    const dialog = await screen.findByRole("dialog", {}, wait);
    expect(within(dialog).getByText("Start work on #11")).toBeTruthy();
    expect(
      within(dialog)
        .getAllByRole("radio")
        .map((radio) => (radio as HTMLInputElement).value),
    ).toEqual(["t3", "mcp"]);
    expect(await within(dialog).findByLabelText("Environment", {}, wait)).toBeTruthy();
    expect(within(dialog).queryByPlaceholderText("What should change")).toBeNull();

    // Another agent is given the issue's number for its own start_work.
    fireEvent.click(within(dialog).getByRole("radio", { name: /Another agent/ }));
    expect(within(dialog).getByText("issue: 11")).toBeTruthy();
    expect(within(dialog).queryByRole("button", { name: "Start work" })).toBeNull();
    fireEvent.click(within(dialog).getByRole("radio", { name: /T3 Code/ }));

    // The title starts as the issue's, can be changed, and names the branch.
    const title = (await within(dialog).findByLabelText("Title", {}, wait)) as HTMLInputElement;
    expect(title.value).toBe("Edge zone weights are not validated");
    const branch = within(dialog).getByLabelText("Branch") as HTMLInputElement;
    expect(branch.value).toBe("work/edge-zone-weights-are-not-validated");
    fireEvent.change(title, { target: { value: "Validate the edge zone weights" } });
    expect(branch.value).toBe("work/validate-the-edge-zone-weights");
    await modelField(within(dialog), "Claude Opus 5.5");
    fireEvent.click(within(dialog).getByRole("button", { name: "Start work" }));
    await waitFor(
      () => expect(pathOf(router)).toBe("/acme/infra/branches/work/validate-the-edge-zone-weights"),
      wait,
    );
    const made = await api.branches.get({
      params: { owner: "acme", repo: "infra", branch: "work/validate-the-edge-zone-weights" },
    });
    expect(made).toMatchObject({
      title: "Validate the edge zone weights",
      draft: true,
      body: "`zones.tf` takes any map. Weights that do not sum to 100 apply cleanly and send the remainder nowhere.\n\nCloses #11.",
    });
  });

  it("is not offered while a branch that closes the issue is open: the issue goes to it", async () => {
    serve();
    open("/acme/infra/issues/3");
    const region = await screen.findByRole(
      "region",
      { name: "Branches that close this issue" },
      wait,
    );
    const page = within(region).getByRole("link", { name: "Peer with the shared services VPC" });
    expect(page.getAttribute("href")).toBe(PEERING);
    expect(region.textContent).toContain("feature/vpc-peering");
    expect(screen.getByRole("link", { name: "View branch" }).getAttribute("href")).toBe(PEERING);
    expect(screen.queryByRole("button", { name: "Start work" })).toBeNull();
  });

  it("is not offered on a closed issue", async () => {
    serve();
    open("/acme/infra/issues/10");
    expect(await screen.findByText("A budget alarm per environment", {}, wait)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Start work" })).toBeNull();
  });
});

describe("repository review settings", () => {
  it("switches review agents and picks the reviewers", async () => {
    serve();
    open("/acme/infra/settings/review");
    const tests = (await screen.findByLabelText("Tests", {}, wait)) as HTMLInputElement;
    expect(tests.checked).toBe(false);
    expect(screen.queryByRole("button", { name: /Branch pages/ })).toBeNull();
    fireEvent.click(tests);
    await waitFor(
      () => expect((screen.getByLabelText("Tests") as HTMLInputElement).checked).toBe(true),
      wait,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Switch off: Must-fix findings block merging" }),
    );
    await waitFor(
      async () =>
        expect(
          (await api.reviewSettings.get({ params: { owner: "acme", repo: "infra" } }))
            .mustFixBlocksMerge,
        ).toBe(false),
      wait,
    );
    await api.reviewSettings.update({
      params: { owner: "acme", repo: "infra" },
      payload: {
        mustFixBlocksMerge: true,
        reviewerKinds: ["general", "security", "terraform", "intent"],
      },
    });
  });
});

describe("static checks", () => {
  const repoRef = { owner: "acme", repo: "infra" };

  it("are switched and configured from the review settings, apart from review agents", async () => {
    serve();
    open("/acme/infra/settings/review");
    const section = (await screen.findByRole("heading", { name: "Static checks" }, wait)).closest(
      "section",
    ) as HTMLElement;
    // Rendered from the contract: the check's label and what it does.
    expect(within(section).getByText("Cryptography")).toBeTruthy();
    expect(
      within(section).getByText(
        "Finds RSA and elliptic-curve cryptography that a version introduces",
      ),
    ).toBeTruthy();
    const severity = within(section).getByLabelText(
      "Severity of new RSA and elliptic-curve cryptography",
    ) as HTMLSelectElement;
    expect(severity.value).toBe("should-fix");
    expect([...severity.options].map((option) => option.value)).toEqual([
      "note",
      "should-fix",
      "must-fix",
    ]);
    fireEvent.change(severity, { target: { value: "must-fix" } });
    await waitFor(
      async () =>
        expect(
          (await api.reviewSettings.get({ params: repoRef })).staticCheckOptions.crypto
            ?.newClassicalSeverity,
        ).toBe("must-fix"),
      wait,
    );
    fireEvent.click(within(section).getByRole("button", { name: "Switch off: Cryptography" }));
    await waitFor(
      async () =>
        expect((await api.reviewSettings.get({ params: repoRef })).staticChecks).toEqual([]),
      wait,
    );
    // Off, its option waits; review agents were never touched.
    await waitFor(
      () =>
        expect(
          (
            screen.getByLabelText(
              "Severity of new RSA and elliptic-curve cryptography",
            ) as HTMLSelectElement
          ).disabled,
        ).toBe(true),
      wait,
    );
    await api.reviewSettings.update({
      params: repoRef,
      payload: {
        staticChecks: ["crypto"],
        staticCheckOptions: { crypto: { newClassicalSeverity: "should-fix" } },
      },
    });
  });

  it("show a repository's cryptography inventory, with dismissing and the CBOM", async () => {
    serve();
    open("/acme/infra/cryptography");
    expect(await screen.findByRole("heading", { name: "Cryptography" }, wait)).toBeTruthy();
    const table = await screen.findByRole("table", { name: "Cryptography assets by path" }, wait);
    expect(within(table).getByText("RSA-2048")).toBeTruthy();
    expect(within(table).getByText("ECDSA P-256")).toBeTruthy();
    // Assets in test files are hidden until asked for.
    expect(within(table).queryByText(/__tests__/)).toBeNull();
    fireEvent.change(screen.getByLabelText("Tests"), { target: { value: "show" } });
    await waitFor(
      () =>
        expect(
          within(screen.getByRole("table", { name: "Cryptography assets by path" })).getByText(
            /__tests__\/tokens\.test\.ts/,
          ),
        ).toBeTruthy(),
      wait,
    );
    fireEvent.change(screen.getByLabelText("Tests"), { target: { value: "hide" } });
    await waitFor(() => expect(screen.queryByText(/__tests__/)).toBeNull(), wait);
    // The timeline is printed with where it is from.
    expect(screen.getByRole("link", { name: /NIST IR 8547/ })).toBeTruthy();
    expect(screen.getByText(/Deprecated after/)).toBeTruthy();
    expect(screen.getByText("Static scan")).toBeTruthy();
    const listed = await screen.findByRole("table", { name: "Cryptography assets by path" }, wait);
    const row = (await within(listed).findByText("RSA-2048", {}, wait)).closest(
      "tr",
    ) as HTMLElement;
    fireEvent.click(within(row).getByRole("button", { name: "Dismiss" }));
    const dialog = await screen.findByRole("dialog", {}, wait);
    fireEvent.change(within(dialog).getByLabelText(/Reason/), {
      target: { value: "Rotated next quarter" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Dismiss" }));
    await waitFor(
      async () => expect((await api.crypto.get({ params: repoRef })).dismissedCount).toBe(1),
      wait,
    );
    await waitFor(() => expect(screen.queryByText("RSA-2048")).toBeNull(), wait);
    await api.crypto.restore({ params: { ...repoRef, assetKey: "ca1_jwt_sign" } });
    expect(asked.some((url) => url.startsWith("/api/repos/acme/infra/crypto/assets"))).toBe(true);
  });

  it("list a namespace's repositories with their inventories", async () => {
    serve();
    open("/acme?tab=cryptography");
    const table = await screen.findByRole("table", { name: "Cryptography by repository" }, wait);
    const infra = within(table).getByRole("link", { name: "infra" });
    expect(infra.getAttribute("href")).toBe("/acme/infra/cryptography");
    expect(within(table).getAllByText("Not scanned").length).toBeGreaterThan(0);
  });
});

describe("a version's notes and its files", () => {
  const WHOLE = `${PEERING}?v=3&diff=whole`;
  const MAIN = "modules/network/main.tf";
  const toggles = () =>
    screen.getAllByRole("button", { name: /^(Show|Hide) (docs|modules|environments)\// });

  it("tells the change before its code: doubts and decisions first, code only where it is needed", async () => {
    serve();
    open(WHOLE);
    const notes = await screen.findByRole("region", { name: "Review notes" }, wait);
    const first = within(notes).getByRole("region", { name: "Doubts and decisions" });
    const cards = within(first).getAllByRole("listitem");
    expect(cards.map((card) => card.getAttribute("data-kind"))).toEqual([
      "doubt",
      "doubt",
      "doubt",
      "doubt",
      "decision",
    ]);
    // Each names its file and lines. The first says the code is not needed: text alone.
    expect(within(cards[0]!).getByRole("link", { name: `${MAIN}:108-118` })).toBeTruthy();
    expect(
      within(cards[1]!).getByRole("link", { name: "environments/staging/main.tf:31" }),
    ).toBeTruthy();
    await waitFor(() => expect(cards[1]!.querySelector(".code-surface")).not.toBeNull(), wait);
    await waitFor(() => expect(cards[4]!.querySelector(".code-surface")).not.toBeNull(), wait);
    expect(cards[0]!.querySelector(".code-surface")).toBeNull();
    // Findings, what people said on its lines, then the rest of the trace in its order.
    expect(
      within(within(notes).getByRole("region", { name: "Findings" })).getByRole("link", {
        name: `${MAIN}:108-118`,
      }),
    ).toBeTruthy();
    expect(within(notes).getByRole("region", { name: "Comments" })).toBeTruthy();
    // The steps start closed, and open when asked.
    const group = within(notes).getByRole("region", { name: "Steps" });
    expect(within(group).queryAllByRole("listitem")).toEqual([]);
    const toggle = within(group).getByRole("button", { name: /Steps/ });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const steps = within(group).getAllByRole("listitem");
    expect(steps[0]!.textContent).toContain("Ask");
    expect(steps[1]!.textContent).toContain("modules/network/variables.tf:35-43");
    // An entry about no file has no place to name.
    expect(within(steps[0]!).queryByRole("link")).toBeNull();
  });

  it("lists the files closed, what must be fixed first, then the trace's order", async () => {
    serve();
    open(WHOLE);
    await screen.findByRole("region", { name: MAIN }, wait);
    expect(toggles().map((button) => button.getAttribute("aria-label"))).toEqual([
      `Show ${MAIN}`,
      "Show modules/network/variables.tf",
      "Show environments/staging/main.tf",
      "Show docs/peering.md",
      "Show docs/images/network.png",
    ]);
    expect(toggles().every((button) => button.getAttribute("aria-expanded") === "false")).toBe(
      true,
    );
    expect(screen.getByRole("region", { name: MAIN }).textContent).toContain("10 notes");

    fireEvent.click(screen.getByRole("button", { name: "Expand all" }));
    expect(toggles().every((button) => button.getAttribute("aria-expanded") === "true")).toBe(true);
    expect(screen.getByRole("button", { name: "Expand all" })).toHaveProperty("disabled", true);
    // One closed by hand stays closed; the rest follow "Collapse all".
    fireEvent.click(screen.getByRole("button", { name: "Hide docs/peering.md" }));
    expect(screen.getByRole("button", { name: "Show docs/peering.md" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Collapse all" }));
    expect(toggles().every((button) => button.getAttribute("aria-expanded") === "false")).toBe(
      true,
    );
  });

  it("opens a file on what its notes are about, says how much more there is, and shows it when asked", async () => {
    serve();
    const router = open(WHOLE);
    const notes = await screen.findByRole("region", { name: "Review notes" }, wait);
    // A card's lines open its file there.
    fireEvent.click(within(notes).getByRole("link", { name: `${MAIN}:181` }));
    const file = within(await screen.findByRole("region", { name: MAIN }, wait));
    expect(file.getByRole("button", { name: `Hide ${MAIN}` })).toBeTruthy();
    expect(await file.findByText("Showing 52 of 77 changed lines", {}, wait)).toBeTruthy();
    // Every note hangs on its lines, the doubt that does not need the code on its card included.
    expect(await file.findByText("A security group per peer", { exact: false }, wait)).toBeTruthy();
    expect(file.getByText("Nothing here accepts the connection", { exact: false })).toBeTruthy();
    const gap = file.getByRole("button", { name: "Show 25 more changed lines" });

    // The whole diff, and back to the lines in focus.
    fireEvent.click(file.getByRole("button", { name: "Show full diff" }));
    expect(file.getByText("All 77 changed lines")).toBeTruthy();
    expect(file.queryByRole("button", { name: /more changed lines/ })).toBeNull();
    fireEvent.click(file.getByRole("button", { name: "Show less" }));
    expect(file.getByText("Showing 52 of 77 changed lines")).toBeTruthy();

    // Showing the gap leaves nothing left out: the file is whole.
    fireEvent.click(
      gap.isConnected ? gap : file.getByRole("button", { name: /more changed lines/ }),
    );
    await waitFor(() => expect(file.queryByText(/^Showing /)).toBeNull(), wait);
    expect(file.queryByRole("button", { name: /more changed lines/ })).toBeNull();

    // Another view of the same page keeps what was opened.
    fireEvent.click(screen.getByRole("button", { name: "Split" }));
    expect(screen.getByRole("button", { name: `Hide ${MAIN}` })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "This step" }));
    await waitFor(() => expect(router.state.location.search).toMatchObject({ diff: "step" }), wait);
    expect(await screen.findByRole("button", { name: `Hide ${MAIN}` }, wait)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Unified" }));
  });

  it("says which CI job a note came from, and links to the line of its log", async () => {
    serve();
    open(WHOLE);
    const notes = await screen.findByRole("region", { name: "Review notes" }, wait);
    const run = (
      await api.ci.listRuns({ params: { owner: "acme", repo: "infra" }, query: {} })
    ).items.find((item) => item.headRef === "feature/vpc-peering" && item.status === "passed")!;
    const at = (line: number) => `/acme/infra/ci/runs/${run.id}?job=terraform%2Flint#L${line}`;

    // A doubt a job printed: a card like the agent's, marked with the job.
    const doubts = within(notes).getByRole("region", { name: "Doubts and decisions" });
    const doubt = within(doubts)
      .getAllByRole("listitem")
      .find((card) => card.textContent?.includes("tflint has no rules"))!;
    expect(doubt.getAttribute("data-kind")).toBe("doubt");
    expect(
      within(doubt).getByRole("link", { name: "From CI: terraform/lint" }).getAttribute("href"),
    ).toBe(at(7));
    expect(within(doubt).getByRole("link", { name: `${MAIN}:176` })).toBeTruthy();
    // Its run and line are the label's link, not a second row under the text.
    expect(within(doubt).queryByRole("link", { name: "CI run" })).toBeNull();
    // The agent's own entries carry no such mark.
    expect(
      within(doubts)
        .getAllByRole("listitem")
        .filter((card) => within(card).queryByRole("link", { name: /^From CI/ }) !== null),
    ).toHaveLength(1);

    // A finding a job printed: the same card as a reviewer's, the job where the reviewer's name is.
    const findings = within(notes).getByRole("region", { name: "Findings" });
    const finding = within(findings)
      .getAllByRole("listitem")
      .find((card) => card.textContent?.includes("DNS is allowed over UDP only"))!;
    expect(
      within(finding).getByRole("link", { name: "From CI: terraform/lint" }).getAttribute("href"),
    ).toBe(at(6));
    expect(finding.textContent).not.toContain("ci:terraform/lint");
    expect(within(finding).getByRole("link", { name: `${MAIN}:165-174` })).toBeTruthy();

    // The line it links to is the command, in the job's log.
    const detail = await api.ci.getRun({
      params: { owner: "acme", repo: "infra", runId: run.id },
    });
    const lint = detail.jobs!.find((job) => job.pipeline === "terraform" && job.id === "lint")!;
    expect(lint.stdout.split("\n")[5]).toMatch(/^::should-fix file=modules\/network\/main\.tf,/);
    expect(lint.stdout.split("\n")[6]).toMatch(
      /^::doubt file=modules\/network\/main\.tf,line=176::/,
    );
  });

  it("opens the file an address names", async () => {
    serve();
    open(`${WHOLE}#diff-docs%2Fpeering.md`);
    expect(await screen.findByRole("button", { name: "Hide docs/peering.md" }, wait)).toBeTruthy();
    expect(screen.getByRole("button", { name: `Show ${MAIN}` })).toBeTruthy();
  });

  it("decides whether an entry needs its code when the writer does not say", async () => {
    serve();
    const params = { owner: "acme", repo: "infra" };
    const recorded = await api.traces.record({
      params,
      payload: {
        branch: "feature/vpc-peering",
        entries: [
          { kind: "decision", body: "On a line.", anchors: [{ path: MAIN, startLine: 120 }] },
          { kind: "decision", body: "On a file.", anchors: [{ path: MAIN }] },
          { kind: "doubt", body: "On nothing." },
          {
            kind: "doubt",
            body: "On a line, said not to need it.",
            needsCode: false,
            anchors: [{ path: MAIN, startLine: 120 }],
          },
          { kind: "note", body: "Said to need it, with nothing to show.", needsCode: true },
        ],
      },
    });
    expect(recorded.entries.map((entry) => entry.needsCode)).toEqual([
      true,
      false,
      false,
      false,
      false,
    ]);
  });
});

describe("a version's preview", () => {
  const WHOLE = `${PEERING}?v=3&diff=whole`;
  const BACKUPS = "/acme/infra/branches/fix/database-backups";
  const DOCUMENT = /^\/-\/previews\/[A-Za-z0-9_-]+\/[0-9a-f]{32}\.html$/;
  const preview = () => screen.findByRole("region", { name: "Preview" }, wait);
  const slide = (region: HTMLElement) =>
    region.querySelector<HTMLElement>('[aria-roledescription="slide"]')!;
  /** Everything a sandbox could be given that would let a document out. */
  const NEVER = [
    "allow-same-origin",
    "allow-top-navigation",
    "allow-top-navigation-by-user-activation",
    "allow-popups",
    "allow-popups-to-escape-sandbox",
    "allow-forms",
    "allow-modals",
    "allow-downloads",
  ];
  const expectSandboxed = (frame: HTMLIFrameElement, tokens: string[]) => {
    // Present even when empty: a frame without the attribute is not sandboxed at all.
    expect(frame.hasAttribute("sandbox")).toBe(true);
    const given = frame.getAttribute("sandbox")!.split(/\s+/).filter(Boolean);
    expect(given).toEqual(tokens);
    for (const token of NEVER) expect(given).not.toContain(token);
    expect(frame.hasAttribute("srcdoc")).toBe(false);
    expect(frame.getAttribute("referrerpolicy")).toBe("no-referrer");
  };

  it("is a carousel under the versions: each slide with its alt text, moved by its buttons, its thumbnails and the arrow keys", async () => {
    serve();
    open(WHOLE);
    const region = await preview();
    expect(region.getAttribute("aria-roledescription")).toBe("carousel");
    // Read after the versions and before the change.
    const rail = screen.getByRole("navigation", { name: "Versions" });
    expect(rail.compareDocumentPosition(region) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const changes = await screen.findByText("v3 against its base", { exact: false }, wait);
    expect(region.compareDocumentPosition(changes) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // Whose it is, and where the reader is in it.
    expect(within(region).getByRole("heading", { name: "Preview" })).toBeTruthy();
    expect(within(region).getByText("v3")).toBeTruthy();
    expect(within(region).getByText("1 / 4")).toBeTruthy();

    // An image, with the alt text and the caption its writer gave, and what the entry says.
    expect(slide(region).getAttribute("aria-label")).toBe("1 of 4");
    expect(slide(region).getAttribute("role")).toBe("group");
    const before = within(slide(region)).getByRole("img");
    expect(before.getAttribute("alt")).toMatch(/^The network diagram as it was/);
    expect(before.getAttribute("loading")).toBe("lazy");
    expect(within(region).getByText("Before")).toBeTruthy();
    expect(within(region).getByText(/^The network diagram as it was/)).toBeTruthy();
    expect(region.textContent).toContain("The diagram before and after");
    expect(region.textContent).toContain("Infrawrench agent");

    fireEvent.click(within(region).getByRole("button", { name: "Next" }));
    expect(slide(region).getAttribute("aria-label")).toBe("2 of 4");
    expect(within(slide(region)).getByRole("img").getAttribute("alt")).toMatch(/redrawn/);
    expect(within(region).getByText("After")).toBeTruthy();
    expect(within(region).getByText("2 / 4")).toBeTruthy();

    // The thumbnails: a picture for an image, a glyph for a video and a document, the current one marked.
    const thumbnails = within(within(region).getByRole("group", { name: "Slides" })).getAllByRole(
      "button",
    );
    expect(thumbnails.map((button) => button.getAttribute("aria-label"))).toEqual([
      expect.stringMatching(/^1 of 4: The network diagram as it was/),
      expect.stringMatching(/^2 of 4: The network diagram redrawn/),
      expect.stringMatching(/^3 of 4: The network diagram fading/),
      expect.stringMatching(/^4 of 4: The peering page as it renders/),
    ]);
    expect(thumbnails.map((button) => button.getAttribute("aria-current"))).toEqual([
      null,
      "true",
      null,
      null,
    ]);
    expect(thumbnails.map((button) => button.querySelector("img") !== null)).toEqual([
      true,
      true,
      false,
      false,
    ]);

    // A video plays in place, named by its alt text; with no caption the alt text stands alone.
    fireEvent.click(thumbnails[2]!);
    const video = slide(region).querySelector("video")!;
    expect(video.getAttribute("aria-label")).toMatch(/^The network diagram fading/);
    expect(video.hasAttribute("controls")).toBe(true);
    expect(video.getAttribute("preload")).toBe("metadata");
    expect(within(region).queryByText("After")).toBeNull();
    // Its own keys stay its own; anywhere else in the carousel the arrows move.
    fireEvent.keyDown(video, { key: "ArrowRight" });
    expect(slide(region).getAttribute("aria-label")).toBe("3 of 4");
    fireEvent.keyDown(thumbnails[2]!, { key: "ArrowLeft" });
    expect(slide(region).getAttribute("aria-label")).toBe("2 of 4");
    fireEvent.keyDown(thumbnails[2]!, { key: "ArrowRight" });
    fireEvent.keyDown(thumbnails[2]!, { key: "ArrowRight" });
    expect(slide(region).getAttribute("aria-label")).toBe("4 of 4");
    // Round to the first, and back.
    fireEvent.click(within(region).getByRole("button", { name: "Next" }));
    expect(slide(region).getAttribute("aria-label")).toBe("1 of 4");
    fireEvent.click(within(region).getByRole("button", { name: "Previous" }));
    expect(slide(region).getAttribute("aria-label")).toBe("4 of 4");
  });

  it("frames an HTML document sandboxed, and runs its scripts only when asked", async () => {
    serve();
    open(WHOLE);
    const region = await preview();
    fireEvent.click(within(region).getByRole("button", { name: /^4 of 4/ }));
    const still = within(slide(region)).getByTitle(/^The peering page as it renders/);
    expect(still.tagName).toBe("IFRAME");
    expectSandboxed(still as HTMLIFrameElement, []);
    expect(still.getAttribute("src")).toMatch(DOCUMENT);
    expect(still.getAttribute("loading")).toBe("lazy");

    const run = within(region).getByRole("button", { name: "Run scripts" });
    expect(run.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(run);
    expect(run.getAttribute("aria-pressed")).toBe("true");
    const running = within(slide(region)).getByTitle(/^The peering page as it renders/);
    // Another frame, not the still one given more: what ran is gone when it is switched back.
    expect(running).not.toBe(still);
    expectSandboxed(running as HTMLIFrameElement, ["allow-scripts"]);
    expect(running.getAttribute("src")).toBe(`${still.getAttribute("src")}?run=1`);

    fireEvent.click(run);
    const again = within(slide(region)).getByTitle(/^The peering page as it renders/);
    expectSandboxed(again as HTMLIFrameElement, []);
    expect(again.getAttribute("src")).toBe(still.getAttribute("src"));
    expect(region.querySelectorAll("iframe")).toHaveLength(1);

    // Leaving the slide and coming back starts it still again.
    fireEvent.click(run);
    fireEvent.click(within(region).getByRole("button", { name: "Previous" }));
    fireEvent.click(within(region).getByRole("button", { name: "Next" }));
    expectSandboxed(region.querySelector("iframe")!, []);
  });

  it("opens the slide larger, one of it at a time, and closes", async () => {
    serve();
    open(WHOLE);
    const region = await preview();
    fireEvent.click(within(region).getByRole("button", { name: "Larger view" }));
    const dialog = within(region).getByRole("dialog", { name: "Preview, larger" });
    expect(dialog.hasAttribute("open")).toBe(true);
    // The same slide, in the dialog and no longer under it.
    expect(within(region).getAllByRole("img", { name: /^The network diagram as it was/ })).toEqual([
      within(dialog).getByRole("img", { name: /^The network diagram as it was/ }),
    ]);
    fireEvent.click(within(dialog).getByRole("button", { name: "Next" }));
    expect(within(dialog).getByRole("img", { name: /redrawn/ })).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(dialog.hasAttribute("open")).toBe(false), wait);
    expect(within(slide(region)).getByRole("img", { name: /redrawn/ })).toBeTruthy();
  });

  it("shows an earlier version nothing of a later one's, and never a file a preview may not name", async () => {
    serve();
    open(`${PEERING}?v=2&diff=whole`);
    await screen.findByText("v2 against its base", { exact: false }, wait);
    await waitFor(() => expect(queryClient.isFetching()).toBe(0), wait);
    // v3's preview is not v2's, and somebody has shown the change: nothing to ask for.
    expect(screen.queryByRole("region", { name: "Preview" })).toBeNull();
    expect(screen.queryByText("No preview")).toBeNull();
    cleanup();
    queryClient.clear();

    // What a server should never send, sent: only the stored document and the upload are drawn.
    const hostile = (url: string) => ({
      kind: "html" as const,
      url,
      alt: `Hostile ${url}`,
      caption: null,
    });
    const upload = `/-/uploads/repo_1/${"ab".repeat(16)}.png`;
    setTransport(async (call: ApiCall) => {
      const answer = await mock(call);
      if (call.group !== "traces" || call.endpoint !== "list") return answer;
      if ((call.request.query as { kind?: string } | undefined)?.kind !== "preview") return answer;
      const page = answer as { items: TraceEntry[] };
      const [first] = page.items;
      return {
        ...page,
        items: [
          {
            ...first!,
            version: 2,
            media: [
              hostile("https://example.com/page.html"),
              hostile("/acme/infra/raw/main/index.html"),
              hostile("javascript:alert(1)"),
              // Called a document: it is an uploaded picture, so it is drawn as one.
              {
                kind: "html" as const,
                url: upload,
                alt: "A picture called a document",
                caption: null,
              },
            ],
          },
        ],
      };
    });
    open(`${PEERING}?v=3&diff=whole`);
    const region = await preview();
    expect(within(region).getByText("from v2")).toBeTruthy();
    expect(within(region).getByText("1 / 1")).toBeTruthy();
    expect(region.querySelector("iframe")).toBeNull();
    expect(within(slide(region)).getByRole("img").getAttribute("alt")).toBe(
      "A picture called a document",
    );
    expect(region.textContent).not.toContain("Hostile");
    // One slide: nothing to move between.
    expect(within(region).queryByRole("button", { name: "Next" })).toBeNull();
    expect(within(region).queryByRole("group", { name: "Slides" })).toBeNull();
  });

  it("names what a preview entry shows where the trace lists it", async () => {
    serve();
    open(WHOLE);
    const notes = await screen.findByRole("region", { name: "Review notes" }, wait);
    const group = within(notes).getByRole("region", { name: "Steps" });
    fireEvent.click(within(group).getByRole("button", { name: /Steps/ }));
    const card = within(group)
      .getAllByRole("listitem")
      .find((item) => item.getAttribute("data-kind") === "preview")!;
    expect(card.textContent).toContain("Preview");
    const shown = within(card).getByRole("group", { name: "Shown" });
    expect(
      within(shown)
        .getAllByRole("img")
        .map((each) => each.getAttribute("alt") ?? each.getAttribute("aria-label")),
    ).toEqual([
      expect.stringMatching(/^The network diagram as it was/),
      expect.stringMatching(/^The network diagram redrawn/),
      expect.stringMatching(/^Video: The network diagram fading/),
      expect.stringMatching(/^HTML: The peering page as it renders/),
    ]);
    expect(shown.querySelector("iframe, video")).toBeNull();
  });

  it("offers to ask the agent where there is an agent and no preview, once", async () => {
    const sent: unknown[] = [];
    setTransport((call: ApiCall) => {
      if (call.group === "instructions" && call.endpoint === "send") sent.push(call.request);
      return mock(call);
    });
    open(BACKUPS);
    await screen.findByRole("navigation", { name: "Versions" }, wait);
    const row = await preview();
    expect(row.getAttribute("aria-roledescription")).toBeNull();
    expect(row.textContent).toContain("No preview");
    fireEvent.click(within(row).getByRole("button", { name: "Ask for a preview" }));
    await waitFor(() => expect(within(row).getByText("Asked")).toBeTruthy(), wait);
    expect(within(row).queryByRole("button", { name: "Ask for a preview" })).toBeNull();
    expect(sent).toEqual([
      {
        params: { owner: "acme", repo: "infra", branch: "fix/database-backups" },
        payload: { source: "text", body: PREVIEW_REQUEST },
      },
    ]);
    cleanup();
    queryClient.clear();

    // Asked already, by anyone: the instruction is with the agent, so there is nothing to press.
    open(BACKUPS);
    const again = await preview();
    await waitFor(() => expect(within(again).getByText("Asked")).toBeTruthy(), wait);
    expect(within(again).queryByRole("button", { name: "Ask for a preview" })).toBeNull();
    expect(sent).toHaveLength(1);
  });

  it("offers nothing where there is no agent to ask, or the branch is no longer open", async () => {
    serve();
    // An open page nobody connected an agent to.
    open("/acme/infra/branches/feature/budgets/staging-alarm");
    await screen.findByRole("navigation", { name: "Versions" }, wait);
    await waitFor(() => expect(queryClient.isFetching()).toBe(0), wait);
    expect(screen.queryByRole("region", { name: "Preview" })).toBeNull();
    expect(screen.queryByText("No preview")).toBeNull();
    cleanup();
    queryClient.clear();

    // Merged: its agent is done.
    open("/acme/infra/branches/feature/flow-logs");
    await screen.findByRole("navigation", { name: "Versions" }, wait);
    await waitFor(() => expect(queryClient.isFetching()).toBe(0), wait);
    expect(screen.queryByRole("region", { name: "Preview" })).toBeNull();
    expect(screen.queryByText("No preview")).toBeNull();
  });
});
