/**
 * The HTML documents `preview` trace entries show (contract `previews.ts`):
 * keeping one, and giving it back to a frame on a branch page.
 *
 * **Stored** at `repos/<repository id>/previews/<name>` in `OBJECTS`, under
 * the repository's own prefix, so deleting the repository deletes them with
 * its packs and uploads. `name` is 32 random hex digits and `.html`. What is
 * kept has been masked by whoever wrote it (`api/handlers/traces.ts`).
 *
 * **Served** as a document somebody else wrote, which is what it is. The
 * rules, and what each is for:
 *
 * - **Only into a frame of this site's own pages.** The answer is HTML only
 *   to a request that says it is a frame's (`Sec-Fetch-Dest: iframe`) asked
 *   for by this origin (`Sec-Fetch-Site: same-origin`). Everything else (the
 *   address typed into a tab, a link, `curl`, a browser too old to say) gets
 *   the same bytes as plain text. A document drawn as a page under this
 *   site's address could ask for a password and be believed; one that is
 *   never a page cannot.
 * - **An origin of its own.** `sandbox` in the policy gives it an opaque
 *   origin whatever the frame's own attribute says: it reads no cookie and
 *   nothing of the page around it, opens no window, moves no other frame and
 *   submits no form.
 * - **No network.** `default-src 'none'` with only inline styles, and `data:`
 *   and `blob:` pictures, media and fonts: nothing is fetched, so nothing
 *   about the reader reaches anyone, which is the rule the image proxy keeps
 *   for pictures (`images/proxy.ts`). The page's own `frame-src` names this
 *   route alone, so the frame cannot be sent anywhere else either.
 * - **Scripts only when the reader asks.** As it is, the document runs
 *   nothing. `?run=1` is the same document with inline scripts allowed, still
 *   with no network and no origin; the page asks for it when the reader
 *   presses its button, so a script that spins costs nobody who did not ask.
 * - **The site's theme in front of it.** A frame gets the document with one
 *   `<style>` added to its head (contract `preview-theme.ts`): the theme's
 *   variables for both colour schemes and the page's background, text and
 *   font. It is added as the document is served and never stored, so what is
 *   kept, and what anything but a frame reads, is the document as it was
 *   written, and a change to the theme reaches every document already
 *   recorded. It is a constant: nothing of the reader or the request is in
 *   it, and it changes nothing the policy allows.
 *
 * T3 Code shows an agent's page in the same kind of frame (an opaque origin,
 * never `allow-same-origin`), and `NOTES.md` ("Previews of a change") says
 * what this takes from it and where this is stricter, and why.
 *
 * Nothing in this file decides who may read: `route.ts` does, before it
 * calls in here.
 */
import {
  HTML_PREVIEW_RUN_QUERY,
  htmlPreviewPath,
  withPreviewTheme,
} from "@infrawrench/git-contract";

/** What this module needs of the bucket. `mount.ts` hands it `OBJECTS`. */
export interface PreviewBucket {
  put(
    key: string,
    value: string,
    options: {
      readonly httpMetadata: { readonly contentType: string };
      readonly customMetadata: Record<string, string>;
    },
  ): Promise<unknown>;
  head(key: string): Promise<{ readonly size: number } | null>;
  get(
    key: string,
  ): Promise<{ readonly size: number; readonly body: ReadableStream<Uint8Array> } | null>;
}

export const previewKey = (repositoryId: string, name: string): string =>
  `repos/${repositoryId}/previews/${name}`;

