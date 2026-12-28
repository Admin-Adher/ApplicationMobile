-- ONE-TIME, isolated D1 writer database ONLY. Apply as an atomic batch
-- after journal/photo import while the original baseline is blocked,
-- before any derived publications, grants to readers or reminder schemas.
CREATE TABLE bt_compact_install (ok INTEGER NOT NULL CHECK(ok=1));
INSERT INTO bt_compact_install SELECT
 (SELECT count(*) FROM bt_generations)=1 AND EXISTS(
 SELECT 1 FROM bt_generations b JOIN bt_plan_writers w ON w.d1_baseline=b.gen
 JOIN bt_photo_sets s ON s.baseline=b.gen AND s.org=b.org AND s.site=b.site
 WHERE b.state='blocked' AND w.d1_seed=1 AND w.status='released'
 AND b.org=w.org AND b.site=w.site AND s.sealed=1 AND b.valid_until>unixepoch('subsec')*1000
 AND NOT EXISTS(SELECT 1 FROM bt_catalog WHERE gen=b.gen AND menu_position IS NULL))
 AND NOT EXISTS(SELECT 1 FROM bt_plan_writers WHERE status!='released')
 AND NOT EXISTS(SELECT 1 FROM sqlite_schema WHERE name='bt_notice_live');

-- Preserve the immutable source data and original per-page validators.
ALTER TABLE bt_catalog RENAME TO bt_fixed_catalog;
ALTER TABLE bt_review RENAME TO bt_fixed_review;
ALTER TABLE bt_sync_pages RENAME TO bt_data_pages;

-- One immutable payload for a mutation. New renewals have their own
-- grants and short expiry but reference this payload directly, never
-- another renewal. Do not retain an unbounded chain of generations.
CREATE TABLE bt_compact_links(
 gen TEXT PRIMARY KEY NOT NULL REFERENCES bt_generations(gen) ON DELETE CASCADE,
 baseline TEXT NOT NULL REFERENCES bt_generations(gen),
 payload TEXT NOT NULL REFERENCES bt_generations(gen),
 owner TEXT NOT NULL,
 pins TEXT,
 CHECK((gen=payload AND pins IS NOT NULL AND json_valid(pins) AND json_type(pins)='array'
   AND length(CAST(pins AS BLOB))<=1700000) OR (gen<>payload AND pins IS NULL))
) WITHOUT ROWID;
CREATE INDEX bt_compact_dependents ON bt_compact_links(payload);

-- Predicates on live gen, actor and plan use the physical indexes.
-- Keep joins flattenable. UNION can materialize all retired lists on D1.
CREATE VIEW bt_catalog AS
 SELECT g.gen,c.plan,c.meta,c.selection,c.candidate,c.prepared,
   CASE WHEN l.gen IS NULL THEN c.pins ELSE json_extract(d.pins,'$['||c.menu_position||']') END AS pins,
   c.menu_position
 FROM bt_generations g LEFT JOIN bt_compact_links l ON l.gen=g.gen
 LEFT JOIN bt_compact_links d ON d.gen=l.payload
 JOIN bt_fixed_catalog c ON c.gen=coalesce(l.baseline,g.gen);
CREATE VIEW bt_review AS
 SELECT a.gen,a.actor,r.plan,r.review
 FROM bt_grants a LEFT JOIN bt_compact_links l ON l.gen=a.gen
 JOIN bt_fixed_review r ON r.gen=coalesce(l.baseline,a.gen) AND r.actor=a.actor;
CREATE VIEW bt_sync_pages AS
 SELECT a.gen,a.actor,p.kind,p.page,p.rows_json,p.page_count,p.row_count
 FROM bt_grants a LEFT JOIN bt_compact_links l ON l.gen=a.gen
 JOIN bt_data_pages p ON p.gen=coalesce(l.payload,a.gen) AND p.actor=coalesce(l.owner,a.actor);

