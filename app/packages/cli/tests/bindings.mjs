// At this boundary the existing fixtures are ordinary JS objects. Pass
// typed Json and Result values to the compiled Pog modules under test.
import { services } from "@cli/common.ts";
export const json = (value) => services(value).json();
export const plain = (value) => (value.exists() ? JSON.parse(value.encode()) : undefined);
export const unwrap = (result) => {
  if (!result.ok) throw Object.assign(new Error(result.error.message), result.error);
  return result.value;
};
export const success = (value) => ({ ok: true, value });

export function mockSession(fakes) {
  return Object.fromEntries(
    Object.entries(fakes).map(([key, fn]) => [
      key,
      async (...args) => {
        try {
          const value = await fn(...args.slice(1));
          switch (key) {
            case "getAccessToken":
            case "forceRefreshAccessToken":
              return success(value ?? "");
            case "clearStoredTokens":
              return success(true);
            default:
              return success(json(value));
          }
        } catch (error) {
          return {
            ok: false,
            error: {
              code: "CLI",
              status: error.status ?? 1,
              http: 0,
              message: error instanceof TypeError ? error.stack : error.message,
            },
          };
        }
      },
    ]),
  );
}
