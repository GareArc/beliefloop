ALTER TABLE "belief_revisions" ADD COLUMN "replaced_by" jsonb;--> statement-breakpoint
-- Rows from before version 0.6 keep "open" and "held". NOT VALID leaves them unchecked and checks every new row, so an
-- older application cannot write a state that this version has given up. It fails instead.
ALTER TABLE "belief_revisions" ADD CONSTRAINT "belief_revisions_state_current" CHECK (state IN ('active', 'retired')) NOT VALID;
