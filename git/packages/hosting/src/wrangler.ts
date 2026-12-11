/**
 * Lightweight, dependency-free parser for `wrangler.jsonc`, `wrangler.json`,
 * and `wrangler.toml` focused on the fields Ombud Hosting reads (entry point,
 * compatibility settings, static assets, Durable Object bindings, and
 * Durable Object migrations).
 *
 * Pure module: runs identically in Cloudflare Workers, Node, and browser UI.
 */
import type { DeployDurableObjectBinding, DeployDurableObjectMigration } from "./config";

export interface ParsedWranglerDurableObjectBinding {
  readonly name: string;
  readonly className: string;
  readonly scriptName?: string;
  readonly environment?: string;
}

export interface ParsedWranglerConfig {
  readonly main?: string;
  readonly compatibilityDate?: string;
  readonly compatibilityFlags?: readonly string[];
  readonly durableObjects: ReadonlyArray<ParsedWranglerDurableObjectBinding>;
  readonly migrations: ReadonlyArray<DeployDurableObjectMigration>;
}

/** Strip JSONC comments (`//`, `/* ... *\/`) and trailing commas outside strings, then parse. */
export function parseJsonc(text: string): unknown {
  let out = "";
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (inString) {
      out += c;
      if (c === "\\") {
        out += text[++i] ?? "";
      } else if (c === '"') {
        inString = false;
      }
    } else if (c === '"') {
      inString = true;
      out += c;
    } else if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
    } else if (c === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end === -1 ? text.length : end + 1;
    } else {
      out += c;
    }
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, "$1")) as unknown;
}

function stripTomlComment(line: string): string {
  let inDouble = false;
  let inSingle = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (inDouble) {
      if (c === "\\") i++;
      else if (c === '"') inDouble = false;
    } else if (inSingle) {
      if (c === "'") inSingle = false;
    } else if (c === '"') {
      inDouble = true;
    } else if (c === "'") {
      inSingle = true;
    } else if (c === "#") {
      return line.slice(0, i);
    }
  }
  return line;
}

function splitTopLevel(input: string, delimiter: string): string[] {
  const parts: string[] = [];
  let current = "";
  let depthBracket = 0;
  let depthBrace = 0;
  let inDouble = false;
  let inSingle = false;
  for (let i = 0; i < input.length; i++) {
    const c = input[i]!;
    if (inDouble) {
      current += c;
      if (c === "\\") current += input[++i] ?? "";
      else if (c === '"') inDouble = false;
    } else if (inSingle) {
      current += c;
      if (c === "'") inSingle = false;
    } else if (c === '"') {
      inDouble = true;
      current += c;
    } else if (c === "'") {
      inSingle = true;
      current += c;
    } else if (c === "[") {
      depthBracket++;
      current += c;
    } else if (c === "]") {
      depthBracket = Math.max(0, depthBracket - 1);
      current += c;
    } else if (c === "{") {
      depthBrace++;
      current += c;
    } else if (c === "}") {
      depthBrace = Math.max(0, depthBrace - 1);
      current += c;
    } else if (c === delimiter && depthBracket === 0 && depthBrace === 0) {
      parts.push(current);
      current = "";
    } else {
      current += c;
    }
  }
  if (current.trim().length > 0) parts.push(current);
  return parts;
}

