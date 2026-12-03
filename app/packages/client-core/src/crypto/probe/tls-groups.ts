/**
 * TLS named groups by code point, from the IANA "TLS Supported Groups"
 * registry. The three ML-KEM hybrids are RFC 10024; the pure ML-KEM groups
 * are draft-ietf-tls-mlkem. Names are the registry's spelling, which is what
 * a probe result stores.
 */
export const TLS_NAMED_GROUPS = {
  secp256r1: 0x0017,
  secp384r1: 0x0018,
  secp521r1: 0x0019,
  x25519: 0x001d,
  x448: 0x001e,
  ffdhe2048: 0x0100,
  ffdhe3072: 0x0101,
  ffdhe4096: 0x0102,
  ffdhe6144: 0x0103,
  ffdhe8192: 0x0104,
  MLKEM512: 0x0200,
  MLKEM768: 0x0201,
  MLKEM1024: 0x0202,
  SecP256r1MLKEM512: 0x11e9,
  MLKEM512X25519: 0x11ea,
  SecP256r1MLKEM768: 0x11eb,
  X25519MLKEM768: 0x11ec,
  SecP384r1MLKEM1024: 0x11ed,
  curveSM2MLKEM768: 0x11ee,
  MLKEM1024X448: 0x11ef,
  X25519Kyber768Draft00: 0x6399,
  SecP256r1Kyber768Draft00: 0x639a,
} as const;

export type TlsNamedGroup = keyof typeof TLS_NAMED_GROUPS;

const NAME_BY_CODE: ReadonlyMap<number, TlsNamedGroup> = new Map(
  (Object.entries(TLS_NAMED_GROUPS) as [TlsNamedGroup, number][]).map(([name, code]) => [
    code,
    name,
  ]),
);

/** What TLS stacks call a group the registry spells differently. */
const ALIASES: Readonly<Record<string, TlsNamedGroup>> = {
  prime256v1: "secp256r1",
  "p-256": "secp256r1",
  p256: "secp256r1",
  "p-384": "secp384r1",
  p384: "secp384r1",
  "p-521": "secp521r1",
  p521: "secp521r1",
  curve25519: "x25519",
  curve448: "x448",
};

const NAME_BY_LOWER: ReadonlyMap<string, TlsNamedGroup> = new Map(
  (Object.keys(TLS_NAMED_GROUPS) as TlsNamedGroup[]).map((name) => [name.toLowerCase(), name]),
);

/** The registry's name for a code point, or `0x…` for one the table does not hold. */
export function tlsGroupName(code: number): string {
  return NAME_BY_CODE.get(code) ?? `0x${code.toString(16).padStart(4, "0")}`;
}

/**
 * The registry's spelling of a group a TLS stack named (`X25519`,
 * `prime256v1`, `P-384`), or the name unchanged when nothing matches.
 */
export function canonicalTlsGroupName(name: string): string {
  const lower = name.trim().toLowerCase();
  return NAME_BY_LOWER.get(lower) ?? ALIASES[lower] ?? name.trim();
}

/** The code point of a group by any spelling {@link canonicalTlsGroupName} reads. */
export function tlsGroupCode(name: string): number | undefined {
  const canonical = canonicalTlsGroupName(name);
  return (TLS_NAMED_GROUPS as Readonly<Record<string, number>>)[canonical];
}

/** The hybrid groups a probe asks for, the IANA-recommended one first. */
export const TLS_PROBE_HYBRID_GROUPS = [
  "X25519MLKEM768",
  "SecP256r1MLKEM768",
  "SecP384r1MLKEM1024",
] as const satisfies readonly TlsNamedGroup[];

/** The pure post-quantum groups a probe asks for. */
export const TLS_PROBE_PQ_GROUPS = [
  "MLKEM1024",
  "MLKEM768",
] as const satisfies readonly TlsNamedGroup[];
