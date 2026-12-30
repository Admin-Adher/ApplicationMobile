# Private D1 command Worker

The entry point is `cloudflare/plan-command-runtime/index.mjs`. Build it
with the Workers bundler, `nodejs_compat` and the `workerd` package
condition from a checkout including `lib/copilot`. Install the isolated
package with `npm ci --prefix cloudflare/plan-command-runtime --ignore-scripts`.
Keep the command Worker separate from the reader and provision no public
bootstrap, grant, SQL, session, storage or membership endpoint.

The inactive configuration responds with an empty 503. The active runtime
constructs the existing signed handler separately for each request. It
provides the real account directory, R2 and KV reads, the application's
shared page decoder and external service bindings. No application role
can choose an origin, data store, actor roster or baseline.

## Private configuration

Provision the following bindings outside source control. Use distinct
environments and credentials for validation and release.

| Binding | Requirement |
| --- | --- |
| `PLAN_DB` | Same primary D1 binding as the enrolled reader and both journals, with the original sealed photo registry and current grants |
| `PLAN_ACCOUNT_MODE` | Select `projection-v1` on both the live reader and command Worker for the restricted login. Leave both Workers disabled if either binding is missing |
| `PLAN_ACCOUNTS` | Dedicated primary Hyperdrive binding with caching disabled. In projection mode the only application grants are USAGE on `plan_v3_live` and EXECUTE on its `plan_v3_live_account` function. No role assumption, underlying table access, administrative rights, or publication credential |
| `PLAN_AUTH_ISSUER` | Pinned HTTPS project issuer ending in `/auth/v1` |
| `PLAN_AUTH_PUBLISHABLE_KEY` | Project publishable key. Never a privileged key |
| `PLAN_OBJECTS` | Same-account private R2 bucket containing originals and any R2 preparation layers. Omit for cross-account access |
| `PLAN_PARTS` | Private KV namespace for KV preparation layers |
| `PLAN_COMMAND_SECRET` | Independent 32-byte signing secret as lowercase hex, shared only with the authenticated API |
| `PLAN_READER_FINGERPRINT`, `PLAN_SYNC_FINGERPRINT` | Distinct lowercase SHA-256 digests of the **text** of the reader and sync secrets. Compute privately when rotating the keys. Do not copy their values to this Worker |
| `PLAN_COMMAND_PILOT` | Private compact JSON with exactly org, site, baseline, issuer and admissions. Each approved admission contains exactly actor, companyId and roleVersion. Bind the issuer independently in PLAN_AUTH_ISSUER |
| `PLAN_FENCE` | Private service binding to a live interlock for the exact operation, site and baseline |
| `PLAN_ROSTER` | Private service binding to the in-memory session broker for multi-user publication or scheduled refresh |
| `PLAN_WRITES_V3_MODE` | Set to `active` only after all imports, checks, old-client fences and rollback controls in `plan-reader-v3.md` are complete |
| `PLAN_RENEW_MODE` | Optional `active` with a separate minute trigger and roster. Keep the trigger absent while disabled |

The API needs the corresponding command origin and signing secret. Match
the reader, sync and write organization and site exactly on every client.
Do not enable the clients until the fresh production baseline, live
provider checks, traffic limits and failure recovery meet the release criteria.

## Read-only R2 in a separate account

Choose exactly one storage configuration for the command Worker. For
another account omit `PLAN_OBJECTS` and provision all four private values
`PLAN_R2_ACCOUNT_ID`, `PLAN_R2_BUCKET`, `PLAN_R2_ACCESS_KEY_ID` and
`PLAN_R2_SECRET_ACCESS_KEY`. Issue a separate R2 Object Read Only token
restricted to that one private bucket. Never copy a Vercel write token.
Verify the token scope independently before activation. Keep `PLAN_PARTS`
available for KV manifests. The cross-account option covers R2 only.

The Worker signs a conditional HEAD of each approved original and GETs
only the matching V2 image, geometry and detail objects when stored in
R2. For an EU bucket also bind `PLAN_R2_JURISDICTION=eu` on the
private command Worker. This selects the account's EU endpoint for
every signed request. Leave the variable absent for standard R2, local
bindings and batch verification. A failure never switches jurisdictions.
The EU bucket must cover every original used in the pilot. With PDF-only
copies, require KV for all prepared layers. Keep the application media
signer and unrelated buckets unchanged. Custom origins,
redirects, partial responses and mixed binding configurations are
unsupported. Verify the pinned original ETag and all three byte counts
and digests in isolation before enabling writes. Run the Worker test
suite after installing its package to exercise real signing against
the in-memory transport.

