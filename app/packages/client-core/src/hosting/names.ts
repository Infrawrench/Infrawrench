/**
 * Hosting names: slugs, hostnames, deterministic deploy and script names.
 *
 * Every name here is derived, never typed, and has to stay the same for the
 * same input forever: a deploy target finds its function again by
 * `hostingDeployName`, the router finds a user Worker by
 * `hostingWorkerScriptName`, and an environment's URL is
 * `hostingEnvironmentHostname`. Anything too long is shortened with
 * `hostingStableHash` of the full input, so two long inputs that share a
 * prefix still get different names.
 */

/** Longest project or service slug. */
export const HOSTING_SLUG_MAX_LENGTH = 40;
/** Longest DNS label (RFC 1035). */
export const HOSTING_DNS_LABEL_MAX_LENGTH = 63;

/**
 * Slugs a project may not take: its production hostname is `<slug>.<app
 * domain>`, and these are names the platform keeps for itself on that domain.
 */
const RESERVED_SLUGS = new Set([
  "www",
  "api",
  "app",
  "admin",
  "router",
  "router-admin",
  "status",
  "mail",
  "assets",
  "static",
  "infrawrench",
]);

/** Variable names the platform sets itself, and the prefixes it keeps. */
const RESERVED_VARIABLES = new Set(["PORT"]);
const RESERVED_VARIABLE_PREFIXES = ["IW_", "INFRAWRENCH_"];

/**
 * A short, stable, DNS-safe hash: 32-bit FNV-1a over the input's UTF-8 bytes,
 * in base 36, padded to 7 characters. Not cryptographic; it only keeps
 * shortened names apart. Pure so every runtime (Workers, React Native, Node)
 * computes the same value.
 */
export function hostingStableHash(input: string): string {
  let hash = 0x811c9dc5;
  for (const byte of utf8Bytes(input)) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(36).padStart(7, "0");
}

function utf8Bytes(input: string): number[] {
  const out: number[] = [];
  for (const char of input) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x80) out.push(code);
    else if (code < 0x800) out.push(0xc0 | (code >> 6), 0x80 | (code & 63));
    else if (code < 0x10000)
      out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 63), 0x80 | (code & 63));
    else
      out.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 63),
        0x80 | ((code >> 6) & 63),
        0x80 | (code & 63),
      );
  }
  return out;
}

/** Lowercase letters, digits and single dashes, no dash at either end; may be empty. */
function slugify(input: string): string {
  return input
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** Cut to `max` without leaving a dash at the end. */
function cut(slug: string, max: number): string {
  return slug.slice(0, Math.max(0, max)).replace(/-+$/, "");
}

/**
 * `value` when it fits in `max`, else its head and the hash of the whole of
 * `hashOf` (default `value`): `<head>-<hash>`, exactly `max` or shorter.
 */
function fit(value: string, max: number, hashOf: string = value): string {
  if (value.length <= max) return value;
  const hash = hostingStableHash(hashOf);
  const head = cut(value, max - hash.length - 1);
  return head ? `${head}-${hash}` : hash.slice(0, max);
}

/** `My Shop!` → `my-shop`. Lowercase letters, digits and single dashes, at most 40. */
export function hostingSlug(name: string): string {
  const slug = cut(slugify(name), HOSTING_SLUG_MAX_LENGTH);
  if (!slug) return `app-${hostingStableHash(name)}`;
  return RESERVED_SLUGS.has(slug) ? `${slug}-app` : slug;
}

/** Null when valid, otherwise why not. */
export function validateHostingSlug(slug: string): string | null {
  const spelling = validateHostingServiceName(slug);
  if (spelling) return spelling;
  if (RESERVED_SLUGS.has(slug)) return `"${slug}" is reserved.`;
  return null;
}

/**
 * A service name: the slug's spelling (lowercase letters, digits and single
 * dashes, at most 40), without the slug's reserved words. Those keep project
 * hostnames free on the app domain, and a service is never a hostname of its
 * own: it reaches the world only through a route, and its derived names
 * (`hostingDeployName`, `hostingWorkerScriptName`) carry the project and a
 * hash or a release id around it, so no service name collides with anything
 * the platform keeps. `app.yml` and the API both ask this. Null when valid.
 */
export function validateHostingServiceName(name: string): string | null {
  if (name.length === 0) return "A name is required.";
  if (name.length > HOSTING_SLUG_MAX_LENGTH) {
    return `Use at most ${HOSTING_SLUG_MAX_LENGTH} characters.`;
  }
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name)) {
    return "Use lowercase letters, digits and single dashes, starting and ending with a letter or digit.";
  }
  return null;
}

