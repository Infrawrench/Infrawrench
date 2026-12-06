CREATE TABLE "git_username_reservations" (
	"id" text PRIMARY KEY NOT NULL,
	"slug" text NOT NULL,
	"slug_lower" text NOT NULL,
	"note" text,
	"reserved_by_user_id" text,
	"applied_to_user_id" text,
	"applied_by_user_id" text,
	"applied_kind" text,
	"applied_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "git_username_reservations" ADD CONSTRAINT "git_username_reservations_reserved_by_user_id_users_id_fk" FOREIGN KEY ("reserved_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_username_reservations" ADD CONSTRAINT "git_username_reservations_applied_to_user_id_users_id_fk" FOREIGN KEY ("applied_to_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_username_reservations" ADD CONSTRAINT "git_username_reservations_applied_by_user_id_users_id_fk" FOREIGN KEY ("applied_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "git_username_reservations_live_idx" ON "git_username_reservations" USING btree ("slug_lower") WHERE "git_username_reservations"."applied_at" IS NULL;--> statement-breakpoint
CREATE INDEX "git_username_reservations_applied_idx" ON "git_username_reservations" USING btree ("applied_at");