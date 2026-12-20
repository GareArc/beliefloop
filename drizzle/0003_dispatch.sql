CREATE TABLE "dispatch_cursor" (
	"id" integer PRIMARY KEY NOT NULL,
	"watermark" bigint NOT NULL,
	CONSTRAINT "dispatch_cursor_one_row" CHECK ("dispatch_cursor"."id" = 1)
);
--> statement-breakpoint
CREATE TABLE "dispatches" (
	"task_id" text PRIMARY KEY NOT NULL,
	"seeds" jsonb NOT NULL,
	"min_watermark" bigint NOT NULL,
	"causes" jsonb NOT NULL,
	"state" text NOT NULL,
	"attempts" integer NOT NULL,
	"claim" text,
	"claimable_at" timestamp(3) with time zone NOT NULL,
	"failure" jsonb
);

--> statement-breakpoint
INSERT INTO "dispatch_cursor" ("id", "watermark") VALUES (1, 0);
