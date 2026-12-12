/**
 * Lightweight, dependency-free JSON Schema validator for Wakebox MCP webhook
 * tool arguments. Runs safely in Cloudflare Workers without `eval`/`new Function`.
 */

export interface JsonSchemaValidationIssue {
  readonly path: string;
  readonly message: string;
}

export type JsonSchemaValidationResult =
  | { readonly valid: true }
  | { readonly valid: false; readonly issues: ReadonlyArray<JsonSchemaValidationIssue> };

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function validateNode(
  value: unknown,
  schema: Record<string, unknown>,
  path: string,
  issues: JsonSchemaValidationIssue[],
): void {
  if (Array.isArray(schema["enum"])) {
    const allowed = schema["enum"] as unknown[];
    if (!allowed.some((candidate) => Object.is(candidate, value))) {
      issues.push({ path, message: `must be one of ${JSON.stringify(allowed)}` });
      return;
    }
  }

  const expectedType = schema["type"];
  if (typeof expectedType === "string") {
    switch (expectedType) {
      case "object": {
        if (!isPlainObject(value)) {
          issues.push({ path, message: "expected object" });
          return;
        }
        const required = Array.isArray(schema["required"])
          ? schema["required"].filter((k): k is string => typeof k === "string")
          : [];
        for (const key of required) {
          if (!(key in value) || value[key] === undefined) {
            issues.push({ path: path ? `${path}.${key}` : key, message: "is required" });
          }
        }
        const properties = isPlainObject(schema["properties"]) ? schema["properties"] : {};
        for (const [key, propVal] of Object.entries(value)) {
          const propSchema = properties[key];
          if (isPlainObject(propSchema)) {
            validateNode(propVal, propSchema, path ? `${path}.${key}` : key, issues);
          } else if (schema["additionalProperties"] === false) {
            issues.push({
              path: path ? `${path}.${key}` : key,
              message: "additional property not allowed",
            });
          }
        }
        return;
      }
      case "array": {
        if (!Array.isArray(value)) {
          issues.push({ path, message: "expected array" });
          return;
        }
        if (typeof schema["minItems"] === "number" && value.length < schema["minItems"]) {
          issues.push({ path, message: `must have at least ${schema["minItems"]} items` });
        }
        if (typeof schema["maxItems"] === "number" && value.length > schema["maxItems"]) {
          issues.push({ path, message: `must have at most ${schema["maxItems"]} items` });
        }
        if (isPlainObject(schema["items"])) {
          for (let i = 0; i < value.length; i++) {
            validateNode(value[i], schema["items"], `${path}[${i}]`, issues);
          }
        }
        return;
      }
      case "string": {
        if (typeof value !== "string") {
          issues.push({ path, message: "expected string" });
          return;
        }
        if (typeof schema["minLength"] === "number" && value.length < schema["minLength"]) {
          issues.push({ path, message: `length must be >= ${schema["minLength"]}` });
        }
        if (typeof schema["maxLength"] === "number" && value.length > schema["maxLength"]) {
          issues.push({ path, message: `length must be <= ${schema["maxLength"]}` });
        }
        return;
      }
      case "integer":
      case "number": {
        if (typeof value !== "number" || !Number.isFinite(value)) {
          issues.push({ path, message: `expected ${expectedType}` });
          return;
        }
        if (expectedType === "integer" && !Number.isInteger(value)) {
          issues.push({ path, message: "expected integer" });
          return;
        }
        if (typeof schema["minimum"] === "number" && value < schema["minimum"]) {
          issues.push({ path, message: `must be >= ${schema["minimum"]}` });
        }
        if (typeof schema["maximum"] === "number" && value > schema["maximum"]) {
          issues.push({ path, message: `must be <= ${schema["maximum"]}` });
        }
        return;
      }
      case "boolean": {
        if (typeof value !== "boolean") {
          issues.push({ path, message: "expected boolean" });
        }
        return;
      }
      case "null": {
        if (value !== null) {
          issues.push({ path, message: "expected null" });
        }
        return;
      }
    }
  }
}

export function validateToolArguments(
  args: unknown,
  schema: Record<string, unknown>,
): JsonSchemaValidationResult {
  const issues: JsonSchemaValidationIssue[] = [];
  validateNode(args, schema, "$", issues);
  return issues.length === 0 ? { valid: true } : { valid: false, issues };
}
