# Private plan reader V2

## Deployment boundaries

Apply the plan transport, plan read V2 and mobile visible sync migrations in order. The transport queue is off by default. Existing readers and first-page preparation remain operational. Use a protected preview before enabling production. Keep the original media bucket private.

The private store Worker uses a dedicated KV binding named `PARTS` and a server-only `STORE_SECRET` with 32 random bytes represented by 64 lower-case hex characters. Configure the same value in the matching server environment as `BUILDTRACK_PLAN_STORE_SECRET`. Never use a public environment prefix for credentials. Do not mix KV namespaces or secrets between untrusted preview branches and production. Keep a single owner of the storage job queue for any given project.

The alternative R2 adapter uses the existing private storage credentials. Select the store deliberately and check the remaining storage, requests, bandwidth and compute allowance. The queue's ceiling counts attempts, not the provider's bill. A page uses three writes and at most 2 MB of compressed storage, in addition to the v1 backup. A read uses two parts for comparison or three for ordinary exploration, plus a source identity check for replaceable URLs. Every read remains subject to a fresh session, user-scoped RLS, media policy, asset binding, revision and project membership. The Worker receives no user sessions and stores no live reviews or pins.

## Staging and rollback

1. Set the server flag `PLAN_READER_V2=1` for the targeted environment. The designated development branch enables server support in Vercel Preview. Set `NEXT_PUBLIC_PLAN_READER_V2=1` for web list deltas and `EXPO_PUBLIC_PLAN_READER_V2=1` for native clients when building the candidate.
2. Select the authorized organisation and site in the singleton private transport budget, with an explicit store, manual mode and a bounded number of attempts. Manual dispatch is restricted to the database owner. Obtain one ticket via `private.next_plan_transport_ticket(true)` and POST only that single-use ticket to the matching protected preparation endpoint. Never log the body or a signed URL. Wait for the lease to finish before issuing another ticket. Compare the published group counts, lengths and matching revisions to the authorized v1 sources. A replaced source invalidates the group.
3. Disable conversion and set the remaining budget to zero after a manual batch. The normal timer can only dispatch V2 jobs in automatic mode, which requires the matching production endpoint to be active. A zero remaining budget prevents new conversions. When enabled for maintenance, unreachable groups are cleaned separately after the grace period.
4. Test cold app restarts, disabled local document and query cache reads, real concurrent sync, complete rendering of both drawings, a comparison result, lost access, offline revisions, stale sources and corrupted objects. Count failures explicitly. Measure both actions separately with a strict per-action limit of 5 seconds. A local preview alone does not count.
5. Roll back by disabling the server flag in production and releasing with the public flags off. Pause the transport queue. Clients negotiate JSON with older servers. Missing derivatives take the original authorized path once. Retain the v1 payload until all clients and rollbacks no longer need it. Keep the existing offline write queue intact.

## Verification

Run the repository test suite and type checks for Expo and the web application. Run `supabase/tests/plan_transport.sql` as the owner inside an isolated PostgreSQL test environment. It uses synthetic records and rolls back. The contract tests cover authenticated reads, version changes, signed transport, the binary response format and visibility changes. Keep real plan content, test credentials, private deployment links and detailed logs out of the repository.
