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
	"claimable_at" timestamp(3) with time zone NOT NULL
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
ALTER TABLE "ticket_receipts" ADD CONSTRAINT "ticket_receipts_ticket_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_resolutions" ADD CONSTRAINT "ticket_resolutions_ticket_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_turns" ADD CONSTRAINT "ticket_turns_ticket_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;