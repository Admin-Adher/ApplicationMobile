-- Private offline inventory only. Install in a separate, unbound database.
-- Never attach the archive to a reader or issue grants against it.
CREATE TABLE IF NOT EXISTS bt_transfer (
  batch TEXT PRIMARY KEY NOT NULL CHECK(length(batch)=36),
  org TEXT NOT NULL, site TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'loading' CHECK(state IN ('loading','verified','discarded')),
  opened INTEGER NOT NULL DEFAULT (unixepoch()), closed INTEGER
);
CREATE TABLE IF NOT EXISTS bt_transfer_manifest (
  batch TEXT NOT NULL REFERENCES bt_transfer(batch),
  kind TEXT NOT NULL CHECK(kind IN ('reserves','events','receipts','assignments','counters','plans','progress','changes')),
  total INTEGER NOT NULL CHECK(total>=0), bytes INTEGER NOT NULL CHECK(bytes>=0),
  fingerprint TEXT NOT NULL CHECK(length(fingerprint)=64 AND fingerprint NOT GLOB '*[^0-9a-f]*'),
  PRIMARY KEY(batch,kind)
);
CREATE TABLE IF NOT EXISTS bt_transfer_item (
  batch TEXT NOT NULL, kind TEXT NOT NULL,
  pos INTEGER NOT NULL CHECK(pos>=0), ref TEXT NOT NULL CHECK(length(ref)>0),
  body TEXT NOT NULL CHECK(json_valid(body) AND json_type(body)='object'),
  PRIMARY KEY(batch,kind,pos), UNIQUE(batch,kind,ref),
  FOREIGN KEY(batch,kind) REFERENCES bt_transfer_manifest(batch,kind)
);
CREATE TRIGGER IF NOT EXISTS bt_transfer_new BEFORE INSERT ON bt_transfer
WHEN NEW.state!='loading' OR NEW.closed IS NOT NULL OR EXISTS(SELECT 1 FROM bt_transfer WHERE batch=NEW.batch)
BEGIN SELECT RAISE(ABORT,'invalid transfer'); END;
CREATE TRIGGER IF NOT EXISTS bt_transfer_manifest_new BEFORE INSERT ON bt_transfer_manifest
WHEN NOT EXISTS(SELECT 1 FROM bt_transfer WHERE batch=NEW.batch AND state='loading')
  OR EXISTS(SELECT 1 FROM bt_transfer_manifest WHERE batch=NEW.batch AND kind=NEW.kind)
BEGIN SELECT RAISE(ABORT,'manifest closed'); END;
CREATE TRIGGER IF NOT EXISTS bt_transfer_item_new BEFORE INSERT ON bt_transfer_item
WHEN NOT EXISTS(
  SELECT 1 FROM bt_transfer b JOIN bt_transfer_manifest m ON m.batch=b.batch
  WHERE m.batch=NEW.batch AND m.kind=NEW.kind AND NEW.pos<m.total AND b.state='loading'
    AND (NEW.kind NOT IN ('reserves','plans','progress','events','assignments','counters')
         OR json_extract(NEW.body,'$.organization_id') IS b.org)
    AND (NEW.kind NOT IN ('reserves','plans') OR
      (json_extract(NEW.body,'$.chantier_id') IS b.site AND json_extract(NEW.body,'$.id') IS NEW.ref))
    AND (NEW.kind NOT IN ('plans','progress','changes') OR
      (json_type(NEW.body,'$.uri') IS NULL AND json_type(NEW.body,'$.source_ref') IS NULL))
) OR EXISTS(SELECT 1 FROM bt_transfer_item WHERE batch=NEW.batch AND kind=NEW.kind AND (pos=NEW.pos OR ref=NEW.ref))
BEGIN SELECT RAISE(ABORT,'out of scope or repeated row'); END;
CREATE TRIGGER IF NOT EXISTS bt_transfer_item_fixed BEFORE UPDATE ON bt_transfer_item
BEGIN SELECT RAISE(ABORT,'immutable item'); END;
CREATE TRIGGER IF NOT EXISTS bt_transfer_manifest_fixed BEFORE UPDATE ON bt_transfer_manifest
BEGIN SELECT RAISE(ABORT,'immutable manifest'); END;
CREATE TRIGGER IF NOT EXISTS bt_transfer_item_remove BEFORE DELETE ON bt_transfer_item
WHEN (SELECT state FROM bt_transfer WHERE batch=OLD.batch)!='discarded'
BEGIN SELECT RAISE(ABORT,'discard first'); END;
CREATE TRIGGER IF NOT EXISTS bt_transfer_manifest_remove BEFORE DELETE ON bt_transfer_manifest
WHEN (SELECT state FROM bt_transfer WHERE batch=OLD.batch)!='discarded'
BEGIN SELECT RAISE(ABORT,'discard first'); END;
CREATE TRIGGER IF NOT EXISTS bt_transfer_close BEFORE UPDATE ON bt_transfer
WHEN NEW.batch!=OLD.batch OR NEW.org!=OLD.org OR NEW.site!=OLD.site OR NEW.opened!=OLD.opened
  OR NEW.closed IS NULL OR NEW.closed<NEW.opened OR OLD.state='discarded'
  OR (NEW.state!='discarded' AND (OLD.state!='loading' OR NEW.state!='verified'
    OR 8!=(SELECT count(*) FROM bt_transfer_manifest WHERE batch=OLD.batch)
    OR EXISTS(SELECT 1 FROM bt_transfer_manifest m WHERE m.batch=OLD.batch AND (
      m.total!=(SELECT count(*) FROM bt_transfer_item i WHERE i.batch=m.batch AND i.kind=m.kind)
      OR m.bytes!=(SELECT coalesce(sum(length(CAST(body AS BLOB))),0) FROM bt_transfer_item i WHERE i.batch=m.batch AND i.kind=m.kind)))
    OR EXISTS(SELECT 1 FROM bt_transfer_item i WHERE i.batch=OLD.batch AND (
      (i.kind IN ('events','receipts') AND NOT EXISTS(SELECT 1 FROM bt_transfer_item r
        WHERE r.batch=i.batch AND r.kind='reserves' AND r.ref=CASE i.kind WHEN 'events' THEN json_extract(i.body,'$.reserve_id') ELSE json_extract(i.body,'$.entity_id') END))
      OR (i.kind IN ('reserves','progress','assignments','changes','counters')
        AND (i.kind!='reserves' OR json_extract(i.body,'$.plan_id') IS NOT NULL)
        AND NOT EXISTS(SELECT 1 FROM bt_transfer_item p WHERE p.batch=i.batch AND p.kind='plans'
          AND p.ref=json_extract(i.body,'$.plan_id')))))))
BEGIN SELECT RAISE(ABORT,'incomplete transfer'); END;
