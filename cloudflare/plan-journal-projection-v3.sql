-- Optional private D1 mirror. No secret, validation receipt or user grant.
-- Apply only before enrolling the reviewed D1 schema under a closed gate.
CREATE TABLE bt_plan_journal_manifests (
  gen TEXT PRIMARY KEY NOT NULL REFERENCES bt_generations(gen) ON DELETE CASCADE,
  epoch TEXT NOT NULL REFERENCES bt_generations(gen),
  revision TEXT NOT NULL CHECK(
    length(revision) BETWEEN 1 AND 19 AND revision NOT GLOB '*[^0-9]*'
    AND (revision='0' OR substr(revision,1,1)<>'0')
    AND (length(revision)<19 OR revision<='9223372036854775807')),
  manifest TEXT NOT NULL CHECK(length(CAST(manifest AS BLOB)) BETWEEN 1 AND 1048576 AND
    json_valid(manifest) AND json_array_length(manifest) IS 7
    AND json_extract(manifest,'$[0]') IS 'bt-plan-views-v1'
    AND json_extract(manifest,'$[3]') IS epoch
    AND json_extract(manifest,'$[4]') IS revision
    AND json_extract(manifest,'$[5]') IS gen
    AND json_type(manifest,'$[6]') IS 'array'
    AND json_array_length(manifest,'$[6]') BETWEEN 1 AND 7500),
  UNIQUE(epoch,revision)
) STRICT;
CREATE TRIGGER bt_journal_manifest_scope BEFORE INSERT ON bt_plan_journal_manifests
WHEN EXISTS(SELECT 1 FROM bt_plan_journal_manifests
  WHERE gen=NEW.gen OR (epoch=NEW.epoch AND revision=NEW.revision))
OR NOT EXISTS(SELECT 1 FROM bt_generations g JOIN bt_generations b ON b.gen=NEW.epoch
  AND b.org=g.org AND b.site=g.site WHERE g.gen=NEW.gen AND g.state IN ('active','staging')
  AND g.org=json_extract(NEW.manifest,'$[1]') AND g.site=json_extract(NEW.manifest,'$[2]'))
BEGIN SELECT RAISE(ABORT,'invalid projection'); END;
CREATE TRIGGER bt_journal_manifest_frozen BEFORE UPDATE ON bt_plan_journal_manifests
BEGIN SELECT RAISE(ABORT,'sealed projection'); END;
CREATE TRIGGER bt_journal_manifest_active BEFORE DELETE ON bt_plan_journal_manifests
WHEN EXISTS(SELECT 1 FROM bt_generations WHERE gen=OLD.gen AND state<>'blocked')
BEGIN SELECT RAISE(ABORT,'live projection'); END;
