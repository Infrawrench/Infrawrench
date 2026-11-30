/**
 * `#12` in thread text: drawn as the thread it names, and offered while `#`
 * is typed in a Markdown box, against a transport that answers
 * `issues.references` the way the API does.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import type { ThreadReference } from "@infrawrench/git-contract";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { setTransport, type ApiCall } from "../../api/client";
import { MarkdownEditor } from "../MarkdownEditor";
import MarkdownBody from "../MarkdownBody";

vi.mock("@tanstack/react-router", () => ({
  useRouter: () => ({ history: { push: vi.fn(), replace: vi.fn() } }),
  useLocation: () => "/",
}));

const REPO = { owner: "acme", repo: "infra" };

const THREADS: ThreadReference[] = [
  {
    number: 3,
    title: "Peer the VPCs",
    branch: null,
    state: "open",
    stateReason: null,
    draft: false,
  },
  {
    number: 12,
    title: "Peer staging with shared services",
    branch: "feature/vpc-peering",
    state: "open",
    stateReason: null,
    draft: false,
  },
  {
    number: 6,
    title: "Backups keep one day",
    branch: null,
    state: "closed",
    stateReason: "completed",
    draft: false,
  },
];

let calls: ApiCall[] = [];

beforeEach(() => {
  calls = [];
  setTransport(async (call) => {
    calls.push(call);
    if (call.group !== "issues" || call.endpoint !== "references") {
      throw new Error(`unexpected ${call.group}.${call.endpoint}`);
    }
    const query = (call.request.query ?? {}) as { numbers?: string; q?: string };
    if (query.numbers !== undefined) {
      const wanted = query.numbers.split(",").map(Number);
      return { items: THREADS.filter((thread) => wanted.includes(thread.number)) };
    }
    const q = (query.q ?? "").toLowerCase();
    return {
      items: THREADS.filter(
        (thread) =>
          thread.title.toLowerCase().includes(q) ||
          (thread.branch ?? "").includes(q) ||
          String(thread.number) === q,
      ),
    };
  });
});

afterEach(cleanup);

const withQueries = (children: ReactNode) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    {children}
  </QueryClientProvider>
);

describe("a #12 in rendered text", () => {
  test("is drawn as its issue or branch, once, for every number at once", async () => {
    const { container } = render(
      withQueries(
        <MarkdownBody
          source={"Closes #3. Builds on #12, see `#6` and [#6](https://example.com) and #99."}
          references={REPO}
        />,
      ),
    );
    const issue = await screen.findByRole("link", { name: /Peer the VPCs/ });
    expect(issue.getAttribute("href")).toBe("/acme/infra/issues/3");
    expect(issue.textContent).toContain("#3");

    // A branch is named by its title and goes to its page; its number is never shown.
    const branch = screen.getByRole("link", { name: /Peer staging with shared services/ });
    expect(branch.getAttribute("href")).toBe("/acme/infra/branches/feature/vpc-peering");
    expect(branch.textContent).not.toContain("#12");
    expect(branch.getAttribute("title")).toContain("feature/vpc-peering");

    // Code and links keep their text; a number that names nothing is plain text.
    expect(container.querySelector("code")?.textContent).toBe("#6");
    expect(screen.getByRole("link", { name: "#6" }).getAttribute("href")).toBe(
      "https://example.com/",
    );
    expect(screen.queryByRole("link", { name: "#99" })).toBeNull();
    expect(container.textContent).toContain("#99");

    expect(calls).toHaveLength(1);
    expect(calls[0]!.request.query).toEqual({ numbers: "3,12,6,99" });
  });

  test("stays text without a repository, and asks nothing", () => {
    const { container } = render(withQueries(<MarkdownBody source="Closes #3." />));
    expect(container.querySelector("a")).toBeNull();
    expect(container.textContent).toBe("Closes #3.");
    expect(calls).toHaveLength(0);
  });
});

function Editor({ initial = "" }: { initial?: string }) {
  const [value, setValue] = useState(initial);
  return withQueries(
    <MarkdownEditor label="Comment" value={value} onChange={setValue} references={REPO} />,
  );
}

const typeInto = (box: HTMLTextAreaElement, text: string) => {
  fireEvent.change(box, { target: { value: text } });
  box.setSelectionRange(text.length, text.length);
  fireEvent.keyUp(box, { key: text.slice(-1) });
};

describe("typing # in a Markdown box", () => {
  test("offers issues and branches, and Enter writes the one picked", async () => {
    render(<Editor />);
    const box = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Comment" });
    box.focus();
    typeInto(box, "Builds on #vpc");

    // What was typed is asked for once typing pauses; until then the newest threads show.
    const list = await screen.findByRole("listbox", { name: "Issues and branches" });
    await waitFor(() => expect(within(list).getAllByRole("option")).toHaveLength(2));
    const options = within(list).getAllByRole("option");
    expect(options.map((option) => option.textContent)).toEqual([
      "Peer the VPCs#3",
      "Peer staging with shared servicesfeature/vpc-peering",
    ]);
    expect(box.getAttribute("aria-activedescendant")).toBe(options[0]!.id);

    fireEvent.keyDown(box, { key: "ArrowDown" });
    await waitFor(() => expect(box.getAttribute("aria-activedescendant")).toBe(options[1]!.id));
    fireEvent.keyDown(box, { key: "Enter" });

    await waitFor(() => expect(box.value).toBe("Builds on #12 "));
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  test("Escape closes the offer, and a heading's # offers nothing", async () => {
    render(<Editor />);
    const box = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Comment" });
    box.focus();
    typeInto(box, "See #peer");
    await screen.findByRole("listbox");
    fireEvent.keyDown(box, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());

    typeInto(box, "# Heading");
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(screen.queryByRole("listbox")).toBeNull();
  });
});
