-- Internal control plane only. Apply after plan-projection-v3.sql.
-- A clock deadline is NEVER a reason to take over a writer. Keep released
-- nonces as tombstones so even delayed messages cannot reuse a claim.
CREATE TABLE IF NOT EXISTS bt_plan_writers (
  nonce TEXT PRIMARY KEY NOT NULL CHECK(length(nonce)=32 AND nonce NOT GLOB '*[^0-9a-f]*'),
  org TEXT NOT NULL, site TEXT NOT NULL,
  operation TEXT NOT NULL CHECK(operation IN ('publish','mutate')),
  status TEXT NOT NULL DEFAULT 'held' CHECK(status IN ('held','uncertain','released')),
  started_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE UNIQUE INDEX IF NOT EXISTS bt_plan_exclusive ON bt_plan_writers(org,site)
  WHERE status!='released';

-- Also reject OR REPLACE, which could otherwise delete the previous owner.
CREATE TRIGGER IF NOT EXISTS bt_writer_new BEFORE INSERT ON bt_plan_writers
WHEN NEW.status!='held' OR EXISTS (
  SELECT 1 FROM bt_plan_writers WHERE nonce=NEW.nonce OR
  (org=NEW.org AND site=NEW.site AND status!='released')
) BEGIN SELECT RAISE(ABORT,'claim unavailable'); END;
CREATE TRIGGER IF NOT EXISTS bt_writer_permanent BEFORE DELETE ON bt_plan_writers
BEGIN SELECT RAISE(ABORT,'permanent claim'); END;
CREATE TRIGGER IF NOT EXISTS bt_writer_state BEFORE UPDATE ON bt_plan_writers
WHEN NOT (
  OLD.nonce=NEW.nonce AND OLD.org=NEW.org AND OLD.site=NEW.site
  AND OLD.operation=NEW.operation AND OLD.started_at=NEW.started_at
  AND ((OLD.status='held' AND NEW.status='uncertain') OR
       (OLD.status IN ('held','uncertain') AND NEW.status='released'))
) BEGIN SELECT RAISE(ABORT,'invalid claim transition'); END;

-- The mutation lock and revocation commit in ONE statement. An ambiguous
-- write, abandoned export or failed fence also quarantines the entire site.
CREATE TRIGGER IF NOT EXISTS bt_writer_invalidate AFTER INSERT ON bt_plan_writers
WHEN NEW.operation='mutate' BEGIN
  UPDATE bt_generations SET state='blocked'
  WHERE org=NEW.org AND site=NEW.site AND state IN ('active','staging');
END;
CREATE TRIGGER IF NOT EXISTS bt_writer_quarantine AFTER UPDATE ON bt_plan_writers
WHEN NEW.status='uncertain' BEGIN
  UPDATE bt_generations SET state='blocked'
  WHERE org=NEW.org AND site=NEW.site AND state IN ('active','staging');
END;
CREATE TRIGGER IF NOT EXISTS bt_writer_release BEFORE UPDATE ON bt_plan_writers
WHEN NEW.status='released' AND EXISTS (
  SELECT 1 FROM bt_generations WHERE org=OLD.org AND site=OLD.site AND
    (state='staging' OR (state='active' AND (OLD.status='uncertain' OR OLD.operation='mutate')))
) BEGIN SELECT RAISE(ABORT,'unfenced generation'); END;

-- Keep each reservation tied to its exact owner until the generation is
-- purged. Existing staging rows from before this migration cannot activate.
CREATE TABLE IF NOT EXISTS bt_plan_reservations (
  gen TEXT PRIMARY KEY NOT NULL REFERENCES bt_generations(gen) ON DELETE CASCADE,
  nonce TEXT NOT NULL REFERENCES bt_plan_writers(nonce)
);
CREATE TRIGGER IF NOT EXISTS bt_writer_reserve AFTER INSERT ON bt_generations
BEGIN
  INSERT INTO bt_plan_reservations(gen,nonce) VALUES (NEW.gen, (
    SELECT nonce FROM bt_plan_writers WHERE org=NEW.org AND site=NEW.site
      AND operation='publish' AND status='held'
  ));
END;
CREATE TRIGGER IF NOT EXISTS bt_writer_seal BEFORE UPDATE OF state ON bt_generations
WHEN NEW.state='active' AND NOT EXISTS (
  SELECT 1 FROM bt_plan_reservations r JOIN bt_plan_writers w ON w.nonce=r.nonce
  WHERE r.gen=NEW.gen AND w.org=NEW.org AND w.site=NEW.site
    AND w.operation='publish' AND w.status='held'
) BEGIN SELECT RAISE(ABORT,'writer lost'); END;
