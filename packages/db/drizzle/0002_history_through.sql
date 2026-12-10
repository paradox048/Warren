ALTER TABLE "accounts" ADD COLUMN "history_through" date;--> statement-breakpoint
-- Backfill. Until now only an account fed by a connection had its history taken as
-- complete through the date of its balance, so only those accounts get a date. A balance
-- typed in after the connection last synced proves nothing about transactions, so the
-- date is held to the day of that last sync (the Toronto calendar day, as everywhere
-- else). Accounts without a connection start with none: their next import sets it.
UPDATE "accounts" AS a
SET "history_through" = least(a."balance_as_of", (c."last_synced_at" AT TIME ZONE 'America/Toronto')::date)
FROM "connections" AS c
WHERE a."connection_id" = c."id" AND a."balance_as_of" IS NOT NULL;
