# Private notification worker for signed-out recipients

This optional worker requires no recipient session. The operator must supply
the trusted adapters below. All examples in the tests use synthetic local
data. The optional scheduler and queue consumer below have no public
handler, active bindings, credentials or automatic activation.

For the dedicated D1 entry point with encrypted queue messages and the
Expo transport, follow [the private provider guide](plan-notice-provider-v3.md).
The lower-level composition examples below assume trusted internal
adapters and do not provide the production queue encryption wrapper.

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

## Scheduled jobs and the legacy cutover

The private server composes `createPrivateNoticeJobs(options)` from
`plan-notice-jobs-v3.mjs` with the verifier, company mapping, primary account
pool and D1 binding above. Use the same values for `pilot.noticeJobs` and
`pilot.privateNotices`, starting with `preview`. Both require explicit
configuration. Set `pilot.noticeImport=true`, pin `pilot.noticeQueueName`
and provide the corresponding dedicated Cloudflare Queue as
`options.noticeQueue`. Apply the additive recent writer index and the
summary ledger and guards in `plan-reminders-v3.sql` on the private
database before updating either worker, including when summaries are
disabled. The receipt and streak checks use that ledger. Validate the query plan,
limits and existing schema first. Keep the queue, audit logs, failure
queue, binding access and reserve cursors private.

Bind only the two Worker handlers on a separate deployment with no public
ingress. The following example assumes the trusted operator composition
`privateOptions(env)` already builds the dependencies above.

```js
import {createPrivateNoticeJobs} from './plan-notice-jobs-v3.mjs';

export default {
  async scheduled(controller,env) {
    await createPrivateNoticeJobs(privateOptions(env)).scheduled(controller);
  },
  async queue(batch,env) {
    await createPrivateNoticeJobs(privateOptions(env)).queue(batch);
  },
};
```

- Schedule `* * * * *` for the preceding five minutes of recent sealed
  operations. Overlapping ticks allow for a writer release delay. Each
  subscriber gets one job per channel. A status or creation event requires
  a current, independently verified journal transition at dispatch.
- Schedule `0 7 * * *` for the UTC overdue scan. Its queue consumer follows
  two-record pages and resumes from the beginning on a new generation.
  The dedicated provider entry point scans up to 1000 references per page
  and queues independent checks in encrypted batches of up to 50.
  Delivery claims remain single use across repetitions. Previous-day jobs
  expire. Preview queues are isolated from active queues by their route keys.
- Set the queue consumer batch size to one. The pilot rejects more than
  64 registered recipients or 16 event candidates in a five-minute window.
  Monitor scheduler failures and queue delay. Overflow prevents that event
  tick from enqueuing jobs. Outages can cause missed messages. Check load
  and expiry budgets on synthetic traffic before enabling a site.
- For active jobs set `pilot.noticeRelay='d1'` and supply
  `options.noticeRelay` with private `authorize` and `fetch` methods.
  Follow the D1 relay contract below. The default submission path is
  POST `/v3/submit`. The body contains
  `claim`, `expires` and the second authorization `nonce`. The Idempotency-Key
  header is the claim. The relay must resolve and consume its independent
  lease once, verify the live claim, current consent, destination and
  legacy fence under the provider lock, deduplicate persistently by claim
  and return HTTP 200 with compact JSON from `Response.json` containing
  exactly `claim` and `outcome`. Duplicate fields and noncanonical receipts
  remain uncertain. Only `accepted` and `declined` are conclusive. The adapter
  limits receipts to 256 bytes and waits at most three seconds or until
  lease expiry, whichever comes first.
  Timeouts or ambiguous receipts stay unresolved and cannot trigger a resend.
- Feed verified changes to `createPrivateNoticeRevocations({db,pilot})`.
  Apply global provider suppression first. A destination change takes
  `{kind:'destination',channel,target}` with an opaque destination key.
  A scoped withdrawal takes `{kind:'membership',channel,actor,revision}`.
  Replays require the exact current primary tombstones. Keep dispatch
  paused until each affected binding confirms the withdrawal.
