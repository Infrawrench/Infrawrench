/**
 * The git.infrawrench.com JSON API as Effect `HttpApi` definitions: every
 * group's endpoints, request and response schemas, error classes and the
 * annotations the worker enforces. No handlers and no server code; the worker
 * serves these definitions and the UI derives a typed client from them.
 *
 * Imports nothing but `effect`. Every export is flat, so a name two modules
 * both export fails the build (TS2308). NOTES.md has the conventions.
 */
export * from "./http/annotations";
export * from "./http/auth";
export * from "./http/errors";
export * from "./names";
export * from "./limits";
export * from "./urls";
export * from "./profile";
export * from "./uploads";
export * from "./preview-theme";
export * from "./previews";
export * from "./t3-connect";
export * from "./trailers";
export * from "./references";
export * from "./bots";
export * from "./languages";
export * from "./bootstrap";
export * from "./repository-lists";
export * from "./schemas/common";
export * from "./schemas/people";
export * from "./schemas/repository";
export * from "./schemas/git";
export * from "./schemas/threads";
export * from "./schemas/review";
export * from "./schemas/workspace";
export * from "./schemas/settings";
export * from "./schemas/imports";
export * from "./schemas/mirrors";
export * from "./schemas/hooks";
export * from "./schemas/github";
export * from "./schemas/ci";
export * from "./schemas/terraform";
export * from "./schemas/secret-info";
export * from "./schemas/secrets";
export * from "./schemas/chats";
export * from "./schemas/crypto";
export * from "./schemas/hosting";
export * from "./schemas/temporary";
export * from "./groups/session";
export * from "./groups/namespaces";
export * from "./groups/usernames";
export * from "./groups/repositories";
export * from "./groups/contents";
export * from "./groups/issues";
export * from "./groups/branches";
export * from "./groups/review";
export * from "./groups/workspace";
export * from "./groups/settings";
export * from "./groups/imports";
export * from "./groups/mirrors";
export * from "./groups/hooks";
export * from "./groups/github";
export * from "./groups/automation";
export * from "./groups/secrets";
export * from "./groups/chats";
export * from "./groups/crypto";
export * from "./groups/hosting";
export * from "./groups/temporary";
export * from "./api";
