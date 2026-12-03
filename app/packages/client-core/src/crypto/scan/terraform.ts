import type { CryptoFieldRole } from "@infrawrench/plugin-base";

import type { CryptoUsage } from "../classify";
import type { CryptoFinding } from "./finding";
import { CODE, COMMENT, type CryptoLexKinds } from "./lexers";

/**
 * Terraform: the literal values of the attributes a plugin says carry an
 * algorithm.
 *
 * **Nothing here names a provider, a resource type or an attribute.** The
 * scanner is handed a map, resource type to attribute path to what the
 * attribute means, and reads exactly those attributes in `.tf` files. The
 * map is the caller's to build: from each plugin's fields flagged `crypto`,
 * turned into Terraform attribute names with `deriveTerraformAttributeFieldMap`
 * (`iac/attribute-map.ts`), the way pull request checks reach cost fields.
 * With no map, a `.tf` file gets only the scanner's generic parsers (a PEM
 * block or an SSH key written into it).
 */

/** What a flagged field holds: the plugin contract's `crypto.role`. `endpoint` is a hostname to probe, not an algorithm, so the scanner skips it. */
export type { CryptoFieldRole } from "@infrawrench/plugin-base";

export interface TerraformCryptoAttribute {
  role: CryptoFieldRole;
  /**
   * The plugin's own vocabulary, mapped to algorithm names the classifier
   * reads: a policy name to the ordered list of groups it offers, a key spec
   * to its algorithm. Without it the literal itself is the algorithm name.
   */
  values?: Readonly<Record<string, string | readonly string[]>>;
}

/** Resource type, then attribute path (`key_algorithm`, or `block.attribute` for a nested block). */
export type TerraformCryptoAttributes = ReadonlyMap<
  string,
  ReadonlyMap<string, TerraformCryptoAttribute>
>;

export const TERRAFORM_RULE = {
  id: "terraform.crypto-attribute",
  title: "Algorithm set on a Terraform resource",
} as const;

const USAGE_BY_ROLE: Record<Exclude<CryptoFieldRole, "endpoint">, CryptoUsage> = {
  "certificate-key": "certificate",
  "stored-key": "stored-key",
  "tls-policy": "key-exchange",
  "kex-setting": "key-exchange",
  "ssh-key": "ssh-user-key",
  "ssh-host-key": "ssh-host-key",
};

const RESOURCE = /(?:^|\n)[ \t]*resource[ \t]+"([^"\n]{1,200})"[ \t]+"([^"\n]{1,200})"[ \t]*\{/g;

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Brace depth before each character, counting braces in code only. */
function braceDepth(text: string, kinds: CryptoLexKinds): Int32Array {
  const depth = new Int32Array(text.length);
  let d = 0;
  for (let i = 0; i < text.length; i++) {
    depth[i] = d;
    if (kinds[i] !== CODE) continue;
    const c = text.charCodeAt(i);
    if (c === 123) d++;
    else if (c === 125) d = Math.max(0, d - 1);
  }
  return depth;
}

interface Range {
  /** Offset just past the opening brace. */
  from: number;
  /** Offset of the closing brace. */
  to: number;
  /** Brace depth of the block's own attributes. */
  depth: number;
}

/** The closing brace of the block opened at `open`, or -1. */
function closingBrace(
  text: string,
  kinds: CryptoLexKinds,
  depth: Int32Array,
  open: number,
): number {
  const inner = depth[open]! + 1;
  for (let i = open + 1; i < text.length; i++) {
    if (kinds[i] === CODE && text.charCodeAt(i) === 125 && depth[i] === inner) return i;
  }
  return -1;
}

/** Nested blocks named `name` directly inside `range`: `name {`, `name "label" {` or `name = {`. */
function nestedBlocks(
  text: string,
  kinds: CryptoLexKinds,
  depth: Int32Array,
  range: Range,
  name: string,
): Range[] {
  const out: Range[] = [];
  const re = new RegExp(
    `(?:^|\\n)[ \\t]*(?:dynamic[ \\t]+)?"?${escapeRegex(name)}"?(?:[ \\t]+"[^"\\n]{0,200}")?[ \\t]*=?[ \\t]*\\{`,
    "g",
  );
  re.lastIndex = range.from;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const open = m.index + m[0].length - 1;
    if (open >= range.to) break;
    if (kinds[open] !== CODE || depth[open] !== range.depth) continue;
    const close = closingBrace(text, kinds, depth, open);
    if (close === -1 || close > range.to) continue;
    out.push({ from: open + 1, to: close, depth: range.depth + 1 });
  }
  return out;
}

interface AttributeValue {
  /** Offset of the value's first character. */
  offset: number;
  raw: string;
}

/** `name = value` directly inside `range`. A list value may run over several lines. */
function attributeValues(
  text: string,
  kinds: CryptoLexKinds,
  depth: Int32Array,
  range: Range,
  name: string,
): AttributeValue[] {
  const out: AttributeValue[] = [];
  const re = new RegExp(`(?:^|\\n|\\{)[ \\t]*${escapeRegex(name)}[ \\t]*=[ \\t]*`, "g");
  re.lastIndex = Math.max(0, range.from - 1);
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const offset = m.index + m[0].length;
    if (offset >= range.to) break;
    const nameAt = text.indexOf(name, m.index);
    if (kinds[nameAt] !== CODE || depth[nameAt] !== range.depth) continue;
    let end: number;
    if (text.charCodeAt(offset) === 91 /* [ */) {
      end = offset + 1;
      while (end < range.to && !(kinds[end] === CODE && text.charCodeAt(end) === 93)) end++;
      end = Math.min(end + 1, range.to);
    } else {
      end = text.indexOf("\n", offset);
      if (end === -1 || end > range.to) end = range.to;
    }
    let raw = "";
    for (let i = offset; i < end; i++) raw += kinds[i] === COMMENT ? " " : text[i];
    out.push({ offset, raw: raw.trim() });
  }
  return out;
}

/** A plain literal: a string with no interpolation, a number, or a list of such strings. */
function parseLiteral(raw: string): string[] | null {
  const string = /^"((?:[^"\\$]|\\.|\$(?!\{))*)"$/;
  if (/^-?\d+(?:\.\d+)?$/.test(raw)) return [raw];
  const single = string.exec(raw);
  if (single) return [single[1]!];
  if (raw.startsWith("[") && raw.endsWith("]")) {
    const items = raw
      .slice(1, -1)
      .split(",")
      .map((item) => item.trim())
      .filter((item) => item !== "");
    const values: string[] = [];
    for (const item of items) {
      const m = string.exec(item);
      if (!m) return null;
      values.push(m[1]!);
    }
    return values;
  }
  return null;
}

