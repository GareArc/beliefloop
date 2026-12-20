CREATE TABLE "trace_events" (
	"run_id" text NOT NULL,
	"sequence" integer NOT NULL,
	"timestamp" timestamp(3) with time zone NOT NULL,
	"name" text NOT NULL,
	"links" json NOT NULL,
	"data" json NOT NULL,
	"decides_operation" text,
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
ALTER TABLE "trace_events" ADD CONSTRAINT "trace_events_run_fk" FOREIGN KEY ("run_id") REFERENCES "public"."trace_runs"("run_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "trace_runs_task_id_index" ON "trace_runs" USING btree ("task_id");