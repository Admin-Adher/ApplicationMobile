# Private plan reads on Cloudflare

This is an opt-in implementation for prepared first-page opens and comparisons.
The default reader remains unchanged. Other screens, offline writes and
unprepared pages still have their original dependencies.

## Live account checks

For account-based D1 publication use the single private entry
`cloudflare/plan-command-runtime/readers.mjs` for opening a plan, sync,
reserve reports, photos and media. Install its isolated dependencies and
bundle with the same Workers settings as in `plan-command-worker-v3.md`.
The original individual signed-only entry points are for separate preview
databases. Never bind them to a database with account-based publications.

1. Provide the live reader with the same approved `PLAN_COMMAND_PILOT`,
   primary `PLAN_DB`, uncached `PLAN_ACCOUNTS`, `PLAN_AUTH_ISSUER`,
   `PLAN_AUTH_PUBLISHABLE_KEY` and private `PLAN_FENCE` as the command
   Worker. Use four distinct private 32-byte lowercase hex keys in
   `PLAN_READER_SECRET`, `PLAN_SYNC_SECRET`, `PLAN_PHOTO_SECRET` and
   `PLAN_MEDIA_SECRET`. Keep command and operator keys separate. Set
   `PLAN_LIVE_READS_V3_MODE=active` on this Worker. No other value enables it.
2. Before serving the pilot, disable all old reader routes and remove
   their bindings to the pilot database. Require the independent fence to
   verify this continuously. Every live read sends a fresh `authorize`
   claim and requires the six writer interlocks plus `liveReadersOnly=true`.
   An expired proof or a different nonce, baseline, operation, site or
   organization denies access.
3. On the authenticated API server, set `PLAN_LIVE_READS_V3_MODE=active`.
   Pin `BUILDTRACK_PLAN_LIVE_READER_ORIGIN` to the canonical HTTPS origin
   of this one Worker. Set all four existing reader, sync, photo and
   media origins to that exact origin with their corresponding private
   keys. Keep the existing per-feature activation and scope checks. Both
   new settings must be absent for isolated previews. Partial settings,
   an invalid mode or a different origin fail before bearer forwarding.
   Never log request credentials or include them in a body or URL.
4. Validate the complete pilot in isolation. For each endpoint verify
   logout, account suspension, role and membership changes, loss of a
   fence and concurrent grant revocation. Test both report reads and
   both photo checks. Measure latency and D1 usage before activation.
   To roll back, first stop account-based publishers and traffic, revoke
   affected generations and drain outstanding requests and signed URLs.
   Keep preview bindings detached from this database.

The new wire signature adds two newline-separated fields to the existing
request signature, `live-v1` and the lowercase SHA-256 digest of the exact
bearer token. The live Worker accepts only this format. Each request,
including an in-window replay, checks Auth and the same session on the
primary under RLS. The live role and permission overrides must match
both the original and the current grant. The pilot pins the company and
role version. A report additionally requires effective `canExport`. The
reader checks the grant again before releasing the response. Photo,
report and media deadlines cannot exceed the session, grant or fence.
Already-issued media URLs remain valid until their own short expiry.

Run `node --test cloudflare/plan-live-reader-v3.node.mjs` on Node 24 for
the API signer and all five paths against a local SQLite fixture.

## Deployment boundaries

- Bind a private D1 database as `PLAN_DB` and apply `plan-projection-v3.sql` followed by `plan-coordinator-v3.sql`.
  For an existing pre-order database, first apply `plan-menu-order-v3.sql`
  once. A fresh schema already includes the menu ordinal. New publications
  preserve the original authenticated menu order, even when PostgreSQL and
  SQLite sort mixed-case IDs differently. Require the exact same permutation
  for both read modes, every plan and every actor.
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

Apply the migrations ending in `_plan_v3_authority.sql` and
`_plan_v3_create.sql` in timestamp order on the same primary after the
content fence. These install the separately disabled access guard, a
single-use receipt for membership changes and a creation journal.
Follow with `_plan_v3_sheet.sql` for current-plan annotations and progress.
A sheet receipt cannot update a different plan or replace a file or link.
No authenticated application role receives access to these tables.

