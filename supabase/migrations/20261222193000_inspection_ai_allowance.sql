-- Display only. The existing conditional upsert is still authoritative at launch.
-- Expose no recordings, identifiers or counter rows to web or mobile clients.
create function public.inspection_ai_remaining(p_organization_id uuid)
returns integer language sql stable security definer set search_path = ''
as $remaining$
  select greatest(0, 3 - coalesce((
    select q.used from private.inspection_quota q
    where q.organization_id = p_organization_id and q.action = 'analyze'
      and q.window_start = date_trunc('day', statement_timestamp(), 'UTC')
  ), 0))
$remaining$;
revoke all on function public.inspection_ai_remaining(uuid) from public, anon, authenticated;
grant execute on function public.inspection_ai_remaining(uuid) to service_role;
notify pgrst, 'reload schema';
