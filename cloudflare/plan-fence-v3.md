# Private online interlock

Bundle `plan-command-runtime/fence.mjs` as a separate RPC Worker with
`nodejs_compat` and the existing runtime dependencies. Keep all HTTP routes,
public URLs and cron triggers disabled. Bind the same service as `PLAN_FENCE`
to the command Worker and **all** live readers. It does not import, approve,
renew or release any exclusion. Initial import and recovery remain offline
operator procedures.

## Independent prerequisites

- `PLAN_DB` must be the same primary D1 binding as the command Worker.
- `PLAN_FENCE_PG` must be a dedicated Hyperdrive binding to the PostgreSQL
  primary, with query caching disabled. Give its isolated login only database
  connection, schema usage on `private` and execution of
  `private.plan_v3_d1_locked(uuid,text,uuid)`. Verify the effective login,
  direct and inherited privileges and search path separately. Never reuse
  operator, account, publication, service-role or migration credentials.
  The probe uses a read-write transaction for shared row locks and executes
  no data modifications.
- `PLAN_FENCE_SCOPE` is compact private JSON containing exactly the approved
  `org`, `site`, `baseline`, PostgreSQL `login` and `holds`. The latter maps
  `control`, `ingress`, `storage` to distinct immutable UUIDs pinned before
  initial import. A pin identifies the expected exclusion and proves nothing
  about whether it exists.
- Three independently administered private service bindings must inspect
  the actual systems that deny competing writes. These external controllers
  are **not supplied** here. While any dependency is missing, keep the site
  closed. A database row, an operator declaration, a static mock or a poll
  of previously successful requests cannot establish durable exclusion.

| Service binding | Domain | Ordered resources |
| --- | --- | --- |
| `PLAN_CONTROL_GUARD` | control | d1-ddl, postgres-ddl, cutover, membership-writers, review-writers |
| `PLAN_INGRESS_GUARD` | ingress | legacy-routes, legacy-jobs, live-readers-only |
| `PLAN_STORAGE_GUARD` | storage | r2-writers, kv-writers, signed-uploads, media-jobs |

Each controller must enforce exclusive access on every route, credential,
queue and administrative path in its domain, including retries, delayed
jobs and previously signed URLs. It must have drained those writers before
the initial D1 journal seed. The exclusion must persist across crashes and
binding outages. Before allowing any conflicting change, the controllers
must quarantine active and staging generations and drain outstanding
commands, requests and retries. Neither elapsed time nor a lost response
may release a hold. A replacement needs new enrollment.

## Observation contract

Each private `inspectExclusion(query)` receives the exact org, site,
baseline, operation, nonce, domain and a fresh challenge. Inspect the
enforcement system on every call. Return these seven unchanged fields plus
exactly the following evidence from that system.

| Field | Required evidence |
| --- | --- |
| `hold` | Independently observed immutable UUID for this scope and domain |
| `status`, `release` | `held`, `quarantine-and-drain` |
| `resources`, `inFlight` | Exact ordered resource names above and zero outstanding competing writers |
| `observed` | Current epoch milliseconds within the request window and two seconds of clock tolerance |
| `drainedAt` | Stable epoch milliseconds no later than the beginning of the seed second |
| `protectedThrough` | Stable guaranteed minimum coverage in epoch milliseconds through the original baseline deadline |

The probe compares two fresh observations under the same PostgreSQL
transaction and rechecks the exact D1 owner on the primary. The caller
must retain its own session, grant and final publication checks. Only the
external controllers can enforce continuity after the transaction ends.
A failed probe issues no proof. Existing writer quarantine and recovery
rules still apply. The adapter does not independently invalidate a site
on a reader timeout.

Run `node --test cloudflare/plan-fence-v3.node.mjs` with Node 24. Tests
exercise the real SQLite coordinator and journals with simulated PostgreSQL
and external RPCs. Validate real controller behavior, credentials, latency,
billing limits and loss of exclusion separately before enabling traffic.

## Scoped source protection

Keep the original split store live for unrelated conversions. Before the
drain, derive two private, canonical inventories from the reviewed scope.

- On the shared split Worker set `PLAN_SOURCE_KV_GROUPS` to the distinct
  lowercase v4 manifest UUIDs in ascending ASCII order, comma separated.
  Set `PLAN_SOURCE_KV_PIN` to the lowercase SHA-256 of those exact UTF-8 bytes.
  Leave `PLAN_KV_LAYOUT` absent there. Signed PUT and DELETE requests for
  those groups are denied even if signed before the update.
- On the server set `PLAN_SOURCE_R2_KEYS` to the distinct lowercase SHA-256
  digests of the UTF-8 logical source keys, sorted and joined as above.
  Set `PLAN_SOURCE_R2_PIN` to the SHA-256 of this list with the same encoding.
  No original key or inventory belongs in client variables or build logs.
  The shared bucket stays unchanged. Confirm uploads, deletes and cleanup
  on unrelated synthetic keys still work before approving the drain.

Pass only the split Worker's two fields as `source` to the private release
diagnostic. Verify `batch.groups`, `batch.objects`, `batch.kvPin` and
`batch.r2Pin` against independently captured source receipts. Compare the
optional layer mode on both servers. Never infer an exclusion from these
checks. Retire direct writers and older deployment URLs separately, wait
for every previously issued PUT to expire (600 seconds for the common
signer), drain pending uploads and media jobs and recheck all object
identities. The storage controller must keep enforcing this exclusion.

## Optional scoped RPC sessions

Set `PLAN_FENCE_SESSION=rpc-session-v1` on both the command Worker and
its private fence service only after all three private enforcers implement
`openInspection()`. Each should return `guardSession(RpcTarget, query =>
this.inspectExclusion(query))` using its own live inspector and the Workers
RPC base class. Do not bind a placeholder or proxy an additional Worker.
Test service invocation and subrequest budgets on the deployed versions.

Within one command, this opens one fence and three guard capabilities.
Only the capabilities are reused. Every check still takes two independent
observations of each guard and checks both primary stores. Failed probes
close the session. Handles are disposed at the end of each request or
scheduled tick. The local test counts openings and observations, without
certifying the actual Workers limits or the presence of the controllers.
