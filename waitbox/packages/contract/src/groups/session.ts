import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api";
import { WaitboxAuth } from "../http/auth";
import { WaitboxSessionSchema } from "../schemas/common";

export class WaitboxSessionGroup extends HttpApiGroup.make("session")
  .add(
    HttpApiEndpoint.get("me", "/session", { success: WaitboxSessionSchema }).annotate(
      OpenApi.Summary,
      "Current signed-in WorkOS session or null",
    ),
    HttpApiEndpoint.post("signOut", "/session/sign-out", {
      success: Schema.Struct({ ok: Schema.Literal(true), redirectTo: Schema.String }),
    }).annotate(OpenApi.Summary, "Clear session cookie and return logout URL"),
  )
  .prefix("/v1")
  .middleware(WaitboxAuth)
  .annotate(OpenApi.Title, "Session") {}