## Server integration

Construct `createPlanService` from `plan-service-v3.mjs` in the trusted
write service only. Its dependencies are the D1 writer binding, an isolated
PostgreSQL pool, the Supabase Auth client, an explicit single-site pilot
configuration, `verifyExternalFence`, `sessionsForSite` and the existing
server function `readPreparedV2` from `vercel-app/lib/plan-storage-v2.ts`.
Pass the verified project Auth issuer, organization and site in `pilot`.
Select `pilot.dataStore` explicitly. Only the transitional SQL service
uses `postgres`. It must have no `baseline` or `admissions` keys. The D1
service and command Worker require `d1`.
A missing dependency, unconfigured scope or disabled pilot stops startup.

The service exposes eight named commands. Supply the original POST request
and a decoded, size-limited JSON object. The service binds scope from its
own configuration. Never dispatch a caller-provided function name.

| Command | Body fields beyond the common reserve and operation IDs |
| --- | --- |
| createReserve | plan, fields |
| editReserve | baseVersion, patch, optional requestHash |
| changeReserveStatus | event, optional requestHash |
| deleteReserve | baseVersion, deletedAt, optional requestHash |
| revokeMembership | userId and roleVersion only, no reserve or operation |
| updateMembership | userId, roleVersion, role, companyId and permissionsOverride |
| annotatePlan | plan, added and removed only |
| applyProgress | plan, operation (UUID), sourceRef and changes |

The last four commands take no reserve ID. A changed membership must
match the fresh role, version and permissions on every read. A loss of
reader privileges requires removal from the publication roster. Progress
and annotations use their existing RPCs with the actor's current rights.

The token is checked against Auth. The primary checks the same live
session and evaluates effective permissions and visibility under the
authenticated role. A movement needs canMovePins as well as canEdit.
A separate administrative command revokes membership with a version
check and excludes that user from the next generation. A creation replay
cannot introduce another insert. Preserve receipt and claim tombstones.

Use a dedicated backend principal with access to the private gate checks
and admission functions, read access to the inventory, preparation sources,
media registry, and server_plan_read_v2, and permission to assume
authenticated inside a transaction. Keep switch functions operator-only.
The pool must never serve general client SQL. The publication roster must
come from authorized live sessions kept in memory. Never send tokens to D1.
A rebuild checks every media object, full prepared parts and the complete
actor-specific results from both read modes. No partial grant is usable.

The coordinator blocks active and staged copies before admission.
After a definitive commit, `refresh: 'pending'` requires `rebuild()` on
the server. Do not retry the edit. Reconcile an unknown commit outcome
before resuming. Keep the commands separate from the read-only Worker.

## Activation and rollback

This transitional writer still stores business changes in PostgreSQL.
It does not complete the migration to a Cloudflare source of truth.
Keep activation off until the app routes and all independent jobs,
including the preparation cron, use the same coordinator or are durably
blocked. Enforce independent exclusion of direct R2/KV writes, historical
routes and DDL. Each proof must cover the exact site, operation, nonce and
a live deadline. Never replace that proof with an environment switch.
The access guard covers membership, roles, profiles, media links, registry
and client policy changes. Session checks and storage exclusion still
apply. Verify revocation against the live session path before cutover.

Drain writers, block D1, enable the singleton content scope, then use
`private.plan_v3_authority_switch` with that exact scope and a fresh
nonce. Verify both gates and all exclusions before a fresh publication.
Rollback requires draining every writer, blocking and checking D1 and
reconciling all receipts. Disable the authority guard before clearing the
content scope. Restore legacy routing only after confirming that no active
or staging generation remains.

The PostgreSQL CI job runs isolated content, concurrency, authority and
creation tests. The APK fixture uses synthetic drawings and revocation.
Cold timings require a separate full-application run with real transfers.

## Optional list synchronization

Drawing thumbnails and positioned pins are a subset of the workspace.
Never reconstruct a complete list from the reader catalog. The optional
publisher obtains the exact ordered output of both existing list RPCs
under each user's database policies. It compares all row bodies and
revision tokens with an independent inventory in the same transaction.
The feature currently requires the user's entire organization inventory to
belong to one site. Reject a partial list or an unscoped support identity.

