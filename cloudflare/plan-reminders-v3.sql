-- Private D1 writer binding only, after the journal, sheet and D1 lock schemas.
-- Use the exact granted list. Closed snapshots and historical rows never
-- authorize a delivery. Repeated reads must observe the same generation.
CREATE VIEW IF NOT EXISTS bt_notice_live AS
SELECT g.org,g.site,g.gen,w.d1_baseline AS baseline,a.actor,a.role,a.control,
       a.permissions,min(g.valid_until,a.valid_until) AS expires,
       r.ref AS reserve,r.revision,r.body
FROM bt_generations g
JOIN bt_plan_writers w ON w.org=g.org AND w.site=g.site AND w.d1_seed=1 AND w.status='released'
JOIN bt_grants a ON a.gen=g.gen
JOIN bt_sync_pages p ON p.gen=g.gen AND p.actor=a.actor AND p.kind='reserves'
JOIN json_each(p.rows_json) t
JOIN bt_journal_log r ON r.org=g.org AND r.site=g.site AND r.kind='reserves'
  AND r.ref=json_extract(t.value,'$[0]') AND r.body=json_extract(t.value,'$[2]')
JOIN bt_journal_commits j ON j.org=g.org AND j.site=g.site AND j.revision=r.revision AND j.sealed=1
WHERE g.state='active' AND min(g.valid_until,a.valid_until)>unixepoch('subsec')*1000
  AND a.role IN ('admin','conducteur','chef_equipe')
  AND json_type(a.control,'$.enabled')='true'
  AND json_extract(r.body,'$.deleted_at') IS NULL AND json_extract(r.body,'$.archived_at') IS NULL
  AND NOT EXISTS(SELECT 1 FROM bt_plan_writers x WHERE x.org=g.org AND x.site=g.site AND x.status!='released')
  AND NOT EXISTS(SELECT 1 FROM bt_journal_log later WHERE later.org=r.org AND later.site=r.site
    AND later.kind='reserves' AND later.ref=r.ref AND later.revision>r.revision);

-- Private operator snapshots. Revisions are append-only for the lifetime
-- of the binding. A revoked, expired or changed policy never rolls back
-- to an earlier grant. A blank directory blocks all name-based routing.
CREATE TABLE IF NOT EXISTS bt_notice_directories(
  org TEXT NOT NULL, site TEXT NOT NULL, baseline TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK(typeof(revision)='integer' AND revision>=1),
  companies TEXT NOT NULL CHECK(json_valid(companies) AND json_type(companies)='array'
    AND length(CAST(companies AS BLOB))<=98304),
  expires INTEGER NOT NULL CHECK(typeof(expires)='integer'),
  PRIMARY KEY(org,site,baseline,revision)
);
CREATE TABLE IF NOT EXISTS bt_notice_policies(
  org TEXT NOT NULL, site TEXT NOT NULL, baseline TEXT NOT NULL,
  actor TEXT NOT NULL, channel TEXT NOT NULL CHECK(channel IN ('email','push')),
  revision INTEGER NOT NULL CHECK(typeof(revision)='integer' AND revision>=1),
  role_version INTEGER NOT NULL CHECK(typeof(role_version)='integer' AND role_version>=1),
  target TEXT CHECK(target IS NULL OR (length(target)=64 AND target NOT GLOB '*[^a-f0-9]*')),
  preferences TEXT NOT NULL CHECK(json_valid(preferences) AND json_type(preferences)='object'
    AND length(CAST(preferences AS BLOB))<=4096),
  opted_out INTEGER NOT NULL CHECK(opted_out IN (0,1)),
  expires INTEGER NOT NULL CHECK(typeof(expires)='integer'),
  PRIMARY KEY(org,site,baseline,actor,channel,revision)
);
CREATE TRIGGER IF NOT EXISTS bt_notice_directory_append BEFORE INSERT ON bt_notice_directories
WHEN EXISTS(SELECT 1 FROM bt_notice_directories WHERE org=NEW.org AND site=NEW.site
    AND baseline=NEW.baseline AND revision>=NEW.revision)