-- Claims are permanent. Avoid a growing scan for a held publisher.
CREATE INDEX bt_compact_held ON bt_plan_writers(org,site) WHERE status='held' AND operation='publish';
CREATE INDEX bt_compact_reservation ON bt_plan_reservations(nonce);
CREATE INDEX bt_compact_base ON bt_compact_links(baseline);

-- Certify the full, already sealed, immutable baseline once. No materialized
-- policy or session. Every authorisation still reads the actual source grant.
CREATE TABLE bt_compact_complete(
 baseline TEXT NOT NULL,actor TEXT NOT NULL, PRIMARY KEY(baseline,actor),
 FOREIGN KEY(baseline,actor) REFERENCES bt_grants(gen,actor)
) WITHOUT ROWID;
INSERT INTO bt_compact_complete
 SELECT a.gen,a.actor FROM bt_grants a JOIN bt_generations b ON b.gen=a.gen
 WHERE b.state='blocked' AND (SELECT count(*) FROM bt_fixed_review r
   WHERE r.gen=b.gen AND r.actor=a.actor)=b.expected_plans
 AND (SELECT count(DISTINCT kind) FROM bt_data_pages p WHERE p.gen=b.gen AND p.actor=a.actor)=2;
INSERT INTO bt_compact_install SELECT (SELECT count(*) FROM bt_compact_complete)=(SELECT count(*) FROM bt_grants);
CREATE TRIGGER bt_compact_static_before_insert BEFORE INSERT ON bt_compact_complete
BEGIN SELECT RAISE(ABORT,'frozen baseline'); END;
CREATE TRIGGER bt_compact_static_before_update BEFORE UPDATE ON bt_compact_complete
BEGIN SELECT RAISE(ABORT,'frozen baseline'); END;
CREATE TRIGGER bt_compact_static_before_delete BEFORE DELETE ON bt_compact_complete
BEGIN SELECT RAISE(ABORT,'frozen baseline'); END;

CREATE TRIGGER bt_compact_no_link_update BEFORE UPDATE ON bt_compact_links
BEGIN SELECT RAISE(ABORT,'immutable compact publication'); END;
CREATE TRIGGER bt_compact_no_link_delete BEFORE DELETE ON bt_compact_links
WHEN EXISTS(SELECT 1 FROM bt_generations WHERE gen=OLD.gen)
BEGIN SELECT RAISE(ABORT,'remove only retired publications'); END;
CREATE TRIGGER bt_compact_protect_generation BEFORE DELETE ON bt_generations
WHEN OLD.state<>'blocked' OR EXISTS(SELECT 1 FROM bt_compact_links
 WHERE baseline=OLD.gen OR (payload=OLD.gen AND gen<>OLD.gen))
 OR EXISTS(SELECT 1 FROM bt_plan_writers WHERE d1_seed=1 AND d1_baseline=OLD.gen)
BEGIN SELECT RAISE(ABORT,'protected generation'); END;
CREATE TRIGGER bt_compact_fixed_grant BEFORE DELETE ON bt_grants
WHEN EXISTS(SELECT 1 FROM bt_generations WHERE gen=OLD.gen)
BEGIN SELECT RAISE(ABORT,'invalidate the whole publication first'); END;
CREATE TRIGGER bt_compact_fixed_review BEFORE DELETE ON bt_fixed_review
BEGIN SELECT RAISE(ABORT,'frozen baseline'); END;
CREATE TRIGGER bt_compact_fixed_catalog BEFORE DELETE ON bt_fixed_catalog
BEGIN SELECT RAISE(ABORT,'frozen baseline'); END;
CREATE TRIGGER bt_compact_no_extra_plan BEFORE INSERT ON bt_fixed_catalog
BEGIN SELECT RAISE(ABORT,'frozen baseline'); END;
CREATE TRIGGER bt_compact_no_extra_review BEFORE INSERT ON bt_fixed_review
BEGIN SELECT RAISE(ABORT,'frozen baseline'); END;
CREATE TRIGGER bt_compact_no_extra_page BEFORE INSERT ON bt_data_pages
WHEN EXISTS(SELECT 1 FROM bt_compact_links WHERE gen=NEW.gen)
BEGIN SELECT RAISE(ABORT,'pages already closed'); END;
CREATE TRIGGER bt_compact_no_extra_actor BEFORE INSERT ON bt_grants
WHEN EXISTS(SELECT 1 FROM bt_compact_links WHERE gen=NEW.gen)
 OR EXISTS(SELECT 1 FROM bt_grants WHERE gen=NEW.gen AND actor=NEW.actor)
