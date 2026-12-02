/**
 * What a run compares a thread or a comment by, and the line that says who
 * wrote something the forge's GitHub App posted for them.
 *
 * **Digests.** A thread's is its title, body, state and labels; a
 * comment's is its body. Each link row keeps the digest both sides last
 * agreed on, so a run can tell which side changed: the one whose digest
 * moved away from it.
 *
 * **Attribution.** What a person here writes is posted on GitHub with their
 * own token when they have connected their GitHub account, and otherwise by
 * the app, with a last line naming them. That line follows a marker
 * comment, so it is taken off again before anything is compared or copied
 * back here, and kept when the text is edited from here.
 */
import type { GitIssueState, GitIssueStateReason } from "@infrawrench/server-core/db/schema";

const MARK = "<!-- infrawrench-sync -->";

/** Line endings and trailing space do not count as a change. */
export const normalizeText = (text: string): string =>
  text.replace(/\r\n/g, "\n").replace(/\s+$/, "");

const hex = (bytes: ArrayBuffer): string =>
  [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, "0")).join("");

const sha256 = async (text: string): Promise<string> =>
  hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));

export interface ThreadFields {
  readonly title: string;
  readonly body: string;
  readonly state: GitIssueState;
  readonly stateReason: GitIssueStateReason | null;
  readonly labels: readonly string[];
}

export const threadDigest = (fields: ThreadFields): Promise<string> =>
  sha256(
    JSON.stringify([
      fields.title.trim(),
      normalizeText(fields.body),
      fields.state === "closed" ? `closed:${fields.stateReason ?? "completed"}` : "open",
      [...new Set(fields.labels.map((label) => label.toLowerCase()))].sort(),
    ]),
  );

export const commentDigest = (body: string): Promise<string> => sha256(normalizeText(body));

/** GitHub's reason for a closed issue, as one here: a duplicate is not planned. */
export const reasonFromGithub = (
  state: GitIssueState,
  reason: string | null | undefined,
): GitIssueStateReason | null => {
  if (state !== "closed") return null;
  return reason === "not_planned" || reason === "duplicate" ? "not_planned" : "completed";
};

/**
 * The attribution line exactly as `withAttribution` writes it, at the very
 * end: text that only mentions the marker elsewhere is left alone.
 */
const ATTRIBUTION =
  /\s*<!-- infrawrench-sync -->\n<sub>Written by [A-Za-z0-9-]+ on \[[^\]\n]*\]\([^)\s]*\)<\/sub>\s*$/;

/** `text` with the attribution line taken off. */
export const withoutAttribution = (text: string): string => {
  const found = ATTRIBUTION.exec(text);
  return found === null ? text : text.slice(0, found.index);
};

/** The attribution line of `text`, with what separates it, or "" when it has none. */
export const attributionOf = (text: string): string => {
  const found = ATTRIBUTION.exec(text);
  return found === null ? "" : `\n\n${found[0].trimStart()}`;
};

/**
 * `text` with a last line naming who wrote it here. The name is a username
 * here (letters, digits and dashes), never an `@` mention, which on GitHub
 * would name somebody else.
 */
export const withAttribution = (
  text: string,
  username: string | null,
  url: string,
  host: string,
): string => {
  const tidy = username === null ? "" : username.replace(/[^A-Za-z0-9-]/g, "");
  const who = tidy === "" ? "Someone" : tidy;
  // A link's own parentheses would end the Markdown link early.
  const href = url.replace(/\(/g, "%28").replace(/\)/g, "%29").replace(/\s/g, "%20");
  return `${normalizeText(text)}\n\n${MARK}\n<sub>Written by ${who} on [${host}](${href})</sub>`;
};
