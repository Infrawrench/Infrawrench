/**
 * Cloudflare Worker entrypoint for `registry.ombud.io` (Ombud's managed OCI
 * container registry backed by R2 + Postgres metadata).
 */
import type { ExecutionContext, Hyperdrive, R2Bucket } from "@cloudflare/workers-types/index";
import { and, eq, sql } from "drizzle-orm";
import { db } from "@infrawrench/server-core/db/client";
import {
  gitContainerImages,
  gitContainerManifests,
  gitContainerTags,
  gitNamespaces,
  gitRepositories,
} from "@infrawrench/server-core/db/schema";
import { withEdgeInvocation } from "@infrawrench/server-core/runtime/edge-invocation";
import {
  handleRegistryRequest,
  type RegistryAuthContext,
  type RegistryBlobStore,
  type RegistryMetadataStore,
} from "./handler";

export interface RegistryEnv {
  readonly REGISTRY: R2Bucket;
  readonly HYPERDRIVE: Hyperdrive;
  readonly REGISTRY_HOST?: string;
  readonly OMBUD_ORIGIN?: string;
  readonly GIT_JOB_TOKEN_KEY?: string;
  readonly ENCRYPTION_MASTER_KEY?: string;
}

function makeR2BlobStore(bucket: R2Bucket): RegistryBlobStore {
  const uploadPrefix = (id: string) => `_uploads/${id}/`;
  return {
    async headBlob(key) {
      const head = await bucket.head(key);
      if (!head) return null;
      return { size: head.size, contentType: head.httpMetadata?.contentType };
    },
    async getBlob(key) {
      const obj = await bucket.get(key);
      if (!obj) return null;
      return {
        body: obj.body as unknown as ReadableStream<Uint8Array>,
        size: obj.size,
        contentType: obj.httpMetadata?.contentType,
      };
    },
    async putBlob(key, data, contentType) {
      await bucket.put(key, data, contentType ? { httpMetadata: { contentType } } : undefined);
    },
    async deleteBlob(key) {
      await bucket.delete(key);
    },
    async appendUpload(uploadId, chunk) {
      const list = await bucket.list({ prefix: uploadPrefix(uploadId) });
      const seq = String(list.objects.length).padStart(6, "0");
      await bucket.put(`${uploadPrefix(uploadId)}${seq}`, chunk);
      const prevBytes = list.objects.reduce((sum, obj) => sum + obj.size, 0);
      return prevBytes + chunk.byteLength;
    },
    async finishUpload(uploadId) {
      const list = await bucket.list({ prefix: uploadPrefix(uploadId) });
      if (list.objects.length === 0) return null;
      const sorted = [...list.objects].sort((a, b) => a.key.localeCompare(b.key));
      const parts: Uint8Array[] = [];
      let total = 0;
      for (const obj of sorted) {
        const res = await bucket.get(obj.key);
        if (!res) continue;
        const buf = new Uint8Array(await res.arrayBuffer());
        parts.push(buf);
        total += buf.byteLength;
      }
      const combined = new Uint8Array(total);
      let offset = 0;
      for (const p of parts) {
        combined.set(p, offset);
        offset += p.byteLength;
      }
      await Promise.all(sorted.map((o) => bucket.delete(o.key)));
      return combined;
    },
    async cancelUpload(uploadId) {
      const list = await bucket.list({ prefix: uploadPrefix(uploadId) });
      await Promise.all(list.objects.map((o) => bucket.delete(o.key)));
    },
  };
}

