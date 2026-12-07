ALTER TABLE "space" ADD COLUMN "create_branch_on_create" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "space" ADD COLUMN "delete_branch_on_done" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "space" ADD COLUMN "delete_branch_on_delete" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "space" ADD COLUMN "feature_done_commit_message" text DEFAULT '$name' NOT NULL;