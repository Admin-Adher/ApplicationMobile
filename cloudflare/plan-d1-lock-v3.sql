-- Apply once to a new private writer database after both journal schemas.
-- No activation until the operator reserves the first import. Old writers
-- omit both columns and work unchanged for sites outside this pilot.
ALTER TABLE bt_plan_writers ADD COLUMN d1_baseline TEXT;
ALTER TABLE bt_plan_writers ADD COLUMN d1_seed INTEGER NOT NULL DEFAULT 0 CHECK(d1_seed IN (0,1));
CREATE UNIQUE INDEX bt_d1_seed ON bt_plan_writers(org,site) WHERE d1_seed=1;

-- The initial claim, owner change and retirement of the old generation
-- share one INSERT. The ordinary coordinator also rejects held/uncertain
-- writers. Do not start if the baseline changed after the inventory check.
CREATE TRIGGER bt_d1_writer_source BEFORE INSERT ON bt_plan_writers
WHEN NEW.d1_seed IS NULL OR (NEW.d1_seed=1 AND (
  NEW.operation!='mutate' OR NEW.d1_baseline IS NULL
  OR EXISTS(SELECT 1 FROM bt_plan_writers WHERE org=NEW.org AND site=NEW.site AND d1_seed=1)
  OR EXISTS(SELECT 1 FROM bt_journal_commits WHERE org=NEW.org AND site=NEW.site)
  OR EXISTS(SELECT 1 FROM bt_sheet_commits WHERE org=NEW.org AND site=NEW.site)
  OR EXISTS(SELECT 1 FROM bt_generations WHERE org=NEW.org AND site=NEW.site AND state='staging')
  OR NOT EXISTS(SELECT 1 FROM bt_generations WHERE org=NEW.org AND site=NEW.site AND gen=NEW.d1_baseline
      AND state='active' AND valid_until>unixepoch('subsec')*1000)
)) OR (NEW.d1_seed=0 AND NEW.d1_baseline IS NOT (
  SELECT d1_baseline FROM bt_plan_writers WHERE org=NEW.org AND site=NEW.site AND d1_seed=1
))
BEGIN SELECT RAISE(ABORT,'writer source mismatch'); END;

-- Existing claim tombstones cannot be deleted or replaced. Keep their
-- source immutable across release, uncertainty, recovery and expiration.
CREATE TRIGGER bt_d1_writer_fixed BEFORE UPDATE ON bt_plan_writers
WHEN NEW.d1_baseline IS NOT OLD.d1_baseline OR NEW.d1_seed IS NOT OLD.d1_seed
BEGIN SELECT RAISE(ABORT,'immutable writer source'); END;
