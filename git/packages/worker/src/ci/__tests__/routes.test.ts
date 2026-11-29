/**
 * The internal CI route's address has three ends (CLAUDE.md, the forge's
 * section): the contract, the Worker's router and the development server's
 * proxy list, which the app reaches when `GIT_BASE_URL` is that server.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CI_SECRET_FILES_PATH } from "@infrawrench/git-contract";
import { routeOf } from "../../http/router";

const PATHS = [CI_SECRET_FILES_PATH, `${CI_SECRET_FILES_PATH}/list`];

describe("the CI secret files route's address", () => {
  it("is the router's", () => {
    expect(routeOf(PATHS[0]!)).toEqual({ kind: "ci-secret-files", action: "read" });
    expect(routeOf(PATHS[1]!)).toEqual({ kind: "ci-secret-files", action: "list" });
  });

  it("is proxied to the Worker by the development server", () => {
    const config = readFileSync(new URL("../../../../web/vite.config.ts", import.meta.url), "utf8");
    const patterns = [...config.matchAll(/^\s*"(\^[^"]+)": WORKER,/gm)].map(
      (match) => new RegExp(JSON.parse(`"${match[1]}"`) as string),
    );
    for (const path of PATHS) {
      expect([path, patterns.some((pattern) => pattern.test(path))]).toEqual([path, true]);
    }
  });
});
