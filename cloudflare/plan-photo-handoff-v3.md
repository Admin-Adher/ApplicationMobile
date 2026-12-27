# Private photo verification and D1 import

The existing preview CLI still accepts only audit and copy. Its aggregate
report cannot reconstruct a registry. The separate in-process entry point
`verifyOperatorPhotos(env, ['--verify-legacy-photos'], open)` in
`vercel-app/scripts/plan-media-operator-v3.mjs` requires an injected reader.
There is no public route, built-in live connector, receipt file or deployment
step for this operation. The tests use synthetic records and in-memory SQLite.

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
| `eligiblePairs`, `eligibleAssets` | Candidate links and distinct objects for active reserves on current plans |
| `pendingFiles` | Local links still present in the active set |
| `localActive`, `localArchived`, `localDeleted` | All device references by reserve state |
| `readyToSeed` | Verification permits a subsequent private import |

With two matches, one deleted-only exclusion and three pending active paths,
the checker returns `notReady=1`, `readyToSeed=0` and `seed=null`. Any device
reference anywhere in this export conservatively blocks handoff. Preserve
the full inventory and obtain a newly approved, complete frozen export before
retrying. Never trim references or adjust totals to force a partial import.

## Blocked baseline

1. Set `pilot.requirePhotoRegistry` to true for import and every subsequent
   D1 publication. Existing callers that omit it retain their prior behavior
   and lack the coverage check. Install the existing private
   `plan-photo-v3.sql` after `plan-d1-lock-v3.sql`.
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
   without an exact matching reserve and plan. This check uses the sealed
   inventory and does not reread R2 during each publication.

Visibility still depends on live Worker authorization, the current plan,
grant and reserve, and the media service's R2 checks. Verification and import
alone never establish visibility.

## Local regression checks

Run from the assembled repository root with Node 24 and Bash.

```sh
node --test cloudflare/plan-{photo*,media-operator-v3,d1-*,publisher-v3,service-v3}.node.mjs
```
