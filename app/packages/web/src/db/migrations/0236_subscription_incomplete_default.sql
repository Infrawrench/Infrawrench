ALTER TABLE "subscriptions" ALTER COLUMN "status" SET DEFAULT 'incomplete';
--> statement-breakpoint
UPDATE "subscriptions" SET "status" = 'incomplete' WHERE "status" = 'trialing' AND "stripe_subscription_id" IS NULL;
