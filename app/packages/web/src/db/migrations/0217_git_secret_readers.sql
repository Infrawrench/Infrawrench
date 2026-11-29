CREATE TABLE "git_secret_events" (
	"id" text PRIMARY KEY NOT NULL,
	"repository_id" text NOT NULL,
	"user_id" text,
	"action" text NOT NULL,
	"path" text,
	"commit_oid" text,
	"via" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "git_secret_readers" (
	"repository_id" text NOT NULL,
	"user_id" text NOT NULL,
	"added_by_user_id" text,
	"added_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "git_secret_readers_repository_id_user_id_pk" PRIMARY KEY("repository_id","user_id")
);
--> statement-breakpoint
ALTER TABLE "git_secret_events" ADD CONSTRAINT "git_secret_events_repository_id_git_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."git_repositories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_secret_events" ADD CONSTRAINT "git_secret_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_secret_readers" ADD CONSTRAINT "git_secret_readers_repository_id_git_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."git_repositories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_secret_readers" ADD CONSTRAINT "git_secret_readers_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_secret_readers" ADD CONSTRAINT "git_secret_readers_added_by_user_id_users_id_fk" FOREIGN KEY ("added_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "git_secret_events_repo_created_idx" ON "git_secret_events" USING btree ("repository_id","created_at");--> statement-breakpoint
CREATE INDEX "git_secret_readers_user_idx" ON "git_secret_readers" USING btree ("user_id");