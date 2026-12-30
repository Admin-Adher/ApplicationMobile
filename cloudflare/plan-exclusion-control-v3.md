# PostgreSQL control adapters for one pilot

These four private adapters hold the PostgreSQL resources in the control
domain. They decline forwarded business operations. The independent D1 DDL
adapter, storage, ingress and the fence remain required.

## Preparation

1. Install `plan-exclusion-control-v3.postgres.sql` as one transaction on
   the inactive primary after the SQL guards and before draining. The
   installation creates no pilot, role, credential or timer. Confirm support
   for all three event triggers on the target engine before arming.
2. Keep direct access to database owners, event trigger management,
   maintenance and shared role administration under independent exclusive
   custody. PostgreSQL does not emit events for role changes or alterations
   to event triggers. A privileged session can bypass or replace the mechanism.
   A later failed observation cannot undo an intervening administrative
   action. Do not enroll if this custody cannot be verified.
3. Review the schema and ACLs. The protected set includes shared plan,
   membership, media, authorization, consent and notification tables. The
   control RPC rejects owner, maintenance and control-table write grants
   to exposed application roles. Changes to protected objects are refused
   for the whole database while armed. Unrelated ordinary DDL remains
   available. During concurrent index maintenance only unambiguous supported
   operations on fully qualified unrelated targets are admitted. Defer
   maintenance affecting the protected set until after recovery.
4. Offline, reserve four rows together in `private.plan_control_holds_v3`.
   Use the same org, site and new baseline UUID for all, and a distinct
   adapter UUID per resource. Keep installation, epoch and timestamps null.
   Only `postgres-ddl` receives `schema_hash` from the reviewed
   `plan_control_v3.catalog()`. Only `cutover` receives `switch_hash`,
   the SHA-256 digest of the UTF-8 bytes of the offline random switch nonce.
   Never store that nonce in a Worker, HTTP request or repository.

## Binding and transfer

Use a separate private deployment of `plan-exclusion-control-v3.worker.mjs`
per binding with Node.js compatibility, no public route, logging or previews.

| Binding | Resource | Configuration suffix |
| --- | --- | --- |
| GUARD_POSTGRES_DDL | postgres-ddl | POSTGRES_DDL |
| GUARD_CUTOVER | cutover | CUTOVER |
| GUARD_MEMBERSHIP_WRITERS | membership-writers | MEMBERSHIP_WRITERS |
| GUARD_REVIEW_WRITERS | review-writers | REVIEW_WRITERS |

Set `PLAN_CONTROL_HOLD_RESOURCE` and the approved `PLAN_CONTROL_HOLD_ORIGIN`
on each Worker. Each receives only its own pair of secrets named
`PLAN_CONTROL_HOLD_<suffix>_SECRET` and `PLAN_CONTROL_HOLD_<suffix>_SCOPE`.
Use independent random 32-byte keys encoded as lowercase hex. Scope is
compact JSON with org, site, adapter and baseline. The server requires
the identical pairs for its signed POST route `/api/cron/plan-control-hold`.
Only the server uses the service client. Enable the relay and drivers with
`PLAN_CONTROL_HOLD_MODE=guarded-v1` after verification. Missing configuration
leaves the relay closed.

Drain existing work, establish the SQL fence and authority, then enroll
`postgres-ddl` first and the other three sequentially. Every probe checks
the actual primary, schema digest, mandatory triggers, approved functions
and drainage. The offline operator may arm the reserved baseline through
`private.plan_v3_d1_switch` with the precommitted nonce only after all four
holds are installed. This step precedes the legacy route holds and the
separate D1 seed. It never imports or publishes a generation.

## Recovery

Quarantine and reconcile all effects as described in
`plan-exclusion-guard-v3.md`. In one read-committed operator transaction
release the corresponding route holds, call
`private.release_plan_control_v3(baseline, epochs)`, then disarm the SQL
D1 baseline using the existing switch with a fresh nonce. The JSON object
must contain all four resources mapped to their observed epoch UUIDs,
including JSON null for each incomplete enrollment. A deferred constraint
aborts the transaction if the baseline is still armed. Retain all history.
Disabling the HTTP endpoint alone leaves the SQL exclusion in place.

## Local verification

Run `vitest run tests/planControlHoldV3.test.ts`. For the SQL integration
test provide `pg` and set `PLAN_TEST_PG_BIN` to an isolated local PostgreSQL
binary directory. Run `node --test cloudflare/plan-exclusion-control-v3.node.mjs`
as an unprivileged user. The test starts its own loopback cluster and
synthetic fixtures. It skips explicitly when the dependencies are missing.
