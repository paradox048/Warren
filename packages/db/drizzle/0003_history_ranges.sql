CREATE TABLE "history_ranges" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"account_id" text NOT NULL,
	"start" date NOT NULL,
	"end" date NOT NULL
);
--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "history_from" date;--> statement-breakpoint
ALTER TABLE "history_ranges" ADD CONSTRAINT "history_ranges_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "history_ranges" ADD CONSTRAINT "history_ranges_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "history_ranges_account_idx" ON "history_ranges" USING btree ("account_id");--> statement-breakpoint
-- Backfill. Until now an account's history was taken to run, without a break, from its
-- first transaction to the later of its last transaction and "history_through". That is
-- written down as the account's one stretch, so nothing shown today changes. Whether an
-- older import left a hole inside it cannot be told any more; from here on every import
-- and sync records the days it really covers. Transactions dated after today prove nothing.
INSERT INTO "history_ranges" ("id", "user_id", "account_id", "start", "end")
SELECT gen_random_uuid()::text, a."user_id", a."id", t."first", greatest(t."last", a."history_through")
FROM "accounts" AS a
JOIN (
  SELECT "account_id", min("date") AS "first", max("date") AS "last"
  FROM "transactions"
  WHERE "date" <= (now() AT TIME ZONE 'America/Toronto')::date
  GROUP BY "account_id"
) AS t ON t."account_id" = a."id";--> statement-breakpoint
-- An account a sync has looked at but that has no transactions yet: only that day is known.
INSERT INTO "history_ranges" ("id", "user_id", "account_id", "start", "end")
SELECT gen_random_uuid()::text, a."user_id", a."id", a."history_through", a."history_through"
FROM "accounts" AS a
WHERE a."history_through" IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM "history_ranges" AS r WHERE r."account_id" = a."id");--> statement-breakpoint
UPDATE "accounts" AS a
SET "history_from" = r."start", "history_through" = r."end"
FROM "history_ranges" AS r
WHERE r."account_id" = a."id";
