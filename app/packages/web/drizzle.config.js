// Schema diffs and the optional DB inspector use the shared ORM definitions.
// Deployments and local migrations use scripts/migrate.pog.
export default {
  schema: "../server-core/src/db/schema.ts",
  out: "./src/db/migrations",
  dialect: "postgresql",
  dbCredentials: { url: process.env.DATABASE_URL ?? "" },
  verbose: true,
  strict: true,
};
