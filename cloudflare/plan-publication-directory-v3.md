# Publication for preapproved accounts

This optional server-only directory lets a D1 publisher rebuild views for
approved colleagues who have no current session. A publication proof
cannot open a view, authorize an edit, authenticate a device or send a
notification. Each actual caller still needs a verified bearer, a live
primary session and the matching D1 grant.

## Database boundary

The migration `20261228143000_plan_v3_publication.sql` depends on the D1
authority migration. Install it atomically during a deployment freeze.
It creates an empty private approvals table with RLS and no policies, an
immutability trigger and a restricted read function. It creates no login
and grants no rights. Existing application functions, roles, tables and
policies stay unchanged.

The optional binding `PLAN_PUBLICATION_ACCOUNTS` must use a separate
PostgreSQL primary connection with a dedicated login. Its only required
application rights are schema usage on `private` and execution of
`private.plan_v3_publication_directory(uuid,text,uuid,text)`. Provisioning
and review are separate from installation. Check the actual server
identity through any pooler. Shared application logins, privileged roles,
roles with other role memberships and replicas are refused. Disable query
caching for this connection. Keep its credentials out of app bundles.

The function runs as its owner with an empty search path. The reader has
no need for direct table privileges. The owner must be able to read the
specific account records and existing authority checks. This is a fixed
privileged query scoped to the login and the entire approved baseline.
It does not evaluate app RLS as an absent user or set any claims. The
existing authority stamp also checks catalog state and private bucket
settings. There is no project, document, session or token lookup.

## Approvals and deadlines

Before enabling directory mode, an independent operator must verify the
organization, site, baseline, reader identity, actor, company, role,
role version, exact override object and absolute UTC deadline of each
approval. The database supplies the approval time and accepts only a
finite later deadline. There is no automatic enrollment or extension.
Each baseline and actor can be approved once. Revocation is permanent.
Quarantine the generation and drain publishers before changing approvals.
Replacement approvals require a new baseline. A revoked, expired,
missing, extra or mismatched entry stops the whole publication.

The database checks the currently fenced D1 baseline, authority stamp,
approval guards, confirmed account, active unambiguous membership,
matching profile and absence of active platform administration. The
seven effective plan permissions use the three supported roles and
explicit boolean overrides. The four helper functions are pinned by body,
language, stability, security mode and exact configuration. Only
`auth_is_platform_admin()` has two accepted definitions. The original SQL
function uses an empty search path. The reviewed PL/pgSQL wrapper returns
the same predicate with the empty search path followed by
`plan_cache_mode=force_generic_plan`. Both require `STABLE SECURITY DEFINER`.
Mixing definitions or settings fails closed. Switching between them on a
fenced installation still invalidates the existing authority stamp.

The adapter consumes a fresh read-only repeatable-read transaction for
each claim check. It binds the exact organization, site, baseline and
nonce, rejects extra fields, and returns all principals in admission order.
The proof expires at the earlier of the original approval deadline and
60 seconds from the start of resolution. The caller owns nonce uniqueness
and rechecks the full snapshot before activation. A projection has its own
deadline bounded by its configured lifetime, baseline, approvals, grants
and fence. A fresh proof cannot extend any of those independent limits.

## Local checks

Run `node --test cloudflare/plan-publication-directory-v3.node.mjs` with
Node 24. To also run the PostgreSQL test, set `PLAN_TEST_PG_BIN` to an
absolute directory containing local `postgres` and `initdb` binaries as
an unprivileged user. The test creates a temporary single-user cluster
with external connections rejected. It uses synthetic accounts, a
minimal authority fixture and the original permission function bodies.
It does not check deployed role privileges, pooler identity, the real
authority stamp or Cloudflare bindings. Verify those in isolation before
enabling directory mode or routing application traffic.
