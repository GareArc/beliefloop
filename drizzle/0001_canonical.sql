CREATE TABLE "belief_heads" (
	"belief_id" text PRIMARY KEY NOT NULL,
	"revision" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "belief_revisions" (
	"belief_id" text NOT NULL,
	"revision" integer NOT NULL,
	"watermark" bigint NOT NULL,
	"position" integer NOT NULL,
	"subject" text NOT NULL,
	"aspect" text NOT NULL,
	"claim" text NOT NULL,
	"scope" text NOT NULL,
	"kind" text NOT NULL,
	"state" text NOT NULL,
	"confidence" text NOT NULL,
	"basis" jsonb NOT NULL,
	"retirement_reason" text,
	"recorded_at" timestamp(3) with time zone NOT NULL,
	CONSTRAINT "belief_revisions_pk" PRIMARY KEY("belief_id","revision"),
	CONSTRAINT "belief_revisions_commit_position_unique" UNIQUE("watermark","position")
);
--> statement-breakpoint
CREATE TABLE "belief_space" (
	"id" integer PRIMARY KEY NOT NULL,
	"watermark" bigint NOT NULL,
	CONSTRAINT "belief_space_one_row" CHECK ("belief_space"."id" = 1)
);
--> statement-breakpoint
CREATE TABLE "commits" (
	"watermark" bigint PRIMARY KEY NOT NULL,
	"operation_id" text NOT NULL,
	"request_fingerprint" text NOT NULL,
	"actor_kind" text NOT NULL,
	"actor_id" text NOT NULL,
	"causes" jsonb NOT NULL,
	CONSTRAINT "commits_operation_id_unique" UNIQUE("operation_id")
);
--> statement-breakpoint
CREATE TABLE "sources" (
	"id" text PRIMARY KEY NOT NULL,
	"media_type" text NOT NULL,
	"content_hash" text NOT NULL,
	"captured_at" timestamp(3) with time zone NOT NULL,
	"origin_location" text NOT NULL,
	"origin_version" text,
	"coverage" text NOT NULL,
	"bytes" "bytea" NOT NULL
);
--> statement-breakpoint
ALTER TABLE "belief_heads" ADD CONSTRAINT "belief_heads_revision_fk" FOREIGN KEY ("belief_id","revision") REFERENCES "public"."belief_revisions"("belief_id","revision") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "belief_revisions" ADD CONSTRAINT "belief_revisions_commit_fk" FOREIGN KEY ("watermark") REFERENCES "public"."commits"("watermark") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
INSERT INTO "belief_space" ("id", "watermark") VALUES (1, 0);
