-- Optional mobile snapshots. Apply after plan-projection-v3.sql. The server
-- must read BOTH complete collections as each actor under the original RLS.
-- A grant and all of its pages live and die in the same generation.
CREATE TABLE IF NOT EXISTS bt_sync_pages (
  gen TEXT NOT NULL,
  actor TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('site_plans','reserves')),
  page INTEGER NOT NULL CHECK(typeof(page)='integer' AND page>=0 AND page<page_count),
  rows_json TEXT NOT NULL CHECK(typeof(rows_json)='text' AND length(CAST(rows_json AS BLOB))<=98304),
  page_count INTEGER NOT NULL CHECK(typeof(page_count)='integer' AND page_count BETWEEN 1 AND 64),
  row_count INTEGER NOT NULL CHECK(typeof(row_count)='integer' AND row_count BETWEEN 0 AND 2000),
  PRIMARY KEY(gen,actor,kind,page),
  FOREIGN KEY(gen,actor) REFERENCES bt_grants(gen,actor) ON DELETE CASCADE
);

-- Index only the page coordinates, never the payload. The first matching
-- rowid is normally the first actor, whose page the publisher copies.
CREATE INDEX IF NOT EXISTS bt_sync_copy_lookup
ON bt_sync_pages(gen,kind,page,page_count,row_count);

-- No replacement, including INSERT OR REPLACE with recursive triggers off.
-- The grant must already exist, even if a writer defers foreign keys.
CREATE TRIGGER IF NOT EXISTS bt_sync_stage_bounded BEFORE INSERT ON bt_sync_pages
BEGIN
  SELECT RAISE(ABORT,'missing sync grant or sealed generation') WHERE NOT EXISTS (
    SELECT 1 FROM bt_grants a JOIN bt_generations g ON g.gen=a.gen
    WHERE a.gen=NEW.gen AND a.actor=NEW.actor AND g.state='staging'
      AND length(g.org)>0 AND length(g.site)>0 AND length(a.actor)>0
  );
  SELECT RAISE(ABORT,'sync page already reserved') WHERE EXISTS (
    SELECT 1 FROM bt_sync_pages p WHERE p.gen=NEW.gen AND p.actor=NEW.actor
      AND p.kind=NEW.kind AND p.page=NEW.page
  );
  SELECT RAISE(ABORT,'invalid sync payload') WHERE typeof(NEW.rows_json)<>'text'
    OR length(CAST(NEW.rows_json AS BLOB))>98304 OR instr(NEW.rows_json,char(0))>0
    OR json_valid(NEW.rows_json)<>1;
  SELECT RAISE(ABORT,'invalid sync collection') WHERE json_type(NEW.rows_json) IS NOT 'array'
    OR CASE WHEN NEW.row_count=0 THEN
      NEW.page_count<>1 OR NEW.page<>0 OR json_array_length(NEW.rows_json)<>0
    ELSE NEW.page_count>NEW.row_count OR
      json_array_length(NEW.rows_json) NOT BETWEEN 1 AND NEW.row_count END;

  -- Use strict JSON types, not SQLite affinity. Reject duplicate scope
  -- properties so JSON.parse and json_extract cannot pick different owners.
  -- CASE is lazy. Reuse only the row validation of an immutable page of
  -- this staging generation, never a grant or an actor's visibility check.
  -- Every row of that page was checked against one scope. Reconfirm this
  -- scope from the first row as well as the generation ID. Empty pages,
  -- missing witnesses and every divergent byte take the full check.
  SELECT RAISE(ABORT,'invalid sync row') WHERE CASE WHEN NEW.row_count>0 AND (
    SELECT p.actor<>NEW.actor AND CAST(p.rows_json AS BLOB)=CAST(NEW.rows_json AS BLOB)
      AND EXISTS (
        SELECT 1 FROM bt_grants a JOIN bt_generations g ON g.gen=a.gen
        WHERE a.gen=p.gen AND a.actor=p.actor AND g.state='staging'
          AND json_extract(NEW.rows_json,'$[0][2].organization_id') IS g.org
          AND json_extract(NEW.rows_json,'$[0][2].chantier_id') IS g.site
      )
    FROM bt_sync_pages p WHERE p.gen=NEW.gen AND p.kind=NEW.kind AND p.page=NEW.page
      AND p.page_count=NEW.page_count AND p.row_count=NEW.row_count
    ORDER BY p.rowid LIMIT 1
  ) THEN 0 ELSE EXISTS (
    SELECT 1 FROM bt_generations g, json_each(NEW.rows_json) x WHERE g.gen=NEW.gen AND
    CASE WHEN x.type IS NOT 'array' THEN 1 ELSE
      json_array_length(x.value)<>3
      OR json_type(x.value,'$[0]') IS NOT 'text' OR length(json_extract(x.value,'$[0]'))=0
      OR instr(json_extract(x.value,'$[0]'),char(0))>0
      OR json_type(x.value,'$[1]') IS NOT 'text' OR length(json_extract(x.value,'$[1]'))=0
      OR instr(json_extract(x.value,'$[1]'),char(0))>0
      OR json_type(x.value,'$[2]') IS NOT 'object'
      OR json_type(x.value,'$[2].id') IS NOT 'text'
      OR json_extract(x.value,'$[2].id') IS NOT json_extract(x.value,'$[0]')
      OR json_type(x.value,'$[2].organization_id') IS NOT 'text'
      OR json_extract(x.value,'$[2].organization_id') IS NOT g.org
      OR json_type(x.value,'$[2].chantier_id') IS NOT 'text'
      OR json_extract(x.value,'$[2].chantier_id') IS NOT g.site
      -- Removing the first occurrence must leave no second key, even
      -- a JSON null or an escaped spelling. Do not iterate every field.
      OR json_type(json_remove(x.value,'$[2].id'),'$[2].id') IS NOT NULL
      OR json_type(json_remove(x.value,'$[2].organization_id'),'$[2].organization_id') IS NOT NULL
      OR json_type(json_remove(x.value,'$[2].chantier_id'),'$[2].chantier_id') IS NOT NULL
    END
  ) END;