BEGIN SELECT RAISE(ABORT,'stale directory'); END;
CREATE TRIGGER IF NOT EXISTS bt_notice_policy_append BEFORE INSERT ON bt_notice_policies
WHEN EXISTS(SELECT 1 FROM bt_notice_policies WHERE org=NEW.org AND site=NEW.site
    AND baseline=NEW.baseline AND actor=NEW.actor AND channel=NEW.channel AND revision>=NEW.revision)
BEGIN SELECT RAISE(ABORT,'stale policy'); END;
CREATE TRIGGER IF NOT EXISTS bt_notice_directory_frozen BEFORE UPDATE ON bt_notice_directories
BEGIN SELECT RAISE(ABORT,'immutable directory'); END;
CREATE TRIGGER IF NOT EXISTS bt_notice_directory_retained BEFORE DELETE ON bt_notice_directories
BEGIN SELECT RAISE(ABORT,'permanent directory'); END;
CREATE TRIGGER IF NOT EXISTS bt_notice_policy_frozen BEFORE UPDATE ON bt_notice_policies
BEGIN SELECT RAISE(ABORT,'immutable policy'); END;
CREATE TRIGGER IF NOT EXISTS bt_notice_policy_retained BEFORE DELETE ON bt_notice_policies
BEGIN SELECT RAISE(ABORT,'permanent policy'); END;

CREATE VIEW IF NOT EXISTS bt_notice_current AS
SELECT p.org,p.site,p.baseline,p.actor,p.channel,p.role_version,
    d.revision AS directoryRevision,p.revision AS policyRevision,
    d.companies,p.target,p.preferences,p.opted_out,min(d.expires,p.expires) AS expires
  FROM bt_notice_policies p JOIN bt_notice_directories d USING(org,site,baseline)
  WHERE NOT EXISTS(SELECT 1 FROM bt_notice_policies newer WHERE newer.org=p.org AND newer.site=p.site
      AND newer.baseline=p.baseline AND newer.actor=p.actor AND newer.channel=p.channel
      AND newer.revision>p.revision)
    AND NOT EXISTS(SELECT 1 FROM bt_notice_directories newer WHERE newer.org=d.org AND newer.site=d.site
      AND newer.baseline=d.baseline AND newer.revision>d.revision);

-- Internal worker lookup only. Never expose this view through the public
-- reader. A private notification policy has no effect on a grant, review
-- or sync page. The caller must additionally prove live account, company
-- assignment, recipient scope, preferences and provider suppression.
CREATE VIEW IF NOT EXISTS bt_notice_private AS
SELECT g.org,g.site,g.gen,w.d1_baseline AS baseline,p.actor,p.channel,p.target,
  p.role_version,p.policyRevision,p.directoryRevision,
  json_extract(p.preferences,'$.private_role') AS role,
  min(g.valid_until,p.expires) AS expires,r.ref AS reserve,r.revision,
  json_object('id',r.ref,'organization_id',r.org,'chantier_id',r.site,
    'company',json_extract(r.body,'$.company'),'companies',json_extract(r.body,'$.companies'),
    'status',json_extract(r.body,'$.status'),'deadline',json_extract(r.body,'$.deadline'),
    'priority',json_extract(r.body,'$.priority'),
    'overdue_reminder_count',json_extract(r.body,'$.overdue_reminder_count'),
    'overdue_last_notified_date',json_extract(r.body,'$.overdue_last_notified_date'),
    'overdue_push_reminder_count',json_extract(r.body,'$.overdue_push_reminder_count'),
    'overdue_push_last_notified_date',json_extract(r.body,'$.overdue_push_last_notified_date')) AS body
