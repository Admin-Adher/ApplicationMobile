# Private plan reads on Cloudflare

This is an opt-in implementation for prepared first-page opens and comparisons.
The default reader remains unchanged. Other screens, offline writes and
unprepared pages still have their original dependencies.

## Deployment boundaries

- Bind a private D1 database as `PLAN_DB` and apply `plan-projection-v3.sql` followed by `plan-coordinator-v3.sql`.
  Only upload `plan-reader-v3.mjs` and `plan-projection-v3.mjs` to the reader.
  It has no publication endpoint. Without `PLAN_READER_SECRET` it serves no data.
- The API server first authenticates the user with Supabase Auth and rate limits
  the request. It signs an envelope for the Worker with a dedicated 32-byte
  secret encoded as 64 lower-case hex characters. Neither the bearer token nor
  an API key goes into D1. Never embed the server secret in the client.
- Configure `BUILDTRACK_PLAN_READER_ORIGIN`, `BUILDTRACK_PLAN_READER_SECRET`,
  `PLAN_READER_V3_SITE` and `PLAN_READER_V3_ORG` server-side for one pilot scope.
  `PLAN_READER_V3_MODE=shadow` compares candidate results while retaining both
  original authorized reads. It logs only match, different or miss. The
  nonblocking comparison may end after the runtime returns the response.
- In `active` mode the scoped bundle must have the prepared binary transport,
  a successful primary D1 read and valid R2/KV content. An absent projection,
  expired authority, unsupported request or stale asset cannot trigger an SQL
  fallback in that path. The usual file and policy checks still apply.
  Old clients and alternate routes require separate cutover checks.

## Writes and revocation

The publisher is a trusted internal module separate from the Worker. It
requires an exclusive writer and a verified source loader. No control-plane
binding belongs in the mobile app or a public endpoint.

1. Before enabling a site, put *every* source of changes for that site behind
   the same writer. Include direct database clients, administrative tools,
   media replacement, reviews, corrections, client policy, access and account
   changes. If this is incomplete, leave the site out of active mode.
2. Hold the exclusive lease, invalidate all active and staged generations,
   verify that the invalidation committed and only then change any source.
   Keep the site fenced if the write or rebuild fails. With concurrent
   invalidation, an older reserved export cannot pass its seal.
3. `createPlanPublisher({db,writer,loader})` expects
   `writer.withExclusive({org,site},fn)` and `writer.verifyFence(lease)`.
   The lease carries `org,site,siteName,ai,expectedPlans,expectedPins,validUntil`.
   Deadlines use milliseconds since the Unix epoch. Verify the lease against
   the actual coordinator at reservation and again before publication.
4. `loader.exportSite(lease)` supplies the exact current catalog plus actor IDs.
   `loader.authenticate(lease,actor)` supplies the verified subject, expiry
   and independent `readV2(plan,compare)` results from the source with the
   actor's visibility applied. Grant only exact, complete site visibility.
   A narrower menu, different pin set, missing review, stale asset or change
   of policy aborts publication. Each actor has separate review rows.
5. The final D1 batch writes the projection, retires the prior active
   generation and seals its replacement. A single primary query joins
   policy, allowed scope, reviews, sheet and catalog per action.
   After revocation remove blocked generations under the retention policy.
   Do not restore an older grant by switching back to a stale source.

The coordinator only protects changes submitted through its adapter. An isolated
staging import, successful SQL timings and a synthetic revocation test do
not establish end-to-end readiness. Require a live revocation test and
a signed Android run covering cold reads during synchronization before release.

## Coordination and recovery

Instantiate `createPlanCoordinator({db,source})` on the trusted writer and
supply it as `writer` to the publisher. The source must confirm its durable
exclusion of legacy writes through `legacyWritersFenced(claim)` and return
the immutable reservation header through `describeSite(claim)`. A migration
switch alone cannot establish that guarantee.

Use `writer.mutateSite({org,site},fn)` for a single authorized mutation. The
lock and invalidation of active and staged copies commit together. The
adapter returns `{committed:true,nonce:claim.nonce,value}` only after a
definitive source commit. Rebuild the site under a fresh publication claim.
Keep all affected scopes closed during any cross-site change.

On an ambiguous outcome, stop and drain the original operation, including
delayed retries. Match its exact organization, site and nonce. Quarantine
a held claim as uncertain, verify invalidation, reconcile against the
authoritative source, restore all writer exclusions and release that exact
uncertain claim. Keep nonce tombstones. Elapsed time cannot release a lock.
Block preexisting uncoordinated staging generations before a new export.

## Local checks

With Node 24, run `node --test cloudflare/plan-*-v3.node.mjs`.
The fixtures are synthetic. Run the server and app checks with `npm test`.

## Legacy reservation cutover

The migration ending in `_plan_v3_fence.sql` installs a **disabled** gate
for one pilot site. The durable singleton is touched even in legacy mode.
Activation waits for uncommitted changes. A transaction starting earlier
must either observe the updated scope or abort. An AFTER row guard checks
both ownerships, the plan and the final row, including RPC and trigger
updates. TRUNCATE is refused on guarded relations while the pilot is on.

Only a dedicated internal writer may receive schema usage and EXECUTE on
`private.plan_v3_locked(uuid,text)` and
`private.plan_v3_admit(uuid,text,text,text)`. It must be able to assume
`authenticated` within a transaction. No direct registry or receipt table
access is needed. A private primary pool must not serve client queries.
An inaccessible gate, missing trigger, disabled guard or uncertain commit
must stop the operation. Preserve receipt and claim tombstones.

`createPlanPostgresWriter({db,pool,authority,loader})` connects these checks
to the D1 coordinator. `authority.authorizeEdit(session,edit)` must verify
current identity, scope, edit permission and reserve before returning
`{allowed:true,actor,org,site,reserve}`. The server recomputes the outbox
digest. Only the listed same-site patch fields use this adapter. The
database RPC still enforces the actor's ordinary rights and version.
The D1 invalidation commits before a receipt is issued. A durable mutation
followed by a failed refresh reports `refresh: 'pending'`. Rebuild without
resending that edit. A lost commit acknowledgement requires reconciliation.

**Before activation** move every other write route behind the coordinator,
including status, creation, deletion and the preparation cron. Establish
independent durable exclusion for access, client policy, platform roles,
tenant media links/objects and R2 changes. These are intentionally outside
the database content trigger. Only then can `authority.accessAndMediaFenced`
confirm those exclusions. It must remain true even between calls. Do not
substitute a configuration switch. Use the full actor-specific loader,
including `describeSite`, and verify revocation. No online role is granted by
this migration. Do not turn on the reader just because the gate is installed.

With publishers stopped and drained and D1 fully blocked, the operator
can set the singleton's org and site together, confirm the eight pairs of
guards, and start a fresh verified publication. Never clear or move the
scope while a publisher, staging row or active generation exists. Rollback
requires stopping and draining every writer, blocking and checking D1,
reconciling all receipts, then restoring legacy writes in a separate commit.

The PostgreSQL CI job runs `plan_v3_fence.sql` and
`plan_v3_concurrency.sh` on a disposable database. The isolated APK job
uses two synthetic drawings over loopback, the real signed Worker path
with SQLite, binary decoder and comparison, plus an access removal.
It does not replace the full cold test under real synchronization.
