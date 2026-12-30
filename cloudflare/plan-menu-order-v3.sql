-- One-time D1 migration for an existing catalog, before deploying the new
-- reader and publisher. On a fresh database use plan-projection-v3.sql
-- alone for the catalog. Existing immutable generations retain their
-- original order (NULL positions, ordered by plan as before).
ALTER TABLE bt_catalog ADD COLUMN menu_position INTEGER CHECK(menu_position IS NULL OR (typeof(menu_position)='integer' AND menu_position BETWEEN 0 AND 499));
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
