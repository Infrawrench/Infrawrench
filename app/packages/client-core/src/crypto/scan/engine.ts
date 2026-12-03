import type { CryptoFinding } from "./finding";
import type { CryptoLanguage } from "./languages";
import { CODE, COMMENT, type CryptoLexKinds } from "./lexers";
import type { CryptoRule } from "./rule-types";

/** Fill `$1`-style references from a match. `undefined` when a referenced group did not capture. */
function resolveTemplate(template: string, match: RegExpExecArray): string | undefined {
  let missing = false;
  const out = template.replace(/\$(\d)/g, (_all, digit: string) => {
    const value = match[Number(digit)];
    if (value === undefined || value === "") {
      missing = true;
      return "";
    }
    return value;
  });
  return missing ? undefined : out;
}

/**
 * Split a TLS group list as OpenSSL, nginx, HAProxy, Envoy, Go and rustls
 * write one: separators of every kind, OpenSSL 3.5's `?` and `*` prefixes,
 * and a qualified name (`tls.X25519MLKEM768`, `kx_group::X25519`) cut to its
 * last segment. A `-name` entry removes a group, so it is not one.
 */
export function splitTlsGroupList(text: string): string[] {
  return text
    .split(/[\s:,|/[\]{}()"']+/)
    .filter((token) => token !== "" && !token.startsWith("-") && !token.startsWith("!"))
    .map((token) => token.replace(/^[?*&]+/, ""))
    .map((token) => token.split(/\.|::/).pop() ?? "")
    .filter((token) => token !== "" && token !== "DEFAULT");
}

/**
 * Split an SSH algorithm list. sshd's modifiers change what the list means:
 * `^` puts the names at the head of the defaults (so the first name is still
 * the preferred one), while `+` appends to and `-` removes from defaults
 * that depend on the OpenSSH version, which a file cannot tell us.
 */
export function splitSshAlgorithmList(text: string): {
  names: string[];
  modifier: "+" | "-" | "^" | "";
} {
  const trimmed = text.trim().replace(/^["']/, "");
  const modifier = /^[+^-]/.test(trimmed) ? (trimmed[0] as "+" | "-" | "^") : "";
  const names = (modifier ? trimmed.slice(1) : trimmed)
    .split(/[\s,"'{}]+/)
    .map((token) => token.replace(/\*/g, ""))
    // Go's x/crypto/ssh constants: ssh.KeyExchangeMLKEM768X25519, ssh.KeyAlgoRSA.
    .map((token) => token.replace(/^ssh\./, "").replace(/^(?:KeyExchange|KeyAlgo|CertAlgo)/, ""))
    .filter((token) => token !== "");
  return { names, modifier };
}

const compiled = new WeakMap<CryptoRule, RegExp>();

function globalPattern(rule: CryptoRule): RegExp {
  let re = compiled.get(rule);
  if (!re) {
    const flags = rule.pattern.flags.replace(/[gy]/g, "");
    re = new RegExp(rule.pattern.source, `${flags}g`);
    compiled.set(rule, re);
  }
  return re;
}

/**
 * Run the pattern rules over one file. `masked` is the text with comments
 * blanked; `kinds` says what each character is.
 */
export function runCryptoRules(
  rules: readonly CryptoRule[],
  language: CryptoLanguage,
  path: string,
  text: string,
  masked: string,
  kinds: CryptoLexKinds,
): CryptoFinding[] {
  const findings: CryptoFinding[] = [];
  for (const rule of rules) {
    if (!rule.languages.includes(language)) continue;
    if (rule.paths && !rule.paths.test(path)) continue;
    if (rule.imports.length > 0 && !rule.imports.some((pattern) => pattern.test(masked))) continue;

    const re = globalPattern(rule);
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(masked)) !== null) {
      if (m[0].length === 0) {
        re.lastIndex++;
        continue;
      }
      // Skip the line break or whitespace a pattern anchored on a line start begins with.
      let start = m.index;
      while (start < m.index + m[0].length && /\s/.test(masked[start]!)) start++;
      const kind = kinds[start];
      if (kind === COMMENT) continue;
      if ((rule.anchor ?? "code") === "code" && kind !== CODE) continue;

      let algorithm = resolveTemplate(rule.algorithm, m) ?? rule.fallbackAlgorithm;
      if (algorithm === undefined) continue;
      algorithm = rule.algorithmMap?.[algorithm.toLowerCase()] ?? algorithm;

      const finding: CryptoFinding = {
        offset: start,
        ruleId: rule.id,
        algorithm,
        usage: rule.usage,
        confidence: rule.confidence,
        match: text.slice(start, m.index + m[0].length),
      };
      const keySize = rule.keySize ? resolveTemplate(rule.keySize, m) : undefined;
      if (keySize !== undefined && /^\d+$/.test(keySize)) finding.keySize = Number(keySize);
      const curve = rule.curve ? resolveTemplate(rule.curve, m) : undefined;
      if (curve !== undefined) finding.curve = curve;
      if (rule.lifetime) finding.lifetime = rule.lifetime;
      if (rule.skipUnrecognised) finding.skipUnrecognised = true;

      if (rule.list) {
        if (rule.list.kind === "tls-groups") {
          const names = splitTlsGroupList(algorithm);
          if (names.length === 0) continue;
          finding.list = { names, order: rule.list.order };
          finding.detail = { protocol: "tls" };
        } else {
          const { names, modifier } = splitSshAlgorithmList(algorithm);
          if (names.length === 0) continue;
          finding.list = { names, order: rule.list.order };
          finding.detail = { protocol: "ssh" };
          if (modifier === "+" || modifier === "-") {
            finding.forceUnknown = true;
            finding.detail.note =
              modifier === "+"
                ? "The list is appended to the OpenSSH defaults, which depend on its version, so the preferred algorithm is not in this file."
                : "The list removes algorithms from the OpenSSH defaults, which depend on its version, so what remains is not in this file.";
          }
        }
      }
      findings.push(finding);
    }
  }
  return findings;
}
