CREATE TABLE "intake_deliveries" (
	"id" text PRIMARY KEY NOT NULL,
	"state" text NOT NULL,
	"attempts" integer NOT NULL,
	"claim" text,
	"claimable_at" timestamp(3) with time zone NOT NULL,
	"operation_id" text,
	"failure" jsonb,
	"settled_at" timestamp(3) with time zone
);
--> statement-breakpoint
CREATE TABLE "intake_document_versions" (
	"document" text NOT NULL,
	"version" integer NOT NULL,
	"delivery_id" text NOT NULL,
	"format" text NOT NULL,
	"media_type" text NOT NULL,
	"text" text NOT NULL,
	"content_hash" text NOT NULL,
	"lines" integer NOT NULL,
	"bytes" integer NOT NULL,
	"coverage" text NOT NULL,
	"added_at" timestamp(3) with time zone NOT NULL,
	"maintained_at" timestamp(3) with time zone,
	CONSTRAINT "intake_document_versions_pk" PRIMARY KEY("document","version"),
	CONSTRAINT "intake_document_versions_delivery_unique" UNIQUE("delivery_id")
);
--> statement-breakpoint
CREATE TABLE "intake_documents" (
	"name" text PRIMARY KEY NOT NULL,
	"guidance" boolean NOT NULL,
	"added_at" timestamp(3) with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "intake_pull_requests" (
	"repository" text NOT NULL,
	"number" integer NOT NULL,
	"delivery_id" text NOT NULL,
	"title" text NOT NULL,
	"head_revision" text NOT NULL,
	"merged_at" timestamp(3) with time zone NOT NULL,
	"found_at" timestamp(3) with time zone NOT NULL,
	CONSTRAINT "intake_pull_requests_pk" PRIMARY KEY("repository","number"),
	CONSTRAINT "intake_pull_requests_delivery_unique" UNIQUE("delivery_id")
);
--> statement-breakpoint
CREATE TABLE "intake_repositories" (
	"repository" text PRIMARY KEY NOT NULL,
	"enabled" boolean NOT NULL,
	"access_status" text NOT NULL,
	"access_checked_at" timestamp(3) with time zone,
	"collect_from" timestamp(3) with time zone NOT NULL,
	"synced_to" timestamp(3) with time zone NOT NULL,
	"last_synced_at" timestamp(3) with time zone,
	"next_sync_at" timestamp(3) with time zone NOT NULL,
	"paused_until" timestamp(3) with time zone,
	"claim" text,
	"failure" jsonb,
	"backfill" jsonb
);
--> statement-breakpoint
ALTER TABLE "intake_document_versions" ADD CONSTRAINT "intake_document_versions_document_fk" FOREIGN KEY ("document") REFERENCES "public"."intake_documents"("name") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "intake_document_versions" ADD CONSTRAINT "intake_document_versions_delivery_fk" FOREIGN KEY ("delivery_id") REFERENCES "public"."intake_deliveries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "intake_pull_requests" ADD CONSTRAINT "intake_pull_requests_repository_fk" FOREIGN KEY ("repository") REFERENCES "public"."intake_repositories"("repository") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "intake_pull_requests" ADD CONSTRAINT "intake_pull_requests_delivery_fk" FOREIGN KEY ("delivery_id") REFERENCES "public"."intake_deliveries"("id") ON DELETE no action ON UPDATE no action;