## Required external interlocks

In the default session mode the following two methods run on private service bindings. They are
dependencies of this package, never implemented by accepting a switch,
test proof or data from the request.

- `PLAN_FENCE.verifyFence(claim)` must independently establish the live
  writer interlock. Echo org, site, baseline, operation and nonce. Return
  validUntil in epoch milliseconds and all six confirmed conditions,
  ddlFenced, legacyRoutesFenced, sourceWritesFenced, mediaWritersFenced,
  membershipsFenced and reviewsFenced. Hold exclusion across publication
  and active grant life. Loss of exclusion must invalidate the site before
  another writer can proceed. A SQL control row alone cannot prove exclusion
  of independent routes, jobs, DDL, R2 or KV writes.
- `PLAN_ROSTER.listSessions(query)` takes org, site, baseline and nonce.
  Echo those four fields with expires in epoch milliseconds and sessions,
  one object containing only token for every pinned account. Supply live
  sessions in memory. Never log, persist to D1, or manufacture tokens.
  A multi-user mutation checks the broker before invalidation. The
  publication independently rechecks sessions and baseline grants.
  A one-user command can use its own already verified bearer for publication.
  The signed `read-progress` operation has no publication step and only
  needs its own live session, even on a multi-user site.
  Scheduled refresh in session mode always requires the independent broker.

The optional scheduled handler accepts only a fresh minute event for
`* * * * *`. It refreshes an active generation during its last two minutes.
Its atomic claim rechecks the exact generation and live roster. It cannot
extend the original approvals. Arrange independent reapproval before their
hard expiry. A stopped site or a committed edit with pending publication
requires operator reconciliation. Never retry a write to repair publication.

## Independent publication approvals

In the default mode every multi-user refresh requires the full live
session roster above. For users working different shifts, an alternative
is available only on an isolated database behind the live readers.

1. Install the private directory described in
   [plan-publication-directory-v3.md](plan-publication-directory-v3.md).
   Provision a second Hyperdrive binding named `PLAN_PUBLICATION_ACCOUNTS`
   for the dedicated read-only approval login. Disable query caching.
   Keep the account session login and this login separate.
2. Install the live readers and configure all five signed Vercel callers as
   described under “Live account checks” in [plan-reader-v3.md](plan-reader-v3.md).
   Remove all previous reader bindings to this database and their routes.
   Disable alternate consumers. The independent interlock must additionally
   attest `liveReadersOnly` on every check and prevent any legacy reader
   from returning during the lifetime of these grants. On loss of any
   approval it must block the site before a conflicting change.
3. Set `PLAN_PUBLICATION_MODE` to `directory` only for this environment.
   Omit `PLAN_ROSTER`. No client can select the publisher. A mix of
   configurations fails closed. Never reuse these generations or a binding
   to this database on rollback to an older reader.
4. Every command still checks its own bearer and primary session. Before
   a mutation can retire the active generation, the publisher checks the
   entire approved roster against the original baseline. A fresh snapshot
   for the publication nonce determines a common upper bound on the new
   generation. The proof from the private directory lasts at most one
   minute for committing that publication. All the approvals must still
   match immediately before the atomic batch and before releasing the
   claim. No bearer is stored or issued by the publication service.
   A stale proof, an expired approval or an absent account stops the
   publication. Reconcile any uncertain claim before resuming.
5. The minute trigger may also use this mode, subject to the same checks.
   Each generation expires at the earliest applicable limit including the
   baseline, individual grants, approvals, writer fence and five-minute
   projection TTL. Never use renewal to extend any underlying approval.

## Checks

Run `node --test cloudflare/plan-command-worker-v3.node.mjs` with Node 24.
The suite uses SQLite, generated identities and layers, and simulated
external adapters. Recheck the real private bindings, session revocation,
D1 query and storage budgets, response times and end-to-end recovery in an
isolated deployment before activating live traffic.

## Derived view retention

With the renewal trigger enabled, set `PLAN_PRUNE_MODE` to `active` only
after confirming storage and retention requirements. On minutes when
renewal is unnecessary, remove at most two expired blocked projections
created by a released publication on this baseline. This does not touch
any primary record, baseline, unresolved attempt, journal or receipt.
Track D1 storage, growth and write volume independently. A high write rate
may exceed this small cleanup budget. Never remove the original baseline
or clear a writer claim as a capacity workaround.

## Optional verification of a fixed PDF inventory by Vercel

Use this mode only for PDF inventories whose prepared layers all reside in
the bound KV namespace. It replaces the direct bucket connection solely
for checking original versions. The existing independent writer fence,
operator approval, primary account checks and rollback controls still apply.
This mode neither grants PDF access nor establishes exclusive storage control.

