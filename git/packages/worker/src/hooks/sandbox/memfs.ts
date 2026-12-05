/**
 * The file system a hook tool sees: the files it was given, in memory, and
 * nothing else. Paths are absolute and normalised (`/work/src/a.ts`); a
 * directory exists when something was made in it or under it. No links, no
 * modes, no times past the moment a file was written.
 *
 * Runs inside the tool's isolate (`host.gen.ts` carries it there), so it
 * imports nothing but its neighbours.
 */

export type Node =
  { readonly kind: "file"; data: Uint8Array; mtime: bigint } | { readonly kind: "dir" };

/** `/a/./b/../c` as `/a/c`. Null for a relative path. */
export const normalise = (path: string): string | null => {
  if (!path.startsWith("/")) return null;
  const out: string[] = [];
  for (const part of path.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") out.pop();
    else out.push(part);
  }
  return `/${out.join("/")}`;
};

/** `base` joined with `path` (absolute when `path` is), normalised. */
export const resolve = (base: string, path: string): string | null =>
  normalise(path.startsWith("/") ? path : `${base === "/" ? "" : base}/${path}`);

export const parentOf = (path: string): string => {
  const slash = path.lastIndexOf("/");
  return slash <= 0 ? "/" : path.slice(0, slash);
};

export const nameOf = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

export class MemFs {
  private readonly nodes = new Map<string, Node>([["/", { kind: "dir" }]]);
  /** Bumped by every write, as a file's time: tools that compare times see change. */
  private clock = 1n;

  get(path: string): Node | undefined {
    return this.nodes.get(path);
  }

  /** Makes `path` and every directory above it. False when something on the way is a file. */
  mkdirs(path: string): boolean {
    if (path === "/") return true;
    const existing = this.nodes.get(path);
    if (existing) return existing.kind === "dir";
    if (!this.mkdirs(parentOf(path))) return false;
    this.nodes.set(path, { kind: "dir" });
    return true;
  }

  /** Writes a whole file, making its directories. False when that cannot be done. */
  write(path: string, data: Uint8Array): boolean {
    const existing = this.nodes.get(path);
    if (existing?.kind === "dir") return false;
    if (!this.mkdirs(parentOf(path))) return false;
    this.nodes.set(path, { kind: "file", data, mtime: this.clock++ });
    return true;
  }

  touch(path: string): void {
    const node = this.nodes.get(path);
    if (node?.kind === "file") node.mtime = this.clock++;
  }

  /** The names directly in a directory, sorted. */
  list(dir: string): string[] {
    const prefix = dir === "/" ? "/" : `${dir}/`;
    const names: string[] = [];
    for (const path of this.nodes.keys()) {
      if (path === dir || !path.startsWith(prefix)) continue;
      const rest = path.slice(prefix.length);
      if (rest !== "" && !rest.includes("/")) names.push(rest);
    }
    return names.sort();
  }

  /** Removes a file, or an empty directory. */
  remove(path: string): boolean {
    if (path === "/" || !this.nodes.has(path)) return false;
    this.nodes.delete(path);
    return true;
  }

  /** Removes `path` and everything under it. */
  removeAll(path: string): void {
    if (path === "/") return;
    const prefix = `${path}/`;
    for (const key of [...this.nodes.keys()]) {
      if (key === path || key.startsWith(prefix)) this.nodes.delete(key);
    }
  }

  /** Moves a file or a directory (with what is in it) to `to`, replacing a file there. */
  rename(from: string, to: string): boolean {
    const node = this.nodes.get(from);
    if (!node || from === "/" || to === "/" || to.startsWith(`${from}/`)) return false;
    if (!this.mkdirs(parentOf(to))) return false;
    const moved: Array<[string, Node]> = [];
    const prefix = `${from}/`;
    for (const [key, value] of this.nodes) {
      if (key === from) moved.push([to, value]);
      else if (key.startsWith(prefix)) moved.push([to + key.slice(from.length), value]);
    }
    this.removeAll(from);
    this.removeAll(to);
    for (const [key, value] of moved) this.nodes.set(key, value);
    return true;
  }
}
