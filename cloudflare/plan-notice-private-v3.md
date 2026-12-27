# Private notification worker for signed-out recipients

This optional worker requires no recipient session. The operator must supply
the trusted adapters below. All examples in the tests use synthetic local
data. There is no public handler, scheduler, real sender or activation.

## Change manifest

| File | Change |
| --- | --- |
| `plan-notice-import-v3.mjs` | Separate recipient registry, opaque private role and company binding, fresh source and live account validation without a session. |
| `plan-reminders-v3.mjs` | Separate private factory sharing the notification policy, event rules, daily streak, immutable claims and receipts with the authenticated route. |
| `plan-reminders-v3.sql` | A private query over active D1 journal rows, a claim mode and separate claim checks. No change to grants, plan readers, sync lists or the reserve journal. |
| `plan-notice-import-v3.node.mjs` | Synthetic sessions, recipient tests, failure injection, revocation races and cross-route deduplication. |
| `plan-notice-import-v3.md` and `plan-reminders-v3.md` | Updated operator instructions. |

Use the new schema in an isolated private writer database. If a previous
experimental schema already exists, keep the worker disabled. Reapplying
`CREATE IF NOT EXISTS` cannot upgrade an existing claim table or trigger.
Stage an audited migration preserving historical claims, results, policy
revisions and unique constraints before activation. Never reset a ledger
to deploy this feature.

## Eligibility

The legacy `cron/overdue-reserves` and `send-push` routes target active
company members. The stricter policy in
`20260526103000_restrict_subcontractor_reserve_visibility.sql` requires
explicit company assignment for subcontractors. Site scope also follows
`20260411_fix_chantier_company_ids_and_visibility.sql`.

- The private registry admits only `admin`, `conducteur`, `chef_equipe`
  and `sous_traitant`. Only admin can receive the seven-day escalation.
  Ordinary messages require a matching assigned company. A subcontractor
  additionally requires the exact company name in the single field or
  the exact name or ID in the assignment array. Ambiguous names, stale
  labels, unresolved tokens and cross-tenant memberships stop dispatch.
- Honor nonempty site company restrictions for chef_equipe and sous_traitant.
  Require a confirmed active account, matching primary membership, current
  role version, matching profile, channel availability, live preferences,
  no applicable opt-out and an independently verified destination.
- Storekeepers, observers, support identities, unknown roles and unregistered
  users are ineligible. A notification grants no plan, list or media rights.
  Deliver only a minimal generic notice. Never include a signed URL, raw
  record, attachment, title or new access token.
- Every dispatch needs a current D1 generation and the latest sealed, active
  reserve in the pinned site. Closed and verification records cannot trigger
  overdue reminders. Existing creator self-push exclusions and event age
  limits apply. An expired generation stops the worker even for valid actors.

## Server-only integration

1. Configure `pilot.privateNotices='preview'` and explicitly reviewed
   `pilot.noticeRecipients` entries containing `actor`, `role`, `roleVersion`
   and `companyId`. Only admin can have a null company. Never copy notification
   recipients into `pilot.admissions`. Existing reader pins must agree on
   company and role version. Keep one policy refresh for the union of both
   reviewed rosters. Revoke removed actors before refreshing.
2. Follow `plan-notice-import-v3.md`. Grant the dedicated primary verifier
   only the required read columns including `chantiers.company_ids` and
   the account status fields used by `accountQuery`. The current adapter
   still uses PostgreSQL for identity, membership and preference checks.
   It never creates or queries user sessions. Keep private D1 bindings and
   both verification callbacks out of all client-accessible code.
3. Build `createPrivateNotifier(options)` with the same D1 binding, private
   source pool, scoped company mapping and `verifyNoticeFence`. Additionally
   supply `verifyPrivateRecipient(attempt)`. This must acquire an independent
   short-lived exclusive lease for the exact nonce, site, baseline, generation,
   recipient, role, opaque company, channel, destination, reserve, revision,
   slot, policy and directory. Independently validate the site and assignment,
   including the special admin escalation rule, the current user, suppression
   lists, legacy overlap, the live provider route and the writer cutover.
   Return the unchanged attempt, an epoch-millisecond `expires`, and explicit
   true values for `siteAuthorized`, `assignmentVerified`, `accountCurrent`,
   `consentCurrent`, `destinationCurrent`, `writersFenced` and
   `deliveryExclusive` only after successful validation. Never use a
   permissive mock outside the isolated tests.
4. An authenticated operator job may invoke
   `process(actor,{reserve,channel,operation})` for recent committed events
   or `daily(actor,channel,cursor)` for the bounded daily scan. Keep actor
   IDs and cursors private. Never pass through untrusted HTTP parameters.
   Preview evaluates eligibility without a claim or provider submission.
5. Active dispatch requires a separate `deliverPrivateNotice(message,lease)`
   and explicit `pilot.privateNotices='active'`. The verifier runs twice,
   around the durable claim. Under the second lease validate the provider
   destination, suppression, current membership, assignment and D1 revisions
   atomically at submission. Reject expired, revoked or mismatched leases.
   Use `message.claim` as the provider idempotency key and return the same
   claim with `accepted` or `declined`. A timeout stays unresolved.
   Do not send if the provider cannot maintain this interlock.

## Validation and rollback

Run `node --test cloudflare/plan-notice-import-v3.node.mjs cloudflare/plan-reminders-v3.node.mjs`.
The tests emulate the PostgreSQL primary and use SQLite for D1. Exercise
real privileges, fencing, generation refresh, provider and query budgets
in an isolated environment before launch. The worker currently rereads
the company directory for each primary validation. Benchmark and optimize
this under a maintained fence before large runs. Stop the job and provider
before rollback. Preserve both routing modes in the same immutable ledger
and reconcile uncertain claims before restoring legacy delivery.