- On Vercel, leave `PLAN_NOTICE_V3_LEGACY` unset for previous behavior.
  To drain legacy reserve senders set it to `fenced` for the verified
  `PLAN_READER_V3_ORG` and `PLAN_READER_V3_SITE`. This stops reserve email,
  push and daily reminders for that site at the three API routes. Invalid
  configuration stops reserve delivery. Messaging and account flows are
  separate. Verify all routing versions and other producers, drain pending
  work and reconcile prior slots before authorizing the relay. The
  environment switch alone cannot prove exclusive delivery.

### Optional daily push summary

Leave `pilot.privateOverduePush` unset for ordinary delivery. To test a
generic daily push, use `'summary'` on both the private worker and its
relay. Drain previous queues first. Use a separate queue for preview.
Preview counts eligible reserves without claiming slots. It does not
predict the number of submitted summaries. Email, creation and status
events, admin escalations and authenticated sessions keep their own rules.
Do not run an independent session reminder schedule for the same audience.

- Provide the separate relay method `fetchDailySummary(request)` on the
  private binding, accepting only POST `/v3/daily-summary`. It must call
  the dedicated provider method `submitDailySummary(message,options)`.
  A direct private adapter must implement `deliverPrivateSummary(message)`.
  The submission contains only `claim`, `expires` and `nonce`. Authorization
  includes `summary=true` to verify the eligible reserve and the lease.
  The provider must deliver only a generic reminder to review overdue
  items. Never include a reserve identifier, title, description, attachment,
  count or link. No single-reserve transport may serve as fallback.
- One D1 transaction reserves the first eligible ordinary push and records
  its immutable summary marker. A prior ordinary private push for the same
  organization, site, UTC day and actor or destination also consumes the
  budget. Retries, policy revisions, a rebuild, refusal or an uncertain
  receipt cannot release it. Confirm the provider also excludes the
  previous delivery system for the entire recipient day during cutover.
- A confirmed summary increments `summarized`. An exact claim replay is
  `duplicate`. Other eligible reserves count as `deferred` on that page.
  There is no automatic replay or successful receipt for those reserves.
  Page counters include observations on repeated page reads. Reevaluate
  eligibility on the next UTC day. A summary does not advance any
  individual reserve's accepted reminder streak.

**Before activation, validate how each reserve should escalate after a
summary.** A generic reminder cannot establish seven consecutive
individual reminders. Leave this option disabled until that treatment
and the dedicated provider behavior have been approved.

### Carry over prior deliveries during the switch

After draining old producers, use the same optional
`options.legacyNoticeHistory` in the session and private workers for an
additional check against the reconciled provider ledger. Keep that ledger
in private durable storage and load the snapshot on every worker start.
The snapshot can only suppress a slot. The live fence, opt-outs, provider
lock and idempotency checks remain mandatory with or without a snapshot.

- Set `org`, `site` and `baseline` to the reviewed scope and `day` to the
  current UTC date. Set `complete` and `drained` to true only after verifying
  both conditions. Use the independent count of distinct reconciled rows
  for `expected`. Duplicate rows, a count mismatch, an old date or invalid
  scope stop initialization. Refresh the snapshot before the next UTC day.
- Supply `slots` as records with exactly `reserve`, `channel`, `slot`,
  `actor`, `target` and `outcome`. Include both `accepted` and `uncertain`
  outcomes for `email` and `push`. Keep addresses and tokens out. Either a
  matching actor UUID or the same opaque destination key blocks redelivery.
  If the pair cannot be established, use null for both to block everyone
  for the reserve, channel and slot.
- Use `day/YYYY-MM-DD` for current reminders and `event/<operation UUID>`
  for recent transitions. Use `event/*` to hold all transitions on that
  reserve and channel if the legacy operation cannot be identified.
  Keep dispatch stopped if even this mapping cannot be established.

