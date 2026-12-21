-- Keep each plan pin stable across edits, trash/restore, filters, and exports.
-- Run as one transaction. The old clients can still omit plan_number.
set local lock_timeout = '4s';
set local statement_timeout = '40s';

create table private.reserve_plan_counters (
  organization_id uuid not null,
  plan_id text not null,
  last_number integer not null check (last_number >= 0),
  primary key (organization_id, plan_id),
  foreign key (organization_id, plan_id) references public.site_plans(organization_id, id) on delete cascade
);
create table private.reserve_plan_assignments (
  organization_id uuid not null,
  plan_id text not null,
  reserve_id text,
  plan_number integer not null check (plan_number > 0),
  primary key (organization_id, plan_id, plan_number),
  unique (organization_id, plan_id, reserve_id),
  foreign key (organization_id, plan_id) references private.reserve_plan_counters(organization_id, plan_id) on delete cascade,
  foreign key (organization_id, reserve_id) references public.reserves(organization_id, id)
    on delete set null (reserve_id) deferrable initially deferred
);
create index reserve_plan_assignments_reserve_idx on private.reserve_plan_assignments (organization_id, reserve_id);
alter table private.reserve_plan_counters enable row level security;
alter table private.reserve_plan_assignments enable row level security;
revoke all on private.reserve_plan_counters, private.reserve_plan_assignments from public, anon, authenticated, service_role;

alter table public.reserves add column plan_number integer;

-- Preserve visible numbers first. The approved historical plan had all of
-- its pins visible in the reference report. Verify its complete original
-- sequence before allowing the backfill, even if statuses have changed.
do $reference$
declare
  original text;
begin
  select encode(sha256(convert_to(string_agg(id, '|' order by created_at collate "C", id collate "C"),'UTF8')),'hex')
    into original from public.reserves where plan_id='17791907331953n6rac';
  if exists (select 1 from public.site_plans where id='17791907331953n6rac') and
     original is distinct from 'ac638fe69331bb39de61b4a82c7a4922c93ea5ddb40ffc5bef2d518760151e11' then
    raise exception 'Plan membership or order changed since reviewed snapshot. Reconcile before migrating.';
  end if;
end
$reference$;

-- No business edit or media change. Keep tenant, integrity and audit checks
-- active. The DDL lock covers this transaction and all trigger restoration.
do $seed$
begin
  if (select count(*) from pg_catalog.pg_trigger
      where tgrelid = 'public.reserves'::regclass
        and tgname in ('trg_bump_reserve_version', 'sync_media_resource_links')
        and tgenabled = 'O') <> 2 then
    raise exception 'Unexpected reserve triggers, review the backfill';
  end if;
  perform set_config('app.audit_reason', 'assign_permanent_plan_numbers', true);
  alter table public.reserves disable trigger trg_bump_reserve_version;
  alter table public.reserves disable trigger sync_media_resource_links;
  with numbered as (
    select r.id, row_number() over (
      partition by r.organization_id, r.plan_id
      order by case
        when r.plan_id='17791907331953n6rac' then 0
        when r.deleted_at is not null then 3
        when r.archived_at is not null then 2
        when r.status='closed' then 1
        else 0 end,
        r.created_at collate "C" nulls first, r.id collate "C"
    )::integer as num
    from public.reserves r where r.plan_id is not null
  )
  update public.reserves r set plan_number = n.num from numbered n where r.id=n.id;
  alter table public.reserves enable trigger sync_media_resource_links;
  alter table public.reserves enable trigger trg_bump_reserve_version;
end
$seed$;

alter table public.reserves add constraint reserves_plan_number_valid
  check ((plan_id is null and plan_number is null) or
         (plan_id is not null and organization_id is not null and plan_number is not null and plan_number > 0));
create unique index reserves_plan_number_unique on public.reserves(organization_id, plan_id, plan_number)
  where plan_id is not null;
comment on column public.reserves.plan_number is 'Server-assigned permanent pin within a plan. Not a display rank.';

insert into private.reserve_plan_counters (organization_id, plan_id, last_number)
select organization_id, plan_id, max(plan_number) from public.reserves
where plan_id is not null group by organization_id, plan_id;
insert into private.reserve_plan_assignments (organization_id, plan_id, reserve_id, plan_number)
select organization_id, plan_id, id, plan_number from public.reserves where plan_id is not null;

create function private.assign_reserve_plan_number() returns trigger
language plpgsql security definer set search_path = ''
as $assign$
declare
  previous_number integer;
  prior_high integer := 0;
  assigned integer;
begin
  if new.plan_id is null then
    new.plan_number := null;
    return new;
  end if;
  if tg_op = 'UPDATE' then
    if new.plan_id is not distinct from old.plan_id and new.organization_id is not distinct from old.organization_id then
      new.plan_number := old.plan_number;
      return new;
    end if;
    -- The built-in revision migration moves active rows in unspecified order.
    -- Carry numbers across a direct revision without filling holes.
    if new.organization_id = old.organization_id and old.plan_id is not null and exists (
      select 1 from public.site_plans p
      where p.organization_id=new.organization_id and p.id=new.plan_id and p.parent_plan_id=old.plan_id
    ) then
      previous_number := old.plan_number;
      select last_number into prior_high from private.reserve_plan_counters
        where organization_id=old.organization_id and plan_id=old.plan_id;
    end if;
  end if;

  -- One row lock serializes allocations on the same plan, including the
  -- first one. Neither a hard delete nor a move decrements the counter.
  insert into private.reserve_plan_counters as c (organization_id, plan_id, last_number)
    values (new.organization_id, new.plan_id, coalesce(prior_high,0))
    on conflict (organization_id, plan_id) do update
      set last_number = greatest(c.last_number, excluded.last_number);
  select a.plan_number into assigned from private.reserve_plan_assignments a
    where a.organization_id=new.organization_id and a.plan_id=new.plan_id and a.reserve_id=new.id;
  if not found then
    if previous_number is not null and not exists (
      select 1 from private.reserve_plan_assignments a where a.organization_id=new.organization_id
      and a.plan_id=new.plan_id and a.plan_number=previous_number
    ) then
      assigned := previous_number;
    else
      update private.reserve_plan_counters set last_number = last_number + 1
        where organization_id=new.organization_id and plan_id=new.plan_id
        returning last_number into assigned;
    end if;
    insert into private.reserve_plan_assignments (organization_id, plan_id, reserve_id, plan_number)
      values (new.organization_id, new.plan_id, new.id, assigned);
  end if;
  new.plan_number := assigned;
  return new;
end
$assign$;
revoke all on function private.assign_reserve_plan_number() from public, anon, authenticated, service_role;

-- Alphabetically after the existing organization assignment trigger.
create trigger zz_assign_reserve_plan_number before insert or update on public.reserves
  for each row execute function private.assign_reserve_plan_number();
notify pgrst, 'reload schema';