/** Null when `[A-Z_][A-Z0-9_]*` and not reserved, otherwise why not. */
export function validateHostingVariableName(name: string): string | null {
  if (name.length === 0) return "A name is required.";
  if (name.length > 255) return "Use at most 255 characters.";
  if (!/^[A-Z_][A-Z0-9_]*$/.test(name)) {
    return "Use uppercase letters, digits and underscores, not starting with a digit.";
  }
  if (RESERVED_VARIABLES.has(name)) return `${name} is set by the platform.`;
  const prefix = RESERVED_VARIABLE_PREFIXES.find((p) => name.startsWith(p));
  if (prefix) return `Names starting with ${prefix} are reserved for the platform.`;
  return null;
}

/**
 * The platform hostname of an environment: production is `<project>.<domain>`,
 * a preview `<project>-<branch slug>.<domain>`, each label at most 63
 * characters (shortened with a stable hash).
 *
 * The preview separator is a double dash (`shop--feature-x`), not one dash: a
 * slug never contains two dashes in a row, so a preview label can never equal
 * another project's production label (`shop-dev` the project against `shop`'s
 * `dev` branch). A project slug of exactly two characters puts the double
 * dash in the third and fourth positions, which IDNA reserves; browsers and
 * DNS take it, and platform hostnames are covered by the wildcard certificate,
 * so no certificate ever names one.
 */
export function hostingEnvironmentHostname(input: {
  projectSlug: string;
  environmentName: string;
  kind: "production" | "preview";
  appDomain: string;
}): string {
  const domain = input.appDomain
    .trim()
    .toLowerCase()
    .replace(/^\.+|\.+$/g, "");
  const project = cut(slugify(input.projectSlug), HOSTING_SLUG_MAX_LENGTH) || "app";
  if (input.kind === "production") return `${project}.${domain}`;
  const branch = slugify(input.environmentName) || hostingStableHash(input.environmentName);
  const room = HOSTING_DNS_LABEL_MAX_LENGTH - project.length - 2;
  // The hash is of the branch as given, so `feature/a` and `feature-a` (one
  // slug) still differ once shortened; unshortened they share a hostname, and
  // the store refuses the second.
  const branchLabel = fit(branch, room, input.environmentName);
  return `${project}--${branchLabel}.${domain}`;
}

/** The user Worker script for one service in one release: unique, at most 63 characters. */
export function hostingWorkerScriptName(input: {
  projectSlug: string;
  releaseId: string;
  serviceName: string;
}): string {
  // Every customer's Workers share one dispatch namespace, so the name has to
  // be unique across organizations: the release id is, and the service
  // separates the scripts of one release.
  const compact = input.releaseId.toLowerCase().replace(/-/g, "");
  const release = /^[0-9a-f]{32}$/.test(compact) ? compact : hostingStableHash(input.releaseId);
  const base = [slugify(input.projectSlug), slugify(input.serviceName)].filter(Boolean).join("-");
  const room = HOSTING_DNS_LABEL_MAX_LENGTH - release.length - 1;
  const head = fit(base || "svc", room, `${input.projectSlug}\u0000${input.serviceName}`);
  return `${head}-${release}`;
}

/**
 * The deterministic name a deploy target deploys a service under, stable
 * across releases: `iw-<project>-<env>-<service>`, shortened with a stable
 * hash to `maxLength` (default 64).
 *
 * The hash of the three parts is always appended (`iw-shop-main-web-0k3x9a1`):
 * joined with dashes, `main` + `a-web` and `main-a` + `web` read the same,
 * and two environments of one project share a connected account, so a
 * collision would deploy one over the other.
 */
export function hostingDeployName(input: {
  projectSlug: string;
  environmentName: string;
  serviceName: string;
  maxLength?: number;
}): string {
  const max = Math.max(16, input.maxLength ?? 64);
  const parts = [input.projectSlug, input.environmentName, input.serviceName].map(
    (p) => slugify(p) || hostingStableHash(p),
  );
  const hash = hostingStableHash(
    `${input.projectSlug}\u0000${input.environmentName}\u0000${input.serviceName}`,
  );
  const head = cut(`iw-${parts.join("-")}`, max - hash.length - 1);
  return `${head}-${hash}`;
}
