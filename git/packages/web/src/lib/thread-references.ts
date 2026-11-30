/**
 * `#12` in rendered Markdown: a remark plugin that makes each one a link,
 * marked so the renderer can draw it with the thread's state and title.
 * What counts as one is the contract's `findThreadReferences`, the rule the
 * worker notes mentions by, so a link is never drawn for what was not noted
 * and the other way round. Code, links and images are left as they are.
 */
import { findThreadReferences } from "@infrawrench/git-contract";

/** The attribute a reference's link carries: the thread's number. */
export const THREAD_ATTRIBUTE = "data-thread";

/** The part of an mdast node this file reads and writes. */
interface MdNode {
  type: string;
  value?: string;
  url?: string;
  title?: string | null;
  children?: MdNode[];
  data?: { hProperties?: Record<string, string> };
}

/** Nodes whose text is never a reference. */
const SKIP = new Set(["link", "linkReference", "inlineCode", "code", "html", "definition"]);

/** A text node split into text and reference links; null when it holds none. */
function splitText(value: string, hrefOf: (number: number) => string): MdNode[] | null {
  const found = findThreadReferences(value);
  if (found.length === 0) return null;
  const parts: MdNode[] = [];
  let last = 0;
  for (const match of found) {
    if (match.index > last) parts.push({ type: "text", value: value.slice(last, match.index) });
    parts.push({
      type: "link",
      url: hrefOf(match.number),
      title: null,
      children: [{ type: "text", value: `#${match.number}` }],
      data: { hProperties: { [THREAD_ATTRIBUTE]: String(match.number) } },
    });
    last = match.index + match.length;
  }
  if (last < value.length) parts.push({ type: "text", value: value.slice(last) });
  return parts;
}

/** The plugin, given where thread `n` is. */
export function linkThreadReferences(hrefOf: (number: number) => string) {
  return () => (tree: MdNode) => {
    const stack: MdNode[] = [tree];
    while (stack.length > 0) {
      const node = stack.pop()!;
      const children = node.children;
      if (children === undefined || SKIP.has(node.type)) continue;
      for (let index = 0; index < children.length; index++) {
        const child = children[index]!;
        if (child.type === "text" && child.value !== undefined) {
          const parts = splitText(child.value, hrefOf);
          if (parts === null) continue;
          children.splice(index, 1, ...parts);
          index += parts.length - 1;
        } else if (!SKIP.has(child.type)) stack.push(child);
      }
    }
  };
}

/** The thread number a rendered link stands for, or null for an ordinary link. */
export function threadNumberOf(properties: Record<string, unknown> | undefined): number | null {
  const value = properties?.["dataThread"] ?? properties?.[THREAD_ATTRIBUTE];
  if (typeof value !== "string" && typeof value !== "number") return null;
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
}

/** What is being typed after a `#` that may become a reference: where the `#` is, and the words after it. */
export interface ReferenceQuery {
  readonly start: number;
  readonly query: string;
}

/**
 * The `#` being typed at the caret, with what follows it: a number, part of
 * a title or of a branch's name, up to the caret and without a space. Null
 * when the caret is not in one. The `#` needs what a reference needs before
 * it (`findThreadReferences`), so a heading's `## ` or an address's `a/#b`
 * offers nothing.
 */
export function referenceQueryAt(text: string, caret: number): ReferenceQuery | null {
  const before = text.slice(Math.max(0, caret - 80), caret);
  const match = /#([\w./-]{0,60})$/.exec(before);
  if (match === null) return null;
  const hash = caret - match[1]!.length - 1;
  if (hash > 0 && /[\w&/#]/.test(text[hash - 1]!)) return null;
  // `#` alone at the start of a line is a heading being typed.
  const lineStart = text.lastIndexOf("\n", hash - 1) + 1;
  if (hash === lineStart && match[1] === "") return null;
  return { start: hash, query: match[1]! };
}

/** `#12 ` put in place of what was typed from `start` to the caret. Answers the text and the caret. */
export function insertReference(
  text: string,
  start: number,
  caret: number,
  number: number,
): { readonly text: string; readonly cursor: number } {
  const after = text.slice(caret);
  const reference = `#${number}${after.startsWith(" ") ? "" : " "}`;
  return {
    text: `${text.slice(0, start)}${reference}${after}`,
    cursor: start + reference.length + (after.startsWith(" ") ? 1 : 0),
  };
}
