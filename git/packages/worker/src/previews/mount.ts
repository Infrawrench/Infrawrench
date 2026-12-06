/**
 * What `src/index.ts` wires for HTML previews (`route.ts`): credentials,
 * access and repositories as uploaded files have them (`uploads/mount.ts`),
 * the documents in `OBJECTS`.
 */
import type { Env } from "../env";
import type { Ctx } from "../http/router";
import { uploadsDirectory } from "../uploads/mount";
import { servePreview } from "./route";
import type { PreviewBucket } from "./store";

export const previewFileFetch = (request: Request, env: Env, ctx: Ctx): Promise<Response> =>
  servePreview(request, {
    directory: uploadsDirectory(env, ctx),
    bucket: env.OBJECTS as unknown as PreviewBucket,
  });