FROM bt_generations g
JOIN bt_plan_writers w ON w.org=g.org AND w.site=g.site AND w.d1_seed=1 AND w.status='released'
JOIN bt_notice_current p ON p.org=g.org AND p.site=g.site AND p.baseline=w.d1_baseline
JOIN bt_journal_log r ON r.org=g.org AND r.site=g.site AND r.kind='reserves'
JOIN bt_journal_commits j ON j.org=g.org AND j.site=g.site AND j.revision=r.revision AND j.sealed=1
WHERE g.state='active' AND min(g.valid_until,p.expires)>unixepoch('subsec')*1000
  AND p.policyRevision>=p.directoryRevision AND p.opted_out=0 AND p.target IS NOT NULL
  AND json_extract(p.preferences,'$.private_role') IN ('admin','conducteur','chef_equipe','sous_traitant')
  AND (json_extract(p.preferences,'$.private_role')='admin'
       OR length(json_extract(p.preferences,'$.private_company'))=64)
  AND json_extract(r.body,'$.id')=r.ref AND json_extract(r.body,'$.organization_id')=g.org
  AND json_extract(r.body,'$.chantier_id')=g.site
  AND json_extract(r.body,'$.deleted_at') IS NULL AND json_extract(r.body,'$.archived_at') IS NULL
  AND NOT EXISTS(SELECT 1 FROM bt_plan_writers x WHERE x.org=g.org AND x.site=g.site AND x.status!='released')
  AND NOT EXISTS(SELECT 1 FROM bt_journal_log later WHERE later.org=r.org AND later.site=r.site
    AND later.kind='reserves' AND later.ref=r.ref AND later.revision>r.revision);

-- No bearer, e-mail, token, human-readable message or signed link in the
-- outbox. target is an opaque stable destination key from the private vault.
CREATE TABLE IF NOT EXISTS bt_notice_claims (
  id TEXT PRIMARY KEY NOT NULL,
  org TEXT NOT NULL, site TEXT NOT NULL, gen TEXT NOT NULL, baseline TEXT NOT NULL,
  actor TEXT NOT NULL, reserve TEXT NOT NULL, revision INTEGER NOT NULL,
  role_version INTEGER NOT NULL, policy_revision INTEGER NOT NULL, directory_revision INTEGER NOT NULL,
  channel TEXT NOT NULL CHECK(channel IN ('email','push')),
  target TEXT NOT NULL CHECK(length(target)=64 AND target NOT GLOB '*[^a-f0-9]*'),
  kind TEXT NOT NULL CHECK(kind IN ('created','status','overdue','escalation')),
  day TEXT NOT NULL,
  slot TEXT NOT NULL,
  streak INTEGER NOT NULL CHECK(typeof(streak)='integer' AND streak BETWEEN 0 AND 7),
  deadline INTEGER NOT NULL CHECK(typeof(deadline)='integer'),
  mode TEXT NOT NULL DEFAULT 'session' CHECK(mode IN ('session','private')),
  claimed_at INTEGER NOT NULL DEFAULT (unixepoch('subsec')*1000),
  CHECK((kind IN ('created','status') AND slot LIKE 'event/%' AND streak=0) OR
        (kind IN ('overdue','escalation') AND slot='day/'||day AND streak>=1)),
  UNIQUE(org,site,reserve,channel,slot,actor),
  UNIQUE(org,site,reserve,channel,slot,target)
);
CREATE TABLE IF NOT EXISTS bt_notice_results (
  id TEXT PRIMARY KEY NOT NULL REFERENCES bt_notice_claims(id),
  outcome TEXT NOT NULL CHECK(outcome IN ('accepted','declined','uncertain','revoked')),
  finished_at INTEGER NOT NULL DEFAULT (unixepoch('subsec')*1000)
);
CREATE INDEX IF NOT EXISTS bt_notice_history ON bt_notice_claims(org,site,reserve,channel,day);

-- A summary is authorized by one eligible private reminder. The authorization
-- is not proof of delivery for that reserve or any other individual reserve.
CREATE TABLE IF NOT EXISTS bt_notice_push_summaries (
  id TEXT PRIMARY KEY NOT NULL REFERENCES bt_notice_claims(id)
);
CREATE INDEX IF NOT EXISTS bt_notice_daily_actor ON bt_notice_claims(org,site,day,actor)
  WHERE mode='private' AND channel='push' AND kind='overdue';
