CREATE SCHEMA IF NOT EXISTS "msl";
--> statement-breakpoint
CREATE TABLE "msl"."audit_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"actor_id" uuid,
	"actor_ip" text,
	"action" text NOT NULL,
	"target_type" text,
	"target_id" text,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "msl"."checks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"system_id" uuid NOT NULL,
	"checked_at" timestamp with time zone NOT NULL,
	"raw_status" text NOT NULL,
	"health_http_status" integer,
	"health_body_status" text,
	"health_latency_ms" integer NOT NULL,
	"health_error_code" text,
	"health_body_excerpt" text,
	"ready_http_status" integer,
	"ready_body_status" text,
	"ready_latency_ms" integer,
	"ready_error_code" text,
	"ready_body_excerpt" text,
	"version" text,
	"commit" text,
	CONSTRAINT "checks_raw_status_check" CHECK (raw_status in ('UP', 'DEGRADED', 'DOWN'))
);
--> statement-breakpoint
CREATE TABLE "msl"."incidents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"system_id" uuid NOT NULL,
	"status" text NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone,
	"first_error_code" text,
	"last_error_code" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "incidents_status_check" CHECK (status in ('DOWN', 'DEGRADED'))
);
--> statement-breakpoint
CREATE TABLE "msl"."systems" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"environment" text NOT NULL,
	"health_url" text NOT NULL,
	"ready_url" text,
	"interval_seconds" integer DEFAULT 30 NOT NULL,
	"timeout_ms" integer DEFAULT 5000 NOT NULL,
	"allow_self_signed" boolean DEFAULT false NOT NULL,
	"auth_header_name" text,
	"auth_header_value_enc" text,
	"is_paused" boolean DEFAULT false NOT NULL,
	"current_status" text DEFAULT 'UNKNOWN' NOT NULL,
	"consecutive_failures" integer DEFAULT 0 NOT NULL,
	"last_checked_at" timestamp with time zone,
	"last_version" text,
	"last_commit" text,
	"last_error_code" text,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "systems_environment_check" CHECK (environment in ('PROD', 'QA', 'DEV')),
	CONSTRAINT "systems_interval_check" CHECK (interval_seconds between 10 and 3600),
	CONSTRAINT "systems_timeout_check" CHECK (timeout_ms between 500 and 30000),
	CONSTRAINT "systems_status_check" CHECK (current_status in ('UNKNOWN', 'UP', 'DEGRADED', 'DOWN', 'PAUSED'))
);
--> statement-breakpoint
CREATE TABLE "msl"."users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"username" text NOT NULL,
	"password_hash" text NOT NULL,
	"role" text NOT NULL,
	"token_version" integer DEFAULT 0 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"last_login_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_role_check" CHECK (role in ('admin', 'viewer')),
	CONSTRAINT "users_username_lower_check" CHECK (username = lower(username))
);
--> statement-breakpoint
ALTER TABLE "msl"."audit_events" ADD CONSTRAINT "audit_events_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "msl"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "msl"."checks" ADD CONSTRAINT "checks_system_id_systems_id_fk" FOREIGN KEY ("system_id") REFERENCES "msl"."systems"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "msl"."incidents" ADD CONSTRAINT "incidents_system_id_systems_id_fk" FOREIGN KEY ("system_id") REFERENCES "msl"."systems"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "audit_events_occurred_idx" ON "msl"."audit_events" USING btree ("occurred_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "audit_events_target_idx" ON "msl"."audit_events" USING btree ("target_type","target_id");--> statement-breakpoint
CREATE INDEX "checks_system_checked_idx" ON "msl"."checks" USING btree ("system_id","checked_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "checks_checked_idx" ON "msl"."checks" USING btree ("checked_at");--> statement-breakpoint
CREATE INDEX "incidents_system_started_idx" ON "msl"."incidents" USING btree ("system_id","started_at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "incidents_one_open_key" ON "msl"."incidents" USING btree ("system_id") WHERE ended_at is null;--> statement-breakpoint
CREATE UNIQUE INDEX "systems_name_active_key" ON "msl"."systems" USING btree ("name") WHERE deleted_at is null;--> statement-breakpoint
CREATE INDEX "systems_due_idx" ON "msl"."systems" USING btree ("is_paused","last_checked_at") WHERE deleted_at is null;--> statement-breakpoint
CREATE UNIQUE INDEX "users_username_key" ON "msl"."users" USING btree ("username");