1. Keep legacy writes fenced and establish all of the deployment controls
   above first. Install `plan-sync-v3.sql` after the projection schema.
   Only set `pilot.syncLists` on the trusted publisher for a complete site.
   Each generation includes both lists for every approved actor or neither.
   Verify counts and revoke an actor in an isolated rehearsal.
2. Use `plan-sync-reader-v3.mjs` as a separate server-only Worker entry
   point with the same `PLAN_DB` and an independent 32-byte
   `PLAN_SYNC_SECRET` encoded as lower-case hex. Keep the two keys
   different. Neither the JWT nor the API service credential goes to D1.
3. Configure the API server's `BUILDTRACK_PLAN_SYNC_ORIGIN` and
   `BUILDTRACK_PLAN_SYNC_SECRET`. The two independent active modes are
   `PLAN_SYNC_V3_MODE` and `PLAN_READER_V3_MODE`. A missing configuration
   leaves the new API unavailable. The signed envelope is created only
   after a live Auth check. The API checks the client and strips the
   server policy before returning data.
4. For app builds use the exact pilot organization in
   `EXPO_PUBLIC_PLAN_SYNC_V3_ORG` or `NEXT_PUBLIC_PLAN_SYNC_V3_ORG`.
   They are off by default. Scope these options to an isolated build until
   the complete app has passed the cold timing and authorization tests.
   A known revision suppresses only that row's body. It cannot grant an ID.
   A failed delegated list read must never trigger the legacy list RPC.
   Surface a denied scope, protect local unsent work and never present an
   offline snapshot as a newly authorized result.

The web workspace and native readers use POST /api/plan-sync for eligible
full lists only. The plan picker, comparison and image still use the
separate file contract. In the delegated scope the reservation and plan
lists are refreshed from the authenticated manifests, including after
foreground recovery, instead of merging PostgreSQL change events. The
foreground polling interval is 60 seconds. It does not provide immediate
cross-device delivery. Other subscriptions are unchanged.

## Isolated D1 command pilot

This path is disabled by default. A code deployment alone does not move a
site. Keep the existing fences in force throughout a migration rehearsal.
Never enable commands on a live site with uncoordinated legacy clients,
an unfenced background task or a membership writer outside the perimeter.

### Data and identity

The D1 service refuses startup unless pilot.requirePhotoRegistry is true. Install the photo schema and verify the complete registry before the first publication, including sites without photos. A missing seal also denies commands. See plan-photo-handoff-v3.md.

1. Use a new private D1 binding with the projection, sync and coordinator
   schemas. Apply `plan-journal-v3.sql`, `plan-d1-sheet-v3.sql` and then
   `plan-d1-lock-v3.sql` once before the first journal import. The first
   import claim permanently binds this site to its verified D1 generation.
   The database rejects old publishers and mutators before they can take
   a claim or invalidate a reader. Preserve the seed receipt even if an
   import is interrupted. Use a fresh binding after reconciliation for any
   new baseline or switch back to PostgreSQL. Remove old publishers and
   their bindings separately. This check does not revoke direct SQL reads.
   The reader, both journals, command handler and coordinator must all
   use the same binding.
2. Freeze the entire site, including storage, reviews, schema, membership
   and media mutations. Use a trusted operator export from one snapshot.
   Preserve deleted rows, historical assignments and high water marks,
   status events, receipts, the catalog of companies and lots, media links,
   progress documents and their operation ledger. Supply independent counts.
   Never import just the currently displayed pins or an offline list.
