# Private photo verification and D1 import

The existing preview CLI still accepts only audit and copy. Its aggregate
report cannot reconstruct a registry. The separate in-process entry point
`verifyOperatorPhotos(env, ['--verify-legacy-photos'], open)` in
`vercel-app/scripts/plan-media-operator-v3.mjs` requires an injected reader.
The optional in-process function `verifyPreviewInventory()` binds the reader
to the configured preview organization and site. It accepts a verification
grant only and returns aggregate numeric counters. The adapter cannot PUT
objects, return the seed function or switch the application to D1. No public
route, automatic build step or receipt file is installed. The tests use
synthetic records and in-memory SQLite.

## Verification

Use the operator's compact JSON preview grant with a pinned commit, scope,
expiry and exact expected counts, including every local file. Set `mode` to
`verify-legacy-photos` and provide the intended D1 `baseline` UUID. The three
`copies` entries each pin an asset, source ID, version and ETag. Exactly one
entry must set `excludeDeleted` to true. Every owner of that asset must have
a deletion timestamp. An archived owner alone cannot justify this exclusion.

The trusted `open({scope, signal, live})` adapter supplies `client`, `origin`,
`head` and `copyIO()`. Its copy adapter needs only `read`, `head` and `get`.
Verification compares the bytes of both active source objects against the
existing R2 copies. It never issues a PUT, even when a destination is missing.
Keep the registry and callable importer in memory. Report only the counters.

| Result | Meaning |
| --- | --- |
| `verifiedCopies` | Restored objects whose bytes match the source |
| `pairsDeleted`, `pairsArchived` | Ineligible reserve links, counted separately |
| `excludedDeleted` | Pinned legacy asset left in place for deleted owners only |
| `pairsActive` | All distinct active reserve and reference pairs, including local files |
| `pairsOnPlans`, `pairsUnassigned`, `pairsUnknownPlan` | Active pairs by current plan, explicit null plan or missing or inactive plan |
| `eligiblePairs`, `eligibleAssets` | Candidate links and distinct objects for all active reserves, including independent reserves |
| `unassignedPairs`, `unassignedAssets` | Independent subset of the eligible counts, for private retention only |
| `pendingFiles` | Local links still present in the active set |
| `deferredCovers` | Exact approved subset of pending files retained privately on import |
| `localUnassigned`, `pendingUnassigned` | Local links on independent active reserves observed during the audit and verification respectively |
| `localActive`, `localArchived`, `localDeleted` | All device references by reserve state |
| `readyToSeed` | Verification permits a subsequent private import |

By default, with two matches, one deleted-only exclusion and three pending active paths,
the checker returns `notReady=1`, `readyToSeed=0` and `seed=null`. Any device
reference anywhere in this export conservatively blocks handoff. Preserve
the full inventory and obtain a newly approved, complete frozen export before
retrying. Never trim references or adjust totals to force a partial import.

The audit also counts iOS `assets-library:` and drawing `btlocal:` paths.
Query parameters on a device URI do not make it a remote asset. These
references never become storage keys or appear in an operator report.

Count a reference only once per reserve, even if both `photo_uri` and
`photos` contain it. An explicit `plan_id: null` identifies an independent
reserve. A missing, unknown or inactive plan on a linked active reserve
blocks verification. Do not assign a plan to resolve a missing link.

## Optional deferral of individual Android covers

Only a private verification grant can authorize this path. Use the optional
`deferredCovers` array for up to three approved covers. Pin each one with
its exact `{reserve, plan, version, uri}` in the same
organization, site and baseline. Keep the grant and device paths out of
reports, build logs, client storage and source control. The original totals
still include each deferred cover. All active links must reconcile as
eligible pairs plus deferred covers. Any other unresolved file blocks import.

The operator calls `prepareDeferredCovers(pilot, snapshot, registry, approvals,
expiry, verifiedPhotos)` with the original inventory and approvals. Include
`version` and `photo_annotations` in the reserve projection. Only the exact
app-generated Android `photo_uri` on an active reserve with a known drawing
and no cover annotations is eligible. A repeated path in the gallery, a
resolution photo or an attachment blocks the handoff. Preserve empty covers
as empty. Never promote another image from the gallery.

Install `plan-photo-deferred-v3.sql` after the photo schema and before the
import. Set `options.deferredCovers = seed` for both steps 2 and 3 below
only when using this capability. Pass the original frozen inventory to both.
The writer first checks all original pages, then stores and reads back the
private register under the exclusive import claim. Only the journal copy
changes, with the approved cover fields set to null. The photo seal checks
the original count against the sum of plan, independent and deferred links.
The grant must still be valid at seal time. A failed initialization can
leave a blocked baseline and private register. Reconcile before retrying.

For private recovery, read `entries` in `bt_deferred_covers` by all three of
`org`, `site` and `baseline`. Check the reserve, plan, version and URI against
the original immutable sync page before any manual follow-up. The register
retains references only. It cannot retrieve image bytes from a device.
Preserve this private register and the original pages during recovery.
Never restore a local path into the active journal or edit a sealed registry.

## Blocked baseline

1. Set `pilot.requirePhotoRegistry` to true for import and every subsequent
   D1 publication. An omitted or false setting now stops the service
   before admitting commands. Install the private
   `plan-photo-v3.sql` after `plan-d1-lock-v3.sql`. Reapply the complete
   idempotent photo schema to existing private databases before upgrading
   the publisher. This adds the retention table and its triggers without
   changing existing seals.
2. Verify the frozen export. Stop on `report.failed`, `report.notReady` or
   absence of the one-use `seed` function. Only then import both full journals
   with `importD1Journals(options, inventory)`.
3. Before rebuilding, call
   `await seed({...options, bucket}, inventory.reserves.reserves)`.
   It requires the identical blocked revision-zero baseline, the complete
   journal rows, matching plan catalog, current R2 metadata and a fresh
   external fence proof before the atomic batch. A failed import must leave
   the generation blocked. Reverify before another attempt.
4. The caller separately controls `service.rebuild()`. With mandatory coverage
   verification, publication refuses an unsealed registry or any active reference
   without an exact matching reserve and plan or independent record.
   This check uses the sealed inventory and does not reread R2 during
   each publication.

The operator keeps a private, in-memory snapshot of the R2 ETag, size,
modification time and media type for each verified object. The importer
checks all four again before sealing, even when the legacy inventory has
empty fields. A mismatch requires a new verification. No extra storage
requests are needed.
`bt_photo_sets.expected` remains the count of plan-bound links in
`bt_photo_items`. The private table `bt_unassigned_photos` retains independent
links and pinned metadata under the same atomic seal. Its insert and seal
triggers require the exact independent references from revision zero.
Each publication compares these records against the current journal in
both directions. For plan photos, a missing link also blocks publication
unless the journal explicitly archives or deletes that same reserve on
the same plan. If an earlier sealed baseline omitted evidence, stop and
prepare a complete new baseline. A sealed registry cannot be repaired
in place. The photo Worker has no lookup into the retention table.

Visibility still depends on live Worker authorization, the current plan,
grant and reserve, and the media service's R2 checks. Verification and import
alone never establish visibility.

## Local regression checks

Run from the assembled repository root with Node 24 and Bash.

```sh
node --test cloudflare/plan-{photo*,media-operator-v3,d1-*,publisher-v3,service-v3}.node.mjs
```
