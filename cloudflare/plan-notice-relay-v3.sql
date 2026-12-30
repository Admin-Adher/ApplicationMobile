-- Additive, private D1 schema after plan-reminders-v3.sql. The same D1
-- primary owns both the claim and the relay barrier. Never expose a SQL
-- binding, this schema or the provider's independent lease store to clients.
CREATE TABLE IF NOT EXISTS bt_notice_relay_leases(
  id TEXT PRIMARY KEY NOT NULL REFERENCES bt_notice_claims(id),
  digest TEXT NOT NULL UNIQUE CHECK(length(digest)=64 AND digest NOT GLOB '*[^a-f0-9]*'),
  expires INTEGER NOT NULL CHECK(typeof(expires)='integer'),
  issued_at INTEGER NOT NULL DEFAULT (unixepoch('subsec')*1000)
);
CREATE TABLE IF NOT EXISTS bt_notice_relay_uses(
  id TEXT PRIMARY KEY NOT NULL REFERENCES bt_notice_relay_leases(id),
  started_at INTEGER NOT NULL DEFAULT (unixepoch('subsec')*1000)
);
CREATE TABLE IF NOT EXISTS bt_notice_relay_receipts(
  id TEXT PRIMARY KEY NOT NULL REFERENCES bt_notice_relay_uses(id),
  outcome TEXT NOT NULL CHECK(outcome IN ('accepted','declined')),
  finished_at INTEGER NOT NULL DEFAULT (unixepoch('subsec')*1000)
);

-- A second approval must precede the handoff. No after-the-fact lease
-- for a missing result, a session claim, an expired or a withdrawn grant.
CREATE TRIGGER IF NOT EXISTS bt_notice_relay_lease_guard BEFORE INSERT ON bt_notice_relay_leases
WHEN NEW.expires<=unixepoch('subsec')*1000
  OR EXISTS(SELECT 1 FROM bt_notice_relay_leases WHERE id=NEW.id OR digest=NEW.digest)
  OR EXISTS(SELECT 1 FROM bt_notice_handoffs WHERE id=NEW.id)
  OR NOT EXISTS(SELECT 1 FROM bt_notice_claims c JOIN bt_notice_submittable s USING(id)
      WHERE c.id=NEW.id AND c.mode='private' AND s.deadline>=NEW.expires)
BEGIN SELECT RAISE(ABORT,'relay lease refused'); END;

CREATE VIEW IF NOT EXISTS bt_notice_relay_ready AS
SELECT c.id,c.org,c.site,c.baseline,l.digest,h.expires
  FROM bt_notice_claims c JOIN bt_notice_relay_leases l USING(id)
  JOIN bt_notice_handoffs h USING(id) JOIN bt_notice_submittable s USING(id)
  WHERE c.mode='private' AND l.expires>=h.expires AND s.deadline>=h.expires
    AND h.expires>unixepoch('subsec')*1000;

-- One immutable use BEFORE giving control to the provider. A timeout,
-- rollback of an application release or crash never frees the key.
CREATE TRIGGER IF NOT EXISTS bt_notice_relay_use_guard BEFORE INSERT ON bt_notice_relay_uses
WHEN EXISTS(SELECT 1 FROM bt_notice_relay_uses WHERE id=NEW.id)
  OR NOT EXISTS(SELECT 1 FROM bt_notice_relay_ready WHERE id=NEW.id)
BEGIN SELECT RAISE(ABORT,'relay use refused'); END;
CREATE TRIGGER IF NOT EXISTS bt_notice_relay_receipt_guard BEFORE INSERT ON bt_notice_relay_receipts
WHEN EXISTS(SELECT 1 FROM bt_notice_relay_receipts WHERE id=NEW.id)
  OR NOT EXISTS(SELECT 1 FROM bt_notice_relay_uses WHERE id=NEW.id)
BEGIN SELECT RAISE(ABORT,'relay receipt refused'); END;

-- Existing senders are unaffected. A relay-backed claim needs the same
-- recorded receipt before the original worker can finalize acceptance.
CREATE TRIGGER IF NOT EXISTS bt_notice_relay_outcome_guard BEFORE INSERT ON bt_notice_results
WHEN NEW.outcome IN ('accepted','declined') AND EXISTS(SELECT 1 FROM bt_notice_relay_leases WHERE id=NEW.id)
  AND NOT EXISTS(SELECT 1 FROM bt_notice_relay_receipts WHERE id=NEW.id AND outcome=NEW.outcome)
BEGIN SELECT RAISE(ABORT,'relay outcome refused'); END;

CREATE TRIGGER IF NOT EXISTS bt_notice_relay_lease_frozen BEFORE UPDATE ON bt_notice_relay_leases
BEGIN SELECT RAISE(ABORT,'immutable relay lease'); END;
CREATE TRIGGER IF NOT EXISTS bt_notice_relay_lease_retained BEFORE DELETE ON bt_notice_relay_leases
BEGIN SELECT RAISE(ABORT,'permanent relay lease'); END;
CREATE TRIGGER IF NOT EXISTS bt_notice_relay_use_frozen BEFORE UPDATE ON bt_notice_relay_uses
BEGIN SELECT RAISE(ABORT,'immutable relay use'); END;
CREATE TRIGGER IF NOT EXISTS bt_notice_relay_use_retained BEFORE DELETE ON bt_notice_relay_uses
BEGIN SELECT RAISE(ABORT,'permanent relay use'); END;
CREATE TRIGGER IF NOT EXISTS bt_notice_relay_receipt_frozen BEFORE UPDATE ON bt_notice_relay_receipts
BEGIN SELECT RAISE(ABORT,'immutable relay receipt'); END;
CREATE TRIGGER IF NOT EXISTS bt_notice_relay_receipt_retained BEFORE DELETE ON bt_notice_relay_receipts
BEGIN SELECT RAISE(ABORT,'permanent relay receipt'); END;
