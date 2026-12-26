ALTER TABLE "changeset" DROP COLUMN "git_branch";--> statement-breakpoint
ALTER TABLE "changeset" DROP COLUMN "head_git_sha";--> statement-breakpoint
ALTER TABLE "changeset" DROP COLUMN "git_synced_at";--> statement-breakpoint
ALTER TABLE "space" DROP COLUMN "create_branch_on_create";--> statement-breakpoint
ALTER TABLE "space" DROP COLUMN "auto_sync_features";--> statement-breakpoint
ALTER TABLE "space" DROP COLUMN "delete_branch_on_done";--> statement-breakpoint
ALTER TABLE "space" DROP COLUMN "delete_branch_on_delete";