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
	"keys" jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "group_members" ADD CONSTRAINT "group_members_group_fk" FOREIGN KEY ("group_id") REFERENCES "public"."groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_members" ADD CONSTRAINT "group_members_member_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "group_members_member_index" ON "group_members" USING btree ("member_id");--> statement-breakpoint
CREATE INDEX "settings_changes_area_index" ON "settings_changes" USING btree ("area");--> statement-breakpoint
INSERT INTO "paid_call_control" ("id", "is_paused") VALUES ('all', false) ON CONFLICT DO NOTHING;
