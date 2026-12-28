-- Private primary only, after the D1 write fence and the legacy day ledger.
-- Provide the private authority role only SELECT and INSERT on these tables.
-- No RPC, token, address or credential. Do not truncate on rotation or rollback.
begin;
create table private.plan_notice_grants(
  claim uuid primary key, org uuid not null, site text not null, actor uuid not null,
  reserve text not null, slot text not null, channel text not null check(channel in ('email','push')),
  target text not null, nonce text not null unique, proof jsonb not null, versions jsonb not null,
  unique(org,site,reserve,slot,channel,actor), unique(org,site,reserve,slot,channel,target)
);
create table private.plan_notice_checkouts(
  claim uuid primary key references private.plan_notice_grants, lease jsonb not null
);
create table private.plan_notice_submissions(
  claim uuid primary key references private.plan_notice_checkouts
);
create table private.plan_notice_tickets(
  claim uuid not null references private.plan_notice_checkouts, position integer not null,
  endpoint text not null, ticket text unique, invalid boolean not null,
  primary key(claim,position), check(invalid=(ticket is null))
);
-- A trusted receipt reconciler writes terminal Expo results. Missing receipts
-- never prove device delivery. Only the exact failed endpoint version is blocked.
create table private.plan_notice_receipts(
  ticket text primary key references private.plan_notice_tickets(ticket),
  outcome text not null check(outcome in ('ok','DeviceNotRegistered','failed'))
);
create index plan_notice_ticket_version on private.plan_notice_tickets(endpoint);
revoke all on private.plan_notice_grants,private.plan_notice_checkouts,
  private.plan_notice_submissions,private.plan_notice_tickets,private.plan_notice_receipts
  from public,anon,authenticated,service_role;
commit;
