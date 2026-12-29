# Private D1 notification delivery

`plan-command-runtime/notices.mjs` is an optional separate Worker with
`scheduled` and `queue` handlers only. It combines the D1 policy reader,
immutable relay, private provider ledger and an account-only primary
connection. Expo submission uses fixed generic French templates. SMTP and
browser push require a separate trusted delivery service. The private
authority factory below requires an independent live interlock. No service
binding, destination credentials or production schedule is installed.

## Before enabling the Worker

1. Keep the existing producers under operator control. Follow
   [the private worker guide](plan-notice-private-v3.md) to review every
   actor and company, prepare the consent import, install revocations,
   reconcile history and independently fence every old delivery path.
   Preview requires the verified fence and drained history too.
2. On the private writer primary apply the current journal and policy
   schemas, then `plan-reminders-v3.sql`, `plan-notice-relay-v3.sql` and
   `plan-notice-provider-v3.sql` in order. Review any existing experimental
   schema first. Keep historical claims, suppressions and receipts intact.
3. Bundle the entry point with the locked runtime dependencies and
   `nodejs_compat`. Configure no routes, public host, preview URL, request
   logging or tracing of service calls and headers. Restrict D1, the
   queue, the failure queue and all service bindings to trusted operators.
4. Bind the independent authority described below before testing an
   isolated scope in preview. Confirm revocation latency, generation
   refresh, query budgets and account access under realistic load.
   Keep the active schedule off until all independent checks have passed.

## Private settings

| Binding | Requirement |
| --- | --- |
| `PLAN_DB` | Private D1 writer database with primary reads |
| `PLAN_NOTICE_ACCOUNTS` | Primary PostgreSQL connection binding with read access limited to the account status projection in `accountQuery`. Use a separate identity and disable query caching. |
| `PLAN_NOTICE_QUEUE` | Dedicated Queue with one message per consumer invocation |
| `PLAN_NOTICE_AUTHORITY` | Trusted private service binding implementing the methods below |
| `PLAN_NOTICES_V3_MODE` | `preview` or `active`, matching the private configuration |
| `PLAN_NOTICE_PILOT` | Compact JSON stored privately, with the exact fields below |
| `PLAN_NOTICE_COMPANY_KEY` | Independent random 32-byte secret encoded as 64 lowercase hex characters |
| `PLAN_NOTICE_QUEUE_KEY` | A different random 32-byte secret encoded the same way, unique to this queue and environment |
| `PLAN_NOTICE_EXPO_TOKEN` | Only in active mode with Expo bearer authentication |

The private JSON requires `org`, `site`, `baseline`, `mode`, `noticeQueueName`,
`noticeRecipients`, `expo` and `overdue`. Use the reviewed UUIDs, exact
site ID, queue name and 1 to 64 recipients. Each recipient has only
`actor`, `role`, `roleVersion` and `companyId`. Set `expo` to `bearer` for
a protected Expo project, `standard` strictly for a project configured for
that mode, or `vault` for exclusively private transport. Set `overdue` to
`individual` or `summary` after reviewing the different reminder and
escalation semantics in the private worker guide.

Use `createNoticeCompanyKey(secret,scope)` from `plan-notice-runtime-v3.mjs`
for both the source importer and each policy refresh. The same key and
scope must be used for the lifetime of those opaque company mappings.
Keep these values outside client configuration, logs and deployment files.

## Private authority installation

Run `createNoticeAuthority` from `plan-notice-authority-v3.mjs` inside a
separate, operator-only RPC service. Bind its seven delivery methods below
to `PLAN_NOTICE_AUTHORITY`. Give only the private source importer access
to its `verifyNoticeImport` and `resolveTarget` methods. No HTTP entry
point is needed. The factory has these inputs.

- Use the same private D1 primary `db`, reviewed `pilot` and scoped
  `companyKey` as the notification Worker. The separate `pool` must read
  the full, uncached primary projections from the import guide including
  account status. Do not expand the Worker's account-only login.
