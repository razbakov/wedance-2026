-- A website visitors see is one history row (published_version_id). The
-- content column stays the working copy: the editor, an AI app and preview
-- links. Empty pointer: nothing is public, the address returns 404.
-- Saves do not move the pointer. Publish points it at the working copy.
--
-- Sites that were already public (published missing or true on the JSON)
-- point at their latest history row, so they stay live with no pending draft.
--
-- Additive and idempotent. Applied by scripts/db-migrate.ts on deploy.
--
-- Rollback:
--   ALTER TABLE profile_sites DROP COLUMN IF EXISTS published_version_id;

ALTER TABLE profile_sites
  ADD COLUMN IF NOT EXISTS published_version_id uuid REFERENCES profile_site_versions(id) ON DELETE SET NULL;

UPDATE profile_sites s
SET published_version_id = v.id
FROM (
  SELECT DISTINCT ON (profile_id) id, profile_id
  FROM profile_site_versions
  ORDER BY profile_id, saved_at DESC
) v
WHERE s.profile_id = v.profile_id
  AND s.published_version_id IS NULL
  AND COALESCE(s.content->>'published', 'true') <> 'false';
