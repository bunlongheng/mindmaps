-- Version history and Trash, so a map is never lost to a bad save or a delete.
-- mindmap_versions keeps an earlier copy of a map, taken before a save overwrites it
-- (at most 1 every 10 minutes, newest 50 per map). deleted_at puts a deleted map in
-- the Trash for 30 days instead of removing the row.
-- Additive only: the DB is shared with production. Run as the schema owner.

CREATE TABLE IF NOT EXISTS mindmap_versions (
  id         bigserial   PRIMARY KEY,
  map_id     uuid        NOT NULL,
  user_id    uuid        NOT NULL,
  name       text        NOT NULL,
  type       text        NOT NULL,
  nodes      jsonb       NOT NULL,
  saved_at   timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS mindmap_versions_map_idx ON mindmap_versions (map_id, created_at DESC);
GRANT SELECT, INSERT, DELETE ON mindmap_versions TO mindmaps_api;
GRANT USAGE ON SEQUENCE mindmap_versions_id_seq TO mindmaps_api;

ALTER TABLE mindmaps ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