Run the tests with Node 24. They use local SQL, provider doubles and
TypeScript route bodies with simulated server dependencies.

```sh
node --test cloudflare/plan-{reminders,notice-import,notice-legacy}-v3.node.mjs
```

Live queue setup, signed operator event sources, provider lease and
delivery service, opt-out propagation and the account pool remain deployment
dependencies. No tests here exercise real delivery or change production.

## Private D1 relay

Install the additive `plan-notice-relay-v3.sql` after the current
`plan-reminders-v3.sql` on an isolated writer primary. Keep previous
senders stopped. The relay needs the same private D1 primary as the
caller. Do not copy or reset the ledger. Test upgrades, limits and failure
recovery before any rollout.

```js
import {createPrivateNoticeJobs} from './plan-notice-jobs-v3.mjs';
import {createD1NoticeRelay} from './plan-notice-relay-v3.mjs';

export function privateWorker(options, noticeProvider) {
  const {db,pilot} = options;
  const noticeRelay = createD1NoticeRelay({db,pilot,noticeProvider});
  return createPrivateNoticeJobs({...options,noticeRelay});
}
```

This server composition returns the two private handlers for active mode.
Keep preview on its independent read-only verification callback. Never
expose the relay as a public endpoint. A caller-provided URL, header or
nonce cannot replace private binding authentication. The optional
`plan-notice-provider-v3.mjs` supplies Expo submission and a private
delivery binding. Queue registration, the independent lease authority,
the SMTP and browser vault and credentials remain deployment dependencies.

1. Supply a trusted internal gateway as `noticeProvider`. Its
   `authorize(attempt,claim)` method checks the current account, assignment,
   consent, opt-outs, ownership of every endpoint, generation, legacy
   deliveries and cutover under the operator interlock. It receives the
   private attempt, including scoped identities. Keep that data inside
   the trusted gateway. Never forward the attempt to a messaging vendor.
   Return the exact attempt and claim with the verification fields above
   and `legacyFenced=true`. The first claim argument is null. The second
   is the immutable D1 claim UUID. For the second check, independently
   reserve the exact nonce and claim through submission, and return
   `leaseHeld=true` only under that live interlock. The relay caps its
   local authorization at 30 seconds. Release unused leases on expiry.
2. D1 binds the digest of the second nonce to the exact current private
   claim before handoff. Submission accepts only the canonical JSON body
   `{claim,expires,nonce}` produced by the worker, up to 256 bytes with
   the matching Idempotency-Key header. A single conditional INSERT marks
   the lease permanently spent. A fresh primary read verifies the
   handoff, current policy, suppression and release again before provider
   submission. The relay rejects duplicates and lost acknowledgements
   with a generic empty failure. It never submits again.
3. Implement `submit({claim,expires,nonce},{idempotencyKey,signal})` in
   the same trusted gateway. Revalidate the live lease, consent, ownership,
   suppression and cutover under the provider lock at the last possible
   moment. Abort on expiry or cancellation, suppress any legacy slot,
   deduplicate persistent delivery by claim and return exactly
   `{claim,outcome}` with accepted or declined only after a conclusive
   result. Honor the 2.5 second relay budget within the caller's three
   seconds. Disable automatic transport retries. Prevent per-device
   duplicates and reconcile partial fan-out separately. A database write
   cannot make an external side effect atomic.
4. Implement approved generic content, verified sender identities, email
   opt-out handling, browser or native endpoint invalidation, bounce and
   provider receipt processing within that gateway. Existing legacy
   handlers may log recipient data or record email success after sending.
   Do not use these as the relay, a lease service, a provider receipt or
   a fallback. Keep them fenced and reconcile historical deliveries.
5. On shutdown or rollback drain both workers and reconcile
   `noticeRelayCounts(db,{org,site,baseline})` with `noticeDeliveryCounts`.
   Inspect spentWithoutReceipt, unmatchedReceipts and any newer worker
   uncertainty with the provider. In-flight work may temporarily count
   as a gap. Preserve every claim and use. Never retry a gap, infer
   delivery from a spent key or assume a missing acknowledgement means
   the message was unsent.

