import type { FieldDefinition } from "./resource.js";

/** The part of a marked field a tile needs. An API sends just this. */
export type ShowcaseField = Pick<FieldDefinition, "key" | "label">;
