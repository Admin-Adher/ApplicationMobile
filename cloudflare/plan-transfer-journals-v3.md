# Private handoff to both D1 journals

Use `readJournalInventories(archive, transfer, trust, raw)` from
`plan-transfer-v3.mjs` in the offline operator process. This reads the
archive once and returns the input shape for `importD1Journals`. It cannot
claim a writer, issue grants or publish. On any failure it throws only
`TRANSFER_INTEGRITY`. Stop and reconcile the source before retrying.
Keep both its inputs and its result inside the private operator boundary.

## Inputs and provenance

1. Hold the source freeze across the complete export, independent
   measurements, protected baseline and handoff. Include plan revisions,
   media ownership, company scope, changes, grants and deleted records.
   Pin an operator snapshot UUID and the exact approved baseline generation
   UUID. A historical archive can be used only when all eight fingerprints
   match the independently frozen source. A matching row count alone cannot
   authorize it.
2. Provide the read-only archive binding and the existing independent
   `transfer` object containing `batch`, `org`, `site` and `manifest`.
   Every family requires `total`, `bytes` and `fingerprint`. Hash the
   original UTF-8 bytes of each source row in transfer order. Hash the
   concatenation of the lowercase SHA-256 hex strings with SHA-256 again.
   Keep the source serialization unchanged.
3. Produce the supplemental object described below in the same source
   snapshot. Transfer its exact compact `JSON.stringify` text as `raw`.
   Preserve code points, field values, arrays, numbers and explicit nulls.
   Do not include an indentation, BOM or trailing newline. Do not copy
   tokens, presigned URLs, secrets, private account data or unrelated
   media. The references come only from the authorized source export.
4. Obtain `trust` independently through an authenticated operator channel.
   It contains exactly `baseline`, `snapshot`, `bytes`, `fingerprint`
   and `expected`. The byte length and lowercase SHA-256 fingerprint cover
   all UTF-8 bytes of `raw`, including the transfer scope and manifest.
   The source must count the seven arrays independently along with the
   total buildings and nested levels. Supply those nine counts in
   `expected` using the array names plus `buildings` and `levels`.
   Never calculate trust from a received payload or the D1 copy.
   A hash cannot authenticate its own origin or enforce a source freeze.

## Supplemental object

The root fields are `version` equal to 1, `snapshot`, `baseline`, the full
`transfer` object above, a single `site` object and the following seven
arrays. Use only the listed fields for the small operator projections.

| Field | Source projection |
| --- | --- |
| site | id, organization_id, deleted_at, company_ids, buildings including nested levels. The original JSON text or an array is accepted. |
| plans | Every complete site plan, including retired revisions and the original uri. Removing uri must reproduce the archived body. |
| progress | organization_id, plan_id, source_hash, source_ref, document, updated_at |
| operations | id, user_id, plan_id, source_ref, changes, created_at |
| companies | id, organization_id, name, deleted_at |
| lots | id, organization_id, chantier_id, company_id, deleted_at |
| assets | id, organization_id, provider, bucket, status, deleted_at, object_key, legacy_url |
| links | resource_type, resource_id, asset_id, organization_id, slot |

After removal of `source_ref`, each progress and operation body must match
the corresponding archived progress or change body. A historical
32-character lowercase hexadecimal `source_hash` is an opaque join key.
The bridge never derives or replaces a source reference using that value.
Plan URIs and progress references must agree exactly. If a historical
reference cannot be matched to the exported plan, the whole handoff
stops for reconciliation. Never relabel an old operation or drop a row.
Only an explicitly deleted plan or deleted file may have a null URI.
Every active drawing needs a unique documents asset and a site_plans link
in slot `uri` or `auto`. Both require the same exact asset, owner, storage key and unique link. Storage existence, actual bytes, client scope and R2 preparation
are checked separately in the private publishing pipeline.

## Validation and release boundary

Run the following command with Node 24 from the repository root.

```sh
node --test cloudflare/plan-{transfer,transfer-journals,reserve-inventory,d1-writer}-v3.node.mjs
```

Local tests run the importer on isolated SQLite databases with simulated
authority and storage. A separate 942-row synthetic case covers pagination,
archives and disabled plans. The operator implementation holds the verified
export in memory and needs capacity for both projections. It does not write
to the archive, perform a live import, provision a private writer, move
photos, grant permissions or test real storage and external fences. Before
any import, independently verify baseline access, grant expiry, frozen
sources, storage coverage, schema compatibility and target capacity.
Follow the existing operator lock and recovery procedure in
`plan-reader-v3.md`. A partial seed must stay closed.


## Built-in lots

For sites using the mobile built-in catalogue, require two additional
independent counts in `trust.expected`, `organizationLots: 0` for the
entire tenant (before filtering by site) and `standardLots: 17` for
the application catalogue. Both must be attested alongside the frozen
export. Keep `lots` empty and its original count zero. The importer
preserves the built-in identifiers without creating a tenant lot, assigning
a company or conferring new permissions. When a tenant has any custom lot,
the built-in option must be absent. For a table without soft deletion, the
exporter projects `NULL AS deleted_at` on lots present in the frozen source.

## Optional read-only treatment for missing location IDs

By default, an unresolved building or level stops the import. The optional
read-only mode requires an explicit decision about each empty drawing.
It preserves the original identifiers and labels without changing the site
hierarchy or granting a user access to another drawing.

Pin the exact same ordered array of `{plan, building, level}` triples in
the independently verified `trust.readOnlyLocations` and the private
`pilot.readOnlyLocations`. These fields contain IDs. Use null for an
absent building or level. Supply the entire list once, with no duplicates,
wildcards or extra entries. Omit both properties to retain strict mode.
The main media checks, inventory digests, snapshot, baseline and user
permissions still apply.

Only active drawings with retired references qualify. A known level under
a different building is a conflict. Any active, archived or deleted issue,
permanent assignment, progress document or operation tied to the drawing
prevents an exception. All issue locations must still resolve.

Use the original output of `readJournalInventories` directly in
`importD1Journals` within one offline process. Any alteration or serialized
copy of an exceptional inventory fails verification before the import
lock. Restart the verification from the frozen source after a failed handoff.

The sealed reserve journal disables new numbering on reviewed drawings.
The sheet journal separately excludes them from annotation and progress
writes. Existing authorized reads, including the private progress read,
continue to use the normal grant and expiry checks. Removing the option
afterwards does not unlock writes. A later correction requires a new
verified baseline and matching site hierarchy.