Local tests use synthetic SQL data, a simulated account source and a
provider double. They cover concurrent attempts, altered requests, partial
or stale approvals, late suppression, provider failure, deadlines, lost
worker or database acknowledgements and aggregate reconciliation. They
cannot prove live gateway exclusion or vendor idempotency.

## D1 dispatch with an account-only connection

After the initial policy import, a private worker can set
`pilot.privateNoticeSource='d1'`. Set the same value on its private relay.
Start in preview. Leaving the option unset retains the original live source
comparison. Other values stop startup. The new route hash rejects old queue
tasks. Both paths use the same immutable ledger so a previously claimed
recipient or destination cannot be submitted again after a switch.

The dedicated identity pool now needs only the account status columns
queried from `auth.users` on the primary. It reads no site, company,
membership, preference, device or session tables during dispatch. The
worker reads the exact active reserve and current policy from D1 and
verifies the sealed company catalogue, site restrictions and original
subcontractor assignment. A catalogue lacking `firmNames` cannot be used.
The confirmation step rereads the D1 primary after the live account check.
Keep the account pool separate from the initial import connection.

Before enabling this mode, fence legacy policy writers and independently
verify the complete transfer and ongoing feed of membership, account,
preference, endpoint and opt-out changes. Both verification attempts
include `source='d1'`. The trusted gateway must additionally attest
`membershipCurrent=true` for the exact active profile, role, role version,
company and site and `policyCutover=true` for exclusive, current D1 policy
authority. Check these under the same live lease through submission.
Preview needs the same proofs. Deny delivery on any lag, disagreement or
uncertain ownership. Pause the provider before applying a withdrawal and
keep the provider fenced until the D1 primary confirms it. Never set these
flags solely on the basis of an imported policy or static pilot pin.

The initial bulk importer still uses the original source. Positive
policy refreshes, the trusted gateway and live source cutover are separate
deployment concerns. The synthetic queue tests exercise both channels,
account bans, late revocations, catalogue failures and replay across modes.

## Holding legacy daily reminders during handover

Install `20261228180000_plan_v3_legacy_days.sql` atomically before
deploying these legacy handlers. It requires the private plan fence,
versioned reserves, both daily reminder columns, archive and deletion
flags, email opt-outs and the email notification log. Confirm that only
the server service role can execute `server_claim_legacy_reminder` and
that PostgREST has reloaded its schema. Missing or ambiguous responses
stop the affected send.

Each daily push fan-out takes one permanent claim per organization,
reserve and UTC day. The scheduled and direct overdue email routes
share one claim per normalized recipient on that day, including
escalations. The version and current fence are checked inside the
transaction. The claim outlives failed replies, provider errors, lost
counter updates and changes to the reserve. This deliberately trades
automatic retries for at-most-once submission. Reconcile omissions and
partial submissions without clearing or resending a claim.

Before enabling Cloudflare, stop older versions and other producers,
block new legacy submissions with the site fence, and drain every
in-flight request. The database lock covers authorization only. It
does not extend over the external provider call. Extract the private
reconciliation slots with the operator connection after draining.

```sql
select reserve,channel,slot,actor,target,outcome
from private.plan_v3_legacy_day_holds
where org=$1 and site=$2 and utc_day=$3;
```

Merge the distinct holds with the other verified legacy history for
the same scope and day. Count the resulting distinct slots independently.
A hold suppresses the entire channel for the reserve, even if a single
recipient was attempted. Preserve it as uncertain until the operator
has reconciled the provider. A hold cannot establish delivery or prove
that a producer has stopped. Keep the independent authority, consent,
event history and exclusive provider checks in place. Before any return
to legacy senders, stop and drain D1, reconcile its deliveries and keep
legacy delivery blocked for any overlapping or unresolved slots.
