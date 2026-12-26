CREATE TABLE "member_sessions" (
	"id" text PRIMARY KEY NOT NULL,
	"member_id" text NOT NULL,
	"created_at" timestamp(3) with time zone NOT NULL,
	"expires_at" timestamp(3) with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "members" (
	"id" text PRIMARY KEY NOT NULL,
	"issuer" text NOT NULL,
	"subject" text NOT NULL,
	"email" text NOT NULL,
	"google_name" text NOT NULL,
	"avatar_url" text,
	"display_name" text,
	"title" text,
	"role" text NOT NULL,
	"disabled_at" timestamp(3) with time zone,
	"first_signed_in_at" timestamp(3) with time zone NOT NULL,
	"last_signed_in_at" timestamp(3) with time zone NOT NULL,
	CONSTRAINT "members_identity_unique" UNIQUE("issuer","subject")
);
--> statement-breakpoint
CREATE TABLE "member_onboardings" (
	"person_id" text PRIMARY KEY NOT NULL,
	"acknowledged_at" timestamp(3) with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "workspace_setups" (
	"workspace_id" text PRIMARY KEY NOT NULL,
	"completed_at" timestamp(3) with time zone NOT NULL,
	"completed_by" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "intake_repositories" ADD COLUMN "archived_at" timestamp(3) with time zone;--> statement-breakpoint
ALTER TABLE "member_sessions" ADD CONSTRAINT "member_sessions_member_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "member_sessions_member_index" ON "member_sessions" USING btree ("member_id");--> statement-breakpoint
CREATE INDEX "trace_events_model_calls" ON "trace_events" USING btree ("timestamp") WHERE "trace_events"."name" = 'call.ended' and ("trace_events"."data" -> 'model') is not null;--> statement-breakpoint
CREATE INDEX "trace_events_judgments" ON "trace_events" USING btree ("timestamp") WHERE "trace_events"."decides_operation" is not null;