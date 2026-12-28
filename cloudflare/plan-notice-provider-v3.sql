-- Optional private provider binding. Install after plan-notice-relay-v3.sql.
-- An attempted external call stays consumed, even without a conclusive result.
-- This ledger contains no address, token, ticket, free text or provider secret.
CREATE TABLE IF NOT EXISTS bt_notice_provider_approvals (
  id TEXT PRIMARY KEY NOT NULL REFERENCES bt_notice_claims(id),
  binding TEXT NOT NULL CHECK(length(binding)=64 AND binding NOT GLOB '*[^0-9a-f]*')
);
CREATE TRIGGER IF NOT EXISTS bt_notice_provider_approval_guard BEFORE INSERT ON bt_notice_provider_approvals
WHEN EXISTS(SELECT 1 FROM bt_notice_provider_approvals WHERE id=NEW.id)
  OR EXISTS(SELECT 1 FROM bt_notice_relay_leases WHERE id=NEW.id)
  OR NOT EXISTS(SELECT 1 FROM bt_notice_submittable s JOIN bt_notice_claims c USING(id)
    WHERE c.id=NEW.id AND c.mode='private')
BEGIN SELECT RAISE(ABORT,'provider approval unavailable'); END;
CREATE TRIGGER IF NOT EXISTS bt_notice_provider_approval_fixed BEFORE UPDATE ON bt_notice_provider_approvals
BEGIN SELECT RAISE(ABORT,'immutable provider approval'); END;
CREATE TRIGGER IF NOT EXISTS bt_notice_provider_approval_retained BEFORE DELETE ON bt_notice_provider_approvals
BEGIN SELECT RAISE(ABORT,'permanent provider approval'); END;
CREATE TABLE IF NOT EXISTS bt_notice_provider_calls (
  id TEXT PRIMARY KEY NOT NULL REFERENCES bt_notice_relay_uses(id),
  transport TEXT NOT NULL CHECK(transport IN ('expo','vault')),
  destinations INTEGER NOT NULL CHECK(typeof(destinations)='integer' AND destinations BETWEEN 1 AND 100),
  started INTEGER NOT NULL DEFAULT (unixepoch('subsec')*1000)
);
CREATE TRIGGER IF NOT EXISTS bt_notice_provider_guard BEFORE INSERT ON bt_notice_provider_calls
WHEN EXISTS(SELECT 1 FROM bt_notice_provider_calls WHERE id=NEW.id)
  OR EXISTS(SELECT 1 FROM bt_notice_relay_receipts WHERE id=NEW.id)
  OR NOT EXISTS(
    SELECT 1 FROM bt_notice_relay_ready r
    JOIN bt_notice_relay_uses u USING(id) JOIN bt_notice_claims c USING(id)
    JOIN bt_notice_provider_approvals a USING(id)
    WHERE r.id=NEW.id AND c.mode='private'
      AND (c.channel='push' OR (NEW.transport='vault' AND NEW.destinations=1)))
BEGIN SELECT RAISE(ABORT,'provider call unavailable'); END;
CREATE TRIGGER IF NOT EXISTS bt_notice_provider_fixed BEFORE UPDATE ON bt_notice_provider_calls
BEGIN SELECT RAISE(ABORT,'immutable provider call'); END;
CREATE TRIGGER IF NOT EXISTS bt_notice_provider_retained BEFORE DELETE ON bt_notice_provider_calls
BEGIN SELECT RAISE(ABORT,'permanent provider call'); END;

-- An acknowledgement proves provider acceptance. Delivery to an actual
-- device, bounces and terminal invalidation remain in the private vault.
CREATE TABLE IF NOT EXISTS bt_notice_provider_reports (
  id TEXT PRIMARY KEY NOT NULL REFERENCES bt_notice_provider_calls(id),
  accepted INTEGER NOT NULL CHECK(typeof(accepted)='integer' AND accepted>=0),
  declined INTEGER NOT NULL CHECK(typeof(declined)='integer' AND declined>=0),
  recorded INTEGER NOT NULL DEFAULT (unixepoch('subsec')*1000)
);
CREATE TRIGGER IF NOT EXISTS bt_notice_provider_report_guard BEFORE INSERT ON bt_notice_provider_reports
WHEN EXISTS(SELECT 1 FROM bt_notice_provider_reports WHERE id=NEW.id)
  OR NOT EXISTS(SELECT 1 FROM bt_notice_provider_calls WHERE id=NEW.id AND destinations=NEW.accepted+NEW.declined)
BEGIN SELECT RAISE(ABORT,'provider report unavailable'); END;
CREATE TRIGGER IF NOT EXISTS bt_notice_provider_report_fixed BEFORE UPDATE ON bt_notice_provider_reports
BEGIN SELECT RAISE(ABORT,'immutable provider report'); END;
CREATE TRIGGER IF NOT EXISTS bt_notice_provider_report_retained BEFORE DELETE ON bt_notice_provider_reports
BEGIN SELECT RAISE(ABORT,'permanent provider report'); END;
CREATE TRIGGER IF NOT EXISTS bt_notice_provider_confirm BEFORE INSERT ON bt_notice_relay_receipts
WHEN EXISTS(SELECT 1 FROM bt_notice_provider_approvals WHERE id=NEW.id)
  AND NOT EXISTS(SELECT 1 FROM bt_notice_provider_reports WHERE id=NEW.id AND
    ((NEW.outcome='accepted' AND declined=0) OR (NEW.outcome='declined' AND accepted=0)))
BEGIN SELECT RAISE(ABORT,'provider outcome uncertain'); END;
