import type { CryptoLanguage } from "../languages";
import { rule, type CryptoRule } from "../rule-types";

/**
 * Server and client configuration that picks key exchange groups or SSH
 * algorithms. The keyword is the file format's own, so there is no import.
 * Each captures a whole preference list, classified as one asset: for these
 * formats the first entry is the one preferred, so hybrid first is `hybrid`
 * and hybrid further down is still `vulnerable` (with `hybridOffered`).
 */
const SSH: readonly CryptoLanguage[] = ["sshconfig", "config", "shell", "dockerfile", "yaml"];
const CONFIG: readonly CryptoLanguage[] = ["config"];

const KEYWORD = { builtin: true, anchor: "any" } as const;
const TLS_GROUPS = { list: { kind: "tls-groups", order: "ordered" } } as const;
const SSH_ALGORITHMS = { list: { kind: "ssh-algorithms", order: "ordered" } } as const;

/** An sshd or ssh algorithm list, with its optional `+`, `-` or `^` modifier. */
const SSH_LIST = /[ \t=]+["']?([+^-]?[\w@.,*-]{1,600})/.source;

export const CONFIG_RULES: readonly CryptoRule[] = [
  rule(
    "ssh.kex-algorithms",
    "SSH key exchange methods set with KexAlgorithms",
    SSH,
    [],
    new RegExp(/\bKexAlgorithms/.source + SSH_LIST),
    "$1",
    "key-exchange",
    { ...KEYWORD, ...SSH_ALGORITHMS },
  ),
  rule(
    "ssh.host-key-algorithms",
    "SSH host key algorithms set with HostKeyAlgorithms",
    SSH,
    [],
    new RegExp(/\bHostKeyAlgorithms/.source + SSH_LIST),
    "$1",
    "ssh-host-key",
    { ...KEYWORD, ...SSH_ALGORITHMS },
  ),
  rule(
    "ssh.pubkey-accepted-algorithms",
    "SSH user key algorithms set with PubkeyAcceptedAlgorithms",
    SSH,
    [],
    new RegExp(/\bPubkeyAccepted(?:Algorithms|KeyTypes)/.source + SSH_LIST),
    "$1",
    "ssh-user-key",
    { ...KEYWORD, ...SSH_ALGORITHMS },
  ),
  rule(
    "ssh.host-key-file",
    "SSH host key named in sshd_config",
    ["sshconfig"],
    [],
    /\bHostKey[ \t]+\S{0,200}?ssh_host_(rsa|ecdsa|ed25519|dsa)_key\b/,
    "$1",
    "ssh-host-key",
    KEYWORD,
  ),
  rule(
    "nginx.ssl-ecdh-curve",
    "TLS key exchange groups set with nginx ssl_ecdh_curve",
    ["config", "yaml"],
    [],
    /\bssl[_-]ecdh[_-]curve["']?[ \t:=]+["']?([\w:.-]{1,300})/,
    "$1",
    "key-exchange",
    { ...KEYWORD, ...TLS_GROUPS },
  ),
  rule(
    "apache.ssl-openssl-conf-cmd",
    "TLS key exchange groups set with Apache SSLOpenSSLConfCmd",
    CONFIG,
    [],
    /\bSSLOpenSSLConfCmd[ \t]+(?:Groups|Curves)[ \t]+["']?([\w:.-]{1,300})/,
    "$1",
    "key-exchange",
    { ...KEYWORD, ...TLS_GROUPS },
  ),
  rule(
    "haproxy.default-curves",
    "TLS key exchange groups set with HAProxy ssl-default-bind-curves",
    CONFIG,
    [],
    /\bssl-default-(?:bind|server)-curves[ \t]+([\w:.-]{1,300})/,
    "$1",
    "key-exchange",
    { ...KEYWORD, ...TLS_GROUPS },
  ),
  rule(
    "haproxy.bind-curves",
    "TLS key exchange groups set on an HAProxy bind or server line",
    CONFIG,
    [],
    /\b(?:bind|server)[ \t][^\n]{0,400}?[ \t]curves[ \t]+([\w:.-]{1,300})/,
    "$1",
    "key-exchange",
    { ...KEYWORD, ...TLS_GROUPS },
  ),
  rule(
    "envoy.ecdh-curves",
    "TLS key exchange groups set with Envoy ecdh_curves",
    ["yaml", "json"],
    [],
    /\becdh_curves["']?[ \t]*:[ \t]*(\[[^\]\n]{0,300}\]|(?:[ \t]*\r?\n[ \t]*-[ \t]*["']?[\w-]{1,40}["']?){1,16})/,
    "$1",
    "key-exchange",
    { ...KEYWORD, ...TLS_GROUPS },
  ),
  rule(
    "openssl.conf-groups",
    "TLS key exchange groups set in an OpenSSL configuration file",
    CONFIG,
    [],
    /(?:^|\n)[ \t]*(?:Groups|Curves)[ \t]*=[ \t]*([\w:.,?*\/ \t-]{1,300})/,
    "$1",
    "key-exchange",
    // `Groups =` is a plausible key in any INI file; only a list of real groups counts.
    { ...KEYWORD, ...TLS_GROUPS, skipUnrecognised: true },
  ),
  rule(
    "caddy.curves",
    "TLS key exchange groups set with Caddy curves",
    CONFIG,
    [],
    /(?:^|\n)[ \t]*curves[ \t]+([\w \t-]{1,300})/,
    "$1",
    "key-exchange",
    { ...KEYWORD, ...TLS_GROUPS, skipUnrecognised: true, paths: /(?:^|\/)Caddyfile$/ },
  ),
];
