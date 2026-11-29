import type { UploadAnswer } from "@infrawrench/git-contract";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { setUploadTransport } from "../../lib/uploads";
import { MarkdownEditor, insertOnOwnLine, uploadPlaceholder } from "../MarkdownEditor";

vi.mock("@tanstack/react-router", () => ({
  useRouter: () => ({ history: { push: vi.fn(), replace: vi.fn() } }),
  useLocation: () => "/",
}));

afterEach(cleanup);

const REPO = { owner: "acme", repo: "infra" };

const answer = (name: string): UploadAnswer => ({
  url: `/-/uploads/r/${name}`,
  absoluteUrl: `https://git.infrawrench.com/-/uploads/r/${name}`,
  markdown: `![${name}](/-/uploads/r/${name})`,
  kind: "image",
  type: "image/png",
  size: 4,
});

/** Uploads that finish when the test says. */
const pendingUploads = () => {
  const waiting: Array<{
    file: File;
    resolve: (answer: UploadAnswer) => void;
    reject: (error: Error) => void;
  }> = [];
  setUploadTransport(
    (_repo, file) =>
      new Promise<UploadAnswer>((resolve, reject) => waiting.push({ file, resolve, reject })),
  );
  return waiting;
};

function Harness({ onSubmit }: { onSubmit: () => void }) {
  const [value, setValue] = useState("Before");
  return (
    <MarkdownEditor
      label="Comment"
      value={value}
      onChange={setValue}
      onSubmit={onSubmit}
      attachTo={REPO}
      actions={<button type="button">Comment</button>}
    />
  );
}

const png = (name: string) =>
  new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], name, { type: "image/png" });

describe("attaching files", () => {
  test("a pasted image stands as a placeholder, then as its Markdown", async () => {
    const waiting = pendingUploads();
    const submit = vi.fn();
    render(<Harness onSubmit={submit} />);
    const box = screen.getByLabelText("Comment") as HTMLTextAreaElement;
    box.setSelectionRange(box.value.length, box.value.length);
    fireEvent.paste(box, { clipboardData: { files: [png("shot.png")], types: ["Files"] } });

    expect(box.value).toBe("Before\n![Uploading shot.png…]()\n");
    expect(screen.getByRole("status").textContent).toBe("Uploading a file…");
    // Nothing is sent while a file is still on its way.
    const send = screen.getByText("Comment", { selector: "button" });
    expect(send.matches(":disabled")).toBe(true);
    fireEvent.keyDown(box, { key: "Enter", metaKey: true });
    expect(submit).not.toHaveBeenCalled();

    await act(async () => waiting[0]!.resolve(answer("x.png")));
    expect(box.value).toBe("Before\n![x.png](/-/uploads/r/x.png)\n");
    expect(screen.queryByRole("status")).toBeNull();
    expect(send.matches(":disabled")).toBe(false);
    fireEvent.keyDown(box, { key: "Enter", metaKey: true });
    expect(submit).toHaveBeenCalledOnce();
  });

  test("text typed while a file uploads is kept", async () => {
    const waiting = pendingUploads();
    render(<Harness onSubmit={() => undefined} />);
    const box = screen.getByLabelText("Comment") as HTMLTextAreaElement;
    box.setSelectionRange(0, 0);
    fireEvent.paste(box, { clipboardData: { files: [png("a.png")], types: ["Files"] } });
    fireEvent.change(box, { target: { value: `${box.value}and more` } });
    await act(async () => waiting[0]!.resolve(answer("a.png")));
    expect(box.value).toBe("![a.png](/-/uploads/r/a.png)\nBeforeand more");
  });

  test("a dropped file is attached, and a refused one leaves no placeholder", async () => {
    const waiting = pendingUploads();
    render(<Harness onSubmit={() => undefined} />);
    const box = screen.getByLabelText("Comment") as HTMLTextAreaElement;
    box.setSelectionRange(box.value.length, box.value.length);
    fireEvent.drop(box, {
      dataTransfer: { files: [png("a.png"), png("a.png")], types: ["Files"] },
    });
    expect(box.value).toBe("Before\n![Uploading a.png…]()\n![Uploading a.png (2)…]()\n");
    expect(waiting).toHaveLength(2);

    await act(async () => waiting[1]!.reject(new Error("Attach a PNG ... image")));
    expect(box.value).toBe("Before\n![Uploading a.png…]()\n");
    expect(screen.getByRole("alert").textContent).toBe("a.png: Attach a PNG ... image");
    await act(async () => waiting[0]!.resolve(answer("a.png")));
    expect(box.value).toBe("Before\n![a.png](/-/uploads/r/a.png)\n");
  });

  test("the button picks files", async () => {
    const waiting = pendingUploads();
    const { container } = render(<Harness onSubmit={() => undefined} />);
    expect(screen.getByRole("button", { name: "Attach images or videos" })).toBeTruthy();
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    expect(input.accept).toContain("video/mp4");
    expect(input.multiple).toBe(true);
    fireEvent.change(input, { target: { files: [png("pick.png")] } });
    expect(waiting.map((upload) => upload.file.name)).toEqual(["pick.png"]);
  });

  test("without a repository the box takes text only", () => {
    render(<MarkdownEditor label="Comment" value="" onChange={() => undefined} />);
    expect(screen.queryByRole("button", { name: "Attach images or videos" })).toBeNull();
  });
});

describe("placing text", () => {
  test("a placeholder is unique within the text", () => {
    expect(uploadPlaceholder("a.png", "")).toBe("![Uploading a.png…]()");
    expect(uploadPlaceholder("a.png", "![Uploading a.png…]()")).toBe("![Uploading a.png (2)…]()");
    expect(uploadPlaceholder("[x]\n.png", "")).toBe("![Uploading x.png…]()");
  });

  test("an insertion gets a line of its own", () => {
    expect(insertOnOwnLine("", 0, 0, "X")).toEqual({ text: "X\n", cursor: 2 });
    expect(insertOnOwnLine("ab", 1, 1, "X")).toEqual({ text: "a\nX\nb", cursor: 4 });
    expect(insertOnOwnLine("a\n\nb", 2, 2, "X")).toEqual({ text: "a\nX\nb", cursor: 3 });
    expect(insertOnOwnLine("abc", 1, 2, "X")).toEqual({ text: "a\nX\nc", cursor: 4 });
  });
});