const hex = (bytes: Uint8Array): string =>
  [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");

/** A new document's name: 128 random bits and `.html`. */
export const newPreviewName = (): string =>
  `${hex(crypto.getRandomValues(new Uint8Array(16)))}.html`;

/**
 * Keeps a document under `repositoryId` and answers its path on this site.
 * `storedBy` is kept beside it, for finding who put it there; it is never
 * served.
 */
export const storeHtmlPreview = async (
  bucket: PreviewBucket,
  repositoryId: string,
  html: string,
  storedBy: string,
): Promise<string> => {
  const name = newPreviewName();
  await bucket.put(previewKey(repositoryId, name), html, {
    httpMetadata: { contentType: "text/html; charset=utf-8" },
    customMetadata: { storedBy },
  });
  return htmlPreviewPath(repositoryId, name);
};

const SHARED = [
  "default-src 'none'",
  "style-src 'unsafe-inline'",
  "img-src data: blob:",
  "media-src data: blob:",
  "font-src data:",
  "form-action 'none'",
  "base-uri 'none'",
  "frame-ancestors 'self'",
];

/** The policy a document is drawn under as it is: nothing runs. */
export const HTML_PREVIEW_STILL_POLICY = [...SHARED, "sandbox"].join("; ");

/** The policy when its reader asked for its scripts: inline ones run, with no network and no origin. */
export const HTML_PREVIEW_RUNNING_POLICY = [
  ...SHARED,
  "script-src 'unsafe-inline'",
  "sandbox allow-scripts",
].join("; ");

/** What a document is answered with when it is not for a frame of this site: its source, inert. */
export const HTML_PREVIEW_SOURCE_POLICY = "default-src 'none'; sandbox; frame-ancestors 'none'";

/** Everything a browser could offer a document, refused. */
const NO_FEATURES = [
  "accelerometer",
  "autoplay",
  "camera",
  "clipboard-read",
  "clipboard-write",
  "display-capture",
  "encrypted-media",
  "fullscreen",
  "geolocation",
  "gyroscope",
  "magnetometer",
  "microphone",
  "midi",
  "payment",
  "picture-in-picture",
  "publickey-credentials-get",
  "screen-wake-lock",
  "usb",
  "xr-spatial-tracking",
]
  .map((feature) => `${feature}=()`)
  .join(", ");

/** Whether the request is a frame's, asked for by a page of this origin. */
export const isOwnFrame = (request: Request): boolean =>
  request.headers.get("sec-fetch-dest") === "iframe" &&
  request.headers.get("sec-fetch-site") === "same-origin";

/** Whether the reader asked for the document's scripts (`?run=1`, and nothing else). */
export const wantsScripts = (request: Request): boolean =>
  new URL(request.url).search === `?${HTML_PREVIEW_RUN_QUERY}`;

const plain = (status: number, body: string, extra: Record<string, string> = {}): Response =>
  new Response(`${body}\n`, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", ...extra },
  });

/**
 * A stored document as the answer to `GET` or `HEAD`: into a frame of this
 * site as HTML under the sandboxing policy, with the theme's sheet in its
 * head, and to anything else as its source, byte for byte. Kept by the
 * browser but by no shared cache, and apart for each way of asking (`Vary`),
 * since who may read it depends on who asks and what it is served as depends
 * on what asks.
 */
export const serveHtmlPreview = async (
  request: Request,
  bucket: PreviewBucket,
  repositoryId: string,
  name: string,
): Promise<Response> => {
  const key = previewKey(repositoryId, name);
  const stored = request.method === "HEAD" ? null : await bucket.get(key);
  const object = stored ?? (request.method === "HEAD" ? await bucket.head(key) : null);
  if (object === null) return plain(404, "Not Found");
  const framed = isOwnFrame(request);
  const headers: Record<string, string> = {
    "content-type": framed ? "text/html; charset=utf-8" : "text/plain; charset=utf-8",
    // A frame's answer is longer than what is stored by the theme's sheet; its length is the body's own.
    ...(framed ? {} : { "content-length": String(object.size) }),
    "cache-control": "private, max-age=3600",
    vary: "Sec-Fetch-Dest, Sec-Fetch-Site, Cookie, Authorization",
    "x-content-type-options": "nosniff",
    "content-security-policy": !framed
      ? HTML_PREVIEW_SOURCE_POLICY
      : wantsScripts(request)
        ? HTML_PREVIEW_RUNNING_POLICY
        : HTML_PREVIEW_STILL_POLICY,
    "cross-origin-resource-policy": "same-origin",
    "referrer-policy": "no-referrer",
    "permissions-policy": NO_FEATURES,
    // The one answer of this Worker a frame may hold, and only this site's own (`http/security-headers.ts`).
    ...(framed ? { "x-frame-options": "SAMEORIGIN" } : {}),
  };
  if (stored === null) return new Response(null, { status: 200, headers });
  // A document is at most `PREVIEW_LIMITS.htmlBytes`, so holding one whole to add the sheet is bounded.
  const body = framed ? withPreviewTheme(await new Response(stored.body).text()) : stored.body;
  return new Response(body, { status: 200, headers });
};
