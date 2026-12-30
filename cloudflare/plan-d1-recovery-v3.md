# Checking D1 business data after an interruption

Use the read-only functions in `plan-d1-recovery-v3.mjs` from the private
operator process. Follow the lock and recovery procedure in
`plan-reader-v3.md`. The inputs and inventories can contain private
project data, including financial details. Keep them out of HTTP handlers,
logs and public artifacts. Only use a trusted primary binding and an
independently verified scope containing `org`, `site` and `baseline`.

## Unknown outcome

1. Suspend both writers, publishers and their queues. Drain retries and
   verify that all legacy fences remain in force. Follow the operator
   procedure for a stranded claim before inspection.
2. Call `inspectD1Mutation(db, scope, nonce)` for the exact uncertain claim.
   It requires blocked generations. A journal name and revision confirm
   a sealed batch. Check the original operation and its receipt separately.
   A rejection or replay can also have a sealed revision. Null values
   mean that the outcome remains unknown. Keep the claim quarantined.
3. Reconcile under the same freeze. Only an operator may release the exact
   claim after resolving its outcome and confirming all external locks.
   For a return to D1, rebuild independently from current authenticated
   reads. A lost response alone never justifies resending the command.

## Before returning to PostgreSQL

Keep both routes suspended, drain pending work, block active and staging
generations and resolve every claim. Retain the immutable D1 history.
Call `readDrainedPlanState(db, scope)` to prepare a private restoration
inventory. The reader pages through the journals and keeps the resulting
inventory in memory. It checks revision continuity, sealed counts and
stable writer state. It returns the scope plus eight arrays.

| Array | Data to preserve |
| --- | --- |
| counters | Plan ID, disabled flag and high water mark including consumed numbers |
| assignments | All permanent plan and reserve number pairs |
| reserves | Latest complete records including archives and soft deletions |
| events | All status events |
| receipts | All retained reserve operations with actor, request hash and outcome |
| plans | Latest complete plan records including annotations and retired revisions |
| progress | Latest documents for each plan and source reference |
| operations | Progress and annotation receipts including deterministic legacy IDs |

Restore into an isolated target under the freeze. Retain a protected
side ledger for any records that the target cannot represent. Ensure its
replay checks cover retained operation IDs before reopening access.
Read back the target independently in the same logical shape and call
`verifyRestoredPlanState(db, scope, restored)`. Comparing against the
original export itself would provide no evidence of restoration. The
verifier checks every row by identity, compares nested fields and array
order, and returns counts only on a complete match. Stop on any error.

If deferred covers were enabled, preserve the private `bt_deferred_covers`
registry and the original immutable pages separately. Keep local-only
references out of live records until the media have been verified again.

These functions cannot write to PostgreSQL, release locks, reopen routes
or verify external fences. Validate account grants, media, notification
delivery, outstanding jobs and client queues separately. The local suite
uses synthetic data, SQLite transactions and simulated external services.

```sh
node --test cloudflare/plan-d1-recovery-v3.node.mjs
```
