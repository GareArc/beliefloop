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
	"revision" integer NOT NULL,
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
ALTER TABLE "dispatches" ADD COLUMN "role" text DEFAULT 'investigator' NOT NULL;--> statement-breakpoint
ALTER TABLE "dispatches" ADD COLUMN "review" jsonb;--> statement-breakpoint
CREATE INDEX "seeds_waiting" ON "seeds" USING btree ("watermark","position") WHERE "seeds"."started_at" is null;--> statement-breakpoint
CREATE INDEX "seeds_started" ON "seeds" USING btree ("started_at");