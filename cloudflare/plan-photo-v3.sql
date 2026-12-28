-- Install only on the private D1 data binding, after plan-d1-lock-v3.sql.
-- Immutable import. A new baseline is required for a changed registry.
CREATE TABLE IF NOT EXISTS bt_photo_sets (
  baseline TEXT PRIMARY KEY NOT NULL REFERENCES bt_generations(gen),
  org TEXT NOT NULL, site TEXT NOT NULL,
  expected INTEGER NOT NULL CHECK(typeof(expected)='integer' AND expected>=0),
  sealed INTEGER NOT NULL DEFAULT 0 CHECK(sealed IN (0,1)),
  UNIQUE(org,site)
);
CREATE TABLE IF NOT EXISTS bt_photo_items (
  baseline TEXT NOT NULL REFERENCES bt_photo_sets(baseline),
  reserve TEXT NOT NULL, plan TEXT NOT NULL, ref TEXT NOT NULL,
  asset TEXT NOT NULL, object_key TEXT NOT NULL, etag TEXT NOT NULL,
  modified TEXT NOT NULL,
  bytes INTEGER NOT NULL CHECK(typeof(bytes)='integer' AND bytes BETWEEN 12 AND 4194304),
  format TEXT NOT NULL CHECK(format IN ('image/jpeg','image/webp','image/png','application/octet-stream')),
  PRIMARY KEY(baseline,reserve,ref)
);
CREATE TRIGGER IF NOT EXISTS bt_photo_begin BEFORE INSERT ON bt_photo_sets
WHEN NEW.sealed!=0 OR EXISTS(SELECT 1 FROM bt_photo_sets
  WHERE baseline=NEW.baseline OR (org=NEW.org AND site=NEW.site))
  OR EXISTS(SELECT 1 FROM bt_generations WHERE org=NEW.org AND site=NEW.site AND state!='blocked')
  OR EXISTS(SELECT 1 FROM bt_plan_writers WHERE org=NEW.org AND site=NEW.site AND status!='released')
  OR NOT EXISTS(
    SELECT 1 FROM bt_plan_writers w JOIN bt_generations g ON g.gen=w.d1_baseline
      JOIN bt_journal_commits j ON j.nonce=w.nonce
      JOIN bt_sheet_commits s ON s.org=w.org AND s.site=w.site
    WHERE w.org=NEW.org AND w.site=NEW.site AND w.d1_baseline=NEW.baseline AND w.d1_seed=1
      AND g.site=NEW.site AND g.org=NEW.org AND g.state='blocked' AND g.valid_until>unixepoch('subsec')*1000
      AND j.org=w.org AND j.site=w.site AND j.sealed=1 AND j.revision=0 AND s.revision=0 AND s.sealed=1)
  OR EXISTS(SELECT 1 FROM bt_journal_commits WHERE org=NEW.org AND site=NEW.site AND revision>0)
  OR EXISTS(SELECT 1 FROM bt_sheet_commits WHERE org=NEW.org AND site=NEW.site AND revision>0)
BEGIN SELECT RAISE(ABORT,'photo baseline mismatch'); END;
CREATE TRIGGER IF NOT EXISTS bt_photo_slot BEFORE INSERT ON bt_photo_items
WHEN EXISTS(SELECT 1 FROM bt_photo_items WHERE baseline=NEW.baseline AND reserve=NEW.reserve AND ref=NEW.ref)
 OR NOT EXISTS(
    SELECT 1 FROM bt_photo_sets s JOIN bt_catalog c ON c.gen=s.baseline AND c.plan=NEW.plan
    JOIN bt_journal_log l ON l.org=s.org AND l.site=s.site AND l.kind='reserves' AND l.revision=0 AND l.ref=NEW.reserve
    WHERE s.baseline=NEW.baseline AND s.sealed=0 AND json_extract(l.body,'$.plan_id') IS NEW.plan
      AND json_extract(l.body,'$.deleted_at') IS NULL AND json_extract(l.body,'$.archived_at') IS NULL
      AND (json_extract(l.body,'$.photo_uri') IS NEW.ref OR EXISTS(
        SELECT 1 FROM json_each(l.body,'$.photos') p WHERE p.type='object' AND json_extract(p.value,'$.uri') IS NEW.ref)))
BEGIN SELECT RAISE(ABORT,'invalid photo link'); END;
CREATE TRIGGER IF NOT EXISTS bt_photo_finish BEFORE UPDATE ON bt_photo_sets
WHEN OLD.sealed!=0 OR NEW.sealed!=1 OR NEW.baseline!=OLD.baseline OR NEW.org!=OLD.org
 OR NEW.site!=OLD.site OR NEW.expected!=OLD.expected
 OR NEW.expected!=(SELECT count(*) FROM bt_photo_items WHERE baseline=OLD.baseline)
 OR EXISTS(SELECT 1 FROM bt_generations WHERE org=NEW.org AND site=NEW.site AND state!='blocked')
 OR EXISTS(SELECT 1 FROM bt_plan_writers WHERE org=NEW.org AND site=NEW.site AND status!='released')
