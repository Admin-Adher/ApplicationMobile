# Private writer exclusion for one pilot site

Use three separate Workers and three separate SQLite Durable Object
namespaces. Each deployment owns one domain in `plan-fence-v3.md`.
Bundle `plan-command-runtime/exclusion-guard.mjs` with `nodejs_compat` and
the existing command runtime. Create a SQLite class `ExclusionGate` bound
as `EXCLUSION_GATE`. Disable public ingress, preview URLs, cron and logs.
The object name is fixed, independent of the baseline. Never switch,
clone, restore or clear the namespace to obtain a new permit. Operate only
within the available free allowance. This code provisions no infrastructure.

Bind the default read-only service to the fence. Both `inspectExclusion`
and `openInspection` are available. The latter returns a disposable RPC
session on the owning object, without caching proofs. Every inspection
checks the domain lock and the actual per-resource journals in that
object. It calls no D1, KV, network or provider operation. The fence still
performs its independent primary checks. Verify CPU, storage and request
usage at the intended rate before admitting traffic.

## Required routing and trust boundary

`PLAN_GUARD_SCOPE` is private compact JSON with exactly `org`, `site`,
`domain`, `adapters`. The last field maps every resource name from the
domain to its own pinned UUID. Bind one actual executor per resource as
`GUARD_` plus the upper-case resource name with hyphens changed to
underscores. Only the guard gets those bindings. The deployment uses
`createDomainGuard`, which keeps separate durable effect journals under
the domain lock. Do not bind a simulated inspector.

The writer entry points correspond to the resources in order.

| Domain | Named private entry points |
| --- | --- |
| control | D1Ddl, PostgresDdl, Cutover, MembershipWriters, ReviewWriters |
| ingress | LegacyRoutes, LegacyJobs, LiveReadersOnly |
| storage | R2Writers, KvWriters, SignedUploads, MediaJobs |

Grant each competing producer only its own entry point. Its
`forward({org,site,domain,resource,request,body})` submits an opaque
operation of at most 32,768 characters with a stable request UUID.
The producer must authorize the actor, resource and operation independently.
Never accept raw SQL, a client-selected origin or arbitrary keys. Route
unrelated sites outside the pilot. Do not pause shared converters.

The private executor must implement these operations on the real system.

- `takeOwnership(q)` receives the pinned five scope fields (including
  resource and adapter), installation UUID and fresh challenge. Transfer
  exclusive authority to this installation, drain old effects, and return
  those fields plus a stable independent UUID `epoch` and `inFlight: 0`.
  Retrying the same installation must not reset its ownership. The transfer
  must survive crashes, outages and administrator changes. If any alternate
  writer remains, including direct credentials or shared DDL, fail closed.
- `execute(q,body)` receives scope, installation, epoch, request, token
  and challenge. Verify ownership and deduplicate by token and request in
  the target system. Echo q with `outcome` and `expires`. Use committed or
  declined for terminal effects with null expiry, queued for deferred work
  with null expiry, issued for signed uploads with the latest possible
  expiry in epoch milliseconds. The caller only receives the request ID
  and the acceptance outcome. No payloads or upload links are journaled.
- `resolve(q)` uses the same identity and a fresh challenge. Consult the
  actual receipt without resubmitting. Decline permanently only after
  fencing the token against delayed delivery. Leave unknown work unresolved.
  For signed uploads, wait past the last signature expiry and require
  confirmation of complete drainage at the storage provider. Jobs include
  all descendants, retries and dead letters. If the provider cannot give
  that guarantee, the guard stays closed.

The generic gate cannot revoke direct access on an external system.
Provider-specific custody transfer, exclusive credential routing and
independent verification are deployment prerequisites. No default
executor, operator-supplied receipt or permissive fallback is included.
A missing driver or failed handoff prevents initialization.

## Offline operator

Keep `ExclusionOperator` isolated from writers and readers. Supply exactly
org, site and domain to each method, plus the fields below.

1. Call `enrollResource` with each resource, then `initialize`. Verify
   denial of every bypass before proceeding. Exercise recovery in isolation.
2. Before importing a new D1 baseline, call `close` with baseline UUID and
   protectedThrough in epoch milliseconds. A single transaction stops new
   dispatches. Retrying the same close returns the original hold UUID.
3. Call `drain` with baseline and hold. An uncertain dispatch requires
   `reconcile` with resource and request. Never replay it. Drain processes
   up to four unfinished effects per resource per call. Check receipts and
   quotas before any further attempt. A failed drain keeps the gate closed.
4. Pin all three hold IDs in the fence. After the last drained timestamp,
   start the seed in a later whole second. Stop if any hold, scope, session,
   deployment or deadline becomes uncertain.
5. For rollback, call `quarantine` with baseline and hold in every domain,
   quarantine the D1 generations and drain commands, reads, jobs, signed
   links and retries. The operator cannot reopen a guard. Restore a single
   authority only through the verified offline recovery procedure after
   accounting for every effect. Expiration never reopens legacy writes.

Run `node --test cloudflare/plan-exclusion-guard-v3.node.mjs cloudflare/plan-fence-v3.node.mjs`.
These tests use local SQLite and synthetic executors. They do not prove
that production drivers are connected or that external bypasses are closed.
