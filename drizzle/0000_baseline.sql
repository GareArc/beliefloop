CREATE EXTENSION IF NOT EXISTS pg_trgm;
--> statement-breakpoint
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
CREATE TABLE "belief_space" (
	"id" integer PRIMARY KEY NOT NULL,
	"watermark" bigint NOT NULL,
	CONSTRAINT "belief_space_one_row" CHECK ("belief_space"."id" = 1)
);
--> statement-breakpoint
CREATE TABLE "beliefs" (
	"id" text PRIMARY KEY NOT NULL,
	"created_watermark" bigint NOT NULL,
	"created_position" integer NOT NULL,
	"created_at" timestamp(3) with time zone NOT NULL,
	"subject" text NOT NULL,
	"aspect" text NOT NULL,
	"claim" text NOT NULL,
	"scope" text NOT NULL,
	"kind" text NOT NULL,
	"confidence" text NOT NULL,
	"basis" jsonb NOT NULL,
	"retired_watermark" bigint,
	"retired_position" integer,
	"retired_at" timestamp(3) with time zone,
	"retirement_reason" text,
	"replaced_by" text,
	CONSTRAINT "beliefs_created_unique" UNIQUE("created_watermark","created_position"),
	CONSTRAINT "beliefs_retired_unique" UNIQUE("retired_watermark","retired_position"),
	CONSTRAINT "beliefs_retirement_whole" CHECK (num_nonnulls("beliefs"."retired_watermark", "beliefs"."retired_position", "beliefs"."retired_at", "beliefs"."retirement_reason") in (0, 4) and ("beliefs"."replaced_by" is null or "beliefs"."retired_watermark" is not null)),
	CONSTRAINT "beliefs_retired_later" CHECK ("beliefs"."retired_watermark" > "beliefs"."created_watermark"),
	CONSTRAINT "beliefs_replaced_by_other" CHECK ("beliefs"."replaced_by" <> "beliefs"."id")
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
CREATE TABLE "dispatch_cursor" (
	"id" integer PRIMARY KEY NOT NULL,
	"watermark" bigint NOT NULL,
	CONSTRAINT "dispatch_cursor_one_row" CHECK ("dispatch_cursor"."id" = 1)
);
--> statement-breakpoint
CREATE TABLE "dispatches" (
	"task_id" text PRIMARY KEY NOT NULL,
	"role" text NOT NULL,
	"review" jsonb,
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
	"backfill" jsonb,
	"archived_at" timestamp(3) with time zone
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
CREATE TABLE "ticket_receipts" (
	"ticket_id" text NOT NULL,
	"person_id" text NOT NULL,
	CONSTRAINT "ticket_receipts_pk" PRIMARY KEY("ticket_id","person_id")
);
--> statement-breakpoint
CREATE TABLE "ticket_resolutions" (
	"ticket_id" text PRIMARY KEY NOT NULL,
	"snapshot" json NOT NULL,
	"admission" jsonb,
	"attempts" integer NOT NULL,
	"last_failure" jsonb,
	"claim" text,
	"claimable_at" timestamp(3) with time zone NOT NULL,
	"settled_at" timestamp(3) with time zone
);
--> statement-breakpoint
CREATE TABLE "ticket_turns" (
	"ticket_id" text NOT NULL,
	"position" integer NOT NULL,
	"turn" jsonb NOT NULL,
	CONSTRAINT "ticket_turns_pk" PRIMARY KEY("ticket_id","position")
);
--> statement-breakpoint
CREATE TABLE "tickets" (
	"id" text PRIMARY KEY NOT NULL,
	"operation_id" text NOT NULL,
	"result_index" integer NOT NULL,
	"output_index" integer NOT NULL,
	"proposer_kind" text NOT NULL,
	"proposer_id" text NOT NULL,
	"target" jsonb NOT NULL,
	"question" text NOT NULL,
	"reason" text NOT NULL,
	"classification" text NOT NULL,
	"delivery" text NOT NULL,
	"basis" jsonb NOT NULL,
	"reads" jsonb NOT NULL,
	"approval" jsonb NOT NULL,
	"tags" jsonb NOT NULL,
	"published_at" timestamp(3) with time zone NOT NULL,
	CONSTRAINT "tickets_candidate_unique" UNIQUE("operation_id","result_index","output_index")
);
--> statement-breakpoint
CREATE TABLE "group_members" (
	"group_id" text NOT NULL,
	"member_id" text NOT NULL,
	"added_at" timestamp(3) with time zone NOT NULL,
	CONSTRAINT "group_members_pk" PRIMARY KEY("group_id","member_id")
);
--> statement-breakpoint
CREATE TABLE "groups" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"key" text NOT NULL,
	"description" text,
	"created_at" timestamp(3) with time zone NOT NULL,
	"updated_at" timestamp(3) with time zone NOT NULL,
	CONSTRAINT "groups_key_unique" UNIQUE("key")
);
--> statement-breakpoint
CREATE TABLE "member_sessions" (
	"id" text PRIMARY KEY NOT NULL,
	"public_id" text DEFAULT gen_random_uuid()::text NOT NULL,
	"member_id" text NOT NULL,
	"created_at" timestamp(3) with time zone NOT NULL,
	"expires_at" timestamp(3) with time zone NOT NULL,
	CONSTRAINT "member_sessions_public_unique" UNIQUE("public_id")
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
CREATE TABLE "sign_in_changes" (
	"id" text PRIMARY KEY NOT NULL,
	"purpose" text NOT NULL,
	"created_at" timestamp(3) with time zone NOT NULL,
	"created_by" text,
	"code_hash" text,
	"code_expires_at" timestamp(3) with time zone,
	"claim_hash" text,
	"expires_at" timestamp(3) with time zone NOT NULL,
	"candidate" text,
	"ended_at" timestamp(3) with time zone,
	"outcome" text,
	CONSTRAINT "sign_in_changes_code_unique" UNIQUE("code_hash"),
	CONSTRAINT "sign_in_changes_claim_unique" UNIQUE("claim_hash")
);
--> statement-breakpoint
CREATE TABLE "failure_occurrences" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "failure_occurrences_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"at" timestamp(3) with time zone NOT NULL,
	"failed" jsonb NOT NULL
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
CREATE TABLE "candidates" (
	"operation_id" text NOT NULL,
	"result_index" integer NOT NULL,
	"output_index" integer NOT NULL,
	"dependencies" jsonb NOT NULL,
	"state" text NOT NULL,
	"round" integer NOT NULL,
	"quiet_until" timestamp(3) with time zone NOT NULL,
	"ticket_id" text,
	"reason" text,
	CONSTRAINT "candidates_operation_id_result_index_output_index_pk" PRIMARY KEY("operation_id","result_index","output_index")
);
--> statement-breakpoint
CREATE TABLE "seeds" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "seeds_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"belief_id" text NOT NULL,
	"role" text NOT NULL,
	"origin" text NOT NULL,
	"cause" text,
	"watermark" bigint,
	"position" integer,
	"recorded_at" timestamp(3) with time zone,
	"started_at" timestamp(3) with time zone,
	"task_id" text
);
--> statement-breakpoint
CREATE TABLE "paid_call_control" (
	"id" text PRIMARY KEY NOT NULL,
	"is_paused" boolean NOT NULL,
	"changed_at" timestamp(3) with time zone,
	"changed_by" text,
	"reason" text
);
--> statement-breakpoint
CREATE TABLE "settings" (
	"area" text PRIMARY KEY NOT NULL,
	"version" integer NOT NULL,
	"values" jsonb NOT NULL,
	"secrets" jsonb NOT NULL,
	"is_imported" boolean NOT NULL,
	"updated_at" timestamp(3) with time zone NOT NULL,
	"updated_by" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "settings_changes" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "settings_changes_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"area" text NOT NULL,
	"at" timestamp(3) with time zone NOT NULL,
	"actor" jsonb NOT NULL,
	"action" text NOT NULL,
	"outcome" text NOT NULL,
	"version" integer,
	"keys" jsonb NOT NULL,
	"correlation_id" text
);
--> statement-breakpoint
CREATE TABLE "tag_pins" (
	"tag_id" text NOT NULL,
	"person_id" text NOT NULL,
	CONSTRAINT "tag_pins_pk" PRIMARY KEY("person_id","tag_id")
);
--> statement-breakpoint
CREATE TABLE "tags" (
	"id" text PRIMARY KEY NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"description" text NOT NULL,
	"created_at" timestamp(3) with time zone NOT NULL,
	CONSTRAINT "tags_key_unique" UNIQUE("key")
);
--> statement-breakpoint
CREATE TABLE "trace_events" (
	"run_id" text NOT NULL,
	"sequence" integer NOT NULL,
	"timestamp" timestamp(3) with time zone NOT NULL,
	"name" text NOT NULL,
	"links" json NOT NULL,
	"data" json NOT NULL,
	"decides_operation" text,
	"facts" jsonb GENERATED ALWAYS AS (case when "trace_events"."name" in ('call.started', 'call.ended', 'run.ended') and json_typeof("trace_events"."data") = 'object' then (regexp_replace(replace("trace_events"."data"::text, '\\', '\u005c'), '\\u(0000|d[89a-f][0-9a-f]{2})', '?', 'gi')::jsonb - '{input,output}'::text[]) #- '{failure,message}' end) STORED,
	CONSTRAINT "trace_events_pk" PRIMARY KEY("run_id","sequence"),
	CONSTRAINT "trace_events_decides_operation_unique" UNIQUE("decides_operation")
);
--> statement-breakpoint
CREATE TABLE "trace_runs" (
	"run_id" text PRIMARY KEY NOT NULL,
	"task_id" text NOT NULL,
	"next_sequence" integer NOT NULL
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
ALTER TABLE "assistant_messages" ADD CONSTRAINT "assistant_messages_conversation_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."assistant_conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "beliefs" ADD CONSTRAINT "beliefs_created_fk" FOREIGN KEY ("created_watermark") REFERENCES "public"."commits"("watermark") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "beliefs" ADD CONSTRAINT "beliefs_retired_fk" FOREIGN KEY ("retired_watermark") REFERENCES "public"."commits"("watermark") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "beliefs" ADD CONSTRAINT "beliefs_replaced_by_fk" FOREIGN KEY ("replaced_by") REFERENCES "public"."beliefs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "intake_document_versions" ADD CONSTRAINT "intake_document_versions_document_fk" FOREIGN KEY ("document") REFERENCES "public"."intake_documents"("name") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "intake_document_versions" ADD CONSTRAINT "intake_document_versions_delivery_fk" FOREIGN KEY ("delivery_id") REFERENCES "public"."intake_deliveries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "intake_pull_requests" ADD CONSTRAINT "intake_pull_requests_repository_fk" FOREIGN KEY ("repository") REFERENCES "public"."intake_repositories"("repository") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "intake_pull_requests" ADD CONSTRAINT "intake_pull_requests_delivery_fk" FOREIGN KEY ("delivery_id") REFERENCES "public"."intake_deliveries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "intake_syncs" ADD CONSTRAINT "intake_syncs_repository_fk" FOREIGN KEY ("repository") REFERENCES "public"."intake_repositories"("repository") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_receipts" ADD CONSTRAINT "ticket_receipts_ticket_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_resolutions" ADD CONSTRAINT "ticket_resolutions_ticket_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_turns" ADD CONSTRAINT "ticket_turns_ticket_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_members" ADD CONSTRAINT "group_members_group_fk" FOREIGN KEY ("group_id") REFERENCES "public"."groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_members" ADD CONSTRAINT "group_members_member_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_sessions" ADD CONSTRAINT "member_sessions_member_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_event_fk" FOREIGN KEY ("event_key") REFERENCES "public"."notification_events"("key") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tag_pins" ADD CONSTRAINT "tag_pins_tag_fk" FOREIGN KEY ("tag_id") REFERENCES "public"."tags"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trace_events" ADD CONSTRAINT "trace_events_run_fk" FOREIGN KEY ("run_id") REFERENCES "public"."trace_runs"("run_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "assistant_conversations_person_index" ON "assistant_conversations" USING btree ("person_id","updated_at");--> statement-breakpoint
CREATE UNIQUE INDEX "assistant_messages_running_unique" ON "assistant_messages" USING btree ("conversation_id") WHERE "assistant_messages"."state" = 'running';--> statement-breakpoint
CREATE INDEX "audit_events_at_index" ON "audit_events" USING btree ("at");--> statement-breakpoint
CREATE INDEX "audit_events_target_index" ON "audit_events" USING btree ("target_kind","target_id");--> statement-breakpoint
CREATE INDEX "beliefs_replaced_by_index" ON "beliefs" USING btree ("replaced_by");--> statement-breakpoint
CREATE INDEX "intake_syncs_repository_index" ON "intake_syncs" USING btree ("repository","id");--> statement-breakpoint
CREATE INDEX "group_members_member_index" ON "group_members" USING btree ("member_id");--> statement-breakpoint
CREATE INDEX "member_sessions_member_index" ON "member_sessions" USING btree ("member_id");--> statement-breakpoint
CREATE INDEX "notification_events_delivered_index" ON "notification_events" USING btree ("delivered_at");--> statement-breakpoint
CREATE INDEX "notifications_person_index" ON "notifications" USING btree ("person_id","created_at");--> statement-breakpoint
CREATE INDEX "seeds_waiting" ON "seeds" USING btree ("watermark","position") WHERE "seeds"."started_at" is null;--> statement-breakpoint
CREATE INDEX "seeds_started" ON "seeds" USING btree ("started_at");--> statement-breakpoint
CREATE INDEX "settings_changes_area_index" ON "settings_changes" USING btree ("area");--> statement-breakpoint
CREATE INDEX "trace_events_calls" ON "trace_events" USING btree ("timestamp") WHERE "trace_events"."name" = 'call.ended';--> statement-breakpoint
CREATE INDEX "trace_events_judgments" ON "trace_events" USING btree ("timestamp") WHERE "trace_events"."decides_operation" is not null;--> statement-breakpoint
CREATE INDEX "trace_runs_task_id_index" ON "trace_runs" USING btree ("task_id");--> statement-breakpoint
INSERT INTO "belief_space" ("id", "watermark") VALUES (1, 0);
--> statement-breakpoint
INSERT INTO "dispatch_cursor" ("id", "watermark") VALUES (1, 0);
--> statement-breakpoint
INSERT INTO "paid_call_control" ("id", "is_paused") VALUES ('all', false);
--> statement-breakpoint
-- A Belief never changes but for its one retirement, and none is ever deleted. The row before and after must be equal
-- in everything that the creation wrote.
CREATE FUNCTION "keep_belief"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	IF TG_OP = 'DELETE' THEN
		RAISE EXCEPTION 'A Belief cannot be deleted' USING ERRCODE = 'integrity_constraint_violation';
	END IF;
	IF OLD.retired_watermark IS NOT NULL THEN
		RAISE EXCEPTION 'A retired Belief cannot change' USING ERRCODE = 'integrity_constraint_violation';
	END IF;
	IF (to_jsonb(NEW) - ARRAY['retired_watermark', 'retired_position', 'retired_at', 'retirement_reason', 'replaced_by'])
		IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['retired_watermark', 'retired_position', 'retired_at', 'retirement_reason', 'replaced_by']) THEN
		RAISE EXCEPTION 'The content of a Belief cannot change' USING ERRCODE = 'integrity_constraint_violation';
	END IF;
	RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER "beliefs_keep" BEFORE UPDATE OR DELETE ON "beliefs" FOR EACH ROW EXECUTE FUNCTION "keep_belief"();
