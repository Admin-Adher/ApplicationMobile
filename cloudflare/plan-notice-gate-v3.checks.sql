-- Only after the dedicated fixture and both real private ledger migrations.
-- node-postgres submits this entire file in one request. Preserve the actors
-- used by the following contention checks before rolling back test history.
begin;
do $$
declare
  a uuid:='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  b uuid:='bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
  o uuid:='00000000-0000-0000-0000-000000000001';
  c uuid:=gen_random_uuid(); second_claim uuid:=gen_random_uuid();
  s text:='day/'||to_char(clock_timestamp() at time zone 'UTC','YYYY-MM-DD');
  r text;
begin
  foreach r in array array['anon','authenticated','service_role'] loop
    if has_table_privilege(r,'private.plan_notice_epochs','SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
      or has_table_privilege(r,'private.plan_notice_contact_slots','SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
      or has_function_privilege(r,'private.plan_notice_actor_epoch(uuid)','EXECUTE')
      or has_function_privilege(r,'private.plan_notice_daily_holds(uuid,text,date)','EXECUTE')
    then raise exception 'Notice permission leaked'; end if;
  end loop;
  -- The log survives even if no update reached the reservation. Include
  -- the unconfirmed channel once despite two different provider records.
  insert into public.email_notification_log(notification_type,event_key,reserve_id) values
    ('reserve-overdue',substring(s from 5),'unplaced'),
    ('reserve-overdue-escalation',substring(s from 5),'unplaced');
  update private.plan_v3_fence set org=o,site='site' where singleton;
  if (select count(*) from private.plan_notice_daily_holds(o,'site',substring(s from 5)::date) h
      where h.reserve='unplaced' and h.channel='email' and h.slot=s)<>1
    then raise exception 'Missing or repeated historical hold'; end if;
  begin
    perform * from private.plan_notice_daily_holds(o,'other',substring(s from 5)::date);
    raise exception 'Wrong scope';
  exception when sqlstate '55000' then null;
  end;
  update private.plan_v3_fence set org=null,site=null where singleton;
  begin
    perform private.plan_notice_actor_epoch(a);
    raise exception 'Unenrolled recipient';
  exception when sqlstate '55000' then null;
  end;
  insert into private.plan_notice_epochs(actor) values(a),(b);
  begin
    alter table public.email_optouts disable trigger bt_notice_invalidate;
    perform private.plan_notice_actor_epoch(a);
    raise exception 'Unmonitored withdrawal';
  exception when sqlstate '55000' then null;
  end;
  insert into private.plan_notice_grants values(
    c,o,'site',a,'pin',s,'push','a','nonce1','{"destinations":2}','["v1","v2"]',
    private.plan_notice_actor_epoch(a),jsonb_build_array(repeat('e',64),repeat('f',64)));
  begin
    -- Different actor and different set, but the same second device.
    insert into private.plan_notice_grants values(
      second_claim,o,'site',b,'pin',s,'push','b','nonce2','{"destinations":2}','["v3","v4"]',
      private.plan_notice_actor_epoch(b),jsonb_build_array(repeat('d',64),repeat('e',64)));
    raise exception 'Overlapping physical destination';
  exception when unique_violation then null;
  end;
  if (select count(*) from private.plan_notice_contact_slots)<>2
    or exists(select from private.plan_notice_grants where claim=second_claim)
    then raise exception 'Partial admission'; end if;
  insert into private.plan_notice_checkouts values(c,'{}');
  update public.notification_preferences set push_enabled=false where user_id=a;
  update public.notification_preferences set push_enabled=true where user_id=a;
  if private.plan_notice_actor_epoch(a)<>3 or private.plan_notice_actor_epoch(b)<>1
    then raise exception 'Wrong revocation scope'; end if;
  begin
    insert into private.plan_notice_submissions values(c);
    raise exception 'Consent ABA';
  exception when sqlstate '55000' then null;
  end;
  insert into private.plan_notice_grants values(
    second_claim,o,'site',b,'other',s,'email','b','nonce3','{"destinations":1}','["v5"]',
    private.plan_notice_actor_epoch(b),jsonb_build_array(repeat('d',64)));
  insert into public.email_optouts(email) values('revoked@example.invalid');
  delete from public.email_optouts where email='revoked@example.invalid';
  begin
    insert into private.plan_notice_checkouts values(second_claim,'{}');
    raise exception 'Restored opt-out bypassed grant invalidation';
  exception when sqlstate '55000' then null;
  end;
  insert into public.push_tokens values(a,true);
  update public.push_tokens set user_id=b where user_id=a;
  delete from public.push_tokens where user_id=b;
  truncate public.web_push_subscriptions;
  if private.plan_notice_actor_epoch(a)<>8 or private.plan_notice_actor_epoch(b)<>6
    then raise exception 'Endpoint transfer or truncate lost'; end if;
end $$;
commit;

-- Three synthetic discrepancies: two counters behind the provider log
-- and one missing counter. Neither side of the cutover may replay them.
begin;
set local datestyle='ISO, YMD';
do $$
declare
  o uuid:='00000000-0000-0000-0000-000000000001';
  d date:=(clock_timestamp() at time zone 'UTC')::date;
  stamp text:=to_char(d,'YYYY-MM-DD');
  r text;
begin
  insert into public.reserves(id,organization_id,chantier_id,status,deadline)
    select id,o,'site','open','2000-01-02'
    from (values ('late-a'),('late-b'),('missing'),('past'),('ambiguous'),
                 ('moved'),('future'),('undated'),('invalid-marker')) ids(id);
  update public.reserves set overdue_last_notified_date=d-2 where id in ('late-a','late-b','past');
  update public.reserves set overdue_push_last_notified_date=d where id='late-b';
  update public.reserves set overdue_last_notified_date='-infinity' where id='invalid-marker';
  insert into public.email_notification_log(notification_type,recipient_email,event_key,reserve_id) values
    ('reserve-overdue','test@example.invalid',stamp,'late-a'),
    ('reserve-overdue-escalation','test@example.invalid',stamp,'late-b'),
    ('reserve-overdue','other@example.invalid',stamp,'late-b'),
    ('reserve-overdue','test@example.invalid',stamp,'missing'),
    ('reserve-overdue','test@example.invalid',to_char(d-1,'YYYY-MM-DD'),'past'),
    ('reserve-overdue','test@example.invalid','2000-02-31','ambiguous'),
    ('reserve-overdue','test@example.invalid',null,'undated'),
    ('reserve-overdue','test@example.invalid',to_char(d+1,'YYYY-MM-DD'),'future'),
    ('reserve-overdue','test@example.invalid',stamp,'elsewhere'),
    ('reserve-created','test@example.invalid',stamp,'past');
  insert into private.plan_v3_legacy_days(org,site,reserve_id,utc_day,channel,destination)
    values(o,'previous','moved',d,'push',sha256(''::bytea));
  foreach r in array array['late-a','late-b','missing'] loop
    if public.server_claim_legacy_reminder(o,'site',r,1,d,'email','TEST@example.invalid')
      then raise exception 'Legacy replay admitted for %',r; end if;
  end loop;
  begin
    if not public.server_claim_legacy_reminder(o,'site','past',1,d,'email','TEST@example.invalid')
      then raise exception 'Previous day incorrectly suppressed'; end if;
    raise exception using errcode='ZX001';
  exception when sqlstate 'ZX001' then null;
  end;
  update private.plan_v3_fence set org=o,site='site' where singleton;
  perform set_config('DateStyle','SQL, DMY',true);
  foreach r in array array['late-a','late-b','missing','ambiguous','future','undated','invalid-marker'] loop
    if (select count(*) from private.plan_notice_daily_holds(o,'site',d) h
          where h.reserve=r and h.channel='email' and h.slot='day/'||stamp)<>1
      then raise exception 'Missing or duplicate hold for %',r; end if;
  end loop;
  if (select count(*) from private.plan_notice_daily_holds(o,'site',d) h
        where h.reserve in ('late-b','moved') and h.channel='push')<>2
    or exists(select from private.plan_notice_daily_holds(o,'site',d) h
        where h.reserve in ('elsewhere','past') or h.reserve='ambiguous' and h.channel='push')
    or exists(select from private.plan_v3_legacy_days where reserve_id in ('late-a','late-b','missing'))
    or exists(select from public.reserves where id='missing' and overdue_last_notified_date is not null)
  then raise exception 'Historical scope, channel, calendar or immutability lost'; end if;
end $$;
rollback;
