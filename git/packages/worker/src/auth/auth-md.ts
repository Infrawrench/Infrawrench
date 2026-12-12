/**
 * `GET /auth.md`: the Ombud agent onboarding and migration guide.
 *
 * Served directly from ombud.io as `text/markdown; charset=utf-8` so any
 * coding agent prompted with "read their /auth.md" can create a temporary
 * claimable organisation or temporary user account, migrate repositories
 * (and CI) over HTTPS + REST API, and hand the human a claim link and code.
 */
import {
  CLAIM_PATH,
  FORGE_LIMITS,
  FREE_CI_VCPU_MINUTES_PER_MONTH,
  SHORT_USERNAME_MAX_LENGTH,
} from "@infrawrench/git-contract";
import { siteOrigin, type Env } from "../env";
import { TEMPORARY_ACCOUNT_TTL_DAYS, TEMPORARY_CREATIONS_PER_IP_PER_HOUR } from "../db/temporary";

const GIB = 1024 ** 3;

export const authMarkdown = (origin: string): string => {
  const base = origin.replace(/\/+$/, "");
  const host = base.replace(/^https?:\/\//, "");
  const orgPrivate = FORGE_LIMITS.free.privateRepositories ?? 10;
  const orgStorageGib = Math.round(FORGE_LIMITS.free.privateStorageBytes / GIB);
  const userPrivate = FORGE_LIMITS.personal.privateRepositories ?? 5;
  const userStorageGib = Math.round(FORGE_LIMITS.personal.privateStorageBytes / GIB);
  const minFreeSlug = SHORT_USERNAME_MAX_LENGTH + 1;

  return `# Ombud agent authentication and temporary accounts

Ombud (${base}) is a Git forge by Infrawrench with versioned branch review pages,
sandboxed CI, secret files, and one-click hosting. This document explains how an
agent can create a **temporary organisation** or **temporary user** without a
human signing up first, migrate repositories (including CI), and hand ownership
to the user with a claim link.

## If your user already has an Ombud account

Do not create a temporary account unless the user asked for one. Connect to the
hosted MCP server at \`${base}/mcp\` and let your user sign in with OAuth:

\`\`\`sh
claude mcp add --transport http infrawrench-git ${base}/mcp
\`\`\`

Full agent skill: https://docs.ombud.io/skills/infrawrench-git.md

## What you get (and the 7-day clock)

Temporary organisations and temporary users are real Ombud accounts on the free
tier with no card required:

- **Temporary organisation**: free non-OG namespace (${minFreeSlug}+ characters,
  renamable after claiming), unlimited public repositories, ${orgPrivate} private
  repositories (${orgStorageGib} GiB), and ${FREE_CI_VCPU_MINUTES_PER_MONTH} vCPU-minutes/month of free CI.
- **Temporary user**: free non-OG username (${minFreeSlug}+ characters, renamable
  after claiming), unlimited public repositories, ${userPrivate} private
  repositories (${userStorageGib} GiB), and ${FREE_CI_VCPU_MINUTES_PER_MONTH} vCPU-minutes/month of free CI
  through an attached free personal workspace.
- **Deleted after ${TEMPORARY_ACCOUNT_TTL_DAYS} days unless claimed**: every
  unclaimed temporary organisation or user and all of its repositories are
  deleted automatically after ${TEMPORARY_ACCOUNT_TTL_DAYS} days.
- **Zero AI spend while unclaimed**: Ombud's built-in review/chat AI agents will
  not run until a human claims the account.
- **Rate limit**: ${TEMPORARY_CREATIONS_PER_IP_PER_HOUR} temporary accounts/organisations per hour per IP.

Always tell your user about the ${TEMPORARY_ACCOUNT_TTL_DAYS}-day deadline and give them
both \`claimUrl\` and \`claimCode\`.

---

## Option A: Make a temporary organisation

Use this when migrating a GitHub organisation (including CI) or starting a team
namespace. Infrawrench CI is enabled automatically with
${FREE_CI_VCPU_MINUTES_PER_MONTH} vCPU-minutes/month free so workflows in
\`.infrawrench/ci/*.yml\` run as soon as you push.

\`\`\`sh
curl -fsS -X POST ${base}/api/temporary/orgs \\
  -H 'Content-Type: application/json' \\
  -d '{"name": "acme"}'
\`\`\`

Optional \`slug\`: pass a preferred namespace of **${minFreeSlug}+ characters**
(names of ${SHORT_USERNAME_MAX_LENGTH} characters or fewer require Pro). If you
omit \`slug\`, Ombud generates an available ${minFreeSlug}+ character slug from
\`name\` automatically (for example \`acme-a1b2c3\`). The owner can rename the
organisation anytime after claiming.

Response:

\`\`\`json
{
  "id": "...",
  "kind": "org",
  "namespace": "acme-a1b2c3",
  "username": null,
  "organizationId": "...",
  "displayName": "acme",
  "token": "iwg_...",
  "gitUsername": "acme-a1b2c3",
  "claimCode": "K7MP-2Q9X",
  "claimUrl": "${base}${CLAIM_PATH}?code=K7MP-2Q9X",
  "expiresAt": "2026-12-19T00:00:00.000Z",
  "ciEnabled": true,
  "limits": {
    "publicRepositories": "unlimited",
    "privateRepositories": ${orgPrivate},
    "privateStorageBytes": ${FORGE_LIMITS.free.privateStorageBytes},
    "ciFreeVcpuMinutesPerMonth": ${FREE_CI_VCPU_MINUTES_PER_MONTH}
  },
  "notice": "..."
}
\`\`\`

Store \`token\` (\`iwg_...\`), \`claimCode\`, and \`claimUrl\` immediately. \`token\` is
shown once and cannot be recovered.

---

## Option B: Make a temporary user

Use this when migrating a personal GitHub user account (including CI).

\`\`\`sh
curl -fsS -X POST ${base}/api/temporary/users \\
  -H 'Content-Type: application/json' \\
  -d '{"displayName": "Alice"}'
\`\`\`

Optional \`username\`: pass a preferred username of **${minFreeSlug}+ characters**
(usernames of ${SHORT_USERNAME_MAX_LENGTH} characters or fewer cost $50 once).
If omitted, Ombud generates an available ${minFreeSlug}+ character username.
A free personal CI workspace is attached automatically so CI runs as soon as
you push \`.infrawrench/ci/*.yml\`.

Response has the same shape as Option A, with \`"kind": "user"\` and
\`"username": "<namespace>"\`.

---

## Migrating repositories from GitHub

1. **Create each repository on Ombud** using \`Authorization: Bearer <token>\`:

\`\`\`sh
curl -fsS -X POST ${base}/api/repos \\
  -H "Authorization: Bearer <token>" \\
  -H 'Content-Type: application/json' \\
  -d '{
    "owner": "<namespace>",
    "name": "<repo-name>",
    "visibility": "public",
    "description": "Migrated from GitHub",
    "defaultBranch": "main"
  }'
\`\`\`

\`visibility\` is \`"public"\` or \`"private"\`. If you hit the free private
repository limit, either make non-sensitive repos public or tell the user they
can upgrade to Pro after claiming for unlimited private repositories.

2. **Push all branches and tags over HTTPS**:

\`\`\`sh
git clone --bare <github-repo-url> "/tmp/migrate-<repo-name>.git"
cd "/tmp/migrate-<repo-name>.git"
git push --all "https://<gitUsername>:<token>@${host}/<namespace>/<repo-name>.git"
git push --tags "https://<gitUsername>:<token>@${host}/<namespace>/<repo-name>.git"
\`\`\`

Use \`--all\` and \`--tags\` rather than \`--mirror\` so GitHub's read-only
\`refs/pull/*\` refs are not rejected. Never log, print, or commit \`<token>\`.
Remove the temporary bare clone when done.

3. **Migrate CI (GitHub Actions to Infrawrench CI)** when requested:

Read the Infrawrench CI migration guide before converting workflows:
https://infrawrench.com/skills/migrate-github-actions/SKILL.md

Convert \`.github/workflows/*.yml\` into \`.infrawrench/ci/*.yml\`, commit them to
the default branch (or a migration branch), and push to Ombud. CI runs
automatically on push using the included ${FREE_CI_VCPU_MINUTES_PER_MONTH} vCPU-minutes/month
free allowance. Check CI status and runs via:

\`\`\`sh
curl -fsS "${base}/api/repos/<namespace>/<repo-name>/ci/runs" \\
  -H "Authorization: Bearer <token>"
\`\`\`

---

## Optional: Two-way GitHub sync (do not block on this while migrating)

Do **not** stop or wait for the user to set up two-way GitHub sync while you are
creating repositories, pushing branches/tags, or migrating CI. Finish all
migration work first.

Once you are done, give the user **one URL** to turn on two-way GitHub sync for
every repository you migrated in one click:

- **For a temporary org or temporary user** (recommended: claim + two-way sync
  in one flow): append \`&source=<github-org-or-user>\` to \`claimUrl\`:
  \`\`\`
  ${base}${CLAIM_PATH}?code=<claimCode>&source=<github-org-or-user>
  \`\`\`
  Right after the user clicks Claim, the claim page offers a one-click checklist
  to connect GitHub and enable two-way sync for all migrated repositories.
- **For any existing or already-claimed namespace**:
  \`\`\`
  ${base}/settings/github?namespace=<namespace>&source=<github-org-or-user>
  \`\`\`

---

## Handing the account to your user

Show your user **both** \`claimUrl\` (with \`&source=<github-org-or-user>\` so they
can optionally turn on two-way GitHub sync right on the claim page) and
\`claimCode\` in your final message, along with the expiration time (\`expiresAt\`).
For example:

> I migrated your repositories to ${base}/<namespace>.
> Open <claimUrl>&source=<github-org-or-user> (or go to ${base}${CLAIM_PATH} and
> enter code \`<claimCode>\`) and sign in to claim it and optionally turn on
> two-way GitHub sync for all migrated repos. Unclaimed temporary accounts are
> deleted after ${TEMPORARY_ACCOUNT_TTL_DAYS} days. Once claimed, you can rename
> it anytime in Settings.

What happens on claim:
- **Keep as a new organisation or adopt as personal account**: for a temporary
  organisation, the signed-in user becomes the sole owner (with optional
  rename). For a temporary user, if the user does not have an Ombud username
  yet, they adopt the namespace and personal CI workspace.
- **Merge into an existing organisation or personal account**: on the claim
  page, the signed-in user can also choose to merge any temporary organisation
  or temporary user directly into their existing personal account or into any
  existing Ombud organisation they have write/admin access to (disambiguating
  any repository name collisions and moving CI settings/history along).
- In all cases, the temporary migration token is revoked immediately on claim.

To check whether the user has claimed it (before the token is revoked):

\`\`\`sh
curl -fsS "${base}/api/temporary/status" \\
  -H "Authorization: Bearer <token>"
\`\`\`

(A \`401\` after giving the user the link typically means they already claimed it
and the temporary migration token was revoked.)
`;
};

export const handleAuthMd = (request: Request, env: Env): Response => {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method Not Allowed\n", {
      status: 405,
      headers: {
        "content-type": "text/plain; charset=utf-8",
        allow: "GET, HEAD",
      },
    });
  }
  const body = authMarkdown(siteOrigin(env));
  return new Response(request.method === "HEAD" ? null : body, {
    status: 200,
    headers: {
      "content-type": "text/markdown; charset=utf-8",
      "cache-control": "public, max-age=300",
      "access-control-allow-origin": "*",
    },
  });
};
