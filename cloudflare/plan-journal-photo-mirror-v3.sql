-- Optional private D1 mirror. Install only after plan-journal-projection-v3.sql
-- under the closed publication gate. Rows are opaque indexes, never grants.
CREATE TABLE bt_plan_journal_photos (
  gen TEXT NOT NULL REFERENCES bt_plan_journal_manifests(gen) ON DELETE CASCADE,
  actor TEXT NOT NULL,
  selector TEXT NOT NULL CHECK(length(selector)=64 AND selector NOT GLOB '*[^a-f0-9]*'),
  digest TEXT NOT NULL CHECK(length(digest)=64 AND digest NOT GLOB '*[^a-f0-9]*'),
  payload TEXT NOT NULL CHECK(length(CAST(payload AS BLOB)) BETWEEN 1 AND 1048576
    AND json_valid(payload) AND json_type(payload) IS 'object'
    AND json_extract(payload,'$.generation') IS gen
    AND json_extract(payload,'$.selection') IS selector
    AND json_type(payload,'$.entries') IS 'array'
    AND json_array_length(payload,'$.entries') BETWEEN 0 AND 7500),
  PRIMARY KEY(gen,actor),
  UNIQUE(gen,selector),
  FOREIGN KEY(gen,actor) REFERENCES bt_grants(gen,actor) ON DELETE CASCADE
) STRICT;
-- D1 validates the declared leaf and scope. The trusted helper verifies the
-- actual payload digest on both sides of publication and again on each read.
CREATE TRIGGER bt_journal_photos_scope BEFORE INSERT ON bt_plan_journal_photos
WHEN EXISTS(SELECT 1 FROM bt_plan_journal_photos
  WHERE gen=NEW.gen AND (actor=NEW.actor OR selector=NEW.selector))
OR NOT EXISTS(
  SELECT 1 FROM bt_generations g JOIN bt_grants a ON a.gen=g.gen
    JOIN bt_plan_journal_manifests m ON m.gen=g.gen, json_each(m.manifest,'$[6]') leaf
  WHERE g.gen=NEW.gen AND g.state IN ('active','staging') AND a.actor=NEW.actor
    AND a.role IN ('admin','conducteur','chef_equipe')
    AND json_type(a.control,'$.enabled') IS 'true'
    AND json_type(a.control,'$.photos_private') IS 'true'
    AND json_type(a.control,'$.documents_private') IS 'true'
    AND json_extract(leaf.value,'$[0]') IS NEW.selector
    AND json_extract(leaf.value,'$[1]') IS NEW.digest)
BEGIN SELECT RAISE(ABORT,'invalid photo index'); END;
CREATE TRIGGER bt_journal_photos_frozen BEFORE UPDATE ON bt_plan_journal_photos
BEGIN SELECT RAISE(ABORT,'sealed photo index'); END;
CREATE TRIGGER bt_journal_photos_active BEFORE DELETE ON bt_plan_journal_photos
WHEN EXISTS(SELECT 1 FROM bt_generations WHERE gen=OLD.gen AND state<>'blocked')
BEGIN SELECT RAISE(ABORT,'live photo index'); END;