CREATE INDEX IF NOT EXISTS bt_notice_daily_target ON bt_notice_claims(org,site,day,target)
  WHERE mode='private' AND channel='push' AND kind='overdue';
CREATE TRIGGER IF NOT EXISTS bt_notice_summary_guard BEFORE INSERT ON bt_notice_push_summaries
WHEN EXISTS(SELECT 1 FROM bt_notice_push_summaries WHERE id=NEW.id)
  OR EXISTS(SELECT 1 FROM bt_notice_handoffs WHERE id=NEW.id)
  OR EXISTS(SELECT 1 FROM bt_notice_results WHERE id=NEW.id)
  OR NOT EXISTS(SELECT 1 FROM bt_notice_claims c WHERE c.id=NEW.id
    AND c.mode='private' AND c.channel='push' AND c.kind='overdue' AND c.day=date('now')
    AND NOT EXISTS(SELECT 1 FROM bt_notice_claims p WHERE p.org=c.org AND p.site=c.site
      AND p.day=c.day AND p.mode='private' AND p.channel='push' AND p.kind='overdue'
      AND p.id<>c.id AND (p.actor=c.actor OR p.target=c.target)))
BEGIN SELECT RAISE(ABORT,'notice summary rejected'); END;
CREATE TRIGGER IF NOT EXISTS bt_notice_summary_fixed BEFORE UPDATE ON bt_notice_push_summaries
BEGIN SELECT RAISE(ABORT,'immutable notice summary'); END;
CREATE TRIGGER IF NOT EXISTS bt_notice_summary_retained BEFORE DELETE ON bt_notice_push_summaries
BEGIN SELECT RAISE(ABORT,'permanent notice summary'); END;
-- A worker with stale settings cannot start a second ordinary reminder.
CREATE TRIGGER IF NOT EXISTS bt_notice_summary_protect BEFORE INSERT ON bt_notice_claims
WHEN NEW.mode='private' AND NEW.channel='push' AND NEW.kind='overdue'
  AND EXISTS(SELECT 1 FROM bt_notice_claims c JOIN bt_notice_push_summaries s USING(id)
    WHERE c.org=NEW.org AND c.site=NEW.site AND c.day=NEW.day
      AND c.mode='private' AND c.channel='push' AND c.kind='overdue'
      AND (c.actor=NEW.actor OR c.target=NEW.target))
BEGIN SELECT RAISE(ABORT,'notice summary already reserved'); END;

-- The live guard and the claim are in the same statement. No replacing a
-- claim by ID, actor or shared endpoint, including via INSERT OR REPLACE.
CREATE TRIGGER IF NOT EXISTS bt_notice_claim_guard BEFORE INSERT ON bt_notice_claims
WHEN NEW.day!=date('now') OR NEW.deadline<=unixepoch('subsec')*1000
  OR EXISTS(SELECT 1 FROM bt_notice_claims c WHERE c.id=NEW.id OR
    (c.org=NEW.org AND c.site=NEW.site AND c.reserve=NEW.reserve AND c.channel=NEW.channel
      AND c.slot=NEW.slot AND (c.actor=NEW.actor OR c.target=NEW.target)))
  OR NOT EXISTS(SELECT 1 FROM bt_notice_current p WHERE p.org=NEW.org AND p.site=NEW.site AND p.baseline=NEW.baseline
    AND p.actor=NEW.actor AND p.channel=NEW.channel AND p.target=NEW.target AND p.opted_out=0
    AND p.role_version=NEW.role_version AND p.expires>=NEW.deadline
    AND p.directoryRevision=NEW.directory_revision AND p.policyRevision=NEW.policy_revision)
  OR (NEW.mode='session' AND NOT EXISTS(SELECT 1 FROM bt_notice_live n WHERE n.gen=NEW.gen AND n.org=NEW.org AND n.site=NEW.site
    AND n.actor=NEW.actor AND n.baseline=NEW.baseline AND n.reserve=NEW.reserve
    AND n.revision=NEW.revision AND n.expires>=NEW.deadline AND (NEW.kind!='escalation' OR n.role='admin')))
  OR (NEW.mode='private' AND NOT EXISTS(SELECT 1 FROM bt_notice_private n WHERE n.gen=NEW.gen AND n.org=NEW.org
    AND n.site=NEW.site AND n.actor=NEW.actor AND n.baseline=NEW.baseline AND n.reserve=NEW.reserve
    AND n.revision=NEW.revision AND n.expires>=NEW.deadline AND n.channel=NEW.channel AND n.target=NEW.target
    AND n.role_version=NEW.role_version AND n.policyRevision=NEW.policy_revision
    AND n.directoryRevision=NEW.directory_revision AND (NEW.kind!='escalation' OR n.role='admin')))
