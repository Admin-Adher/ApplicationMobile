-- Optional. Install only on the private D1 binding after plan-photo-v3.sql.
-- Entries contain sensitive device paths. No public Worker or sync lookup.
CREATE TABLE IF NOT EXISTS bt_deferred_covers (
  baseline TEXT PRIMARY KEY NOT NULL REFERENCES bt_generations(gen),
  org TEXT NOT NULL, site TEXT NOT NULL,
  nonce TEXT NOT NULL REFERENCES bt_plan_writers(nonce),
  expiry INTEGER NOT NULL CHECK(typeof(expiry)='integer'),
  total INTEGER NOT NULL CHECK(typeof(total)='integer' AND total>0),
  entries TEXT NOT NULL CHECK(typeof(entries)='text' AND length(CAST(entries AS BLOB))<=98304
    AND json_valid(entries) AND json_type(entries)='array' AND json_array_length(entries) BETWEEN 1 AND min(3,total)),
  UNIQUE(org,site)
);

-- Only the original seed writer can retain a set. Require the exact private
-- baseline references, including the reserve versions and drawing IDs.
CREATE TRIGGER IF NOT EXISTS bt_deferred_begin BEFORE INSERT ON bt_deferred_covers
WHEN EXISTS(SELECT 1 FROM bt_deferred_covers WHERE baseline=NEW.baseline OR (org=NEW.org AND site=NEW.site))
  OR NEW.expiry<=unixepoch('subsec')*1000 OR NEW.expiry>unixepoch('subsec')*1000+3600000
  OR EXISTS(SELECT 1 FROM bt_journal_commits WHERE org=NEW.org AND site=NEW.site)
  OR NOT EXISTS(
    SELECT 1 FROM bt_plan_writers w JOIN bt_generations g ON g.gen=w.d1_baseline
      JOIN bt_journal_fenced f ON f.nonce=w.nonce
    WHERE w.org=NEW.org AND w.site=NEW.site AND w.nonce=NEW.nonce AND w.d1_seed=1
      AND g.site=NEW.site AND g.org=NEW.org AND g.gen=NEW.baseline
      AND g.state='blocked' AND g.valid_until>unixepoch('subsec')*1000)
  OR json_array_length(NEW.entries)!=(SELECT count(DISTINCT json_extract(value,'$.reserve')) FROM json_each(NEW.entries))
  OR json_array_length(NEW.entries)!=(SELECT count(DISTINCT json_extract(value,'$.uri')) FROM json_each(NEW.entries))
  OR EXISTS(
    SELECT 1 FROM json_each(NEW.entries) a WHERE NOT EXISTS(
      SELECT 1 FROM bt_sync_pages p, json_each(p.rows_json) r
      WHERE p.gen=NEW.baseline AND p.kind='reserves'
        AND json_extract(r.value,'$[0]')=json_extract(a.value,'$.reserve')
        AND json_extract(r.value,'$[2].organization_id')=NEW.org
        AND json_extract(r.value,'$[2].chantier_id')=NEW.site
        AND json_extract(r.value,'$[2].plan_id')=json_extract(a.value,'$.plan')
        AND json_extract(r.value,'$[2].version')=json_extract(a.value,'$.version')
        AND json_extract(r.value,'$[2].photo_uri')=json_extract(a.value,'$.uri')
        -- Avoid a long GLOB pattern, rejected by the hosted D1 engine.
        AND instr(json_extract(a.value,'$.uri'),'file:///data/')=1
        AND instr(substr(json_extract(a.value,'$.uri'),14),'/com.buildtrack.app/files/photos/reserve_')>1
        AND json_type(r.value,'$[2].archived_at')='null' AND json_type(r.value,'$[2].deleted_at')='null'))
BEGIN SELECT RAISE(ABORT,'invalid deferred cover inventory'); END;

-- The original number of active links must reconcile at the atomic seal,
-- including independent references. No deferred path becomes a storage key.
CREATE TRIGGER IF NOT EXISTS bt_deferred_seal BEFORE UPDATE OF sealed ON bt_photo_sets
WHEN EXISTS(
  SELECT 1 FROM bt_deferred_covers d WHERE d.baseline=OLD.baseline AND (
    d.expiry<=unixepoch('subsec')*1000 OR d.org!=OLD.org OR d.site!=OLD.site OR
    d.total!=OLD.expected+json_array_length(d.entries)
      +(SELECT count(*) FROM bt_unassigned_photos WHERE baseline=d.baseline)
    OR EXISTS(
      SELECT 1 FROM json_each(d.entries) a WHERE NOT EXISTS(
        SELECT 1 FROM bt_journal_log l WHERE l.org=d.org AND l.site=d.site AND l.kind='reserves'
          AND l.revision=0 AND l.ref=json_extract(a.value,'$.reserve')
          AND json_extract(l.body,'$.plan_id')=json_extract(a.value,'$.plan')
          AND json_extract(l.body,'$.version')=json_extract(a.value,'$.version')
          AND json_type(l.body,'$.photo_uri')='null'))))
BEGIN SELECT RAISE(ABORT,'deferred cover seal mismatch'); END;

CREATE TRIGGER IF NOT EXISTS bt_deferred_keep BEFORE UPDATE ON bt_deferred_covers
BEGIN SELECT RAISE(ABORT,'immutable deferred covers'); END;
CREATE TRIGGER IF NOT EXISTS bt_deferred_no_delete BEFORE DELETE ON bt_deferred_covers
BEGIN SELECT RAISE(ABORT,'immutable deferred covers'); END;
