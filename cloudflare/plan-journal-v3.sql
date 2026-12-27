-- Private D1 binding, installed after the projection and coordinator schemas.
-- One complete import (revision 0), then immutable deltas. Only an authorized
-- server holds this binding. No client or read-only Worker writes these tables.
CREATE TABLE IF NOT EXISTS bt_journal_commits (
  nonce TEXT PRIMARY KEY NOT NULL REFERENCES bt_plan_writers(nonce),
  org TEXT NOT NULL, site TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK(typeof(revision)='integer' AND revision BETWEEN 0 AND 9007199254740991),
  counts TEXT NOT NULL CHECK(json_valid(counts)),
  deadline INTEGER CHECK(deadline IS NULL OR typeof(deadline)='integer'),
  sealed INTEGER NOT NULL DEFAULT 0 CHECK(sealed IN (0,1)),
  UNIQUE(org,site,revision)
);
CREATE TABLE IF NOT EXISTS bt_journal_log (
  org TEXT NOT NULL, site TEXT NOT NULL, revision INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('plans','reserves','events','assignments','receipts')),
  ref TEXT NOT NULL CHECK(length(ref)>0),
  body TEXT NOT NULL CHECK(json_valid(body) AND json_type(body)='object'),
  PRIMARY KEY(org,site,revision,kind,ref),
  FOREIGN KEY(org,site,revision) REFERENCES bt_journal_commits(org,site,revision),
  CHECK(ref IS CASE kind
    WHEN 'receipts' THEN json_extract(body,'$.operation')
    WHEN 'assignments' THEN json_array(json_extract(body,'$.plan'),json_extract(body,'$.reserve'))
    ELSE json_extract(body,'$.id') END),
  CHECK(kind NOT IN ('reserves','events') OR json_extract(body,'$.organization_id') IS org),
  CHECK(kind!='reserves' OR json_extract(body,'$.chantier_id') IS site)
);
CREATE INDEX IF NOT EXISTS bt_journal_current ON bt_journal_log(org,site,kind,ref,revision DESC);
CREATE INDEX IF NOT EXISTS bt_journal_id ON bt_journal_log(kind,ref);
CREATE UNIQUE INDEX IF NOT EXISTS bt_journal_replay ON bt_journal_log(kind,ref)
  WHERE kind IN ('receipts','events');
CREATE UNIQUE INDEX IF NOT EXISTS bt_journal_numbers ON bt_journal_log(
  org,site,json_extract(body,'$.plan'),json_extract(body,'$.number')) WHERE kind='assignments';
CREATE UNIQUE INDEX IF NOT EXISTS bt_journal_assignments ON bt_journal_log(org,site,ref)
  WHERE kind='assignments';
CREATE INDEX IF NOT EXISTS bt_journal_previous ON bt_journal_log(
  org,site,json_extract(body,'$.reserve_id'),
  substr(rtrim(json_extract(body,'$.occurred_at'),'Z')||'000',1,26) DESC,
  substr(rtrim(json_extract(body,'$.created_at'),'Z')||'000',1,26) DESC,ref DESC)
  WHERE kind='events';

CREATE VIEW IF NOT EXISTS bt_journal_fenced AS
  SELECT w.nonce,w.org,w.site FROM bt_plan_writers w
  WHERE w.operation='mutate' AND w.status='held' AND NOT EXISTS (
    SELECT 1 FROM bt_generations g WHERE g.org=w.org AND g.site=w.site AND g.state IN ('active','staging')
  );