Keep PLAN_OBJECTS and every PLAN_R2_* field unset. Set PLAN_HEAD_BATCH_MODE
to active on both sides only after validation. The Worker additionally pins
PLAN_HEAD_BATCH_ORIGIN to the exact operator-owned HTTPS Vercel project origin.
The server uses its existing R2 settings, PLAN_READER_V3_ORG, PLAN_READER_V3_SITE
and PLAN_HEAD_BATCH_BASELINE. Bind a new independent PLAN_HEAD_BATCH_SECRET
on both servers as 64 lowercase hex characters. Use different keys per
environment and baseline. Never put these settings in a mobile or web bundle.

Compute PLAN_HEAD_BATCH_PIN independently from the approved immutable snapshot
on both sides. Use the lowercase SHA-256 hex of the UTF-8 compact JSON array
[1,org,site,baseline,rows]. Each row is [planId,assetId,objectKey,etag].
Use strict JavaScript string ordering on planId, distinct plans and assets,
unquoted ETags, at most 100 rows and a 128 KiB request body. Retain the
snapshot privately. Any change requires an independent review and a new pin.

For each publication the Worker signs the full list and publication nonce.
The Vercel endpoint verifies the signature and snapshot before conditionally
checking the original versions in groups of four. It returns an empty 204
and a proof bound to this request only. The Worker rejects expired replies,
missing or substituted rows and redirects. A failed check after a committed
edit requires reconciliation. Never repeat the edit to refresh a publication.

The optional batch argument of the protected preview diagnostic exercises
both modules within a single build, using a disposable baseline and key.
Include batch in the operator pin after the expected version digest. No
credential or proof survives the process. This tests live storage reads,
not HTTP routing from the Worker, concurrent writer exclusion or PDF display.

### Optional full layer verification by the private batch service

The default batch contract remains version 1. Its receipt covers the original
PDF checks and the command Worker still reads and decodes each layer. For a
frozen, independently verified inventory on the **isolated** packed store,
version 2 moves that decoding and the three digest checks to the same trusted
Node service that performs the conditional HEADs. It leaves every D1 claim,
live account approval and writer exclusion check in place.

1. Keep ingress closed and drain outstanding operations before switching
   versions. Verify the isolated namespace against all approved manifests.
   The command Worker requires `PLAN_KV_LAYOUT=packed-v1`. On Vercel leave
   `PLAN_KV_LAYOUT` absent, set `PLAN_READER_V3_KV_LAYOUT=packed-v1` and
   configure a separate `BUILDTRACK_PLAN_PACKED_SECRET` solely for the
   read-only packed Worker. Keep the existing split store and shared queue.
2. Independently compute version 2's `PLAN_HEAD_BATCH_PIN` on both systems.
   It is the lowercase SHA-256 of UTF-8 compact JSON
   `[2,org,site,baseline,rows]`. Preserve the exact sorting, identities and
   limits above. Each row is now `[planId,assetId,objectKey,etag,tuple]`.
   The tuple is `[2,"kv",groupId,binding,image,geometry,detail]`. Each layer
   is `[byteCount,sha256]` for its stored bytes. The binding is the lowercase
   SHA-256 of UTF-8 compact JSON `[2,org,site,planId,assetId,etag,1]`.
   Require unique group IDs, assets and plans. Review all values privately.
3. Use a fresh independent signing key. Set `PLAN_HEAD_BATCH_LAYERS=packed-v1`
   on both sides only in the isolated deployment. Keep the other batch settings.
   The MAC covers `[2,time,nonce,rows,pin]`, including the full scope pin.
   The verifier checks the original and the exact packed object for every
   row in groups of four. It verifies all three lengths and hashes, bounds
   both decompressions and runs the shared page decoder. A successful bodyless
   proof is usable once, by that publication only, within the 15 second window.
   Missing, expired, corrupt, mixed-version or incomplete evidence fails closed.
   There is no fallback to another key, verifier or a simulated page.
4. Before release measure actual Worker CPU, KV reads, signed store requests,
   Vercel CPU, memory time, transfer and concurrent production demand. At a
   four-minute cadence, 75 plans require 27,000 packed GETs and 27,000 HEADs
   per day before user actions, retries or manual publications. Shape tests
   alone cannot establish that a deployment fits the free allowances.
5. To revert, stop ingress, drain both systems, reconcile pending receipts,
   remove the layer flag on both sides and restore the separately pinned v1
   inventory and credentials. Retest the local decoder and CPU budget before
   resuming traffic. Never replay a committed operation to republish a view.

