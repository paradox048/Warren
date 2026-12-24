CREATE TABLE "funnel_steps" (
	"user_id" text NOT NULL,
	"step" text NOT NULL,
	"reached_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "funnel_steps_user_id_step_pk" PRIMARY KEY("user_id","step")
);
--> statement-breakpoint
ALTER TABLE "funnel_steps" ADD CONSTRAINT "funnel_steps_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
-- Backfill only the steps the data already proves. Every user signed up when their row
-- was made. Users made by a script cannot be told apart from those who used the sign-up
-- page, so up to this migration both count; from here on only the sign-up page does.
INSERT INTO "funnel_steps" ("user_id", "step", "reached_at")
SELECT "id", 'signed_up', "created_at" FROM "users";--> statement-breakpoint
-- Confirmed at creation time: the earliest it can have happened. "updated_at" moves with
-- every later change to the user (two-step sign-in, say), so it can land after steps that
-- need a confirmed address, such as the first account.
INSERT INTO "funnel_steps" ("user_id", "step", "reached_at")
SELECT "id", 'email_confirmed', "created_at" FROM "users" WHERE "email_verified";--> statement-breakpoint
-- The oldest account still held. Someone who deleted every account they added has none.
INSERT INTO "funnel_steps" ("user_id", "step", "reached_at")
SELECT "user_id", 'first_account', min("created_at") FROM "accounts" GROUP BY "user_id";
-- "enough_history" and "first_answer" are not backfilled: only Home's projection proves
-- them, and it records them the next time each person opens Home.
