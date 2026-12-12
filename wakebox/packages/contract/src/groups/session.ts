import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api";
import { WakeboxAuth } from "../http/auth";
import { WakeboxSessionSchema } from "../schemas/common";

export class WakeboxSessionGroup extends HttpApiGroup.make("session")
  .add(
    HttpApiEndpoint.get("me", "/session", { success: WakeboxSessionSchema }).annotate(
      OpenApi.Summary,
      "Current signed-in WorkOS session or null",
    ),
    HttpApiEndpoint.post("signOut", "/session/sign-out", {
      success: Schema.Struct({ ok: Schema.Literal(true), redirectTo: Schema.String }),
    }).annotate(OpenApi.Summary, "Clear session cookie and return logout URL"),
  )
  .prefix("/v1")
  .middleware(WakeboxAuth)
  .annotate(OpenApi.Title, "Session") {}
