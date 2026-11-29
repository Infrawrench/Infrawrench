/**
 * The mock's secret files: what is committed (pointers and skeletons, in
 * the formats of client-core's `git-secret-files.ts`) and what the store
 * holds for them. `seedSecretFiles` writes the commits into a repository's
 * history; `secrets-data.ts` answers for the store. The ids are made up:
 * the mock never computes an HMAC, it only needs them distinct.
 *
 * `acme/billing-events` has both kinds on `main`, changed once after they
 * were added (so the history has two versions to purge), and
 * `config/rotate-ledger-key`, a branch from the first of those commits whose
 * page conflicts with `main` on both secret files. `acme/status-page`
 * (public and archived) has the same first commit, for a reader who may not
 * read them.
 */
import type { UserRef } from "@infrawrench/git-contract";
import { commitTexts } from "./git-write";
import type { GitFixture } from "./git";

/** A made-up id: one byte, sixty-four times over in hex. */
const id = (byte: number): string => byte.toString(16).padStart(2, "0").repeat(32);

const pointer = (of: string): string => `infrawrench-secret 1\nid ${of}\n`;
const token = (of: string): string => `"iwsecret:1:${of}"`;

export const SECRET_ENV = "secrets/production.env";
export const SECRET_YAML = "config/ledger.yaml";
export const SECRET_PAGE_BRANCH = "config/rotate-ledger-key";

const ATTRIBUTES = `${SECRET_ENV} filter=iwsecret diff=iwsecret merge=iwsecret
${SECRET_YAML} filter=iwsecret diff=iwsecret merge=iwsecret
`;

const ENV = { first: id(0xa1), second: id(0xa2), rotated: id(0xa3) } as const;
const VALUE = {
  host: id(0xb1),
  port: id(0xb2),
  user: id(0xb3),
  password: id(0xb4),
  newPassword: id(0xb5),
  webhook: id(0xb6),
  rotatedPassword: id(0xb7),
} as const;

const ledgerYaml = (password: string, webhook: boolean): string =>
  [
    "# Where the ledger writes, per environment.",
    "database:",
    `  host: ${token(VALUE.host)}`,
    `  port: ${token(VALUE.port)}`,
    `  user: ${token(VALUE.user)}`,
    `  password: ${token(password)}`,
    "retries: 5",
    ...(webhook ? ["alerts:", `  webhook: ${token(VALUE.webhook)}`] : []),
    "",
  ].join("\n");

/**
 * What the store holds: a whole file's contents, or a value's raw span
 * exactly as it was cleaned (quotes included). Example values only.
 */
export const SECRET_STORE: Readonly<Record<string, string>> = {
  [ENV.first]:
    "DATABASE_URL=postgres://ledger:example-password-1@ledger-db.internal:5432/ledger\nLEDGER_SIGNING_KEY=example-signing-key-1\n",
  [ENV.second]:
    "DATABASE_URL=postgres://ledger:example-password-2@ledger-db.internal:5432/ledger\nLEDGER_SIGNING_KEY=example-signing-key-1\nMETRICS_TOKEN=example-metrics-token\n",
  [ENV.rotated]:
    "DATABASE_URL=postgres://ledger:example-password-1@ledger-db.internal:5432/ledger\nLEDGER_SIGNING_KEY=example-signing-key-2\n",
  [VALUE.host]: "ledger-db.internal",
  [VALUE.port]: "5432",
  [VALUE.user]: "ledger",
  [VALUE.password]: '"example-password-1"',
  [VALUE.newPassword]: '"example-password-2"',
  [VALUE.webhook]: "https://hooks.example.com/ledger",
  [VALUE.rotatedPassword]: '"example-password-3"',
};

/** Writes the secret file commits into `fx`. With `branch`, also the branch that conflicts. */
export function seedSecretFiles(
  fx: GitFixture,
  who: { readonly added: UserRef; readonly rotated: UserRef },
  options: { readonly onMain: "both" | "first"; readonly branch: boolean },
): void {
  const main = fx.branches[fx.defaultBranch]!;
  const added = commitTexts(
    fx,
    main,
    {
      ".gitattributes": ATTRIBUTES,
      [SECRET_ENV]: pointer(ENV.first),
      [SECRET_YAML]: ledgerYaml(VALUE.password, false),
    },
    "Keep the ledger's credentials in secret files",
    who.added,
  );
  fx.branches[fx.defaultBranch] = added;
  if (options.onMain === "both") {
    fx.branches[fx.defaultBranch] = commitTexts(
      fx,
      added,
      {
        [SECRET_ENV]: pointer(ENV.second),
        [SECRET_YAML]: ledgerYaml(VALUE.newPassword, true),
      },
      "Rotate the ledger's database password and add the alert webhook",
      who.added,
    );
  }
  if (options.branch) {
    fx.branches[SECRET_PAGE_BRANCH] = commitTexts(
      fx,
      added,
      {
        [SECRET_ENV]: pointer(ENV.rotated),
        [SECRET_YAML]: ledgerYaml(VALUE.rotatedPassword, false),
      },
      "Rotate the ledger's signing key",
      who.rotated,
    );
  }
}