BEGIN SELECT RAISE(ABORT,'grants already closed'); END;

-- A link is the final insert in the writer batch. Initial publications
-- have a single checked copy of each list. A renewal can ONLY reuse the
-- exact payload of the still-live active grant set, never a retired copy.
CREATE TRIGGER bt_compact_link_guard BEFORE INSERT ON bt_compact_links BEGIN
 SELECT RAISE(ABORT,'invalid compact source') WHERE
  EXISTS(SELECT 1 FROM bt_compact_links WHERE gen=NEW.gen) OR NOT EXISTS(
   SELECT 1 FROM bt_generations g JOIN bt_plan_reservations r ON g.gen=r.gen
   JOIN bt_plan_writers w ON w.nonce=r.nonce AND w.org=g.org AND w.site=g.site
   JOIN bt_generations b ON b.gen=NEW.baseline AND b.org=g.org AND b.site=g.site
   WHERE g.gen=NEW.gen AND g.state='staging' AND w.operation='publish' AND w.status='held'
    AND w.d1_baseline=b.gen AND b.state='blocked' AND b.valid_until>unixepoch('subsec')*1000
    AND b.expected_plans=g.expected_plans AND b.site_name=g.site_name AND b.ai=g.ai
    AND EXISTS(SELECT 1 FROM bt_grants WHERE gen=g.gen AND actor=NEW.owner)
    AND NOT EXISTS(SELECT 1 FROM bt_grants a WHERE a.gen=g.gen AND NOT EXISTS(
      SELECT 1 FROM bt_grants ba WHERE ba.gen=b.gen AND ba.actor=a.actor
       AND ba.role=a.role AND json(ba.permissions)=json(a.permissions)
       AND json(ba.control)=json(a.control) AND a.valid_until<=min(b.valid_until,ba.valid_until)
       AND a.valid_until>unixepoch('subsec')*1000)));
 SELECT RAISE(ABORT,'invalid compact pins') WHERE NEW.gen=NEW.payload AND NOT EXISTS(
   SELECT 1 FROM bt_generations g WHERE g.gen=NEW.gen AND json_array_length(NEW.pins)=g.expected_plans
    AND (SELECT count(*) FROM bt_fixed_catalog WHERE gen=NEW.baseline)=g.expected_plans
    AND (SELECT sum(json_array_length(value)) FROM json_each(NEW.pins))=g.expected_pins
    AND NOT EXISTS(SELECT 1 FROM json_each(NEW.pins) x
      CROSS JOIN bt_fixed_catalog c ON c.gen=NEW.baseline AND c.menu_position=x.key
      WHERE x.type IS NOT 'array' OR json_array_length(x.value)>500
       OR EXISTS(SELECT 1 FROM json_each(x.value) p WHERE CASE WHEN p.type IS NOT 'object' THEN 1 ELSE
         json_type(p.value,'$.id') IS NOT 'text' OR length(json_extract(p.value,'$.id'))=0
         OR instr(json_extract(p.value,'$.id'),char(0))>0 OR json_type(p.value,'$.plan_id') IS NOT 'text'
         OR json_extract(p.value,'$.plan_id') IS NOT c.plan
         OR json_type(json_remove(p.value,'$.id'),'$.id') IS NOT NULL
         OR json_type(json_remove(p.value,'$.plan_id'),'$.plan_id') IS NOT NULL END))
    AND (SELECT count(DISTINCT json_extract(p.value,'$.id'))
      FROM json_each(NEW.pins) x,json_each(x.value) p)=g.expected_pins);
 SELECT RAISE(ABORT,'invalid compact pages') WHERE NEW.gen=NEW.payload AND (
   (SELECT count(DISTINCT kind) FROM bt_data_pages WHERE gen=NEW.gen AND actor=NEW.owner)<>2
   OR EXISTS(SELECT 1 FROM bt_data_pages WHERE gen=NEW.gen AND actor<>NEW.owner)
   OR EXISTS(SELECT 1 FROM bt_data_pages WHERE gen=NEW.gen GROUP BY kind
     HAVING min(page_count)<>max(page_count) OR min(page)<>0 OR max(page)+1<>count(*) OR count(*)<>max(page_count)
      OR min(row_count)<>max(row_count) OR sum(json_array_length(rows_json))<>max(row_count))
   OR EXISTS(SELECT 1 FROM bt_data_pages p,json_each(p.rows_json) x WHERE p.gen=NEW.gen GROUP BY p.kind
     HAVING count(DISTINCT json_extract(x.value,'$[0]'))<>count(*)));
 SELECT RAISE(ABORT,'invalid compact renewal') WHERE NEW.gen<>NEW.payload AND (
   EXISTS(SELECT 1 FROM bt_data_pages WHERE gen=NEW.gen) OR NOT EXISTS(
   SELECT 1 FROM bt_generations active JOIN bt_compact_links l ON l.gen=active.gen
   JOIN bt_generations g ON g.gen=NEW.gen AND g.org=active.org AND g.site=active.site
   WHERE active.state='active' AND active.valid_until>unixepoch('subsec')*1000
    AND active.expected_pins=g.expected_pins AND l.baseline=NEW.baseline
    AND l.payload=NEW.payload AND l.owner=NEW.owner
    AND (SELECT count(*) FROM bt_grants WHERE gen=active.gen)=(SELECT count(*) FROM bt_grants WHERE gen=g.gen)
    AND NOT EXISTS(SELECT 1 FROM bt_grants a WHERE a.gen=g.gen AND NOT EXISTS(
      SELECT 1 FROM bt_grants prior WHERE prior.gen=active.gen AND prior.actor=a.actor
       AND prior.valid_until>unixepoch('subsec')*1000 AND prior.role=a.role
       AND prior.permissions=a.permissions AND prior.control=a.control))));