- Apply `plan-notice-authority-v3.postgres.sql` and then
  `plan-notice-gate-v3.postgres.sql` once on the primary after
  the D1 write fence and legacy daily ledger. Use an independent `vault`
  pool with access to the private D1 lock function, the two checks below and
  the narrow address projections in the module. Its login needs permission
  to bypass row filtering on these specific projected reads. Restrict its
  ledger privileges to SELECT and INSERT on grants, checkouts, submissions
  and tickets, plus SELECT on terminal receipts. Give INSERT on receipts
  only to the independent Expo receipt reconciler. Never grant this role
  to application users or expose this pool to a client.
- Keep a separate random 32-byte `endpointKey` as lowercase hexadecimal
  inside the vault. The operator verifies the ordered endpoint set using
  `noticeEndpoints`. Keep the key stable across refreshes and reconcile
  receipts and suppressions before rotation. No token or email address
  belongs in the ledger. A terminal DeviceNotRegistered result blocks
  the exact endpoint version. A fresh registration requires owner review.
- Provide the independent `interlock.acquire(request)` binding described
  below. For email, browser or mixed delivery also bind
  `delivery.submit({lease,template,proof})`. It must revalidate ownership,
  endpoints, consent and lease under the same lock, deduplicate by claim
  and endpoint, deliver the approved template, and persist the outcome
  before returning the counts required by `deliverPrivate`. An unbound
  private channel is disabled on import.

### Withdrawal and duplicate protection on the primary

Install the gate with all notification producers stopped. It expects
an empty grant ledger. If grants already exist, preserve them and stop
until an audited migration can backfill the exact per-endpoint keys.
Use the operator role to insert one `actor` UUID per reviewed recipient
in `private.plan_notice_epochs`. Grant the vault login only EXECUTE on
`private.plan_notice_actor_epoch(uuid)` and
`private.plan_notice_daily_holds(uuid,text,date)` for these checks.
Do not grant direct access to epochs or contact slots. Keep transactions
at READ COMMITTED and disable Hyperdrive query caching.

Every preference, registration, subscription, profile or membership
mutation advances the enrolled actor's epoch in the same transaction.
A transfer invalidates both owners. An email opt-out change or truncation
conservatively invalidates all pending grants. No handler can reset the
epoch. Re-enabling a preference cannot revive an earlier attempt.
PostgreSQL rechecks the original epoch under a shared lock at grant,
checkout and submission. A missing trigger or enrollment stops dispatch.
Any collision on a physical endpoint within a reserve, channel and slot
rejects the entire batch, even across different recipient sets. Preserve
the HMAC key and every consumed slot across releases and rollback.

The private daily check combines the existing day ledger, both reserve
markers and the email notification log. Include every resulting slot as
an all-recipient hold in the current UTC history. Retain older evidence
separately. Never advance counters or resend an old slot to resolve a
disagreement. This check is a veto. The independent provider interlock
must still cover any withdrawal between the final transaction and actual
submission. Stop if that protection is unavailable. Test the final RPC
latency under the relay deadline, without extending it.

For rollback, stop new dispatches and drain in-flight calls first.
Leave the immutable ledgers and invalidation triggers in place.
An older Worker lacks the final release check and cannot be reactivated
against this deployment.

### Required independent interlock

Each call receives a new challenge with the exact `phase`, `mode`,
`attempt`, nullable `claim` and nullable opaque `route`. Return that
unaltered request, a positive lifetime of at most 60 seconds expressed
as epoch milliseconds in `expires`, and the complete reviewed `history`
described below. The operator must independently verify that no other
producer can submit and hold all source and provider locks until expiry.
Only then may it report `legacyFenced`, `deliveryExclusive` and
`policyCutover` as true. The SQL lock alone cannot verify external senders.

- For `import` and `target`, hold the same exclusive source snapshot
  through the D1 commit, keyed by scope, revision and import nonce. Confirm
  `importExclusive`. On import include `optoutsVerified` and the independent
  `companies`, `members`, `preferences` counts. A target requires a live
  suppression check and verified ownership of the exact route.
