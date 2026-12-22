-- One Cloudflare account serves the entire pilot. Counters are intentionally
-- global, with no user, organization, recording, transcript or plan identifiers.
create table private.inspection_ai_days (
  utc_day date primary key,
  account_total numeric not null default 0,
  measured_at timestamptz,
  external_floor numeric not null default 0
);
create table private.inspection_ai_holds (
  reservation uuid primary key,
  started_at timestamptz not null,
  reserved numeric not null check (reserved > 0),
  consumed numeric check (consumed >= 0),
  settled_at timestamptz,
  check ((consumed is null) = (settled_at is null))
);
create index inspection_ai_holds_started on private.inspection_ai_holds(started_at);
alter table private.inspection_ai_days enable row level security;
alter table private.inspection_ai_holds enable row level security;
revoke all on private.inspection_ai_days, private.inspection_ai_holds from public, anon, authenticated, service_role;

-- The server preauthorizes a bounded worst-case charge before calling Workers
-- AI. A lost response leaves the full hold in place until the UTC day expires.
create function public.inspection_ai_budget(
  p_operation text,
  p_reservation uuid default null,
  p_neurons numeric default null,
  p_account_total numeric default null,
  p_measured_at timestamptz default null
) returns jsonb language plpgsql volatile security definer set search_path = ''
as $budget$
declare
  cap constant numeric := 8000;
  ts timestamptz;
  bucket date;
  midnight timestamptz;
  ledger private.inspection_ai_days%rowtype;
  requested numeric := coalesce(p_neurons, 0);
  spent numeric;
  pending numeric;
  since_snapshot numeric;
  recent numeric;
  measured timestamptz;
  displayed numeric;
  available numeric;
  accepted boolean := true;
begin
  if p_operation is null or p_operation not in ('read','reserve','settle')
    or requested < 0 or requested >= 'Infinity'::numeric
    or (p_operation in ('reserve','settle') and (p_reservation is null or p_neurons is null))
    or (p_operation = 'reserve' and requested = 0)
    or (p_account_total is null) <> (p_measured_at is null)
    or p_account_total < 0 or p_account_total >= 'Infinity'::numeric
  then raise exception 'invalid_inspection_budget_input' using errcode = '22023'; end if;

  -- Serialize the short ledger transaction, never the network call. Taking
  -- the time after the lock also serializes midnight with late settlements.
  lock table private.inspection_ai_holds in share row exclusive mode;
  ts := clock_timestamp();
  bucket := (ts at time zone 'UTC')::date;
  midnight := date_trunc('day', ts, 'UTC');
  insert into private.inspection_ai_days(utc_day) values(bucket) on conflict do nothing;
  select * into strict ledger from private.inspection_ai_days where utc_day = bucket;

  if p_operation = 'settle' then
    update private.inspection_ai_holds set consumed = requested, settled_at = ts
      where reservation = p_reservation and consumed is null;
    accepted := found or exists (
      select 1 from private.inspection_ai_holds where reservation = p_reservation and consumed = requested
    );
  end if;

  -- Accept only monotonic, current-day GraphQL totals. Subtract possible
  -- overlaps before raising the floor for usage outside this ledger. A first
  -- snapshot taken before rollout seeds all earlier usage, including tests.
  if p_measured_at between greatest(midnight, ts - interval '15 minutes') and ts
     and (ledger.measured_at is null or p_measured_at > ledger.measured_at)
     and p_account_total >= ledger.account_total then
    select greatest(ledger.external_floor, p_account_total - coalesce(sum(coalesce(consumed, reserved)),0))
      into ledger.external_floor from private.inspection_ai_holds
      where started_at >= midnight - interval '5 minutes' and started_at <= p_measured_at
        and (settled_at is null or settled_at >= midnight);
    update private.inspection_ai_days set account_total = p_account_total, measured_at = p_measured_at,
      external_floor = ledger.external_floor where utc_day = bucket returning * into ledger;
  end if;

  -- Calls may span midnight. Carry open holds from the last five minutes
  -- (longer than the analysis lease), but never charge yesterday's finished
  -- calls to the new day. A fresh snapshot may overlap the last five minutes
  -- of receipts. Hold that ambiguity temporarily, never for a whole day if
  -- the account snapshot stops refreshing. Unsettled holds stay protected.
  select coalesce(sum(consumed),0),
         coalesce(sum(reserved) filter (where consumed is null),0),
         coalesce(sum(consumed) filter (where started_at > ledger.measured_at),0),
         coalesce(sum(consumed) filter (where settled_at > ts - interval '5 minutes'),0),
         greatest(ledger.measured_at, max(settled_at))
    into spent, pending, since_snapshot, recent, measured
    from private.inspection_ai_holds
    where started_at >= midnight - interval '5 minutes'
      and (settled_at is null or settled_at >= midnight);
  displayed := greatest(ledger.external_floor + spent, ledger.account_total + since_snapshot);
  available := greatest(0, cap - greatest(displayed, ledger.account_total + recent) - pending);

  if p_operation = 'reserve' then
    accepted := false;
    if requested <= available then
      insert into private.inspection_ai_holds(reservation, started_at, reserved)
        values(p_reservation, ts, requested) on conflict do nothing;
      accepted := found;
      if accepted then
        available := available - requested;
        pending := pending + requested;
      end if;
    end if;
  end if;
  return jsonb_build_object(
    'ok', accepted, 'limit', cap, 'used', displayed, 'remaining', available,
    'blocked', available = 0 or (p_operation in ('read','reserve') and not (p_operation = 'reserve' and accepted) and requested > available),
    -- Both a direct Worker usage.neurons receipt and an account snapshot are
    -- measurements. An active reservation only reduces available capacity.
    'measuredAt', measured,
    'estimated', measured is null or pending > 0
  );
end
$budget$;
revoke all on function public.inspection_ai_budget(text,uuid,numeric,numeric,timestamptz)
  from public, anon, authenticated;
grant execute on function public.inspection_ai_budget(text,uuid,numeric,numeric,timestamptz) to service_role;
notify pgrst, 'reload schema';
