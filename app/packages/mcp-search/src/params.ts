// A tool's parameters, flattened out of its JSON Schema `inputSchema` so
// they can be searched by name (`param:repository`). Top-level properties
// and properties of nested objects (and of arrays of objects) become dotted
// paths: `filter.status`, `items[].id`. Bounded in depth and count, since a
// schema is whatever the server sent.

import { isRecord, str } from "./mcpnow/types";

export interface Param {
  path: string;
  name: string;
  type: string | null;
  required: boolean;
  description: string | null;
}

const MAX_DEPTH = 3;
const MAX_PARAMS = 100;

function typeOf(schema: Record<string, unknown>): string | null {
  const t = schema.type;
  if (typeof t === "string") {
    if (t === "array" && isRecord(schema.items)) {
      const inner = typeOf(schema.items);
      return inner ? `${inner}[]` : "array";
    }
    return t.slice(0, 40);
  }
  if (Array.isArray(t)) {
    const names = t.filter((x): x is string => typeof x === "string" && x !== "null");
    return names.length ? names.join(" | ").slice(0, 60) : null;
  }
  if (Array.isArray(schema.enum)) return "enum";
  if (Array.isArray(schema.anyOf) || Array.isArray(schema.oneOf)) return "union";
  return null;
}

export function extractParams(inputSchema: unknown): Param[] {
  const out: Param[] = [];
  const walk = (schema: unknown, prefix: string, depth: number) => {
    if (!isRecord(schema) || depth > MAX_DEPTH) return;
    const properties = schema.properties;
    if (!isRecord(properties)) {
      // An array of objects: its items' properties under `path[]`.
      if (schema.type === "array" && isRecord(schema.items) && prefix) {
        walk(schema.items, `${prefix}[]`, depth + 1);
      }
      return;
    }
    const required = new Set(
      Array.isArray(schema.required) ? schema.required.filter((r) => typeof r === "string") : [],
    );
    for (const [rawName, child] of Object.entries(properties)) {
      if (out.length >= MAX_PARAMS) return;
      const name = rawName.slice(0, 128);
      if (!name) continue;
      const path = prefix ? `${prefix}.${name}` : name;
      if (path.length > 256) continue;
      const childSchema = isRecord(child) ? child : {};
      out.push({
        path,
        name,
        type: typeOf(childSchema),
        required: required.has(rawName),
        description: str(childSchema.description, 1000) ?? str(childSchema.title, 300),
      });
      walk(childSchema, path, depth + 1);
    }
  };
  walk(inputSchema, "", 0);
  return out;
}