function makePgMetadataStore(): RegistryMetadataStore {
  return {
    async recordManifest(params) {
      const nameLower = params.imageName.toLowerCase();
      let [image] = await db
        .select()
        .from(gitContainerImages)
        .where(
          and(
            eq(gitContainerImages.repositoryId, params.repositoryId),
            eq(gitContainerImages.nameLower, nameLower),
          ),
        )
        .limit(1);

      if (!image) {
        const [inserted] = await db
          .insert(gitContainerImages)
          .values({
            id: crypto.randomUUID(),
            repositoryId: params.repositoryId,
            name: params.imageName,
            nameLower,
            totalBytes: params.sizeBytes + params.totalLayerBytes,
          })
          .returning();
        image = inserted!;
      }

      const [manifest] = await db
        .insert(gitContainerManifests)
        .values({
          id: crypto.randomUUID(),
          imageId: image.id,
          digest: params.digest,
          mediaType: params.mediaType,
          sizeBytes: params.sizeBytes,
          totalLayerBytes: params.totalLayerBytes,
          r2Key: params.r2Key,
          platforms: [...params.platforms],
          pushedByUserId: params.userId,
        })
        .onConflictDoUpdate({
          target: [gitContainerManifests.imageId, gitContainerManifests.digest],
          set: {
            mediaType: params.mediaType,
            sizeBytes: params.sizeBytes,
            totalLayerBytes: params.totalLayerBytes,
            platforms: [...params.platforms],
          },
        })
        .returning();

      if (!params.reference.startsWith("sha256:")) {
        await db
          .insert(gitContainerTags)
          .values({
            id: crypto.randomUUID(),
            imageId: image.id,
            tag: params.reference,
            manifestId: manifest!.id,
            digest: params.digest,
            updatedAt: new Date(),
          })
          .onConflictDoUpdate({
            target: [gitContainerTags.imageId, gitContainerTags.tag],
            set: {
              manifestId: manifest!.id,
              digest: params.digest,
              updatedAt: new Date(),
            },
          });
      }

      // Recompute total image storage bytes for accurate hourly R2 billing
      const [sumRow] = await db
        .select({
          total: sql<number>`coalesce(sum(${gitContainerManifests.sizeBytes} + ${gitContainerManifests.totalLayerBytes}), 0)::bigint`,
        })
        .from(gitContainerManifests)
        .where(eq(gitContainerManifests.imageId, image.id));

      await db
        .update(gitContainerImages)
        .set({ totalBytes: Number(sumRow?.total ?? 0), updatedAt: new Date() })
        .where(eq(gitContainerImages.id, image.id));
    },

    async listTags(repositoryId, imageName) {
      const rows = await db
        .select({ tag: gitContainerTags.tag })
        .from(gitContainerTags)
        .innerJoin(gitContainerImages, eq(gitContainerImages.id, gitContainerTags.imageId))
        .where(
          and(
            eq(gitContainerImages.repositoryId, repositoryId),
            eq(gitContainerImages.nameLower, imageName.toLowerCase()),
          ),
        );
      return rows.map((r) => r.tag);
    },

    async resolveTagDigest(repositoryId, imageName, tag) {
      const [row] = await db
        .select({ digest: gitContainerTags.digest })
        .from(gitContainerTags)
        .innerJoin(gitContainerImages, eq(gitContainerImages.id, gitContainerTags.imageId))
        .where(
          and(
            eq(gitContainerImages.repositoryId, repositoryId),
            eq(gitContainerImages.nameLower, imageName.toLowerCase()),
            eq(gitContainerTags.tag, tag),
          ),
        )
        .limit(1);
      return row?.digest ?? null;
    },

    async deleteManifest(repositoryId, imageName, reference) {
      const [image] = await db
        .select({ id: gitContainerImages.id })
        .from(gitContainerImages)
        .where(
          and(
            eq(gitContainerImages.repositoryId, repositoryId),
            eq(gitContainerImages.nameLower, imageName.toLowerCase()),
          ),
        )
        .limit(1);
      if (!image) return false;
      if (reference.startsWith("sha256:")) {
        const deleted = await db
          .delete(gitContainerManifests)
          .where(
            and(
              eq(gitContainerManifests.imageId, image.id),
              eq(gitContainerManifests.digest, reference),
            ),
          )
          .returning({ id: gitContainerManifests.id });
        return deleted.length > 0;
      }
      const deleted = await db
        .delete(gitContainerTags)
        .where(and(eq(gitContainerTags.imageId, image.id), eq(gitContainerTags.tag, reference)))
        .returning({ id: gitContainerTags.id });
      return deleted.length > 0;
    },
  };
}

async function authorizeRegistryCaller(
  request: Request,
  owner: string,
  repo: string,
  action: "pull" | "push",
  env: RegistryEnv,
): Promise<RegistryAuthContext | null> {
  const [row] = await db
    .select({
      id: gitRepositories.id,
      visibility: gitRepositories.visibility,
      namespaceSlug: gitNamespaces.slug,
      repoName: gitRepositories.name,
    })
    .from(gitRepositories)
    .innerJoin(gitNamespaces, eq(gitNamespaces.id, gitRepositories.namespaceId))
    .where(
      and(
        eq(gitNamespaces.slugLower, owner.toLowerCase()),
        eq(gitRepositories.nameLower, repo.toLowerCase()),
      ),
    )
    .limit(1);

  if (!row) return null;
  // Anonymous pulls are always allowed on public repositories
  if (action === "pull" && row.visibility === "public") {
    return {
      repositoryId: row.id,
      owner: row.namespaceSlug,
      repo: row.repoName,
      visibility: "public",
      canPull: true,
      canPush: false,
      userId: null,
    };
  }

  // Forward credential check against Ombud's own repository auth endpoint so
  // PATs (`iwg_`), API keys (`iwk_`), and CI job tokens (`iwj_`) share one
  // single source of truth (`repoAccess`).
  let authHeader = request.headers.get("authorization") ?? "";
  if (authHeader.startsWith("Bearer ")) {
    try {
      const decoded = JSON.parse(atob(authHeader.slice(7))) as { auth?: string; exp?: number };
      if (decoded.exp && decoded.exp > Date.now() / 1000 && decoded.auth) {
        authHeader = decoded.auth;
      }
    } catch {
      // Keep raw bearer header
    }
  }
  if (!authHeader) return null;

  const ombudOrigin = (env.OMBUD_ORIGIN ?? "https://ombud.io").replace(/\/+$/, "");
  // Workers support manual redirects. Reject any 3xx below without forwarding credentials.
  const probe = await fetch(
    `${ombudOrigin}/api/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
    { headers: { Authorization: authHeader, Accept: "application/json" }, redirect: "manual" },
  );
  if (!probe.ok) return null;
  const repoInfo = (await probe.json().catch(() => null)) as {
    id?: string;
    viewer?: { canPush?: boolean };
  } | null;
  // The forge caps access on archived repositories. Use its explicit decision
  // and verify the slug still identifies the repository selected above.
  if (repoInfo?.id !== row.id || typeof repoInfo.viewer?.canPush !== "boolean") return null;
  return {
    repositoryId: row.id,
    owner: row.namespaceSlug,
    repo: row.repoName,
    visibility: row.visibility,
    canPull: true,
    canPush: repoInfo.viewer.canPush,
    userId: null,
  };
}

export default {
  async fetch(request: Request, env: RegistryEnv, ctx: ExecutionContext): Promise<Response> {
    return withEdgeInvocation(
      env,
      ctx,
      () =>
        handleRegistryRequest(request, {
          registryHost: env.REGISTRY_HOST ?? "registry.ombud.io",
          tokenSecret: env.GIT_JOB_TOKEN_KEY ?? "dev-registry-secret",
          blobs: makeR2BlobStore(env.REGISTRY),
          metadata: makePgMetadataStore(),
          authorize: (req, owner, repo, action) =>
            authorizeRegistryCaller(req, owner, repo, action, env),
        }),
      { maxConnections: 2 },
    );
  },
};