- For `policy` and every route, return an explicit `suppressed` decision.
  Recheck `ownershipVerified` on all routes against the independently pinned
  owners, endpoint versions and roles. For `authorize`, `checkout` and
  `submit`, confirm `historyClear` for the precise attempt. For a non-null
  claim, confirm `leaseHeld` only under the same one-use provider lease
  through dispatch. A withdrawal must invalidate the lease immediately.
- Never synthesize successful checks. With no independent interlock or
  verified history, keep the worker disabled, including preview. Reconcile
  unresolved submissions and missing receipts without replay. Test
  connection latency against the relay's 2.5-second limit before activation.

## Required authority contract

The authority owns live opt-outs, membership, endpoint ownership,
destination versions, prior submissions and exclusive delivery locks.
It must query trusted sources independently. Reject unavailable, stale or
ambiguous state. The Worker cannot infer these guarantees from D1 alone.

- `history(request)` must return the original `request`, a fresh
  epoch-millisecond `expires` and the complete `history` specified in
  the private guide. Requests carry `org`, `site`, `baseline`, current UTC
  `day` and a random `nonce`. The bound is 8192 reconciled slots per
  invocation. Stop above this bound and never truncate the snapshot.
- `verifyNoticeFence(attempt)` follows the live policy contract in
  [the import guide](plan-notice-import-v3.md). It must verify the legacy
  fence and current suppression state even when history is empty.
- `authorize(attempt,claim,mode)` returns the unchanged `attempt`, `claim`,
  `expires`, `transport` (`expo` or `vault`), `destinations` (1 to 100,
  exactly 1 for email) and `endpointSet`, a private 64-character lowercase
  hexadecimal fingerprint of the ordered endpoint identities, owners and
  versions. Include explicit true values for `accountCurrent`,
  `membershipCurrent`, `siteAuthorized`, `assignmentVerified`,
  `consentCurrent`, `destinationCurrent`, `writersFenced`,
  `deliveryExclusive`, `legacyFenced` and `policyCutover` only after
  checking each invariant. A null claim cannot send. On a second active
  check with a claim, acquire a single-use lease bound to the exact
  nonce, claim, attempt and destination set and confirm `leaseHeld`.
  Never return a token or address on this call.
- `checkout(lease)` receives only `claim`, `nonce`, `expires` and
  `summary`. Check live revocations, status, scope, destination ownership,
  historical and current receipts again under the same lock. Return the
  same authorization with `leaseCurrent`, `sameEndpoints` and `historyClear`
  confirmed. This step never returns tokens. Reject reuse of a checkout.
- `releaseExpo(lease)` runs only after consumption of the D1 provider
  call. It repeats the live checks, commits the unique submission on
  the primary, then returns exactly `claim`, `endpointSet` and the ordered
  `tokens` for that Expo-only route. The provider verifies the binding
  and deadline before contacting Expo. A failed or uncertain release
  consumes the pending D1 attempt. Never retry it.
- `storeExpoTickets(lease,outcomes)` persists the ordered per-destination
  outcomes privately. Each contains either `outcome='accepted'` and
  `ticket`, or `outcome='declined'` and `invalid=true`. Return exactly
  `claim` and `stored` with the confirmed count. Track subsequent Expo
  receipts and revoke invalidated endpoint versions. An Expo ticket
  confirms submission only.
- `deliverPrivate(lease,template)` owns email, browser and combined
  endpoint sets. Revalidate under the lock at submission, deduplicate by
  claim and endpoint, apply verified senders and opt-outs, prevent redirects
  and record outcomes before returning exactly `claim`, `accepted` and
  `declined` counts. Use only approved generic templates for `created`,
  `status`, `overdue`, `escalation` and `summary`. Resolve addresses, browser
  subscriptions and credentials inside this service. Handle bounces and
  invalid subscriptions there.

