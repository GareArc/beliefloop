CREATE EXTENSION IF NOT EXISTS vector;
--> statement-breakpoint
CREATE EXTENSION IF NOT EXISTS pg_trgm;
--> statement-breakpoint
CREATE TABLE "projection_documents" (
	"index_id" text NOT NULL,
	"belief_id" text NOT NULL,
	"state" text NOT NULL,
	"text" text NOT NULL,
	"premises" jsonb NOT NULL,
	"premise_ids" text[] NOT NULL,
	"source_ids" text[] NOT NULL,
	"embedding" real[] NOT NULL,
	CONSTRAINT "projection_documents_pk" PRIMARY KEY("index_id","belief_id")
);
--> statement-breakpoint
CREATE TABLE "projection_indexes" (
	"id" text PRIMARY KEY NOT NULL,
	"space" jsonb NOT NULL,
	"checkpoint" bigint,
	"active" boolean NOT NULL
);
--> statement-breakpoint
ALTER TABLE "projection_documents" ADD CONSTRAINT "projection_documents_index_fk" FOREIGN KEY ("index_id") REFERENCES "public"."projection_indexes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "projection_documents_premise_ids" ON "projection_documents" USING gin ("premise_ids");--> statement-breakpoint
CREATE INDEX "projection_documents_source_ids" ON "projection_documents" USING gin ("source_ids");--> statement-breakpoint
CREATE UNIQUE INDEX "projection_indexes_one_active" ON "projection_indexes" USING btree ("active") WHERE "projection_indexes"."active";