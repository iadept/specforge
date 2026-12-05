ALTER TABLE "space" ALTER COLUMN "feature_commit_message" SET DEFAULT 'Feature: $name';
--> statement-breakpoint
UPDATE "space" SET "feature_commit_message" = replace("feature_commit_message", '%name%', '$name');
