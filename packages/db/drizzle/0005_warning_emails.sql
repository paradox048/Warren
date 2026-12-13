ALTER TABLE "alerts" ADD COLUMN "emailed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "user_state" ADD COLUMN "email_warnings" boolean DEFAULT true NOT NULL;--> statement-breakpoint
-- Backfill. Every alert raised before warnings were emailed counts as emailed, so turning
-- this on sends nobody a backlog of old news. Only alerts raised from now on go out.
UPDATE "alerts" SET "emailed_at" = "created_at" WHERE "emailed_at" IS NULL;