BEGIN SELECT RAISE(ABORT,'notice claim rejected'); END;
CREATE TRIGGER IF NOT EXISTS bt_notice_result_guard BEFORE INSERT ON bt_notice_results
WHEN EXISTS(SELECT 1 FROM bt_notice_results WHERE id=NEW.id)
 OR NOT EXISTS(SELECT 1 FROM bt_notice_claims WHERE id=NEW.id)
BEGIN SELECT RAISE(ABORT,'notice already resolved'); END;
CREATE TRIGGER IF NOT EXISTS bt_notice_no_reclaim BEFORE UPDATE ON bt_notice_claims
BEGIN SELECT RAISE(ABORT,'immutable notice claim'); END;
CREATE TRIGGER IF NOT EXISTS bt_notice_no_retry BEFORE DELETE ON bt_notice_claims
BEGIN SELECT RAISE(ABORT,'permanent notice claim'); END;
CREATE TRIGGER IF NOT EXISTS bt_notice_no_rewrite BEFORE UPDATE ON bt_notice_results
BEGIN SELECT RAISE(ABORT,'immutable notice result'); END;
CREATE TRIGGER IF NOT EXISTS bt_notice_no_erase BEFORE DELETE ON bt_notice_results
BEGIN SELECT RAISE(ABORT,'permanent notice result'); END;

-- Delivery barrier for both routes. Stop previous senders before installing.
-- Apply on the private writer only, after the session/private claim schema.
-- An opaque destination may be shared across actors and sites. Suppress it
-- across this binding for this channel, independently of policy refreshes.
CREATE TABLE IF NOT EXISTS bt_notice_suppressions (
  channel TEXT NOT NULL CHECK(channel IN ('email','push')),
  target TEXT NOT NULL CHECK(length(target)=64 AND target NOT GLOB '*[^a-f0-9]*'),
  blocked_at INTEGER NOT NULL DEFAULT (unixepoch('subsec')*1000),
  PRIMARY KEY(channel,target)
);
CREATE TRIGGER IF NOT EXISTS bt_notice_suppression_once BEFORE INSERT ON bt_notice_suppressions
WHEN EXISTS(SELECT 1 FROM bt_notice_suppressions WHERE channel=NEW.channel AND target=NEW.target)
BEGIN SELECT RAISE(ABORT,'existing suppression'); END;
CREATE TRIGGER IF NOT EXISTS bt_notice_suppression_fixed BEFORE UPDATE ON bt_notice_suppressions
BEGIN SELECT RAISE(ABORT,'immutable suppression'); END;
CREATE TRIGGER IF NOT EXISTS bt_notice_suppression_retained BEFORE DELETE ON bt_notice_suppressions
BEGIN SELECT RAISE(ABORT,'permanent suppression'); END;
CREATE TRIGGER IF NOT EXISTS bt_notice_claim_blocked BEFORE INSERT ON bt_notice_claims
WHEN EXISTS(SELECT 1 FROM bt_notice_suppressions WHERE channel=NEW.channel AND target=NEW.target)
BEGIN SELECT RAISE(ABORT,'notice claim rejected'); END;

