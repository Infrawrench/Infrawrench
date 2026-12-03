/**
 * A repository's cryptography inventory, and a namespace's list of them.
 *
 * The inventory is the static scanner's over the default branch. Reading it,
 * and downloading it as a CycloneDX CBOM, takes `read`: it says nothing a
 * reader of the repository could not find in its files. Dismissing,
 * restoring, asking for a scan and asking for an AI assessment take `write`.
 *
 * The namespace list is for a signed-in person and holds only the
 * repositories they can read, so it says nothing about any other.
 */
import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api";
import { RequiredAccess, RequiresUser, SuccessDescription } from "../http/annotations";
import { Authentication, RepositoryAccess } from "../http/auth";
import { BadRequest, NotFound, UnprocessableEntity } from "../http/errors";
import { NamespaceSlug, Ok, Page, PageQuery, RepoParams } from "../schemas/common";
import {
  CRYPTO_ASSET_TESTS,
  CRYPTO_ASSET_VIEWS,
  CryptoAssessmentRun,
  CryptoAssetView,
  CryptoDismiss,
  CryptoInventory,
  CryptoRepositorySummary,
  CryptoScan,
} from "../schemas/crypto";

export class CryptoGroup extends HttpApiGroup.make("crypto")
  .add(
    HttpApiEndpoint.get("get", "/", { params: RepoParams, success: CryptoInventory })
      .annotate(RequiredAccess, "read")
      .annotate(OpenApi.Summary, "A repository's cryptography inventory")
      .annotate(
        OpenApi.Description,
        "Counts of what the static scanner found on the default branch, the scan they are of, and the NIST IR 8547 dates with their source.",
      )
      .annotate(SuccessDescription, "The inventory"),
    HttpApiEndpoint.get("listAssets", "/assets", {
      params: RepoParams,
      query: {
        ...PageQuery,
        view: Schema.optionalKey(
          Schema.Literals(CRYPTO_ASSET_VIEWS).annotate({
            description: "`open` (the default) leaves out what was dismissed.",
          }),
        ),
        status: Schema.optionalKey(Schema.String),
        tests: Schema.optionalKey(
          Schema.Literals(CRYPTO_ASSET_TESTS).annotate({
            description:
              "`hide` leaves out assets in test files: under a test or fixture directory, or named as a test (`x.test.ts`, `x_test.go`, `test_x.py`). `show` (the default) keeps them.",
          }),
        ),
        path: Schema.optionalKey(
          Schema.String.annotate({ description: "Only paths that contain this." }),
        ),
      },
      success: Page(CryptoAssetView),
    })
      .annotate(RequiredAccess, "read")
      .annotate(OpenApi.Summary, "The assets of the inventory")
      .annotate(OpenApi.Description, "Of the newest finished scan, by path and line.")
      .annotate(SuccessDescription, "Assets"),
    HttpApiEndpoint.get("cbom", "/cbom", {
      params: RepoParams,
      success: Schema.Unknown.annotate({
        description: "A CycloneDX 1.7 cryptography bill of materials.",
      }),
      error: UnprocessableEntity,
    })
      .annotate(RequiredAccess, "read")
      .annotate(OpenApi.Summary, "The inventory as a CycloneDX CBOM")
      .annotate(
        OpenApi.Description,
        "The assets nobody dismissed, of the newest finished scan. 422 `no_scan` before the first.",
      )
      .annotate(SuccessDescription, "The bill of materials"),
    HttpApiEndpoint.post("scan", "/scan", {
      params: RepoParams,
      success: CryptoScan,
      error: UnprocessableEntity,
    })
      .annotate(RequiredAccess, "write")
      .annotate(OpenApi.Summary, "Scan the default branch now")
      .annotate(
        OpenApi.Description,
        "Queues a scan of the default branch's head. Answers the scan already queued or running when there is one. 422 `repository_empty` when nothing has been pushed, `static_check_off` when the repository has turned the cryptography check off.",
      )
      .annotate(SuccessDescription, "The scan"),
    HttpApiEndpoint.post("assess", "/assessments", {
      params: RepoParams,
      success: CryptoAssessmentRun,
      error: UnprocessableEntity,
    })
      .annotate(RequiredAccess, "write")
      .annotate(OpenApi.Summary, "Assess the inventory with AI")
      .annotate(
        OpenApi.Description,
        "Queues a model's assessment of the inventory's quantum-vulnerable and unread assets that have none yet, or of all of them again once each has one: whether each is real code, a test, a document or vendored, what its key protects and for how long, and a migration step. Assessments are kept apart from the assets and never change one. The run is billed to the organisation's AI spend. Answers the run already queued or running when there is one. 422 `no_scan` before the first scan, `review_agents_off` when review agents are off for the repository, `ai_unavailable` when there is no organisation to bill or no model configured.",
      )
      .annotate(SuccessDescription, "The run"),
    HttpApiEndpoint.post("dismiss", "/dismissals", {
      params: RepoParams,
      payload: CryptoDismiss,
      success: Ok,
      error: [BadRequest, NotFound, UnprocessableEntity],
    })
      .annotate(RequiredAccess, "write")
      .annotate(OpenApi.Summary, "Dismiss an asset")
      .annotate(
        OpenApi.Description,
        "Remembered by the asset's key, so it stays dismissed across scans. 404 for a key the newest scan does not have.",
      )
      .annotate(SuccessDescription, "Dismissed"),
    HttpApiEndpoint.delete("restore", "/dismissals/:assetKey", {
      params: { ...RepoParams, assetKey: Schema.String },
      success: Ok,
      error: UnprocessableEntity,
    })
      .annotate(RequiredAccess, "write")
      .annotate(OpenApi.Summary, "Restore a dismissed asset")
      .annotate(SuccessDescription, "Restored"),
  )
  .prefix("/api/repos/:owner/:repo/crypto")
  .middleware(RepositoryAccess)
  .middleware(Authentication)
  .annotate(OpenApi.Title, "Cryptography") {}

export class CryptoListsGroup extends HttpApiGroup.make("cryptoLists")
  .add(
    HttpApiEndpoint.get("listForNamespace", "/namespaces/:namespace/crypto", {
      params: { namespace: NamespaceSlug },
      query: PageQuery,
      success: Page(CryptoRepositorySummary),
      error: NotFound,
    })
      .annotate(RequiresUser, true)
      .annotate(OpenApi.Summary, "A namespace's repositories with their cryptography inventories")
      .annotate(
        OpenApi.Description,
        "Only the repositories the caller can read, most recently pushed first, each with the counts of its newest finished scan.",
      )
      .annotate(SuccessDescription, "Repositories"),
  )
  .prefix("/api")
  .middleware(Authentication)
  .annotate(OpenApi.Title, "Cryptography across a namespace") {}
