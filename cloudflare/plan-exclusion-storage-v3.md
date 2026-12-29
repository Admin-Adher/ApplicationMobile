# Private storage exclusion for one pilot

These files do not activate any hold or publish any Worker. A successful
probe covers the finite set of current PDFs and their prepared layers.
Retain independent control of administrative credentials, bucket policies,
Worker versions, the PostgreSQL primary and the fixed Durable Object
namespace. The storage probe cannot revoke administrators or establish
continuity across an unobserved out-of-band policy change. Never admit
traffic if any such bypass remains.

## Primary

Install `plan-exclusion-storage-v3.media.sql` then
`plan-exclusion-storage-v3.postgres.sql` in one transaction on the
inactive primary after the job adapter and before enabling DDL exclusion.
No login or grant is installed. Use a dedicated primary connection with
no role memberships, DML, network grants or other private routines.
Its only required private privileges are schema USAGE and EXECUTE on
`private.plan_storage_source_v3(uuid,text,uuid,text,bigint)`.
Do not reuse service or operator credentials.

After the legacy job hold is installed and drained, the offline owner may
seal that exact job epoch with `private.seal_plan_media_v3(uuid)`.
Choose an idle interval and a short transaction with lock and statement
timeouts. This derives its own current inventory, rejects shared assets
and serializes with the source triggers. Keep the singleton and history
intact. The optional seal blocks changes to pilot file membership, source
keys and registry links, including GC claims and unlink operations. It
does not claim tenant-wide uploads or cancel unrelated conversions.
Run the offline `private.unseal_plan_media_v3(uuid)` only after quarantine,
reconciliation, D1 disarm and retirement of the exact job epoch.

## Private service

Bundle `plan-command-runtime/exclusion-storage.mjs` with nodejs_compat,
pg and aws4fetch. Use one stable SQLite Durable Object namespace
`STORAGE_CUSTODY` for `StorageCustody` with the provider version metadata
binding `CF_VERSION_METADATA`. No public ingress, preview URL, cron, logs
or object storage write credentials. Only the storage exclusion guard
gets the four corresponding private Worker entry points R2Writers,
KvWriters, SignedUploads and MediaJobs. All mutation RPCs decline.
Do not reset a namespace, copy a journal or manufacture a receipt.

Use private settings only.

- `PLAN_STORAGE_MODE=source-locks-v1`, `PLAN_STORAGE_PG` with the
  restricted primary connection and query caching disabled, and compact
  `PLAN_STORAGE_SCOPE` JSON containing exactly org, site, baseline, login
  and adapters. The latter maps all four guard resources to their UUIDs.
- Use the exact two source lists and pins from `plan-fence-v3.md` and the
  independently verified packed `PLAN_HEAD_BATCH_PIN`. All current plans
  must have distinct keys, assets and complete v2 KV manifests. The
  implementation accepts 1–100 plans subject to the live request budget.