END;

-- Upgrade an existing installation only AFTER installing the replacement.
-- Keep writers drained during schema changes. Reapplying is idempotent.
DROP TRIGGER IF EXISTS bt_sync_stage;
DROP TRIGGER IF EXISTS bt_sync_stage_exact;

CREATE TRIGGER IF NOT EXISTS bt_sync_no_update BEFORE UPDATE ON bt_sync_pages
BEGIN SELECT RAISE(ABORT,'immutable sync page'); END;
-- During a foreign-key cascade the parent grant is already absent.
CREATE TRIGGER IF NOT EXISTS bt_sync_no_delete BEFORE DELETE ON bt_sync_pages
WHEN EXISTS(SELECT 1 FROM bt_grants WHERE gen=OLD.gen AND actor=OLD.actor)
BEGIN SELECT RAISE(ABORT,'revoke the grant to remove its sync pages'); END;
CREATE TRIGGER IF NOT EXISTS bt_sync_no_replace_grant BEFORE INSERT ON bt_grants
WHEN EXISTS(SELECT 1 FROM bt_sync_pages WHERE gen=NEW.gen AND actor=NEW.actor)
BEGIN SELECT RAISE(ABORT,'immutable sync grant'); END;

-- Legacy generations without pages remain valid. Once a page exists,
-- every grant needs both kinds, with one consistent count per collection.
CREATE TRIGGER IF NOT EXISTS bt_sync_seal BEFORE UPDATE OF state ON bt_generations
WHEN NEW.state='active' AND EXISTS(SELECT 1 FROM bt_sync_pages WHERE gen=NEW.gen)
BEGIN
  SELECT RAISE(ABORT,'incomplete sync collection') WHERE EXISTS (
    SELECT 1 FROM bt_grants a CROSS JOIN
      (SELECT 'site_plans' AS kind UNION ALL SELECT 'reserves') k
    LEFT JOIN bt_sync_pages p ON p.gen=a.gen AND p.actor=a.actor AND p.kind=k.kind
    WHERE a.gen=NEW.gen GROUP BY a.actor,k.kind
    HAVING count(p.page)=0 OR min(p.page_count)<>max(p.page_count)
      OR min(p.page)<>0 OR max(p.page)+1<>count(p.page) OR count(p.page)<>max(p.page_count)
      OR min(p.row_count)<>max(p.row_count) OR sum(json_array_length(p.rows_json))<>max(p.row_count)
  );
  SELECT RAISE(ABORT,'duplicate or out-of-scope sync row') WHERE EXISTS (
    SELECT 1 FROM bt_sync_pages p, json_each(p.rows_json) x
    WHERE p.gen=NEW.gen GROUP BY p.actor,p.kind
    HAVING count(DISTINCT json_extract(x.value,'$[0]'))<>count(*)
      OR max(json_extract(x.value,'$[2].organization_id') IS NOT NEW.org
          OR json_extract(x.value,'$[2].chantier_id') IS NOT NEW.site)=1
  );
END;
