-- Team invites (RAZ-1106): an owner emails a one-time link, or shares a link
-- several people can use, instead of waiting for each person to ask to join.
-- email is null on a shareable link. status: pending | accepted | revoked.
--
-- Additive and idempotent. Applied by scripts/db-migrate.ts on deploy.
--
-- Rollback:
--   DROP TABLE IF EXISTS profile_team_invites;

CREATE TABLE IF NOT EXISTS "profile_team_invites" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "profile_id" uuid NOT NULL REFERENCES "profiles"("id") ON DELETE CASCADE,
  "kind" text NOT NULL,
  "email" text,
  "role" text NOT NULL DEFAULT 'editor',
  "title" text,
  "token" text NOT NULL UNIQUE,
  "invited_by" uuid REFERENCES "dancers"("id") ON DELETE SET NULL,
  "status" text NOT NULL DEFAULT 'pending',
  "accepted_by" uuid REFERENCES "dancers"("id") ON DELETE SET NULL,
  "created_at" timestamp DEFAULT now(),
  "expires_at" timestamp NOT NULL,
  "accepted_at" timestamp
);

CREATE INDEX IF NOT EXISTS "profile_team_invites_profile_idx" ON "profile_team_invites" ("profile_id");

CREATE UNIQUE INDEX IF NOT EXISTS "profile_team_invites_pending_email"
  ON "profile_team_invites" ("profile_id", "email")
  WHERE kind = 'email' AND status = 'pending';

CREATE UNIQUE INDEX IF NOT EXISTS "profile_team_invites_pending_link"
  ON "profile_team_invites" ("profile_id")
  WHERE kind = 'link' AND status = 'pending';