-- Compare-and-swap is inside D1's atomic batch. A stale base or expired
-- authority aborts the whole batch. A deadline never permits takeover.
CREATE TRIGGER IF NOT EXISTS bt_journal_begin BEFORE INSERT ON bt_journal_commits
WHEN NEW.sealed!=0
  OR EXISTS(SELECT 1 FROM bt_journal_commits WHERE nonce=NEW.nonce)
  OR NOT EXISTS(SELECT 1 FROM bt_journal_fenced WHERE nonce=NEW.nonce AND org=NEW.org AND site=NEW.site)
  OR (NEW.deadline IS NOT NULL AND NEW.deadline<=(julianday('now')-2440587.5)*86400000)
  OR NEW.revision!=coalesce((SELECT max(revision)+1 FROM bt_journal_commits
    WHERE org=NEW.org AND site=NEW.site),0)
  OR EXISTS(SELECT 1 FROM bt_journal_commits WHERE org=NEW.org AND site=NEW.site AND sealed=0)
BEGIN SELECT RAISE(ABORT,'journal fence or revision'); END;

CREATE TRIGGER IF NOT EXISTS bt_journal_append BEFORE INSERT ON bt_journal_log
WHEN NOT EXISTS(SELECT 1 FROM bt_journal_commits WHERE org=NEW.org AND site=NEW.site
    AND revision=NEW.revision AND sealed=0)
  OR (NEW.kind='plans' AND NEW.revision!=0)
  OR EXISTS(SELECT 1 FROM bt_journal_log WHERE org=NEW.org AND site=NEW.site
    AND revision=NEW.revision AND kind=NEW.kind AND ref=NEW.ref)
  OR (NEW.kind IN ('events','receipts') AND EXISTS(
    SELECT 1 FROM bt_journal_log WHERE kind=NEW.kind AND ref=NEW.ref))
  OR (NEW.kind='reserves' AND EXISTS(SELECT 1 FROM bt_journal_log WHERE kind='reserves'
    AND ref=NEW.ref AND (org!=NEW.org OR site!=NEW.site)))
  OR (NEW.kind='assignments' AND EXISTS(SELECT 1 FROM bt_journal_log
    WHERE org=NEW.org AND site=NEW.site AND kind='assignments' AND
    (ref=NEW.ref OR (json_extract(body,'$.plan')=json_extract(NEW.body,'$.plan') AND
      json_extract(body,'$.number')=json_extract(NEW.body,'$.number')))))
BEGIN SELECT RAISE(ABORT,'journal append'); END;

CREATE TRIGGER IF NOT EXISTS bt_journal_seal BEFORE UPDATE ON bt_journal_commits
WHEN OLD.sealed!=0 OR NEW.sealed!=1 OR OLD.org!=NEW.org OR OLD.site!=NEW.site
  OR OLD.nonce!=NEW.nonce OR OLD.revision!=NEW.revision OR OLD.counts!=NEW.counts
  OR OLD.deadline IS NOT NEW.deadline
  OR NOT EXISTS(SELECT 1 FROM bt_journal_fenced WHERE nonce=NEW.nonce AND org=NEW.org AND site=NEW.site)
  OR (NEW.deadline IS NOT NULL AND NEW.deadline<=(julianday('now')-2440587.5)*86400000)
  OR EXISTS(SELECT 1 FROM (SELECT 'plans' k UNION ALL SELECT 'reserves' UNION ALL
      SELECT 'events' UNION ALL SELECT 'assignments' UNION ALL SELECT 'receipts')
    WHERE json_extract(NEW.counts,'$.'||k) IS NOT
      (SELECT count(*) FROM bt_journal_log WHERE org=NEW.org AND site=NEW.site
        AND revision=NEW.revision AND kind=k))
BEGIN SELECT RAISE(ABORT,'incomplete journal'); END;
CREATE TRIGGER IF NOT EXISTS bt_journal_no_delete BEFORE DELETE ON bt_journal_commits
BEGIN SELECT RAISE(ABORT,'permanent journal'); END;
CREATE TRIGGER IF NOT EXISTS bt_journal_no_erase BEFORE DELETE ON bt_journal_log
BEGIN SELECT RAISE(ABORT,'permanent journal entry'); END;
CREATE TRIGGER IF NOT EXISTS bt_journal_no_replace BEFORE UPDATE ON bt_journal_log
BEGIN SELECT RAISE(ABORT,'immutable journal entry'); END;
