/** Secret files (`/api/repos/:owner/:repo/secrets`): the store in `secrets-data.ts`. */
import { defineMockHandlers, notFound, ok } from "../define";
import { accessTo, currentUser, findRepository, gitOf, requireUser } from "../db";
import { buildHunks, diffLines } from "../diff";
import { resolveRef } from "../git";
import {
  addCiLend,
  addReader,
  administratorsOf,
  canReadSecrets,
  ciLendsOf,
  committedText,
  MAX_CI_LENDS,
  purge,
  readersOf,
  removeCiLend,
  removeReader,
  requireAdministrator,
  requireSecretReader,
  reveal,
} from "../secrets-data";

const base64 = (text: string): string => {
  let binary = "";
  for (const byte of new TextEncoder().encode(text)) binary += String.fromCharCode(byte);
  return btoa(binary);
};

export default defineMockHandlers({
  secrets: {
    access: ({ params }) => {
      const repo = findRepository(params.owner, params.repo);
      if (canReadSecrets(repo)) return { access: "read" };
      const level = accessTo(repo);
      const writes =
        currentUser() !== null && !repo.archived && (level === "write" || level === "admin");
      return { access: writes ? "write" : "none" };
    },
    resolve: ({ params, payload }) => {
      const repo = findRepository(params.owner, params.repo);
      requireUser();
      requireSecretReader(repo);
      const fx = gitOf(repo);
      const commitOid = resolveRef(fx, payload.commit).commitOid;
      return {
        commitOid,
        files: payload.paths.map((path) => {
          const file = reveal(repo, path, committedText(fx, commitOid, path));
          return {
            path,
            mode: file.mode,
            content: file.content === null ? null : base64(file.content),
            purged: file.purged,
            missing: file.missing,
          };
        }),
      };
    },
    diff: ({ params, query }) => {
      const repo = findRepository(params.owner, params.repo);
      requireUser();
      requireSecretReader(repo);
      const fx = gitOf(repo);
      const baseOid = resolveRef(fx, query.base).commitOid;
      const headOid = resolveRef(fx, query.head).commitOid;
      const before = reveal(repo, query.path, committedText(fx, baseOid, query.path));
      const after = reveal(repo, query.path, committedText(fx, headOid, query.path));
      if (before.mode === null && after.mode === null) {
        throw notFound("There is no secret file at that path");
      }
      return {
        path: query.path,
        baseOid,
        headOid,
        hunks: buildHunks(diffLines(before.content ?? "", after.content ?? ""), 3),
        truncated: false,
      };
    },
    readers: ({ params }) => {
      const repo = findRepository(params.owner, params.repo);
      requireUser();
      requireAdministrator(repo);
      return {
        readers: readersOf(repo).map((item) => ({
          user: item.user,
          addedBy: item.addedBy,
          addedAt: item.addedAt,
        })),
        administrators: administratorsOf(repo),
      };
    },
    addReader: ({ params }) => {
      const repo = findRepository(params.owner, params.repo);
      requireUser();
      requireAdministrator(repo);
      addReader(repo, params.username);
      return ok;
    },
    removeReader: ({ params }) => {
      const repo = findRepository(params.owner, params.repo);
      requireUser();
      requireAdministrator(repo);
      removeReader(repo, params.username);
      return ok;
    },
    ciLends: ({ params }) => {
      const repo = findRepository(params.owner, params.repo);
      requireUser();
      requireAdministrator(repo);
      return { lends: [...ciLendsOf(repo)], limit: MAX_CI_LENDS };
    },
    addCiLend: ({ params, payload }) => {
      const repo = findRepository(params.owner, params.repo);
      requireUser();
      requireAdministrator(repo);
      return addCiLend(repo, payload.pattern);
    },
    removeCiLend: ({ params }) => {
      const repo = findRepository(params.owner, params.repo);
      requireUser();
      requireAdministrator(repo);
      removeCiLend(repo, params.id);
      return ok;
    },
    purge: ({ params, payload }) => {
      const repo = findRepository(params.owner, params.repo);
      requireUser();
      requireAdministrator(repo);
      const fx = gitOf(repo);
      const commitOid = resolveRef(fx, payload.commit).commitOid;
      return { purged: purge(repo, payload.path, committedText(fx, commitOid, payload.path)) };
    },
  },
});