## Optional compact publications on an isolated database

Use only with directory approvals and the live readers. The command Worker
requires `PLAN_PROJECTION_MODE=compact` for this layout. Omit the variable
for the original layout. Unknown values and session-based rosters are denied.
No client can select the storage layout.

1. Provision an empty isolated validation database. Load and reconcile the
   single immutable baseline with all current grants, both journals, the
   sealed photo inventory and the real source protections. Keep writers,
   readers and reminders disconnected.
2. While the baseline is blocked and before publishing the first derived
   view, apply `plan-compact-v3.sql` once as a single D1 batch, with one
   statement per entry including each entire trigger. A failed batch must
   roll back in full. Do not run individual trigger removals, reapply old
   schemas to this database or upgrade a live database in place.
3. Install notification schemas only after the compact views. Publish
   using the trusted directory, private asset verifier and real interlock.
   Compare all accounts, per-user reviews, both mobile lists and their
   permissions before connecting any client. Include revocation, expired
   proofs, malformed rows, stale media and delayed requests in the tests.
4. Renewal still issues a new generation and grants. It checks every
   approval and all assets, while the writer holds the exact live
   predecessor. Only the original immutable payload can be referenced.
   No in-place TTL or grant extension is possible. Issuing a new command
   invalidates the old projection before changing either journal.
5. The compact clock checks the last 80 seconds of a maximum five-minute
   generation. A fresh minute trigger normally reaches it at minute four.
   A short approval or shortened interlock can reduce that interval.
   Loss of validity stops publication. The optional cleanup removes only
   expired, blocked, unreferenced derived views, at most two at a time.
   Keep the source, the latest referenced payload and all journals.
6. Measure read, write, storage, CPU, signing and queue budgets separately.
   Include staging, background work, all clients and deletion costs. Every
   full asset check still reads three KV keys per KV-backed plan. Passing a
   D1 simulation alone cannot establish that the account stays in quota.

For rollback, stop new traffic and drain both producers. Reconcile all
committed receipts and unpublished operations. Restore the verified source
from the journals using the existing recovery procedure before releasing
the exclusion. Do not point an older writer at this schema.

### Frozen prepared objects and free-tier checks

For a pilot on a shared deployment leave `PLAN_KV_LAYOUT` unset on the
API and on the split store. That global switch suspends conversions and
deletions on the entire deployment, including unrelated R2 work.

- Use a separate KV namespace for the immutable packed copies. Bind it
  only to the private command Worker and the dedicated
  `buildtrack-plan-packed` store running `plan-store.mjs`. Set
  `PLAN_KV_LAYOUT=packed-v1` on these two Workers. Keep the existing
  store and its secret untouched. The packed Worker accepts signed GETs only.
- On the API provision a separate random 32-byte lowercase hex
  `BUILDTRACK_PLAN_PACKED_SECRET` matching the new Worker's `STORE_SECRET`.
  Set `PLAN_READER_V3_KV_LAYOUT=packed-v1` only for an approved active
  reader. Only delegated reads matching the configured organization and
  site use the packed Worker. An invalid scope, key, layout, signature or
  digest stops the read. The existing split path continues for other sites.
- Verify the private bindings, independent storage and writer exclusions,
  signed URLs, SQL authority and conversion routing before switching traffic.
  An isolated namespace alone does not establish exclusive control.

Use `packRevision` from `plan-pack-v3.mjs` as a private operator dependency
only. A single trusted operator with exclusive write access must bind the
destination as `kv` and supply a read-only `source` for the split layers.
Verify both the scope and completeness of the immutable
inventory and its separately approved digests. For each fixed record
`{org,site,plan,asset,etag,manifest}`, supply the approved SHA-256 of its
exact compact JSON bytes. Each call checks a live lease through
`assertHeld(digest,mode)`. KV does not provide conditional creation.
Do not start concurrent writers or retry an uncertain put until visibility
has been reconciled.

1. Check available bytes and remaining read and write budgets. Use one
   `stage` call per revision. This reads three original parts and one
   destination, then writes at most one new object. Originals stay intact.
2. After propagation, run the independent `verify` pass for **every** record
   with the same pins. Each call reads four keys. Require exact full
   inventory coverage and a fresh verification through both deployed
   readers before accepting requests. A partial set blocks activation.
3. The canonical value concatenates image, compressed geometry and compressed
   detail in manifest order, at most 2,000,000 bytes. Readers verify all
   three digests even in comparison mode. The HTTP store only allows a
   signed GET in this layout. A missing or corrupt value never falls back
   to the earlier split keys. To roll back, stop ingress, check the frozen
   originals, revert the layout in all three deployments and retest before
   reopening ingress. Retain the independent write fences during rollback.

