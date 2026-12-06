/**
 * The site's own operators: the app's platform admins
 * (`INFRAWRENCH_PLATFORM_ADMIN_EMAILS`, `env.ts` `isPlatformAdmin`), acting
 * in person.
 *
 * What an operator may do that nobody else can (keep a username back, give
 * one to a person) is done from a signed-in browser and never with a token,
 * whatever its scopes: a token is made to be handed to a script or an agent,
 * and nothing it was given for is this. The email asked about is the one on
 * the person's `users` row, not one a credential carries.
 */
import type { Env } from "../env";
import { isPlatformAdmin } from "../env";
import { getUser } from "../db/users";
import type { Principal } from "./principal";

export const platformAdminInBrowser = async (
  env: Pick<Env, "INFRAWRENCH_PLATFORM_ADMIN_EMAILS">,
  principal: Principal,
): Promise<boolean> =>
  principal.kind === "user" &&
  principal.via === "session" &&
  isPlatformAdmin(env, (await getUser(principal.userId))?.email);
