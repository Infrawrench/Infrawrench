import type { CryptoLanguage } from "../languages";
import { rule, type CryptoRule } from "../rule-types";

/**
 * Commands that make keys, wherever a command line is written: scripts,
 * Dockerfiles, Makefiles and the YAML of a CI pipeline. A command has no
 * import, and it is as often quoted (`sh -c "openssl genrsa ..."`) as not,
 * so these match in strings too. A commented-out command still never fires.
 */
const SHELL: readonly CryptoLanguage[] = ["shell", "dockerfile", "makefile", "yaml"];

const COMMAND = { builtin: true, anchor: "any" } as const;

/** The rest of one command: up to the next separator, with continuations already joined. */
const ARGS = /[^\n;|&]{0,300}?/.source;

export const SHELL_RULES: readonly CryptoRule[] = [
  rule(
    "shell.openssl.genrsa",
    "RSA key generated with openssl genrsa",
    SHELL,
    [],
    new RegExp(/\bopenssl\s+genrsa\b/.source + `(?:${ARGS}[ \\t](\\d{3,5})(?=[\\s"';|&)]|$))?`),
    "RSA",
    "stored-key",
    { ...COMMAND, keySize: "$1" },
  ),
  rule(
    "shell.openssl.genpkey",
    "Key generated with openssl genpkey",
    SHELL,
    [],
    new RegExp(
      /\bopenssl\s+genpkey\b/.source +
        ARGS +
        /-algorithm[ \t]+["']?([\w-]+)/.source +
        `(?:${ARGS}rsa_keygen_bits:(\\d{3,5}))?`,
    ),
    "$1",
    "stored-key",
    { ...COMMAND, keySize: "$2" },
  ),
  rule(
    "shell.openssl.req-newkey",
    "Certificate request with a new key from openssl req",
    SHELL,
    [],
    new RegExp(
      /\bopenssl\s+req\b/.source +
        ARGS +
        /-newkey[ \t]+["']?(rsa|ec|ed25519|ed448|dsa|ml-?dsa-?(?:44|65|87))\b(?::(\d{3,5}))?/
          .source,
    ),
    "$1",
    "certificate",
    { ...COMMAND, keySize: "$2" },
  ),
  rule(
    "shell.openssl.ecparam",
    "Elliptic-curve key or parameters from openssl ecparam",
    SHELL,
    [],
    new RegExp(/\bopenssl\s+ecparam\b/.source + ARGS + /-name[ \t]+["']?([\w-]+)/.source),
    "EC",
    "stored-key",
    { ...COMMAND, curve: "$1" },
  ),
  rule(
    "shell.openssl.dhparam",
    "Diffie-Hellman parameters from openssl dhparam",
    SHELL,
    [],
    /\bopenssl\s+dhparam\b/,
    "DH",
    "key-exchange",
    COMMAND,
  ),
  rule(
    "shell.ssh-keygen",
    "SSH key generated with ssh-keygen",
    SHELL,
    [],
    new RegExp(
      /\bssh-keygen\b/.source +
        ARGS +
        /-t[ \t]*["']?(rsa|ecdsa-sk|ecdsa|ed25519-sk|ed25519|dsa|mldsa44-ed25519)\b/.source +
        `(?:${ARGS}-b[ \\t]*(\\d{3,5}))?`,
    ),
    "$1",
    "ssh-user-key",
    { ...COMMAND, keySize: "$2", confidence: "likely" },
  ),
  rule(
    "shell.keytool",
    "Key pair generated with keytool",
    SHELL,
    [],
    new RegExp(
      /\bkeytool\b/.source +
        ARGS +
        /-keyalg[ \t]+["']?([\w-]+)/.source +
        `(?:${ARGS}-keysize[ \\t]+(\\d{3,5}))?`,
    ),
    "$1",
    "stored-key",
    { ...COMMAND, keySize: "$2" },
  ),
];