## Private Expo receipt reconciliation

Run `reconcileExpoReceipts(options, claim)` from
`plan-notice-receipts-v3.mjs` only from a trusted reconciliation job.
Use an existing private claim ID and independently pin `org`, `site`,
`baseline` and the Expo project mode in `options`. Supply `expo='bearer'`
and `expoAccessToken` for protected projects, or `expo='standard'` with no
token for an explicitly unprotected project. The separate `vault` pool
needs primary SELECT access to the relevant grant, ticket and receipt
columns and INSERT on receipts. Never give it write access to claims,
tickets, submissions, device registrations or the D1 outbox.

The job looks up at most 100 unresolved tickets per claim using only
Expo's fixed `getReceipts` endpoint. It returns counts for `ok`, `failed`,
`invalid` and `pending`. An Expo success does not confirm display or user
interaction. Poll pending tickets again without submitting a notification.
A missing ticket stays unresolved. A malformed or conflicting result
requires investigation. Terminal results cannot be overwritten.
DeviceNotRegistered blocks the exact endpoint version in subsequent
authority checks. The module has no schedule, HTTP route or send method.

## Queue and recovery

The production entry point pads and encrypts whole jobs with Web Crypto
AES-GCM, using independent random 96-bit IVs and authenticated scope, mode
and queue parameters. No clear actor, reserve, cursor or operation ID
crosses the queue. Use separate preview and active queues. Drain pending
work and reconcile failures before rotating keys or changing pinned routes.
Never bind the lower-level job factory directly to a production Queue.

The UTC scans at `0 7 * * *` read up to 1000 candidates and one lookahead
per actor and channel. Larger scans continue after the last processed
reference and restart on generation changes. Up to 50 jobs are sent per
batch. At most one delivery can occur per invocation. A scan with more
than 50 due candidates dispatches all of them separately. Every child
reads the current D1 generation, policy and account again. The minute
event scan keeps the existing limit of 16 recent operations per tick.

With 942 due entries, one channel and one recipient, a scan schedules
942 individual checks in 19 batches. Multiply by recipient and channel
count when sizing queues. Keep the short-lived generation and consent
snapshots refreshed throughout processing. Monitor queue age against the
five-minute event window, generation expiration and UTC rollover.
Synthetic tests do not establish production delivery capacity.

After stopping producers, drain both sides and compare
`noticeProviderCounts(db,scope)`, `noticeRelayCounts`,
`noticeDeliveryCounts` and private vendor receipts. Quarantine partial,
late and unconfirmed submissions. A consumed attempt cannot be retried.
Reconcile all gaps before changing producers or restoring legacy senders.

Run local checks with Node 24, synthetic identities and mocked transports.

```sh
node --test cloudflare/plan-{reminders,notice-import,notice-legacy}-v3.node.mjs
```

## Authority service binding

The private entry is `plan-command-runtime/notice-authority.mjs` with
`nodejs_compat`. Configure no public URL, HTTP route or cron. Only the
notification queue Worker should have this `PLAN_NOTICE_AUTHORITY` binding.
The operator-only importer and receipt reconciler are not exposed by RPC.

Supply the same validated `PLAN_NOTICE_PILOT`, `PLAN_NOTICES_V3_MODE`,
`PLAN_NOTICE_COMPANY_KEY` and D1 binding as the isolated queue environment.
Add an independent `PLAN_NOTICE_ENDPOINT_KEY`, the restricted primary
account reader `PLAN_NOTICE_ACCOUNTS` and a separate private ledger login
`PLAN_NOTICE_VAULT`. Disable caching on both connections. The authority
requires the live exclusive `PLAN_NOTICE_INTERLOCK.acquire` contract above.
For routes using the private provider supply `PLAN_NOTICE_DELIVERY.submit`.
Unsupported channels remain unavailable. Keep Expo send credentials and
queue encryption keys off this service. A preview denies checkout, ticket
storage and private submission even if a stale caller requests them.
