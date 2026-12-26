CREATE TABLE "assistant_conversations" (
	"id" text PRIMARY KEY NOT NULL,
	"person_id" text NOT NULL,
	"title" text,
	"created_at" timestamp(3) with time zone NOT NULL,
	"updated_at" timestamp(3) with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "assistant_messages" (
	"id" text PRIMARY KEY NOT NULL,
	"conversation_id" text NOT NULL,
	"position" integer NOT NULL,
	"role" text NOT NULL,
	"text" text NOT NULL,
	"citations" jsonb,
	"state" text,
	"failure" jsonb,
	"created_at" timestamp(3) with time zone NOT NULL,
	"ended_at" timestamp(3) with time zone,
	"alive_until" timestamp(3) with time zone,
	"stop_requested_at" timestamp(3) with time zone,
	CONSTRAINT "assistant_messages_position_unique" UNIQUE("conversation_id","position")
);
--> statement-breakpoint
CREATE TABLE "audit_events" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "audit_events_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"at" timestamp(3) with time zone NOT NULL,
	"member_id" text,
	"actor_kind" text NOT NULL,
	"action" text NOT NULL,
	"target_kind" text,
	"target_id" text,
	"outcome" text NOT NULL,
	"reason" text,
	"details" jsonb NOT NULL,
	"correlation_id" text,
	"ended_at" timestamp(3) with time zone
);
--> statement-breakpoint
CREATE TABLE "intake_syncs" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "intake_syncs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"repository" text NOT NULL,
	"kind" text NOT NULL,
	"started_at" timestamp(3) with time zone NOT NULL,
	"ended_at" timestamp(3) with time zone NOT NULL,
	"found" integer NOT NULL,
	"failure" jsonb
);
--> statement-breakpoint
CREATE TABLE "notification_events" (
	"key" text PRIMARY KEY NOT NULL,
	"occurred_at" timestamp(3) with time zone NOT NULL,
	"delivered_at" timestamp(3) with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "notification_preferences" (
	"person_id" text NOT NULL,
	"kind" text NOT NULL,
	"is_enabled" boolean NOT NULL,
	CONSTRAINT "notification_preferences_pk" PRIMARY KEY("person_id","kind")
);
--> statement-breakpoint
CREATE TABLE "notifications" (
	"id" text PRIMARY KEY NOT NULL,
	"event_key" text NOT NULL,
	"person_id" text NOT NULL,
	"kind" text NOT NULL,
	"at" timestamp(3) with time zone NOT NULL,
	"created_at" timestamp(3) with time zone NOT NULL,
	"actor" jsonb,
	"excerpt" text,
	"target" jsonb NOT NULL,
	"read_at" timestamp(3) with time zone,
	CONSTRAINT "notifications_event_person_unique" UNIQUE("event_key","person_id")
);
--> statement-breakpoint
CREATE TABLE "member_preferences" (
	"person_id" text PRIMARY KEY NOT NULL,
	"language" text,
	"time_zone" text
);
--> statement-breakpoint
CREATE TABLE "saved_filters" (
	"id" text PRIMARY KEY NOT NULL,
	"person_id" text NOT NULL,
	"list" text NOT NULL,
	"name" text NOT NULL,
	"key" text NOT NULL,
	"filters" jsonb NOT NULL,
	"created_at" timestamp(3) with time zone NOT NULL,
	"updated_at" timestamp(3) with time zone NOT NULL,
	CONSTRAINT "saved_filters_name_unique" UNIQUE("person_id","list","key")
);
--> statement-breakpoint
ALTER TABLE "ticket_resolutions" ADD COLUMN "settled_at" timestamp(3) with time zone;--> statement-breakpoint
ALTER TABLE "member_sessions" ADD COLUMN "public_id" text DEFAULT gen_random_uuid()::text NOT NULL;--> statement-breakpoint
ALTER TABLE "settings_changes" ADD COLUMN "correlation_id" text;--> statement-breakpoint
ALTER TABLE "assistant_messages" ADD CONSTRAINT "assistant_messages_conversation_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."assistant_conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "intake_syncs" ADD CONSTRAINT "intake_syncs_repository_fk" FOREIGN KEY ("repository") REFERENCES "public"."intake_repositories"("repository") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_event_fk" FOREIGN KEY ("event_key") REFERENCES "public"."notification_events"("key") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "assistant_conversations_person_index" ON "assistant_conversations" USING btree ("person_id","updated_at");--> statement-breakpoint
CREATE UNIQUE INDEX "assistant_messages_running_unique" ON "assistant_messages" USING btree ("conversation_id") WHERE "assistant_messages"."state" = 'running';--> statement-breakpoint
CREATE INDEX "audit_events_at_index" ON "audit_events" USING btree ("at");--> statement-breakpoint
CREATE INDEX "audit_events_target_index" ON "audit_events" USING btree ("target_kind","target_id");--> statement-breakpoint
CREATE INDEX "intake_syncs_repository_index" ON "intake_syncs" USING btree ("repository","id");--> statement-breakpoint
CREATE INDEX "notification_events_delivered_index" ON "notification_events" USING btree ("delivered_at");--> statement-breakpoint
CREATE INDEX "notifications_person_index" ON "notifications" USING btree ("person_id","created_at");--> statement-breakpoint
ALTER TABLE "member_sessions" ADD CONSTRAINT "member_sessions_public_unique" UNIQUE("public_id");