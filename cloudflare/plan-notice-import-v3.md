# Private D1 notification import

This operator module is disabled by default. It registers no route, timer,
provider, database credential or delivery callback. It only appends rows to
the two policy tables in `plan-reminders-v3.sql`. It never grants access
to a plan or modifies a reservation.

## Source and scope

The source projection follows `20260520183000_add_notification_preferences.sql`,
`20260611120000_add_email_optouts.sql`, the membership checks in
`vercel-app/lib/server-auth.ts`, the `send-push` and `cron/overdue-reserves`
routes, and `vercel-app/lib/web-push.ts`. Check the live schema in an
isolated deployment before connecting an operator job.

| Input | Treatment |
| --- | --- |
| `chantiers` and `companies` | Check the pinned active site. Read the organization's directory to catch duplicate names across companies. Store only opaque ID and alias keys. |
| `organization_memberships` and `profiles` | Require an admitted actor, active status, matching organization, role, role version and company. Read `is_primary` and `updated_at` on competing active memberships. As in the account reader, stop if another organization takes precedence or ties. |
| `notification_preferences` | Read the matching actor and organization. Keep explicit email, push, reserve events, critical and quiet-hours settings per channel. Ignore unrelated fields. |
| `email_optouts` | Match globally against the trimmed, lowercased profile address at source. Return only eligibility. Never look up a destination for an opted-out address. |
| `push_tokens` and `web_push_subscriptions` | Check for an enabled native token or a browser subscription in scope. Device details remain in the delivery system. |

Missing preferences suppress both channels. A disabled channel, withdrawn
consent or inaccessible destination yields an explicit disabled row with no
target. Push and email remain independent. Multiple companies with the same
normalized alias are ineligible for name-based routing.

## Installation and dry run

1. Install the private D1 pilot schemas and then `plan-reminders-v3.sql`.
   Use a dedicated authenticated operator binding for policy writes. Leave
   dispatch disabled. Do not expose the importer to a request handler.
2. Use a separate read-only primary source pool with the minimum column
   access needed by the projection queries in `plan-notice-import-v3.mjs`.
   The importer requests one read-only repeatable-read transaction. The
   local PostgreSQL setting `row_security=off` rejects reads affected by
   row filtering so an incomplete opt-out set cannot look empty. It grants
   no permissions. Stop if the designated operator cannot see all required
   rows. Keep RLS enabled on all source tables.
3. Supply the reviewed D1 pilot scope with `enabled=true`, `dataStore='d1'`,
   `noticeImport=true`, `org`, `site`, `baseline` and pinned
   `admissions` containing actor, roleVersion and companyId. For private
   offline notifications, follow `plan-notice-private-v3.md` and supply
   `noticeRecipients` separately. Never add a notification-only actor to
   the plan admissions. Use an
   independently allocated monotonic revision per scope. The importer
   accepts only positive safe integers.
4. Instantiate `createNoticeImporter({db,pool,pilot,verifyNoticeImport,companyKey,resolveTarget})`.
   Call `refresh(revision)` on a synthetic, isolated deployment first.
   Check the returned counts for companies, policies and suppressed channels.
   Test `createPlanNotifier` in preview mode using the same company keys.
   No real transport is required.
5. Connect authenticated preference, opt-out, role, membership, device and
   company-directory changes to the operator. Revoke before refreshing on
   any withdrawal. A full refresh is required to re-enable a channel.
   Validate all recipients, source counts and provider interlocks before
   considering the separate delivery rollout in `plan-reminders-v3.md`.

### Trusted adapter contracts

- `verifyNoticeImport(attempt)` acquires an exclusive, expiring source and
  delivery fence across the snapshot, destination resolution and D1 commit.
  It must return the exact nonce-bound attempt, `complete=true`,
  `legacyFenced=true`, `optoutsVerified=true`, an epoch-millisecond
  `expires`, and independent counts `companies`, `members`, `preferences`
  for the projected scope. Forbid changes under this lease or invalidate
  delivery immediately. Never synthesize successful proofs in deployment.
- `companyKey({org,site,baseline,kind,value})` returns an opaque, stable
  lowercase 64-hex identifier from a protected keyed mapping. Separate the
  `company` and `alias` namespaces. The module lowercases aliases before
  lookup. Keep mapping keys outside D1, source control and logs. A key
  rotation requires a fresh complete import and synchronized reader.
- `resolveTarget(request)` must verify the live channel owner, membership,
  opt-outs and current device set under the same fence. Return the exact
  request, an expiry and either `allowed=false` or `allowed=true` with
  a stable opaque lowercase 64-hex destination key. Reuse a key for shared
  destinations to prevent duplicates. Email addresses and native or web
  tokens must never appear in the response. The provider must recheck all
  suppressions at delivery, including changes since import.

## Revocation and recovery

For a pinned actor call `revoke(actor,channel,revision)` with `email`,
`push` or `both`. This path needs only the D1 binding and trusted pilot
scope. It remains available during source or vault outages. Propagate a
global email opt-out to every affected actor and site at the provider and
refresh all affected scopes. Keep dispatch blocked until confirmed.

Every refresh appends a directory and two policies per pinned actor in
one D1 batch, including registered private recipients. The reader rejects
policies older than the current directory.
A concurrent newer revocation prevents an older import from committing.
Disabled rows replace the preceding policy immediately. Never issue a newer
positive grant until the source, vault and consent record all agree.

On `NOTICE_IMPORT`, stop delivery, read the latest scope revisions from the
D1 primary and reconcile with the source before retrying. Never infer
rollback from a lost response. Keep prior immutable audit rows. A failed
refresh can leave an older snapshot valid until expiry, so the independent
delivery fence must remain closed during incidents. Protect historical
opaque identifiers under the operator's approved retention policy.

## Local validation

```sh
node --test cloudflare/plan-notice-import-v3.node.mjs cloudflare/plan-reminders-v3.node.mjs
```

The tests use two synthetic SQLite databases with PostgreSQL-specific syntax
and primary checks mocked. They exercise the actual joins, suppression
filters, multi-chunk D1 batch, rejection and revocation behavior. They do
not validate live PostgreSQL privileges, a remote D1 binding, key custody,
provider delivery or end-to-end subscription management.