3. Seal the initial generation with the independent RLS publisher. Pin
   `pilot.dataStore` to `d1`, set `pilot.baseline` to that exact generation
   and specify `pilot.admissions` as verified actor, roleVersion and
   companyId triples. Keep the original grants and deadlines.
   Install the disabled `_plan_v3_d1.sql` migration after the sheet guard.
   With all writers drained and reads suspended, explicitly bind the
   existing content and account gates to the exact D1 baseline with
   `private.plan_v3_d1_switch`. Keep the credentials for this operator-only
   step out of deployed applications and Workers.
   Use `importD1Journals(options, inventory)` once from the operator process.
   It matches both complete lists against each admission. Before locking,
   it also compares each plan and every visible pin in the immutable
   catalog with that export, including linked rows with no coordinates.
   A stale status, coordinate, revision or attachment to a different
   plan fails the import even when counts agree. A closed inspection copy
   with no grants cannot serve as this baseline. A separate
   `options.cutoverPool` on the primary must be able to execute
   `private.plan_v3_d1_locked(uuid,text,uuid)` in a read-write transaction.
   The shared lock covers both journal imports. No connection to this pool
   is needed for routine D1 requests. Keep external fencing in place even
   if the connection drops. A SQL rollback cannot undo a D1 transaction.
   Reconcile any partial seed or unconfirmed commit before publication.
4. Call `createPlanService(options).rebuild()` after successful verification.
   Every future publication checks R2, membership, review scope and the
   external fence. A baseline is finite. A new role, company, admission or
   deadline requires independent reapproval. Do not copy or extend a grant.
   An absent external verifier or false interlock must fail closed.

The six D1 operations use the account directory for live primary session and
membership checks. It is read only and has no plan data RPC. Membership
administration itself retains the separate PostgreSQL guard, policy checks
and tenant company constraint. That administrative path has not migrated.
Keep the legacy database read-only for business data during the pilot.
For rollback, suspend both stores, drain in-flight commands and pending
queues, reconcile D1 changes into the restoration plan and remove active
and staged read generations. Release the exact D1 baseline before
disabling the authority and content guards. Never clear a guard based on
elapsed time.

### API and clients

Provide a server-only `createPlanCommandHandler` with the complete service
dependencies, the operator pilot and three distinct secrets. Use a dedicated
32-byte command secret encoded as lowercase hex. The Worker checks the
request bytes, timestamp, actor, bearer binding, active grant, client policy
and command shape. No public method can issue grants or run an import.

Configure `BUILDTRACK_PLAN_COMMAND_ORIGIN`, `BUILDTRACK_PLAN_COMMAND_SECRET`
and `PLAN_WRITES_V3_MODE` on the API server. Only the exact value `active`
with both read modes active will accept requests. For an isolated build set
`NEXT_PUBLIC_PLAN_WRITES_V3_ORG` and `NEXT_PUBLIC_PLAN_WRITES_V3_SITE` on
web, or `EXPO_PUBLIC_PLAN_WRITES_V3_ORG` and `EXPO_PUBLIC_PLAN_WRITES_V3_SITE`
on native. Match the reader site and the synchronized organization exactly.
Public client variables never contain credentials.

The client treats the organizations named by either SYNC or WRITES as
protected. SYNC alone gives a read-only pilot. WRITES alone, different
organizations, an ineligible account or an unavailable transport cannot
enable SQL delivery of plan commands. Leave both flags unset for an
organization that has not entered the pilot.

The web outbox checks older batches when a command is queued and again in
the IndexedDB transaction claiming it for delivery. Keep unresolved batches
for review. A plan revision, a visit deletion or an OPR edit can move or
detach reserves without naming every affected id. The mobile queue also
checks the RPC target and the current account before replay. These client
guards cannot stop an older installation. Keep the server fence mandatory.

An individual reserve comment travels as the only field in a versioned
edit. Both creation and editing permissions are required in the D1 pilot.
Only the stored author ID can change or remove a comment. A matching
display name is insufficient. New comments use the operation UUID. The
server derives the author and timestamps, checks the previous text on
edits, and commits the row and receipt together. Removal updates the
current list and retains the immutable journal. Photo changes and mixed
verification requests are outside this command. On native, inspect local
drafts separately before any cutover or device reset. They do not upload
automatically. Document preparation, media replacement and non-pilot
scopes still require separate migration.

Full application reads include the separate private media resolver used by
the initial PDF viewer and offline downloads. Verify its storage registry
and resource checks independently of the prepared reader and list traffic.
An active reader and successful D1 lists alone do not retire that dependency.

### Optional PDF authorization