- Supply the existing read-only S3 settings from `plan-storage-client-v3`
  and a distinct read-only `PLAN_R2_LOCK_TOKEN`. Use the same physical
  account and bucket as the common presigner. No local R2 binding.
  Verify one existing enabled indefinite lock with the full logical
  key as prefix per original. Check for prefix collisions first. The
  driver never adds or edits rules. Broad or time-limited rules alone
  cannot qualify. It compares current rules around conditional HEADs.
  [R2 bucket locks](https://developers.cloudflare.com/r2/buckets/bucket-locks/)
  prevent completion of earlier uploads against those existing keys.
- Set `PLAN_STORAGE_UPLOAD_MODE=source-seal-v1` and a dedicated random
  64-character lowercase hex `PLAN_STORAGE_UPLOAD_SECRET` on both the
  private driver and the reviewed Vercel presigner. On the driver pin
  `PLAN_STORAGE_UPLOAD_ORIGIN` to the same reviewed origin as legacy jobs.
  The server uses its actual R2 configuration, source pin, existing
  PLAN_READER_V3_ORG, PLAN_READER_V3_SITE and PLAN_HEAD_BATCH_BASELINE.
  The common signer only supports the default jurisdiction. The first
  complete check starts a durable wait and denies enrollment. Retry the
  same installation after more than 610 seconds. It must still pass
  the current signer challenge, source membership seal, provider locks,
  conditional HEADs and job checks. No request issues an upload URL.
- For packed migration use `PLAN_STORAGE_KV_MODE=sealed-parts-v1` and
  `PLAN_IMPORT_PARTS` as the private import source. Bind only the private
  SealedParts service as PLAN_PARTS on the command Worker and PARTS on
  the packed read Worker. Both require plain text PLAN_KV_LAYOUT=packed-v1.
  Leave the independent split Worker in place for other sites. Keep both
  pilot consumers closed to traffic during migration and deployment.
  `PLAN_STORAGE_ROUTES` is compact JSON containing account, command,
  packed and custody. Use the Worker account ID, two objects with name
  and version, and the custody script name respectively. Supply a separate
  Workers read-only `PLAN_STORAGE_ROUTE_TOKEN`. The driver checks active
  version IDs, 100 percent deployment and actual service bindings.
  It copies only verified packed layers and never serves a legacy KV miss.
  The source namespace cannot edit sealed bytes. A partial import is
  unreadable and can be retried under the same pins.

Quarantine remains closed on lost observations. Check runtime limits,
CPU, storage, request counts, locking impact and end-to-end latency under
the intended free quota before enabling traffic. The release guard must
remain closed when any verification cannot complete within its budget.

Run `node --test cloudflare/plan-exclusion-storage-v3.node.mjs` with Node
24, the command runtime dependencies and PLAN_TEST_PG_BIN pointing to a
local PostgreSQL binary directory. Tests use synthetic data, an isolated
loopback cluster and simulated HTTP responses. They do not establish
production ownership, latency, quotas or account isolation.

## Transferred EU documents only

The opt-in `eu-v1` profile replaces the single-bucket rule above for a
pilot whose verified EU inventory has become its sole document authority.
No old object is read or claimed to be locked. Prior to enrollment, retire
all old URL issuers, background jobs and previous deployments. Prove that
there is no public/custom-domain access, independent legacy reader, write
credential on the EU readers or unreviewed route. Hold the SQL media and
job seals throughout the transfer. Failed evidence closes enrollment.
If the old account is still needed for a pilot document, this profile is
inapplicable. Reconcile under quarantine before any rollback.

On the storage Worker, publication Worker and production Vercel project,
set `PLAN_STORAGE_DUAL_MODE=eu-v1` and independently approve the same
`PLAN_STORAGE_DUAL_PIN`. Compute it offline as lower-case SHA-256 of UTF-8
`JSON.stringify` of this array in the order shown.

```js
['eu-v1', R2_ACCOUNT_ID, R2_BUCKET, 'eu', BT_EU_ACCOUNT, BT_EU_PLANS,
 BT_EU_SCOPE_PIN, PLAN_SOURCE_R2_PIN, PLAN_HEAD_BATCH_PIN]
```

- The storage Worker pins `PLAN_STORAGE_DUAL_WRITER_ACCOUNT` and
  `PLAN_STORAGE_DUAL_WRITER_BUCKET` to the actual default-jurisdiction
  Vercel signer and `PLAN_STORAGE_DUAL_SCOPE_PIN` to `BT_EU_SCOPE_PIN`.
  Use the EU account and plans bucket for `PLAN_R2_ACCOUNT_ID`,
  `PLAN_R2_BUCKET` and a read-only rules token `PLAN_R2_LOCK_TOKEN`.
  Require `PLAN_R2_JURISDICTION=eu` and both signed storage probes on
  the reviewed production origin. No S3 credentials or bucket binding
  are permitted on either Worker.
- Use the existing packed publication profile on that same origin.
  The publication Worker has only the mode and combined pin in addition
  to its packed settings. The upload, exclusion and publication MACs are
  independent and cannot be mixed with their single-bucket predecessors.
- Vercel uses `BT_EU_MODE=active`, `PLAN_PDF_EU_MODE=inventory-v1`, the
  approved server-side build inventory and its existing read-only EU
  settings. The exclusion HEAD credentials `PLAN_STORAGE_HEAD_ACCESS_KEY_ID`
  and `PLAN_STORAGE_HEAD_SECRET_ACCESS_KEY` must be a dedicated EU pair
  restricted to reading the plans bucket. The publication check uses
  the EU application reader. Keep the old R2 writer for other keys only.
  The document set must match the source key hashes exactly, including
  extensionless keys. Publication and storage attestations require the
  catalog and EU ETags to agree, the pinned size and PDF content type.
  A changed or multipart ETag requires independent reconciliation.
- Keep all access closed until a full probe and another successful check
  strictly more than 910 seconds later under the same pins. This preserves
  the 610-second PUT safety interval and outlives prior 900-second GET URLs.
  Any gap in coverage requires a fresh drain under operator control.
  Neither this delay nor a successful probe proves retirement of old
  deployments, absence of permanent public URLs or provider-side key ACLs.
