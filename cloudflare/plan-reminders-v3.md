# Reserve notifications in the private D1 pilot

This server-side module is disconnected by default. It registers no route,
scheduler or real email or push transport. The local test uses an in-memory
SQLite binding, synthetic sessions and a fake provider.

```sh
node --test cloudflare/plan-reminders-v3.node.mjs
```

## Delivery rules

The web cron under `vercel-app/app/api/cron/overdue-reserves` and the
`send-push` route provide the reference rules. Use the same daily UTC slot
per reserve and channel. Existing dates and counters on imported records
are honored. Seven consecutive days with accepted reminders move the next
reminder to admitted admins. A missed day restarts the count. The streak
is shared by the reserve's recipients on the same channel. Push and email
have separate histories. ISO dates and French day/month/year dates must
exist on the calendar. No reminders for today, future deadlines, archived,
deleted, closed or verification records.

Creation and status messages require the exact matching operation UUID of
the latest sealed D1 reserve change. Its writer must have started within the
last five minutes. Old operations and imports are skipped. The author is
excluded from push. The session path requires an exact reserve body in the
active sync grant and checks live membership and pilot admission. See
`plan-notice-private-v3.md` for the separate private worker path.
Only unambiguous company assignments are eligible before escalation.

## Private integration

1. Install `plan-reminders-v3.sql` on the private writer binding after the
   projection, sync, coordinator, journal, sheet and D1 lock schemas. Protect
   this binding and snapshot ingestion from client access.
2. Follow `plan-notice-import-v3.md` to refresh both channel policies and
   the opaque company directory together. Use the same private `companyKey`
   callback in the importer and notifier. The directory stores only pairs
   of 64-digit opaque `id` and `alias` values. Clear-text directory entries
   from earlier experiments are rejected. Keep raw addresses, company names,
   subscription data and device tokens outside these notification tables.
3. Refresh on preference and membership changes. Revoke a channel promptly
   when a user opts out. Confirm that a deleted preference, an inactive
   membership or an unknown endpoint cannot restore a previous grant.
4. Instantiate `createPlanNotifier` with the existing D1 pilot options,
   `pilot.notices='preview'` and an independent `verifyNoticeFence(attempt)`.
   It must verify the live cutover lock, snapshot completeness, opt-outs,
   the destination and legacy delivery history. It returns the same
   nonce-bound attempt, a short `expires` deadline, `complete=true`,
   `legacyFenced=true` and `suppressed=false` only when safe. The legacy
   system must be unable to send the same slot. Preview only evaluates
   eligibility. It makes no claim and never calls the transport.
5. For a live authorized session call `daily(session,channel,cursor)` at
   the existing daily schedule. Pass the returned `next` cursor until null.
   Each page visits at most two candidates. Restart after a generation
   change. For committed changes call
   `process(session,{reserve,operation,channel})` promptly. Resolve the
   recipient from the session every time. Never store tokens in the queue.
6. Only consider `pilot.notices='active'` after validating the integration
   in isolation. It additionally requires `deliverNotice(notice)`. This
   adapter must atomically recheck the grant and the approved versions,
   hold exclusive delivery rights, honor expiration and suppressions, and
   use `notice.claim` for provider idempotency before any external effect.
   Return the same claim and either `accepted` or `declined` as outcome.
   A provider acceptance does not prove that the recipient read a message.

## Recovery and rollout limits

A claim is unique per actor and per destination for the same site, reserve,
slot and channel, including across generation rebuilds. The append-only
claim retains the role, policy and directory revisions. Inspect
`bt_notice_claims LEFT JOIN bt_notice_results USING(id)` privately for
missing outcomes, `uncertain`, `revoked` or `declined`. A timeout or crash
can leave a missed message. Do not retry an uncertain or unacknowledged
claim automatically. Disable the scheduler and sender before rollback,
keep the history and reconcile it with the legacy deduplication log before
restoring legacy delivery.

Production still needs the operator import wired to live consent updates,
a fenced provider with opt-out and endpoint validation, a private dispatcher and a
retention policy for audit records. The account directory still checks
Supabase identity and live memberships. The reader still admits only admin,
conducteur and chef_equipe roles. Offline notifications require a separate
private registry. Verify subcontractor assignments and multiple push devices
before replacing legacy delivery. Benchmark D1 query cost and provider
limits at full site scale. This module never widens the pilot's grants.
