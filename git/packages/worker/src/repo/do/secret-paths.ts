/**
 * Which paths of a commit are marked secret: `filter=iwsecret` under that
 * commit's own `.gitattributes` along the path (git-ops `attributes.ts`).
 * One per walk; each directory's file is read once per root tree.
 */
import type { ObjectId } from "@infrawrench/git-core";
import {
  type AttributesFile,
  type ObjectCache,
  attributeDirsOf,
  attributesOf,
  parseAttributes,
} from "@infrawrench/git-ops";

const FILE_MODES = new Set(["100644", "100755"]);

export class SecretPaths {
  private readonly files = new Map<string, Promise<AttributesFile | null>>();

  constructor(private readonly cache: ObjectCache) {}

  private fileIn(root: ObjectId, dir: string): Promise<AttributesFile | null> {
    const key = `${root}:${dir}`;
    let found = this.files.get(key);
    if (!found) {
      found = (async () => {
        const path = dir === "" ? [".gitattributes"] : [...dir.split("/"), ".gitattributes"];
        const entry = await this.cache.entryAt(root, path);
        if (!entry || !FILE_MODES.has(entry.mode)) return null;
        const text = new TextDecoder().decode(await this.cache.blob(entry.oid));
        return parseAttributes(dir, text, { root: dir === "" });
      })();
      this.files.set(key, found);
    }
    return found;
  }

  /** Whether `path` is marked secret in the commit whose root tree is `root`. */
  async isMarked(root: ObjectId, path: string): Promise<boolean> {
    const files: AttributesFile[] = [];
    for (const dir of attributeDirsOf(path)) {
      const file = await this.fileIn(root, dir);
      if (file) files.push(file);
    }
    return attributesOf(path, files).get("filter") === "iwsecret";
  }
}
