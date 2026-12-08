ALTER TABLE "space" ALTER COLUMN "feature_commit_message" SET DEFAULT 'Sync: $name';--> statement-breakpoint
ALTER TABLE "space" ALTER COLUMN "feature_done_commit_message" SET DEFAULT 'Done: $name';--> statement-breakpoint
UPDATE "space" SET "feature_commit_message" = 'Sync: $name' WHERE "feature_commit_message" = 'Feature: $name';
--> statement-breakpoint
UPDATE "space" SET "feature_done_commit_message" = 'Done: $name' WHERE "feature_done_commit_message" = '$name';