For N KV plans and P successful publications, budget N × P KV reads with
the packed layout, plus displays, staging, failures, retries and all other
account usage. An idle cron check does not read KV. A renewal still checks
all authors, current PDF identities and all prepared data. Real Worker CPU,
request counts, D1 read and write totals, lease timing and notification
costs must be measured independently before enabling the free deployment.
`inspectWebAndroidRelease` checks matching operator settings only. It cannot
establish capacity, active exclusion, data completeness or live access.

## Restricted account preflight

Check effective privileges before creating any direct login. Grants to PUBLIC
also apply to NOINHERIT accounts. If the role could use the network extension's
tables, sequences or routines, stop before provisioning. Changing search_path
cannot isolate them. Keep the existing conversion dispatcher operational.

Rehearse with temporary NOLOGIN roles and roll back all grants before
considering any connection credentials. Check both the schema and the
relation privileges. Only four inaccessible metadata relations can retain
their specific PUBLIC grants. The two cron tables require pg_cron 1.6.4 and
the reviewed per-user row policy. The two statement statistics views require
pg_stat_statements 1.11. Both schemas must deny USAGE and CREATE. Owners,
extension membership and grants must match the reviewed definitions. A
new version requires another review. This exception never applies to net.
Use fresh roles that have never had access to either metadata schema.
Drain and discard existing sessions if privileges change.
Do not change shared grants, stop background conversions or enable a login
merely because the network preflight passes.

An empty approval table denies every request. Staff also need a separate
publication approval. Company accounts require their own company scope.
The live reader resolves the same session twice on the primary and checks
the active D1 generation after the second transaction. A change to effective
rights, expiry or identity invalidates the response.

## Conversion timer

The scheduled Worker `plan-prepare-timer-v3.mjs` uses the five-field schedule
`* * * * *` and checks two 30-second intervals. Keep the schedule absent
until the isolated handler and database have been verified. Store
`PLAN_WAKEUP_ORIGIN` outside source control, with the exact approved HTTPS
origin and no trailing slash. The Worker checks its pinned digest and
refuses redirects. `PLAN_WAKEUP_SECRET` is an independent 32-byte signing
key encoded as lowercase hex. Both the timer and server must agree on
`PLAN_WAKEUP_MODE`. In `shadow`, no conversion tickets can be issued.
Set `PLAN_WAKEUP_RECEIPT=nonce-v2` on both ends before testing the handoff.
An active timer refuses to send and the active route refuses to allocate
if this setting is missing or invalid. A legacy shadow run without signed
receipts is useful for compatibility checks only. It cannot qualify a handoff.

Only consider a handoff after both shadow intervals are observed on the
target, all pre-existing work is accounted for and rollback has been
rehearsed. Retain the old schedule definition and the exact dispatchers.
Active mode requires evidence of their retirement. V1 and V2 share two
slots. Never replay a missing response. Restore the original dispatcher
only after stopping allocation on the new path and reconciling live leases.

### Coordinating a half-minute boundary

The static `shadow` and `active` modes retain their existing behaviour.
Changing two deployed environment values at once is not a synchronized
handoff. After separate approval, both endpoints can instead use the same
`PLAN_WAKEUP_MODE=handoff@T`, where T is the eight-digit integer obtained
by dividing the chosen UTC boundary in Unix seconds by 30. Use an exact
30-second boundary. Never supply an epoch timestamp in seconds or milliseconds.
The timer resolves each slot independently, even within a single invocation.
Before T it requests shadow and from T it requests active. The signature
and receipt authenticate both the agreed boundary and the effective mode.
Every mismatch fails closed, without retry or cross-mode fallback.

This setting cannot switch PostgreSQL. Verify the signed shadow receipts
on the stable deployment before T. Leave the legacy job enabled if any
check is inconclusive or the handoff window is missed. In particular,
verify the queue is drained and the last legacy run succeeded. The
independent database operator must complete the guarded transfer before
the first active poll. Allow time for deployment propagation. A lost
or delayed cron event is still possible.

Run `plan-prepare-preflight-v3.sql` as a read-only snapshot on the primary
before and after the transfer while the network extension is installed.
`relay_state_matches` must be false before the transfer and true after it.
It checks the SQL side only. Validate signed receipts and service continuity
separately. Check pending work, retained responses and dependencies even if
the relay matches. Never remove the extension with outstanding entries or
unreviewed consumers. A successful handoff does not authorize removal.