END;

-- Supersede the old triggers only after the replacement has been created.
-- Grant, header, deadline, writer ownership and completeness remain required.
CREATE TRIGGER bt_compact_seal BEFORE UPDATE ON bt_generations
WHEN NOT (
 OLD.gen=NEW.gen AND OLD.org=NEW.org AND OLD.site=NEW.site AND OLD.site_name=NEW.site_name
 AND OLD.ai=NEW.ai AND OLD.expected_plans=NEW.expected_plans AND OLD.expected_pins=NEW.expected_pins
 AND ((OLD.state IN ('active','staging') AND NEW.state='blocked' AND NEW.valid_until=OLD.valid_until)
  OR (OLD.state='staging' AND NEW.state='active'
   AND NEW.valid_until>unixepoch('subsec')*1000 AND NEW.valid_until<=unixepoch('subsec')*1000+300000
   AND EXISTS(SELECT 1 FROM bt_compact_links l JOIN bt_generations b ON b.gen=l.baseline
     WHERE l.gen=NEW.gen AND b.state='blocked' AND b.valid_until>=NEW.valid_until)
   AND EXISTS(SELECT 1 FROM bt_grants WHERE gen=NEW.gen)
   AND NOT EXISTS(SELECT 1 FROM bt_grants a WHERE a.gen=NEW.gen AND
     (a.valid_until<NEW.valid_until OR NOT EXISTS(SELECT 1 FROM bt_compact_complete r
       JOIN bt_compact_links l ON l.baseline=r.baseline WHERE l.gen=NEW.gen AND r.actor=a.actor))))))
BEGIN SELECT RAISE(ABORT,'incomplete compact generation'); END;
DROP TRIGGER bt_sync_seal;
DROP TRIGGER bt_seal;
