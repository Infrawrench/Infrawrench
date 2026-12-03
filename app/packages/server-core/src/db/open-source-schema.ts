/**
 * Infrawrench for Open Source: an organisation's complimentary plan, earned
 * by a GitHub organisation it controls that runs a large open source project
 * (`open-source/program.ts`; the bars are client-core's `OPEN_SOURCE_PROGRAM`).
 *
 * One row per organisation, kept after the plan ends so the settings page can
 * say why. The grant itself is `organizations.complimentary`, which every paid
 * feature already reads; `granted_complimentary` records that this program is
 * what turned it on, so ending the program only ever turns off its own grant
 * and never a platform admin's.
 *
 * A GitHub organisation backs at most one live program, by GitHub's account
 * id rather than its login, which its owners can rename.
 */
import { sql } from "drizzle-orm";
import {
  boolean,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

import { organizations } from "./core-schema.js";

export const openSourcePrograms = pgTable(
  "open_source_programs",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    /** `active`, `ending` (no longer qualifies; `ends_at` is set) or `ended`. */
    status: text("status").notNull(),
    /** The GitHub App installation the project was verified through. */
    installationId: integer("installation_id").notNull(),
    /** GitHub's numeric id for the organisation: stable across renames. */
    githubAccountId: integer("github_account_id").notNull(),
    /** Its login when last checked, for display. */
    githubLogin: text("github_login").notNull(),
    /** The repository that qualified it, as `owner/name`, when last checked. */
    repositoryFullName: text("repository_full_name").notNull(),
    stars: integer("stars").notNull(),
    /** Null when GitHub's contributor list is too large to count, which clears the bar. */
    contributors: integer("contributors"),
    /** The SPDX identifier GitHub detected. */
    license: text("license").notNull(),
    /** Whether this program turned `organizations.complimentary` on (and so may turn it off). */
    grantedComplimentary: boolean("granted_complimentary").notNull().default(false),
    verifiedByUserId: text("verified_by_user_id"),
    verifiedAt: timestamp("verified_at").notNull(),
    /** When GitHub was last asked and answered. */
    checkedAt: timestamp("checked_at").notNull(),
    /** When the weekly pass next looks at it. Doubles as its claim lease. */
    nextCheckAt: timestamp("next_check_at").notNull(),
    /** When an `ending` plan ends, or when an `ended` one did. */
    endsAt: timestamp("ends_at"),
    /** Why it stopped qualifying, as a sentence for a person. Null while active. */
    endReason: text("end_reason"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => ({
    orgUnique: uniqueIndex("open_source_programs_org_unique").on(t.organizationId),
    /** One live program per GitHub organisation. */
    githubAccountLive: uniqueIndex("open_source_programs_github_account_live")
      .on(t.githubAccountId)
      .where(sql`${t.status} <> 'ended'`),
    dueIdx: index("open_source_programs_due_idx").on(t.nextCheckAt),
  }),
);