BEGIN SELECT RAISE(ABORT,'incomplete photo registry'); END;
CREATE TRIGGER IF NOT EXISTS bt_photo_no_replace BEFORE UPDATE ON bt_photo_items
BEGIN SELECT RAISE(ABORT,'immutable photo registry'); END;
CREATE TRIGGER IF NOT EXISTS bt_photo_no_erase BEFORE DELETE ON bt_photo_items
BEGIN SELECT RAISE(ABORT,'immutable photo registry'); END;
CREATE TRIGGER IF NOT EXISTS bt_photo_keep_set BEFORE DELETE ON bt_photo_sets
BEGIN SELECT RAISE(ABORT,'immutable photo baseline'); END;

-- Private retention only. Never project these rows into bt_photo_items.
-- The original counter remains the count of plan-bound links. Both tables
-- share a single atomic seal. This extension also applies to an existing
-- schema without replacing any of its triggers or modifying sealed records.
CREATE TABLE IF NOT EXISTS bt_unassigned_photos (
  baseline TEXT NOT NULL REFERENCES bt_photo_sets(baseline),
  reserve TEXT NOT NULL, ref TEXT NOT NULL,
  asset TEXT NOT NULL, object_key TEXT NOT NULL, etag TEXT NOT NULL,
  modified TEXT NOT NULL,
  bytes INTEGER NOT NULL CHECK(typeof(bytes)='integer' AND bytes BETWEEN 12 AND 4194304),
  format TEXT NOT NULL CHECK(format IN ('image/jpeg','image/webp','image/png','application/octet-stream')),
  PRIMARY KEY(baseline,reserve,ref)
);
CREATE TRIGGER IF NOT EXISTS bt_unassigned_photo_slot BEFORE INSERT ON bt_unassigned_photos
WHEN EXISTS(SELECT 1 FROM bt_unassigned_photos WHERE baseline=NEW.baseline AND reserve=NEW.reserve AND ref=NEW.ref)
 OR NOT EXISTS(
    SELECT 1 FROM bt_photo_sets s JOIN bt_journal_log l ON l.org=s.org AND l.site=s.site
      AND l.kind='reserves' AND l.revision=0 AND l.ref=NEW.reserve
    WHERE s.baseline=NEW.baseline AND s.sealed=0 AND json_extract(l.body,'$.id') IS NEW.reserve
      AND json_extract(l.body,'$.organization_id') IS s.org AND json_extract(l.body,'$.chantier_id') IS s.site
      AND json_type(l.body,'$.plan_id')='null'
      AND json_extract(l.body,'$.deleted_at') IS NULL AND json_extract(l.body,'$.archived_at') IS NULL
      AND (json_extract(l.body,'$.photo_uri') IS NEW.ref OR EXISTS(
        SELECT 1 FROM json_each(l.body,'$.photos') p WHERE p.type='object' AND json_extract(p.value,'$.uri') IS NEW.ref)))
BEGIN SELECT RAISE(ABORT,'invalid unassigned photo'); END;
-- Do not trust a count supplied by a caller. Every distinct reference on an
-- active independent reserve must be present in this same baseline.
CREATE TRIGGER IF NOT EXISTS bt_unassigned_photo_finish BEFORE UPDATE ON bt_photo_sets
WHEN EXISTS(
  SELECT 1 FROM bt_journal_log l WHERE l.org=OLD.org AND l.site=OLD.site AND l.kind='reserves' AND l.revision=0
    AND json_type(l.body,'$.plan_id')='null'
    AND json_extract(l.body,'$.deleted_at') IS NULL AND json_extract(l.body,'$.archived_at') IS NULL
    AND ((coalesce(json_extract(l.body,'$.photo_uri'),'')!='' AND NOT EXISTS(
      SELECT 1 FROM bt_unassigned_photos u WHERE u.baseline=OLD.baseline AND u.reserve=l.ref
        AND u.ref IS json_extract(l.body,'$.photo_uri')))
    OR EXISTS(SELECT 1 FROM json_each(l.body,'$.photos') p WHERE json_type(l.body,'$.photos')!='null'
      AND (p.type!='object' OR NOT EXISTS(
      SELECT 1 FROM bt_unassigned_photos u WHERE u.baseline=OLD.baseline AND u.reserve=l.ref
        AND u.ref IS json_extract(p.value,'$.uri'))))))
BEGIN SELECT RAISE(ABORT,'incomplete unassigned photos'); END;
CREATE TRIGGER IF NOT EXISTS bt_unassigned_photo_no_replace BEFORE UPDATE ON bt_unassigned_photos
BEGIN SELECT RAISE(ABORT,'immutable photo registry'); END;
CREATE TRIGGER IF NOT EXISTS bt_unassigned_photo_no_erase BEFORE DELETE ON bt_unassigned_photos
BEGIN SELECT RAISE(ABORT,'immutable photo registry'); END;
