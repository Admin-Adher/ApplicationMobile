-- Install after plan-journal-v3.sql. Writer binding only, never on a public
-- route. Sheet and reserve commands cannot spend the same held nonce.
CREATE TABLE IF NOT EXISTS bt_sheet_commits(
  nonce TEXT PRIMARY KEY NOT NULL REFERENCES bt_plan_writers(nonce),
  org TEXT NOT NULL, site TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK(typeof(revision)='integer' AND revision BETWEEN 0 AND 9007199254740991),
  documents INTEGER NOT NULL CHECK(typeof(documents)='integer' AND documents>=0),
  pages INTEGER NOT NULL CHECK(typeof(pages)='integer' AND pages>=documents),
  deadline INTEGER CHECK(deadline IS NULL OR typeof(deadline)='integer'),
  result TEXT NOT NULL CHECK(json_valid(result)),
  sealed INTEGER NOT NULL DEFAULT 0 CHECK(sealed IN (0,1)),
  UNIQUE(org,site,revision)
);
CREATE TABLE IF NOT EXISTS bt_sheet_parts(
  org TEXT NOT NULL, site TEXT NOT NULL, revision INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('plan','progress','operation','scope')),
  ref TEXT NOT NULL CHECK(length(ref)>0),
  part INTEGER NOT NULL CHECK(typeof(part)='integer' AND part>=0 AND part<parts),
  parts INTEGER NOT NULL CHECK(typeof(parts)='integer' AND parts BETWEEN 1 AND 256),
  digest TEXT NOT NULL CHECK(length(digest)=64 AND digest NOT GLOB '*[^a-f0-9]*'),
  payload TEXT NOT NULL CHECK(length(payload) BETWEEN 1 AND 65536),
  PRIMARY KEY(org,site,revision,kind,ref,part),
  FOREIGN KEY(org,site,revision) REFERENCES bt_sheet_commits(org,site,revision)
);
CREATE INDEX IF NOT EXISTS bt_sheet_lookup ON bt_sheet_parts(org,site,kind,ref,revision DESC);
CREATE UNIQUE INDEX IF NOT EXISTS bt_sheet_operation_id ON bt_sheet_parts(ref,part) WHERE kind='operation';

CREATE TRIGGER IF NOT EXISTS bt_sheet_fence BEFORE INSERT ON bt_sheet_commits
WHEN NEW.sealed!=0 OR EXISTS(SELECT 1 FROM bt_journal_commits WHERE nonce=NEW.nonce)
  OR EXISTS(SELECT 1 FROM bt_sheet_commits WHERE nonce=NEW.nonce)
  OR NOT EXISTS(SELECT 1 FROM bt_journal_fenced WHERE nonce=NEW.nonce AND org=NEW.org AND site=NEW.site)
  OR (NEW.deadline IS NOT NULL AND NEW.deadline<=(julianday('now')-2440587.5)*86400000)
  OR EXISTS(SELECT 1 FROM bt_sheet_commits WHERE org=NEW.org AND site=NEW.site AND sealed=0)
  OR NEW.revision!=coalesce((SELECT max(revision)+1 FROM bt_sheet_commits
       WHERE org=NEW.org AND site=NEW.site),0)
BEGIN SELECT RAISE(ABORT,'sheet fence or revision'); END;
CREATE TRIGGER IF NOT EXISTS bt_sheet_spent BEFORE INSERT ON bt_journal_commits
WHEN EXISTS(SELECT 1 FROM bt_sheet_commits WHERE nonce=NEW.nonce)
BEGIN SELECT RAISE(ABORT,'sheet nonce spent'); END;

CREATE TRIGGER IF NOT EXISTS bt_sheet_append BEFORE INSERT ON bt_sheet_parts
WHEN NOT EXISTS(SELECT 1 FROM bt_sheet_commits WHERE org=NEW.org AND site=NEW.site
    AND revision=NEW.revision AND sealed=0)
  OR (NEW.kind='scope' AND (NEW.revision!=0 OR NEW.ref!=NEW.site))
  OR (NEW.kind='operation' AND EXISTS(SELECT 1 FROM bt_sheet_parts
    WHERE kind='operation' AND ref=NEW.ref AND part=NEW.part))
  OR EXISTS(SELECT 1 FROM bt_sheet_parts WHERE org=NEW.org AND site=NEW.site AND revision=NEW.revision
    AND kind=NEW.kind AND ref=NEW.ref AND (part=NEW.part OR parts!=NEW.parts OR digest!=NEW.digest))
BEGIN SELECT RAISE(ABORT,'invalid sheet page'); END;

CREATE TRIGGER IF NOT EXISTS bt_sheet_seal BEFORE UPDATE ON bt_sheet_commits
WHEN OLD.sealed!=0 OR NEW.sealed!=1 OR OLD.org!=NEW.org OR OLD.site!=NEW.site OR OLD.nonce!=NEW.nonce
  OR OLD.revision!=NEW.revision OR OLD.documents!=NEW.documents OR OLD.pages!=NEW.pages
  OR OLD.deadline IS NOT NEW.deadline OR OLD.result!=NEW.result
  OR NOT EXISTS(SELECT 1 FROM bt_journal_fenced WHERE nonce=NEW.nonce AND org=NEW.org AND site=NEW.site)
  OR (NEW.deadline IS NOT NULL AND NEW.deadline<=(julianday('now')-2440587.5)*86400000)
  OR NEW.pages!=(SELECT count(*) FROM bt_sheet_parts WHERE org=NEW.org AND site=NEW.site AND revision=NEW.revision)
  OR NEW.documents!=(SELECT count(*) FROM bt_sheet_parts WHERE org=NEW.org AND site=NEW.site
    AND revision=NEW.revision AND part=0)
  OR EXISTS(SELECT 1 FROM bt_sheet_parts WHERE org=NEW.org AND site=NEW.site AND revision=NEW.revision
    GROUP BY kind,ref HAVING count(*)!=max(parts))
  OR (NEW.revision=0 AND NOT EXISTS(SELECT 1 FROM bt_sheet_parts WHERE org=NEW.org AND site=NEW.site
    AND revision=0 AND kind='scope'))
BEGIN SELECT RAISE(ABORT,'incomplete sheet commit'); END;

CREATE TRIGGER IF NOT EXISTS bt_sheet_hold BEFORE DELETE ON bt_sheet_commits
BEGIN SELECT RAISE(ABORT,'permanent sheet commit'); END;
CREATE TRIGGER IF NOT EXISTS bt_sheet_preserve BEFORE DELETE ON bt_sheet_parts
BEGIN SELECT RAISE(ABORT,'permanent sheet data'); END;
CREATE TRIGGER IF NOT EXISTS bt_sheet_freeze BEFORE UPDATE ON bt_sheet_parts
BEGIN SELECT RAISE(ABORT,'immutable sheet data'); END;
