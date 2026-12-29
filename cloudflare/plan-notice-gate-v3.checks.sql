-- Only after the dedicated fixture and both real private ledger migrations.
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
