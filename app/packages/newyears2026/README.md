# Infrawrench × Ombud New Year’s giveaway

This TypeScript Worker serves [the giveaway](https://newyears2026.infrawrench.com) and its [rules](https://newyears2026.infrawrench.com/rules). Entries open at publication. They close at 00:00 UTC on January 7, 2027, so the last day to enter is January 6. The draw is scheduled for 16:00 UTC on January 7.

## Running it

Use Node 24 and the repository’s pnpm version. From this directory, run `pnpm dev` and open `http://127.0.0.1:8976`. Local D1 state stays in `.wrangler`. The local form can submit to that local database. The real WorkOS handoff is restricted to the published origin. `pnpm test` exercises it with fake service bindings and an isolated SQLite copy of the migration. There is no sign-in bypass or client clock override.

Use `pnpm typecheck`, `pnpm test` and `pnpm build`. The build produces `dist` with local fonts and their licenses, the JavaScript client and SVG artwork. Regenerate the committed social preview with `node scripts/social.mjs` and librsvg if the artwork changes.

## Authentication and activity

- WorkOS sign-in uses the existing Infrawrench sign-in flow and a fixed local return path. Only the Infrawrench host reads its session cookie. The Worker asks the app service for the signed-in user and exchanges a single-use, 60-second proof for a separate HTTP-only giveaway cookie. The challenge requires an account and explicit approval to start counting.
- Linking a web client submits a single-use code to its host. Browser cookies are host-only. Two paths on the existing hosts, `app.infrawrench.com/_iw/newyears2026/*` and `ombud.io/_iw/newyears2026/*`, go to this Worker. Do not route the whole product through the giveaway. App authentication uses private service bindings to `infrawrench-pog-web` and `infrawrench-git`.
- The optional web client in `../analytics/src/giveaway.ts` loads only after the participant links the site. It does not depend on accepting analytics cookies. Desktop v3 sends its existing session to the Infrawrench host and keeps its challenge device token in memory. Closing the counter stops that client. Joining again with the same verified email restores elapsed time.
- Each signed-in client reports activity roughly every ten seconds. The first signal, a resume and gaps over 30 seconds earn no time. Elapsed time comes from the server. A shared SQL cursor caps total time at 1,800 seconds across all clients. The server never asks for input values or page contents.
- A free entry also stores the submitting request's `CF-Connecting-IP` and its user agent (first 512 characters) on the `entries` row, to review automated and duplicate entries. Activity entries leave both empty. The rules disclose this, and the erase script clears them with the row.
- Requests whose user agent names Claude or ChatGPT (ClaudeBot, Claude-User, Claude-SearchBot, Claude-Agent, GPTBot, ChatGPT-User, OAI-SearchBot, OAI-AdsBot), or that carry ChatGPT's `Signature-Agent`, get a short Markdown page asking the person to open the site in their own browser. It says nothing about the giveaway or the prize: 200 for a page, 403 for anything else, on every route. An agent driving the person's own browser is indistinguishable from it and is not caught.
- Both entry methods use the same unique participant key and one pool. The alternative form needs no login. Duplicate submissions cannot change feedback or add another ticket. A confirmation acknowledges submission and is never a login credential. Entrants must own their email and respect the one-person limit. Verify eligibility before fulfilment.

## Deployment

The New Year’s giveaway workflow checks pushes and pull requests and deploys on manual dispatch from main. To deploy locally, apply the schema with `pnpm exec wrangler d1 migrations apply DB --remote` before `pnpm exec wrangler deploy`. The custom hostname and narrow routes are in `wrangler.jsonc`. Deploy Infrawrench web and Ombud with the opt-in client and keep both services on the same Cloudflare account. Check `/api/status`, `/rules` and the sign-in handoff. Use local fixtures for entry tests. Do not submit synthetic production entries.

## Operator access

The D1 database is private. There is no public route for listing entrants, feedback or winners. Keep operator output private. Feedback is untrusted text. Inspect it as plain text and keep it separate from winner selection.

```sh
pnpm exec wrangler d1 execute DB --remote --command "SELECT route, count(*) FROM entries GROUP BY route"
pnpm exec wrangler d1 execute DB --remote --command "SELECT message FROM feedback ORDER BY id"
pnpm exec wrangler d1 execute DB --remote --command "SELECT user_agent, count(*) FROM entries WHERE route='free' GROUP BY user_agent"
```

Run `pnpm draw --remote` at or after the scheduled draw. The CLI checks the UTC cutoff on the operator machine and in D1. It takes all unique receipts in sorted order, hashes that list, and atomically stores a single random seed and pool fingerprint. Ranking receipts by HMAC-SHA-256 with that seed gives a reproducible winner and ordered reserves. Reruns reuse the existing draw and refuse a changed pool. Store the audit with restricted access. Read only the selected contact using a private D1 query for the selected receipt. Notify them separately. Allow seven days to reply, then proceed through the stored reserves only if needed. The CLI sends nothing, makes no payment and buys no gift.

Run `pnpm erase --remote` on April 7, 2027 to clear the entry, account, activity and rate-limit records. Retain any separate prize records only as necessary. Keep the rules and closed page available. Once the browser opt-in cookies have expired, the two product routes and the activity clients can be retired.