function parseTomlValue(raw: string): unknown {
  const v = raw.trim();
  if (v === "true") return true;
  if (v === "false") return false;
  if (/^-?\d+(\.\d+)?$/.test(v)) return Number(v);
  if (v.startsWith('"') && v.endsWith('"') && v.length >= 2) {
    try {
      return JSON.parse(v) as string;
    } catch {
      return v.slice(1, -1);
    }
  }
  if (v.startsWith("'") && v.endsWith("'") && v.length >= 2) {
    return v.slice(1, -1);
  }
  if (v.startsWith("[") && v.endsWith("]")) {
    const inner = v.slice(1, -1).trim();
    if (!inner) return [];
    return splitTopLevel(inner, ",")
      .map((item) => item.trim())
      .filter(Boolean)
      .map(parseTomlValue);
  }
  if (v.startsWith("{") && v.endsWith("}")) {
    const inner = v.slice(1, -1).trim();
    const obj: Record<string, unknown> = {};
    if (!inner) return obj;
    for (const entry of splitTopLevel(inner, ",")) {
      const trimmed = entry.trim();
      if (!trimmed) continue;
      const eq = trimmed.indexOf("=");
      if (eq === -1) continue;
      const key = trimmed
        .slice(0, eq)
        .trim()
        .replace(/^["']|["']$/g, "");
      const val = trimmed.slice(eq + 1).trim();
      if (key) obj[key] = parseTomlValue(val);
    }
    return obj;
  }
  return v;
}

function bracketBalance(line: string): number {
  let delta = 0;
  let inDouble = false;
  let inSingle = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (inDouble) {
      if (c === "\\") i++;
      else if (c === '"') inDouble = false;
    } else if (inSingle) {
      if (c === "'") inSingle = false;
    } else if (c === '"') {
      inDouble = true;
    } else if (c === "'") {
      inSingle = true;
    } else if (c === "[" || c === "{") {
      delta++;
    } else if (c === "]" || c === "}") {
      delta--;
    }
  }
  return delta;
}

function navigateTable(
  root: Record<string, unknown>,
  pathParts: readonly string[],
  isArrayTable: boolean,
): Record<string, unknown> {
  let cur: Record<string, unknown> = root;
  for (let i = 0; i < pathParts.length; i++) {
    const part = pathParts[i]!;
    const isLast = i === pathParts.length - 1;
    if (isLast && isArrayTable) {
      const existing = cur[part];
      const arr = Array.isArray(existing) ? existing : (cur[part] = []);
      const next: Record<string, unknown> = {};
      arr.push(next);
      return next;
    }
    const existing = cur[part];
    if (Array.isArray(existing)) {
      const last = existing[existing.length - 1];
      if (typeof last === "object" && last !== null && !Array.isArray(last)) {
        cur = last as Record<string, unknown>;
      } else {
        const next: Record<string, unknown> = {};
        existing.push(next);
        cur = next;
      }
    } else if (typeof existing === "object" && existing !== null) {
      cur = existing as Record<string, unknown>;
    } else {
      const next: Record<string, unknown> = {};
      cur[part] = next;
      cur = next;
    }
  }
  return cur;
}

/**
 * Parse a `wrangler.toml` document supporting `[table]`, `[a.b]`,
 * `[[array_of_tables]]`, inline tables `{ a = "b" }`, and multiline arrays.
 */
export function parseWranglerToml(text: string): Record<string, unknown> {
  const root: Record<string, unknown> = {};
  let section: Record<string, unknown> = root;
  const rawLines = text.split(/\r?\n/);

  for (let i = 0; i < rawLines.length; i++) {
    const cleaned = stripTomlComment(rawLines[i]!).trim();
    if (!cleaned) continue;

    const arrayTableMatch = cleaned.match(/^\[\[([a-zA-Z0-9_."'-]+)\]\]$/);
    if (arrayTableMatch) {
      const parts = arrayTableMatch[1]!.split(".").map((p) => p.trim().replace(/^["']|["']$/g, ""));
      section = navigateTable(root, parts, true);
      continue;
    }

    const tableMatch = cleaned.match(/^\[([a-zA-Z0-9_."'-]+)\]$/);
    if (tableMatch) {
      const parts = tableMatch[1]!.split(".").map((p) => p.trim().replace(/^["']|["']$/g, ""));
      section = navigateTable(root, parts, false);
      continue;
    }

    const kvMatch = cleaned.match(/^([a-zA-Z0-9_-]+)\s*=\s*(.*)$/);
    if (!kvMatch) continue;
    const key = kvMatch[1]!;
    let valueStr = kvMatch[2]!.trim();
    let balance = bracketBalance(valueStr);
    while (balance > 0 && i + 1 < rawLines.length) {
      i++;
      const nextLine = stripTomlComment(rawLines[i]!).trim();
      if (!nextLine) continue;
      valueStr += " " + nextLine;
      balance += bracketBalance(nextLine);
    }
    section[key] = parseTomlValue(valueStr);
  }
  return root;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function asNonEmptyString(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  const trimmed = v.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function asStringList(v: unknown): string[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out = v
    .filter((item): item is string => typeof item === "string")
    .map((s) => s.trim())
    .filter(Boolean);
  return out.length > 0 ? out : undefined;
}

/** Extract normalized hosting fields (including Durable Objects & migrations) from parsed wrangler JSON/TOML. */
export function extractWranglerConfig(raw: unknown): ParsedWranglerConfig {
  if (!isRecord(raw)) {
    return { durableObjects: [], migrations: [] };
  }

  const main = asNonEmptyString(raw["main"]);
  const compatibilityDate = asNonEmptyString(raw["compatibility_date"]);
  const compatibilityFlags = asStringList(raw["compatibility_flags"]);

  const durableObjects: ParsedWranglerDurableObjectBinding[] = [];
  const rawDo = raw["durable_objects"];
  const rawBindings = isRecord(rawDo) && Array.isArray(rawDo["bindings"]) ? rawDo["bindings"] : [];
  for (const item of rawBindings) {
    if (!isRecord(item)) continue;
    const name = asNonEmptyString(item["name"]);
    const className = asNonEmptyString(item["class_name"]);
    if (!name || !className) continue;
    const scriptName = asNonEmptyString(item["script_name"]);
    const environment = asNonEmptyString(item["environment"]);
    durableObjects.push({
      name,
      className,
      ...(scriptName ? { scriptName } : {}),
      ...(environment ? { environment } : {}),
    });
  }

  const migrations: DeployDurableObjectMigration[] = [];
  const rawMigrations = Array.isArray(raw["migrations"]) ? raw["migrations"] : [];
  for (const item of rawMigrations) {
    if (!isRecord(item)) continue;
    const tag = asNonEmptyString(item["tag"]);
    if (!tag) continue;
    const newClasses = asStringList(item["new_classes"]);
    const newSqliteClasses = asStringList(item["new_sqlite_classes"]);
    const deletedClasses = asStringList(item["deleted_classes"]);

    let renamedClasses: Array<{ readonly from: string; readonly to: string }> | undefined;
    if (Array.isArray(item["renamed_classes"])) {
      const parsed = item["renamed_classes"]
        .filter(isRecord)
        .map((r) => ({ from: asNonEmptyString(r["from"]), to: asNonEmptyString(r["to"]) }))
        .filter((r): r is { from: string; to: string } => Boolean(r.from && r.to));
      if (parsed.length > 0) renamedClasses = parsed;
    }

    let transferredClasses:
      | Array<{ readonly from: string; readonly fromScript: string; readonly to: string }>
      | undefined;
    if (Array.isArray(item["transferred_classes"])) {
      const parsed = item["transferred_classes"]
        .filter(isRecord)
        .map((t) => ({
          from: asNonEmptyString(t["from"]),
          fromScript: asNonEmptyString(t["from_script"] ?? t["fromScript"]),
          to: asNonEmptyString(t["to"]),
        }))
        .filter((t): t is { from: string; fromScript: string; to: string } =>
          Boolean(t.from && t.fromScript && t.to),
        );
      if (parsed.length > 0) transferredClasses = parsed;
    }

    migrations.push({
      tag,
      ...(newClasses ? { newClasses } : {}),
      ...(newSqliteClasses ? { newSqliteClasses } : {}),
      ...(renamedClasses ? { renamedClasses } : {}),
      ...(deletedClasses ? { deletedClasses } : {}),
      ...(transferredClasses ? { transferredClasses } : {}),
    });
  }

  return {
    ...(main ? { main } : {}),
    ...(compatibilityDate ? { compatibilityDate } : {}),
    ...(compatibilityFlags ? { compatibilityFlags } : {}),
    durableObjects,
    migrations,
  };
}

/** Parse a wrangler config file (`wrangler.jsonc`, `wrangler.json`, or `wrangler.toml`) by path and text. */
export function parseWranglerConfigText(
  filename: string,
  text: string,
): ParsedWranglerConfig | null {
  try {
    const parsed = filename.endsWith(".toml") ? parseWranglerToml(text) : parseJsonc(text);
    return extractWranglerConfig(parsed);
  } catch {
    return null;
  }
}

/** Convert parsed wrangler Durable Object bindings into `.infrawrench/deploy.yml` bindings. */
export function wranglerDurableObjectsToDeployBindings(
  parsed: ParsedWranglerConfig,
): DeployDurableObjectBinding[] {
  const kvClasses = new Set<string>();
  const sqliteClasses = new Set<string>();
  for (const m of parsed.migrations) {
    for (const c of m.newClasses ?? []) kvClasses.add(c);
    for (const c of m.newSqliteClasses ?? []) sqliteClasses.add(c);
  }
  return parsed.durableObjects.map((b) => {
    const storage: "sqlite" | "kv" | undefined =
      kvClasses.has(b.className) && !sqliteClasses.has(b.className) ? "kv" : "sqlite";
    return {
      binding: b.name,
      className: b.className,
      ...(!b.scriptName ? { storage } : {}),
      ...(b.scriptName ? { scriptName: b.scriptName } : {}),
    };
  });
}
