-- Private D1 binding. Never issue grants to applications using the legacy
-- writers. A trusted writer must fence the current generation FIRST, before
-- any change in membership, visibility, content, review or media policy.
CREATE TABLE IF NOT EXISTS bt_generations (
  gen TEXT PRIMARY KEY NOT NULL,
  org TEXT NOT NULL, site TEXT NOT NULL, site_name TEXT NOT NULL,
  ai INTEGER NOT NULL CHECK (ai IN (0,1)),
  expected_plans INTEGER NOT NULL CHECK (expected_plans BETWEEN 1 AND 500),
  expected_pins INTEGER NOT NULL CHECK (expected_pins >= 0),
  state TEXT NOT NULL DEFAULT 'staging' CHECK (state IN ('staging','active','blocked')),
  valid_until INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS bt_active_site ON bt_generations(org,site) WHERE state='active';
CREATE TABLE IF NOT EXISTS bt_catalog (
  gen TEXT NOT NULL REFERENCES bt_generations(gen) ON DELETE CASCADE,
  plan TEXT NOT NULL,
  meta TEXT NOT NULL CHECK (json_valid(meta) AND json_extract(meta,'$.id') IS plan),
  selection TEXT NOT NULL CHECK (json_valid(selection) AND json_extract(selection,'$.id') IS plan),
  candidate TEXT NOT NULL CHECK (json_valid(candidate) AND json_extract(candidate,'$.resource_id') IS plan),
  prepared TEXT NOT NULL CHECK (json_valid(prepared) AND json_extract(prepared,'$.version') IS 2),
  pins TEXT NOT NULL CHECK (json_valid(pins) AND json_type(pins)='array' AND json_array_length(pins)<=500),
  menu_position INTEGER CHECK(menu_position IS NULL OR (typeof(menu_position)='integer' AND menu_position BETWEEN 0 AND 499)),
  PRIMARY KEY(gen,plan)
);
-- All rows in one generation use the same ordering scheme. A complete
-- generation with distinct positions in [0,expected_plans) has no gaps.
CREATE UNIQUE INDEX IF NOT EXISTS bt_menu_order ON bt_catalog(gen,menu_position);
CREATE TRIGGER IF NOT EXISTS bt_menu_position BEFORE INSERT ON bt_catalog
WHEN NEW.menu_position >= (SELECT expected_plans FROM bt_generations WHERE gen=NEW.gen)
  OR (NEW.menu_position IS NULL AND EXISTS(
    SELECT 1 FROM bt_catalog WHERE gen=NEW.gen AND menu_position IS NOT NULL))
  OR (NEW.menu_position IS NOT NULL AND EXISTS(
    SELECT 1 FROM bt_catalog WHERE gen=NEW.gen AND menu_position IS NULL))
BEGIN SELECT RAISE(ABORT,'invalid menu position'); END;
-- Full-site projections only. A writer must verify exact equality with
-- the actor's visible menu, visible pins and bound assets before granting.
CREATE TABLE IF NOT EXISTS bt_grants (
  gen TEXT NOT NULL REFERENCES bt_generations(gen) ON DELETE CASCADE,
  actor TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','super_admin','conducteur','chef_equipe')),
  permissions TEXT NOT NULL CHECK (json_valid(permissions) AND json_type(permissions)='object'),
  control TEXT NOT NULL CHECK (json_valid(control) AND json_type(control,'$.enabled') IN ('true','false')),
  valid_until INTEGER NOT NULL,
  PRIMARY KEY(gen,actor)
);
CREATE TABLE IF NOT EXISTS bt_review (
  gen TEXT NOT NULL, actor TEXT NOT NULL, plan TEXT NOT NULL,
  review TEXT NOT NULL CHECK (json_valid(review) AND json_type(review)='object'),
  PRIMARY KEY(gen,actor,plan),
  FOREIGN KEY(gen,actor) REFERENCES bt_grants(gen,actor) ON DELETE CASCADE,
  FOREIGN KEY(gen,plan) REFERENCES bt_catalog(gen,plan) ON DELETE CASCADE
);
CREATE TRIGGER IF NOT EXISTS bt_stage_only BEFORE INSERT ON bt_generations
WHEN NEW.state!='staging' BEGIN SELECT RAISE(ABORT,'stage first'); END;
CREATE TRIGGER IF NOT EXISTS bt_seal BEFORE UPDATE ON bt_generations
WHEN NOT (
  OLD.gen=NEW.gen AND OLD.org=NEW.org AND OLD.site=NEW.site AND OLD.site_name=NEW.site_name
  AND OLD.ai=NEW.ai AND OLD.expected_plans=NEW.expected_plans AND OLD.expected_pins=NEW.expected_pins
  AND ((OLD.state IN ('active','staging') AND NEW.state='blocked') OR
    (OLD.state='staging' AND NEW.state='active' AND NEW.valid_until>0
     AND NEW.expected_plans=(SELECT count(*) FROM bt_catalog WHERE gen=OLD.gen)
     AND NEW.expected_pins=(SELECT sum(json_array_length(pins)) FROM bt_catalog WHERE gen=OLD.gen)
     AND EXISTS (SELECT 1 FROM bt_grants WHERE gen=OLD.gen)
     AND NOT EXISTS (SELECT 1 FROM bt_grants a WHERE a.gen=OLD.gen AND
       NEW.expected_plans!=(SELECT count(*) FROM bt_review r WHERE r.gen=OLD.gen AND r.actor=a.actor)))))
BEGIN SELECT RAISE(ABORT,'incomplete or sealed'); END;
CREATE TRIGGER IF NOT EXISTS bt_catalog_insert BEFORE INSERT ON bt_catalog
WHEN (SELECT state FROM bt_generations WHERE gen=NEW.gen)!='staging' BEGIN SELECT RAISE(ABORT,'immutable generation'); END;
CREATE TRIGGER IF NOT EXISTS bt_catalog_update BEFORE UPDATE ON bt_catalog
BEGIN SELECT RAISE(ABORT,'immutable generation'); END;
CREATE TRIGGER IF NOT EXISTS bt_catalog_delete BEFORE DELETE ON bt_catalog
WHEN (SELECT state FROM bt_generations WHERE gen=OLD.gen)='active' BEGIN SELECT RAISE(ABORT,'immutable generation'); END;
CREATE TRIGGER IF NOT EXISTS bt_grants_insert BEFORE INSERT ON bt_grants
WHEN (SELECT state FROM bt_generations WHERE gen=NEW.gen)!='staging' BEGIN SELECT RAISE(ABORT,'immutable generation'); END;
CREATE TRIGGER IF NOT EXISTS bt_grants_update BEFORE UPDATE ON bt_grants
BEGIN SELECT RAISE(ABORT,'immutable generation'); END;
CREATE TRIGGER IF NOT EXISTS bt_review_insert BEFORE INSERT ON bt_review
WHEN (SELECT state FROM bt_generations WHERE gen=NEW.gen)!='staging' BEGIN SELECT RAISE(ABORT,'immutable generation'); END;
CREATE TRIGGER IF NOT EXISTS bt_review_update BEFORE UPDATE ON bt_review
BEGIN SELECT RAISE(ABORT,'immutable generation'); END;
CREATE TRIGGER IF NOT EXISTS bt_unique_generation BEFORE INSERT ON bt_generations
WHEN EXISTS(SELECT 1 FROM bt_generations WHERE gen=NEW.gen)
BEGIN SELECT RAISE(ABORT,'generation already exists'); END;
CREATE TRIGGER IF NOT EXISTS bt_grant_policy BEFORE INSERT ON bt_grants
WHEN json_type(NEW.control,'$.enabled') IS NULL OR EXISTS (
  SELECT 1 FROM json_each(NEW.permissions) WHERE type NOT IN ('true','false'))
BEGIN SELECT RAISE(ABORT,'invalid policy'); END;
CREATE TRIGGER IF NOT EXISTS bt_bound_ids BEFORE INSERT ON bt_catalog
WHEN json_type(NEW.meta,'$.id') IS NOT 'text' OR json_type(NEW.selection,'$.id') IS NOT 'text'
 OR json_type(NEW.candidate,'$.resource_id') IS NOT 'text'
BEGIN SELECT RAISE(ABORT,'invalid reference'); END;
CREATE TRIGGER IF NOT EXISTS bt_expiry_grant BEFORE INSERT ON bt_grants
WHEN typeof(NEW.valid_until)!='integer' OR NEW.valid_until<=0
BEGIN SELECT RAISE(ABORT,'invalid expiry'); END;
CREATE TRIGGER IF NOT EXISTS bt_expiry_site BEFORE UPDATE ON bt_generations
WHEN NEW.state='active' AND typeof(NEW.valid_until)!='integer'
BEGIN SELECT RAISE(ABORT,'invalid deadline'); END;
