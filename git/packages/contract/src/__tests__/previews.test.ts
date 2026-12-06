import { describe, expect, it } from "vitest";
import {
  HTML_PREVIEW_SANDBOX,
  htmlPreviewSrc,
  isVisualPath,
  previewFileOfPath,
  previewPathOf,
} from "../previews";
import { htmlPreviewPath, parseHtmlPreviewPath, uploadFilePath } from "../urls";

const REPO = "3f2c1a9e-0000-4000-8000-000000000001";
const NAME = "0123456789abcdef0123456789abcdef";

describe("a preview's files", () => {
  it("reads an uploaded image, an uploaded video and a stored document from their paths", () => {
    expect(previewFileOfPath(uploadFilePath(REPO, `${NAME}.png`))).toEqual({
      kind: "image",
      repositoryId: REPO,
      name: `${NAME}.png`,
    });
    expect(previewFileOfPath(uploadFilePath(REPO, `${NAME}.webm`))?.kind).toBe("video");
    expect(previewFileOfPath(htmlPreviewPath(REPO, `${NAME}.html`))).toEqual({
      kind: "html",
      repositoryId: REPO,
      name: `${NAME}.html`,
    });
  });

  it("is nothing for any other path", () => {
    for (const path of [
      `/-/uploads/${REPO}/${NAME}.html`,
      `/-/uploads/${REPO}/${NAME}.svg`,
      `/-/previews/${REPO}/${NAME}.png`,
      `/-/previews/${REPO}/${NAME}.html/x`,
      `/-/previews/${REPO}/short.html`,
      `/acme/infra/raw/main/index.html`,
      `/-/image?url=https://example.com/a.png`,
      "",
    ]) {
      expect(previewFileOfPath(path), path).toBeNull();
    }
    expect(parseHtmlPreviewPath(`/-/previews/${REPO}/${NAME.toUpperCase()}.html`)).toBeNull();
  });

  it("takes a path or this site's address, and no address anywhere else", () => {
    const path = uploadFilePath(REPO, `${NAME}.png`);
    const origins = ["https://git.infrawrench.com", "http://localhost:8787"];
    expect(previewPathOf(path, origins)).toBe(path);
    expect(previewPathOf(` ${path}?x=1#top `, origins)).toBe(path);
    expect(previewPathOf(`https://git.infrawrench.com${path}`, origins)).toBe(path);
    expect(previewPathOf(`http://localhost:8787${path}`, origins)).toBe(path);
    for (const elsewhere of [
      `https://evil.example${path}`,
      `//evil.example${path}`,
      `https://git.infrawrench.com.evil.example${path}`,
      `javascript:alert(1)`,
      `data:text/html,<p>x`,
      "shot.png",
    ]) {
      expect(previewPathOf(elsewhere, origins), elsewhere).toBeNull();
    }
  });
});

describe("a document's frame", () => {
  it("never gives a document this site's origin, a window, a form or the top frame", () => {
    for (const sandbox of Object.values(HTML_PREVIEW_SANDBOX)) {
      for (const never of [
        "allow-same-origin",
        "allow-top-navigation",
        "allow-popups",
        "allow-forms",
        "allow-modals",
        "allow-downloads",
      ]) {
        expect(sandbox).not.toContain(never);
      }
    }
    expect(HTML_PREVIEW_SANDBOX.still).toBe("");
    expect(HTML_PREVIEW_SANDBOX.running).toBe("allow-scripts");
  });

  it("asks for scripts with one query", () => {
    const path = htmlPreviewPath(REPO, `${NAME}.html`);
    expect(htmlPreviewSrc(path, false)).toBe(path);
    expect(htmlPreviewSrc(path, true)).toBe(`${path}?run=1`);
  });
});

describe("guessing whether a file changes what people see", () => {
  it("says yes for components, templates, styles and pictures", () => {
    for (const path of [
      "web/src/features/review/Previews.tsx",
      "app/styles/globals.css",
      "templates/invoice.html",
      "src/App.vue",
      "src/routes/+page.svelte",
      "public/logo.svg",
      "ios/Main.storyboard",
      "docs/guide.MDX",
    ]) {
      expect(isVisualPath(path), path).toBe(true);
    }
  });

  it("says no for code, data, tests and fixtures", () => {
    for (const path of [
      "worker/src/previews/store.ts",
      "README.md",
      "package.json",
      "web/src/features/review/__tests__/pages.test.tsx",
      "web/src/Button.spec.tsx",
      "web/src/__snapshots__/Button.tsx",
      "test/fixtures/page.html",
      "Makefile",
      ".css",
    ]) {
      expect(isVisualPath(path), path).toBe(false);
    }
  });
});
