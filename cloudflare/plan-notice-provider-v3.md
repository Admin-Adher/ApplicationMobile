# Private D1 notification delivery

`plan-command-runtime/notices.mjs` is an optional separate Worker with
`scheduled` and `queue` handlers only. It combines the D1 policy reader,
immutable relay, private provider ledger and an account-only primary
connection. Expo submission uses fixed generic French templates. SMTP and
browser push require a separate trusted delivery service. This repository
contains no live destination vault, cutover authority or credentials.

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
  confirmed. Only an Expo-only route returns `tokens`, in the precise
  order covered by the authorization. Reject reuse of a checkout.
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
