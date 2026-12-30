-- Private verifier only. Apply atomically after plan-journal-api-v3 while
-- parked. Preserve the single existing signature and its exact grants.
-- No additional function, login, enrollment, publication or command body.
set local lock_timeout='400ms';
do $$ begin
  perform from private.plan_v3_fence
    where singleton and org is null and drain_org is null for update nowait;
  if not found or exists(select from private.plan_v3_journal_scopes)
    then raise exception 'PLAN_JOURNAL_BUSY' using errcode='55000'; end if;
  perform from private.plan_v3_authority
    where singleton and org is null and d1_baseline is null for update nowait;
  if not found then raise exception 'PLAN_JOURNAL_BUSY' using errcode='55000'; end if;
  if to_regprocedure('plan_journal_api_v3.plan_v3_journal_project(uuid,text,uuid,text,uuid,text,text,bigint,text,uuid,text)') is null
    then raise exception 'PLAN_JOURNAL_PREREQUISITE' using errcode='55000'; end if;
end $$;

-- $1..$9 always identify the entire reservation, including its nonce.
-- Only (NULL, 'inspect-v1:' || fresh challenge) may request observation.
-- Only (generation UUID, digest hex) may confirm the projection.
-- Use a separate autocommit statement per observation. Never hold a
-- database lock throughout independent replay or mirror verification.
create or replace function plan_journal_api_v3.plan_v3_journal_project(
  uuid,text,uuid,text,uuid,text,text,bigint,text,uuid,text
) returns jsonb language plpgsql volatile security definer
  set search_path='' set lock_timeout='300ms' as $$
declare
  o private.plan_v3_journal_operations%rowtype;
  p private.plan_v3_journal_projections%rowtype;
  challenge text;
  receipt jsonb;
begin
  if $10 is null then
    if $11 is null or $11 !~ '^inspect-v1:[0-9a-f]{32}$'
      then raise exception 'PLAN_JOURNAL_DENIED' using errcode='55000'; end if;
    challenge:=right($11,32);
    perform private.plan_v3_journal_lock($1,$2,$3,'project',challenge);
    select * into o from private.plan_v3_journal_operations
      where (org,site,epoch,operation,actor,kind,request_hash,expected_revision,nonce)
        =($1,$2,$3,$4,$5,$6,$7,$8,$9);
    if not found then raise exception 'PLAN_JOURNAL_DENIED' using errcode='55000'; end if;
    select * into p from private.plan_v3_journal_projections
      where (org,site,epoch)=($1,$2,$3) order by revision desc limit 1;
    if not found or p.revision<>o.expected_revision or
      private.plan_v3_journal_actor($1,$2,$3,$5,$6) is not true
    then raise exception 'PLAN_JOURNAL_DENIED' using errcode='55000'; end if;
    return jsonb_build_object(
      'grant',jsonb_build_object('org',o.org,'site',o.site,'epoch',o.epoch,'operation',o.operation,
        'actor',o.actor,'kind',o.kind,'requestHash',o.request_hash,'expectedRevision',o.expected_revision::text,
        'nonce',o.nonce),
      'previous',p.generation,'priorDigest',p.digest,'challenge',challenge,
      'observedAt',floor(extract(epoch from clock_timestamp())*1000)::bigint);
  end if;
  -- The internal call authenticates the projection login, checks the
  -- fence, locks the scope and verifies the grant and immutable sequence.
  -- Recheck actor access inside the same transaction. An invalid actor
  -- aborts the transaction including its pending insert.
  receipt:=private.plan_v3_journal_project($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11);
  if private.plan_v3_journal_actor($1,$2,$3,$5,$6) is not true
  then raise exception 'PLAN_JOURNAL_DENIED' using errcode='55000'; end if;
  return receipt;
end $$;
revoke all on function plan_journal_api_v3.plan_v3_journal_project(
  uuid,text,uuid,text,uuid,text,text,bigint,text,uuid,text)
  from public,anon,authenticated,service_role;