function mappedValue(
  flag: TerraformCryptoAttribute,
  literal: string,
): string | readonly string[] | undefined {
  if (!flag.values) return undefined;
  if (Object.prototype.hasOwnProperty.call(flag.values, literal)) return flag.values[literal];
  const lower = literal.toLowerCase();
  for (const key of Object.keys(flag.values)) {
    if (key.toLowerCase() === lower) return flag.values[key];
  }
  return undefined;
}

/** Read the flagged attributes of every `resource` block in a `.tf` file. */
export function scanTerraform(
  text: string,
  kinds: CryptoLexKinds,
  attributes: TerraformCryptoAttributes,
): CryptoFinding[] {
  const findings: CryptoFinding[] = [];
  if (attributes.size === 0) return findings;
  const depth = braceDepth(text, kinds);
  RESOURCE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = RESOURCE.exec(text)) !== null) {
    const type = m[1]!;
    const name = m[2]!;
    const flagged = attributes.get(type);
    if (!flagged) continue;
    const keyword = text.indexOf("resource", m.index);
    const open = m.index + m[0].length - 1;
    if (kinds[keyword] !== CODE || depth[keyword] !== 0) continue;
    const close = closingBrace(text, kinds, depth, open);
    if (close === -1) continue;

    for (const [path, flag] of flagged) {
      if (flag.role === "endpoint") continue;
      const usage = USAGE_BY_ROLE[flag.role];
      const segments = path.split(".");
      const attribute = segments.pop()!;
      let ranges: Range[] = [{ from: open + 1, to: close, depth: 1 }];
      for (const segment of segments) {
        ranges = ranges.flatMap((range) => nestedBlocks(text, kinds, depth, range, segment));
      }
      for (const range of ranges) {
        for (const value of attributeValues(text, kinds, depth, range, attribute)) {
          const base = {
            offset: value.offset,
            ruleId: TERRAFORM_RULE.id,
            usage,
            detail: { resourceType: type, resourceName: name, attribute: path, role: flag.role },
          };
          const literals = parseLiteral(value.raw);
          if (!literals) {
            // A variable, a reference, a function call: the algorithm is set
            // somewhere this file does not say. Unknown, and shown as such.
            findings.push({
              ...base,
              algorithm: "unknown",
              confidence: "possible",
              match: `${type}.${name} ${path} = ${value.raw}`,
              detail: {
                ...base.detail,
                note: "Set from an expression, so the algorithm is not in this file.",
              },
            });
            continue;
          }
          for (const literal of literals) {
            // A PEM written into an attribute is read by the PEM parser; quoting it here would copy it.
            if (literal.includes("-----BEGIN")) continue;
            const mapped = mappedValue(flag, literal);
            // Each entry of a list is placed at its own quote, so each is its own asset.
            const within = literals.length > 1 ? text.indexOf(`"${literal}"`, value.offset) : -1;
            const finding: CryptoFinding = {
              ...base,
              offset: within === -1 ? value.offset : within,
              algorithm: typeof mapped === "string" ? mapped : literal,
              confidence: "confirmed",
              match: `${type}.${name} ${path} = ${literal}`,
              detail: { ...base.detail, value: literal.slice(0, 120) },
            };
            if (mapped !== undefined && typeof mapped !== "string") {
              finding.list = { names: mapped, order: "ordered" };
            }
            findings.push(finding);
          }
        }
      }
    }
  }
  return findings;
}
