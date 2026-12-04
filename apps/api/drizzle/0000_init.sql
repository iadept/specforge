CREATE TYPE "public"."change_op" AS ENUM('create', 'update', 'move', 'delete');--> statement-breakpoint
CREATE TYPE "public"."changeset_status" AS ENUM('draft', 'in_progress', 'done');--> statement-breakpoint
CREATE TYPE "public"."feature_event_kind" AS ENUM('created', 'doc_created', 'doc_updated', 'doc_deleted', 'status_changed', 'owner_changed', 'description_changed', 'rebased', 'merged');--> statement-breakpoint
CREATE TYPE "public"."git_provider" AS ENUM('gitlab', 'github', 'local');--> statement-breakpoint
CREATE TYPE "public"."node_kind" AS ENUM('folder', 'doc');--> statement-breakpoint
CREATE TYPE "public"."rejected_change_status" AS ENUM('pending', 'accepted', 'dismissed');--> statement-breakpoint
CREATE TYPE "public"."review_verdict" AS ENUM('approve', 'request_changes');--> statement-breakpoint
CREATE TYPE "public"."token_kind" AS ENUM('personal', 'agent');--> statement-breakpoint
CREATE TYPE "public"."user_status" AS ENUM('active', 'blocked');--> statement-breakpoint
CREATE TABLE "api_token" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"space_id" uuid,
	"kind" "token_kind" NOT NULL,
	"scopes" text[] DEFAULT '{}'::text[] NOT NULL,
	"token_hash" text NOT NULL,
	"last_used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "api_token_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "blob" (
	"sha256" text PRIMARY KEY NOT NULL,
	"body" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "changeset" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"title" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"status" "changeset_status" DEFAULT 'draft' NOT NULL,
	"base_snapshot_id" uuid,
	"code_repo_url" text,
	"git_branch" text,
	"head_git_sha" text,
	"ticket_url" text,
	"author_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "changeset_change" (
	"changeset_id" uuid NOT NULL,
	"node_id" uuid NOT NULL,
	"op" "change_op" NOT NULL,
	"base_version_id" uuid,
	"new_version_id" uuid,
	CONSTRAINT "changeset_change_changeset_id_node_id_pk" PRIMARY KEY("changeset_id","node_id")
);
--> statement-breakpoint
CREATE TABLE "changeset_event" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"changeset_id" uuid NOT NULL,
	"kind" "feature_event_kind" NOT NULL,
	"actor_id" uuid,
	"node_id" uuid,
	"version_id" uuid,
	"data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "changeset_review" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"changeset_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"verdict" "review_verdict" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "comment" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"changeset_id" uuid NOT NULL,
	"node_id" uuid NOT NULL,
	"anchor" jsonb,
	"author_id" uuid,
	"body" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "node" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"kind" "node_kind" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "node_current" (
	"node_id" uuid PRIMARY KEY NOT NULL,
	"space_id" uuid NOT NULL,
	"node_version_id" uuid NOT NULL,
	"path" text NOT NULL,
	"search" "tsvector"
);
--> statement-breakpoint
CREATE TABLE "node_version" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"node_id" uuid NOT NULL,
	"parent_id" uuid,
	"slug" text NOT NULL,
	"sort_key" text NOT NULL,
	"blob_sha" text,
	"meta" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"author_id" uuid,
	"changeset_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "oauth_client" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"redirect_uris" text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "oauth_code" (
	"code_hash" text PRIMARY KEY NOT NULL,
	"client_id" text NOT NULL,
	"user_id" uuid NOT NULL,
	"redirect_uri" text NOT NULL,
	"code_challenge" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "oauth_token" (
	"token_hash" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"client_id" text NOT NULL,
	"user_id" uuid NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "rejected_change" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"changeset_id" uuid NOT NULL,
	"node_id" uuid NOT NULL,
	"git_sha" text NOT NULL,
	"blob_sha" text NOT NULL,
	"status" "rejected_change_status" DEFAULT 'pending' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "session" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"impersonator_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "snapshot" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"parent_snapshot_id" uuid,
	"git_sha" text,
	"author_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "snapshot_entry" (
	"snapshot_id" uuid NOT NULL,
	"node_id" uuid NOT NULL,
	"node_version_id" uuid NOT NULL,
	CONSTRAINT "snapshot_entry_snapshot_id_node_id_pk" PRIMARY KEY("snapshot_id","node_id")
);
--> statement-breakpoint
CREATE TABLE "space" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"git_provider" "git_provider" DEFAULT 'gitlab' NOT NULL,
	"git_host_url" text,
	"gitlab_project_id" integer,
	"github_repo" text,
	"local_repo_path" text,
	"git_url" text,
	"default_branch" text DEFAULT 'main' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "space_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "space_git_token" (
	"space_id" uuid PRIMARY KEY NOT NULL,
	"token_encrypted" text NOT NULL,
	"username" text NOT NULL,
	"name" text NOT NULL,
	"web_url" text NOT NULL,
	"token_name" text,
	"scopes" text[],
	"expires_at" text,
	"added_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sync_state" (
	"space_id" uuid NOT NULL,
	"branch" text NOT NULL,
	"last_synced_sha" text,
	"ignored" boolean DEFAULT false NOT NULL,
	CONSTRAINT "sync_state_space_id_branch_pk" PRIMARY KEY("space_id","branch")
);
--> statement-breakpoint
CREATE TABLE "template" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"name" text NOT NULL,
	"body" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "user" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" text NOT NULL,
	"name" text NOT NULL,
	"password_hash" text NOT NULL,
	"is_admin" boolean DEFAULT false NOT NULL,
	"status" "user_status" DEFAULT 'active' NOT NULL,
	"must_change_password" boolean DEFAULT false NOT NULL,
	"gitlab_user_id" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "api_token" ADD CONSTRAINT "api_token_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "api_token" ADD CONSTRAINT "api_token_space_id_space_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."space"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "changeset" ADD CONSTRAINT "changeset_space_id_space_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."space"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "changeset" ADD CONSTRAINT "changeset_base_snapshot_id_snapshot_id_fk" FOREIGN KEY ("base_snapshot_id") REFERENCES "public"."snapshot"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "changeset" ADD CONSTRAINT "changeset_author_id_user_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "changeset_change" ADD CONSTRAINT "changeset_change_changeset_id_changeset_id_fk" FOREIGN KEY ("changeset_id") REFERENCES "public"."changeset"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "changeset_change" ADD CONSTRAINT "changeset_change_node_id_node_id_fk" FOREIGN KEY ("node_id") REFERENCES "public"."node"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "changeset_change" ADD CONSTRAINT "changeset_change_base_version_id_node_version_id_fk" FOREIGN KEY ("base_version_id") REFERENCES "public"."node_version"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "changeset_change" ADD CONSTRAINT "changeset_change_new_version_id_node_version_id_fk" FOREIGN KEY ("new_version_id") REFERENCES "public"."node_version"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "changeset_event" ADD CONSTRAINT "changeset_event_changeset_id_changeset_id_fk" FOREIGN KEY ("changeset_id") REFERENCES "public"."changeset"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "changeset_event" ADD CONSTRAINT "changeset_event_actor_id_user_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "changeset_event" ADD CONSTRAINT "changeset_event_node_id_node_id_fk" FOREIGN KEY ("node_id") REFERENCES "public"."node"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "changeset_event" ADD CONSTRAINT "changeset_event_version_id_node_version_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."node_version"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "changeset_review" ADD CONSTRAINT "changeset_review_changeset_id_changeset_id_fk" FOREIGN KEY ("changeset_id") REFERENCES "public"."changeset"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "changeset_review" ADD CONSTRAINT "changeset_review_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comment" ADD CONSTRAINT "comment_changeset_id_changeset_id_fk" FOREIGN KEY ("changeset_id") REFERENCES "public"."changeset"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comment" ADD CONSTRAINT "comment_node_id_node_id_fk" FOREIGN KEY ("node_id") REFERENCES "public"."node"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comment" ADD CONSTRAINT "comment_author_id_user_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "node" ADD CONSTRAINT "node_space_id_space_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."space"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "node_current" ADD CONSTRAINT "node_current_node_id_node_id_fk" FOREIGN KEY ("node_id") REFERENCES "public"."node"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "node_current" ADD CONSTRAINT "node_current_space_id_space_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."space"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "node_current" ADD CONSTRAINT "node_current_node_version_id_node_version_id_fk" FOREIGN KEY ("node_version_id") REFERENCES "public"."node_version"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "node_version" ADD CONSTRAINT "node_version_node_id_node_id_fk" FOREIGN KEY ("node_id") REFERENCES "public"."node"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "node_version" ADD CONSTRAINT "node_version_parent_id_node_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."node"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "node_version" ADD CONSTRAINT "node_version_blob_sha_blob_sha256_fk" FOREIGN KEY ("blob_sha") REFERENCES "public"."blob"("sha256") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "node_version" ADD CONSTRAINT "node_version_author_id_user_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "node_version" ADD CONSTRAINT "node_version_changeset_id_changeset_id_fk" FOREIGN KEY ("changeset_id") REFERENCES "public"."changeset"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_code" ADD CONSTRAINT "oauth_code_client_id_oauth_client_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."oauth_client"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_code" ADD CONSTRAINT "oauth_code_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_token" ADD CONSTRAINT "oauth_token_client_id_oauth_client_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."oauth_client"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_token" ADD CONSTRAINT "oauth_token_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rejected_change" ADD CONSTRAINT "rejected_change_changeset_id_changeset_id_fk" FOREIGN KEY ("changeset_id") REFERENCES "public"."changeset"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rejected_change" ADD CONSTRAINT "rejected_change_node_id_node_id_fk" FOREIGN KEY ("node_id") REFERENCES "public"."node"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rejected_change" ADD CONSTRAINT "rejected_change_blob_sha_blob_sha256_fk" FOREIGN KEY ("blob_sha") REFERENCES "public"."blob"("sha256") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session" ADD CONSTRAINT "session_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session" ADD CONSTRAINT "session_impersonator_id_user_id_fk" FOREIGN KEY ("impersonator_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "snapshot" ADD CONSTRAINT "snapshot_space_id_space_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."space"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "snapshot" ADD CONSTRAINT "snapshot_parent_snapshot_id_snapshot_id_fk" FOREIGN KEY ("parent_snapshot_id") REFERENCES "public"."snapshot"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "snapshot" ADD CONSTRAINT "snapshot_author_id_user_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "snapshot_entry" ADD CONSTRAINT "snapshot_entry_snapshot_id_snapshot_id_fk" FOREIGN KEY ("snapshot_id") REFERENCES "public"."snapshot"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "snapshot_entry" ADD CONSTRAINT "snapshot_entry_node_id_node_id_fk" FOREIGN KEY ("node_id") REFERENCES "public"."node"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "snapshot_entry" ADD CONSTRAINT "snapshot_entry_node_version_id_node_version_id_fk" FOREIGN KEY ("node_version_id") REFERENCES "public"."node_version"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "space_git_token" ADD CONSTRAINT "space_git_token_space_id_space_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."space"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "space_git_token" ADD CONSTRAINT "space_git_token_added_by_user_id_fk" FOREIGN KEY ("added_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sync_state" ADD CONSTRAINT "sync_state_space_id_space_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."space"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "template" ADD CONSTRAINT "template_space_id_space_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."space"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "changeset_space_idx" ON "changeset" USING btree ("space_id","status");--> statement-breakpoint
CREATE INDEX "changeset_event_changeset_idx" ON "changeset_event" USING btree ("changeset_id","created_at");--> statement-breakpoint
CREATE INDEX "comment_changeset_idx" ON "comment" USING btree ("changeset_id","node_id");--> statement-breakpoint
CREATE INDEX "node_space_idx" ON "node" USING btree ("space_id");--> statement-breakpoint
CREATE UNIQUE INDEX "node_current_path_idx" ON "node_current" USING btree ("space_id","path");--> statement-breakpoint
CREATE INDEX "node_current_search_idx" ON "node_current" USING gin ("search");--> statement-breakpoint
CREATE INDEX "node_version_node_idx" ON "node_version" USING btree ("node_id");--> statement-breakpoint
CREATE INDEX "oauth_token_user_idx" ON "oauth_token" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "session_user_idx" ON "session" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "snapshot_space_idx" ON "snapshot" USING btree ("space_id","created_at");--> statement-breakpoint
CREATE INDEX "template_space_idx" ON "template" USING btree ("space_id");--> statement-breakpoint
CREATE UNIQUE INDEX "user_email_lower_idx" ON "user" USING btree (lower("email"));