The separate `plan-media-v3.mjs` Worker uses the same primary D1 binding as
the reader and its own random 32-byte `PLAN_MEDIA_SECRET` in lower-case hex.
The API uses `BUILDTRACK_PLAN_MEDIA_ORIGIN`, `BUILDTRACK_PLAN_MEDIA_SECRET`
and `PLAN_MEDIA_V3_MODE=active` only with active reader and sync modes.
Keep the key distinct from the reader, sync and command keys. An authenticated
request submits an ordered list of plan ids and exact references. The server
checks the active actor, D1 projection, private media policy and client
version. Only matching objects in the R2 document catalog get signed.
There is no SQL fallback or client-controlled object key in this endpoint.

Use `EXPO_PUBLIC_PLAN_MEDIA_V3_ORG` and `EXPO_PUBLIC_PLAN_MEDIA_V3_SITE`
only in an isolated native build with matching sync settings. Limit the
trial to the admitted site and PDF roles. A mismatch fails closed. Leave
the flags unset on deployed clients. The general media registry, other file
types and upload and replacement pipelines remain separate.
Native placement of a reserve on a pilot PDF uses the same viewer and
requires the current account and revision to finish loading. All report
exports from the Plans screen are disabled for the pilot organization,
including print and email, until report generation uses that grant too.

The native trial downloads the PDF before first display. Offline reopening
requires an unexpired matching grant (60–180 seconds at issue). Pending
requests and denials invalidate offline reuse. A malformed grant or a
device clock earlier than the recorded grant cannot authorize offline
access. Re-authorize online before reopening. A failed manual open may
be retried explicitly after reconnecting. Warmup uses batches of ten.
A later sync can recover missing files after an interruption. Only live
requests block concurrent transfers. The mock cold-read check runs in
memory and does not change installed clients. Instrument a dedicated test
build to disable both the pilot and legacy foreground caches before any
cold device measurement. Verify first paint, total transfer, revocation,
account switching and interrupted transfers before considering rollout.

The web pilot additionally requires `PLAN_WEB_MEDIA_V3_MODE=active` on
the API and `NEXT_PUBLIC_PLAN_MEDIA_V3_ORG` and
`NEXT_PUBLIC_PLAN_MEDIA_V3_SITE` on the test client with matching list
settings. Only a single selected PDF is accepted per same-origin HTTPS
request. The main Plans viewer requests a fresh grant, downloads R2 bytes
without credentials or redirects, and renders an in-memory object URL.
Verify R2 CORS for the protected origin. A hidden tab, a changed account
or an expired grant closes the document. Reopening requires a fresh check.
The web pilot does not enable offline PDF access. Persistent previews,
PDF thumbnails, external links, inspection and progress entry points for
these PDFs and exports from the pilot Plans screen are deliberately
unavailable until separately migrated. Verify every other screen and
independent media pipeline before expanding the scope.

| POST under /api/plan-command | Input in addition to the operation UUID |
| --- | --- |
| create | reserve, plan, fields |
| edit | reserve, baseVersion, patch |
| delete | reserve, baseVersion, deletedAt |
| status | reserve, event |
| annotate | plan, added, removed |
| progress | plan, sourceRef, changes |

The read-only `read-progress` path takes plan and sourceRef without an
operation UUID. It checks the same grant and committed revision before and
after reading. The editor view omits prices, billing, assignments with
recipients and attachments. It rejects documents outside that subset.

A confirmed write with pending publication has already committed. Rebuild
the projection, never resend the write. When no definitive receipt reaches
the application, retain the original operation for reconciliation. Never
translate that operation to SQL. New work on unsupported media, MEP,
notifications or compound workflows must stay outside the pilot. Review
local drafts and reconcile outstanding operations before switching modes.

### Release criteria

Check the signed release app with the queue enabled for opaque relay tokens
as well as normal JWT sessions. Test account loss, transient Auth errors,
revocation during a write, partial imports, failed publication, offline
restarts and version conflicts. Test old client writes against the actual
fence. Collect both UI intervals for every PDF, cold, with confirmed D1
traffic overlapping both actions. A server response, preview or timeout
cannot satisfy an on-screen target. No production switch follows from
local SQLite tests or a successful CI build.