-- One immutable handoff per claim. A handoff proves the durable decision
-- to start an attempt. A separate receipt records the provider outcome.
-- Expiry or a missing provider receipt never frees this key for reuse.
CREATE TABLE IF NOT EXISTS bt_notice_handoffs (
  id TEXT PRIMARY KEY NOT NULL REFERENCES bt_notice_claims(id),
  expires INTEGER NOT NULL CHECK(typeof(expires)='integer'),
  started_at INTEGER NOT NULL DEFAULT (unixepoch('subsec')*1000)
);
CREATE VIEW IF NOT EXISTS bt_notice_submittable AS
SELECT c.id,c.deadline
  FROM bt_notice_claims c
  JOIN bt_notice_current p ON p.org=c.org AND p.site=c.site AND p.baseline=c.baseline
    AND p.actor=c.actor AND p.channel=c.channel AND p.target=c.target AND p.opted_out=0
    AND p.role_version=c.role_version AND p.policyRevision=c.policy_revision
    AND p.directoryRevision=c.directory_revision AND p.policyRevision>=p.directoryRevision
    AND p.expires>=c.deadline
  WHERE c.day=date('now') AND c.deadline>unixepoch('subsec')*1000
    AND NOT EXISTS(SELECT 1 FROM bt_notice_suppressions s WHERE s.channel=c.channel AND s.target=c.target)
    AND NOT EXISTS(SELECT 1 FROM bt_notice_results r WHERE r.id=c.id)
    AND ((c.mode='session' AND EXISTS(
      SELECT 1 FROM bt_notice_live n WHERE n.gen=c.gen AND n.org=c.org AND n.site=c.site
        AND n.actor=c.actor AND n.baseline=c.baseline AND n.reserve=c.reserve AND n.revision=c.revision
        AND n.expires>=c.deadline AND (c.kind!='escalation' OR n.role='admin')))
      OR (c.mode='private' AND EXISTS(
      SELECT 1 FROM bt_notice_private n WHERE n.gen=c.gen AND n.org=c.org AND n.site=c.site
        AND n.actor=c.actor AND n.baseline=c.baseline AND n.reserve=c.reserve AND n.revision=c.revision
        AND n.channel=c.channel AND n.target=c.target AND n.role_version=c.role_version
        AND n.policyRevision=c.policy_revision AND n.directoryRevision=c.directory_revision
        AND n.expires>=c.deadline AND (c.kind!='escalation' OR n.role='admin'))));
CREATE TRIGGER IF NOT EXISTS bt_notice_handoff_guard BEFORE INSERT ON bt_notice_handoffs
WHEN NEW.expires<=unixepoch('subsec')*1000
  OR EXISTS(SELECT 1 FROM bt_notice_handoffs WHERE id=NEW.id)
  OR NOT EXISTS(SELECT 1 FROM bt_notice_submittable WHERE id=NEW.id AND deadline>=NEW.expires)
BEGIN SELECT RAISE(ABORT,'notice handoff rejected'); END;
CREATE TRIGGER IF NOT EXISTS bt_notice_handoff_fixed BEFORE UPDATE ON bt_notice_handoffs
BEGIN SELECT RAISE(ABORT,'immutable notice handoff'); END;
CREATE TRIGGER IF NOT EXISTS bt_notice_handoff_retained BEFORE DELETE ON bt_notice_handoffs
BEGIN SELECT RAISE(ABORT,'permanent notice handoff'); END;
CREATE TRIGGER IF NOT EXISTS bt_notice_result_requires_handoff BEFORE INSERT ON bt_notice_results
WHEN NEW.outcome!='revoked' AND NOT EXISTS(SELECT 1 FROM bt_notice_handoffs WHERE id=NEW.id)
BEGIN SELECT RAISE(ABORT,'missing notice handoff'); END;

-- Bound the private cron's lookup of recently released D1 writers.
CREATE INDEX IF NOT EXISTS bt_notice_recent_writers ON bt_plan_writers(org,site,started_at,nonce)
  WHERE status='released';
