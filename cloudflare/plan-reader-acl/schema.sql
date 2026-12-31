-- A deployment starts in comparison mode. Applying this script again never
-- promotes or resets a reader that is already configured.
CREATE TABLE IF NOT EXISTS reader_mode (
  id INTEGER PRIMARY KEY CHECK(id = 1),
  mode TEXT NOT NULL CHECK(mode IN ('shadow', 'live'))
);
INSERT INTO reader_mode (id, mode) VALUES (1, 'shadow') ON CONFLICT(id) DO NOTHING;

CREATE TABLE IF NOT EXISTS reader_members (
  actor TEXT NOT NULL CHECK(length(actor) = 64 AND actor NOT GLOB '*[^a-f0-9]*'),
  stamp TEXT NOT NULL CHECK(length(stamp) = 64 AND stamp NOT GLOB '*[^a-f0-9]*'),
  org TEXT NOT NULL CHECK(length(org) = 64 AND org NOT GLOB '*[^a-f0-9]*'),
  role TEXT NOT NULL CHECK(length(role) BETWEEN 1 AND 64),
  active INTEGER NOT NULL CHECK(active IN (0, 1)),
  platform INTEGER NOT NULL CHECK(platform IN (0, 1)),
  touched INTEGER NOT NULL CHECK(typeof(touched) = 'integer' AND touched > 0),
  PRIMARY KEY(actor, stamp)
);
CREATE INDEX IF NOT EXISTS reader_members_time ON reader_members(touched);

CREATE TABLE IF NOT EXISTS reader_grants (
  actor TEXT NOT NULL,
  stamp TEXT NOT NULL,
  target TEXT NOT NULL CHECK(length(target) = 64 AND target NOT GLOB '*[^a-f0-9]*'),
  kind TEXT NOT NULL CHECK(kind IN ('pdf', 'volume', 'compare')),
  scope TEXT NOT NULL CHECK(length(scope) = 64 AND scope NOT GLOB '*[^a-f0-9]*'),
  packet TEXT NOT NULL CHECK(length(packet) BETWEEN 1 AND 640000 AND packet NOT GLOB '*[^A-Za-z0-9_-]*'),
  issued INTEGER NOT NULL CHECK(typeof(issued) = 'integer' AND issued > 0),
  PRIMARY KEY(actor, stamp, target, kind),
  FOREIGN KEY(actor, stamp) REFERENCES reader_members(actor, stamp)
);
CREATE INDEX IF NOT EXISTS reader_grants_time ON reader_grants(issued);
