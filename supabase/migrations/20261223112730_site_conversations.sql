-- Only the authenticated BuildTrack API calls the RPC after verifying current
-- membership, project visibility and rollout. No direct end-user grants.
set local lock_timeout = '4s';
set local statement_timeout = '40s';

-- An isolated non-API schema avoids exposing any other private objects.
create schema buildtrack_history;
revoke all on schema buildtrack_history from public, anon, authenticated, service_role;
create table buildtrack_history.site_threads (
  owner_id uuid not null references auth.users(id) on delete cascade,
  organization_id uuid not null,
  chantier_id text not null,
  id uuid not null default gen_random_uuid(),
  title text not null check (char_length(btrim(title)) between 1 and 100),
  origin text not null check (origin in ('summary','chat','focus')),
  context jsonb not null check (jsonb_typeof(context) = 'object'
    and (context - 'brief' - 'focus') = '{}' and octet_length(context::text) <= 40000),
  version int not null default 1 check (version > 0),
  updated_at timestamptz not null default clock_timestamp(),
  primary key (owner_id,organization_id,chantier_id,id),
  foreign key (organization_id,chantier_id) references public.chantiers(organization_id,id) on delete cascade
);
create index site_threads_recent on buildtrack_history.site_threads(owner_id,organization_id,chantier_id,updated_at desc,id desc);
create index site_threads_project on buildtrack_history.site_threads(organization_id,chantier_id);

create table buildtrack_history.site_turns (
  owner_id uuid not null,
  organization_id uuid not null,
  chantier_id text not null,
  thread_id uuid not null,
  seq int not null check (seq > 0),
  request_id uuid not null,
  turn jsonb not null check ((
    jsonb_typeof(turn)='object' and (turn - 'question' - 'result')='{}'
    and jsonb_typeof(turn->'question')='string' and char_length(btrim(turn->>'question')) between 1 and 4000
    and jsonb_typeof(turn->'result')='object'
    and ((turn->'result') - 'text' - 'mode' - 'sources' - 'warning')='{}'
    and jsonb_typeof(turn#>'{result,text}')='string' and char_length(btrim(turn#>>'{result,text}')) between 1 and 7500
    and turn#>>'{result,mode}' in ('rules','model') and jsonb_typeof(turn#>'{result,sources}')='array'
    and octet_length(turn::text) <= 100000) is true),
  primary key (owner_id,organization_id,chantier_id,thread_id,seq),
  unique (owner_id,organization_id,chantier_id,request_id),
  foreign key (owner_id,organization_id,chantier_id,thread_id)
    references buildtrack_history.site_threads(owner_id,organization_id,chantier_id,id) on delete cascade
);

-- No text, titles or thread IDs survive deletion. Keep only the initial
-- request key, so retrying the creation request cannot restore a deleted chat.
create table buildtrack_history.site_deleted_requests (
  owner_id uuid not null references auth.users(id) on delete cascade,
  organization_id uuid not null,
  chantier_id text not null,
  request_id uuid not null,
  primary key (owner_id,organization_id,chantier_id,request_id),
  foreign key (organization_id,chantier_id) references public.chantiers(organization_id,id) on delete cascade
);
create index site_deleted_requests_project on buildtrack_history.site_deleted_requests(organization_id,chantier_id);
alter table buildtrack_history.site_threads enable row level security;
alter table buildtrack_history.site_turns enable row level security;
alter table buildtrack_history.site_deleted_requests enable row level security;
revoke all on buildtrack_history.site_threads, buildtrack_history.site_turns, buildtrack_history.site_deleted_requests
  from public, anon, authenticated, service_role;
grant usage on schema buildtrack_history to service_role;
grant select,insert,delete,update (version,updated_at) on buildtrack_history.site_threads to service_role;
grant select,insert on buildtrack_history.site_turns, buildtrack_history.site_deleted_requests to service_role;

create function public.site_conversations(p_owner uuid,p_org uuid,p_site text,p_input jsonb)
returns jsonb language plpgsql volatile security invoker set search_path = ''
as $chat$
declare
  op text := p_input->>'action';
  tid uuid;
  rid uuid;
  expected int;
  cursor_seq int;
  start_at int;
  h buildtrack_history.site_threads%rowtype;
  entry buildtrack_history.site_turns%rowtype;
  info jsonb;
  page jsonb;
  older boolean;
  missing constant jsonb := '{"code":"MISSING"}';
  invalid constant jsonb := '{"code":"INVALID"}';
  conflict constant jsonb := '{"code":"CONFLICT"}';
begin
  if p_owner is null or p_org is null or nullif(btrim(p_site),'') is null
    or op is null or op not in ('list','read','delete','append','lookup') then return invalid; end if;
  if op = 'list' then
    start_at := coalesce((p_input->>'offset')::int,0);
    if start_at < 0 then return invalid; end if;
    select coalesce(jsonb_agg(to_jsonb(row_data) order by row_data."updatedAt" desc,row_data.id desc),'[]') into page
      from (
        select id, title, origin, version, updated_at as "updatedAt" from buildtrack_history.site_threads
        where (owner_id,organization_id,chantier_id)=(p_owner,p_org,p_site)
        order by updated_at desc,id desc limit 26 offset start_at
      ) row_data;
    return jsonb_build_object('items',page - 25,'more',jsonb_array_length(page)>25);
  end if;

  tid := (p_input->>'id')::uuid;
  if op in ('append','delete') then
    expected := (p_input->>'version')::int;
    if expected is null or expected < 0 or (tid is null) <> (expected = 0) then return invalid; end if;
    -- Serialize only this account/site's short writes, including the first
    -- insert when no row exists yet. The model runs outside this transaction.
    perform pg_advisory_xact_lock(hashtextextended('site_chat:'||p_owner||':'||p_org||':'||p_site,0));
  end if;

  if op in ('append','lookup') then
    rid := (p_input->>'requestId')::uuid;
    if rid is null then return invalid; end if;
    if exists (select 1 from buildtrack_history.site_deleted_requests
      where (owner_id,organization_id,chantier_id,request_id)=(p_owner,p_org,p_site,rid)) then
      return missing;
    end if;
    select * into entry from buildtrack_history.site_turns
      where (owner_id,organization_id,chantier_id,request_id)=(p_owner,p_org,p_site,rid);
    if found then
      if op='append' and (entry.seq <> expected+1 or (tid is not null and tid<>entry.thread_id)
          or entry.turn->>'question' is distinct from p_input#>>'{turn,question}') then return conflict; end if;
      tid := entry.thread_id;
    elsif op = 'lookup' then return '{}'; end if;
  end if;

  if tid is not null then
    select * into h from buildtrack_history.site_threads
      where (owner_id,organization_id,chantier_id,id)=(p_owner,p_org,p_site,tid) for share;
    if not found then return missing; end if;
    if entry.request_id is null and expected is not null and h.version <> expected then return conflict; end if;
  elsif op <> 'append' then return invalid; end if;

  if op='delete' then
    insert into buildtrack_history.site_deleted_requests(owner_id,organization_id,chantier_id,request_id)
      select owner_id,organization_id,chantier_id,request_id from buildtrack_history.site_turns
      where (owner_id,organization_id,chantier_id,thread_id,seq)=(p_owner,p_org,p_site,tid,1);
    delete from buildtrack_history.site_threads where (owner_id,organization_id,chantier_id,id)=(p_owner,p_org,p_site,tid);
    return '{"deleted":true}';
  end if;

  if op='append' and entry.request_id is null then
    if tid is null then
      insert into buildtrack_history.site_threads(owner_id,organization_id,chantier_id,title,origin,context)
      values(p_owner,p_org,p_site,p_input->>'title',p_input->>'origin',p_input->'context') returning * into h;
    else
      update buildtrack_history.site_threads set version=version+1,updated_at=clock_timestamp()
        where (owner_id,organization_id,chantier_id,id)=(p_owner,p_org,p_site,tid) returning * into h;
    end if;
    insert into buildtrack_history.site_turns(owner_id,organization_id,chantier_id,thread_id,seq,request_id,turn)
      values(p_owner,p_org,p_site,h.id,h.version,rid,p_input->'turn') returning * into entry;
  end if;
  info := jsonb_build_object('id',h.id,'title',h.title,'origin',h.origin,'version',h.version,'updatedAt',h.updated_at);
  if op='read' then
    cursor_seq := coalesce((p_input->>'before')::int,h.version+1);
    if cursor_seq <= 0 then return invalid; end if;
    select coalesce(jsonb_agg(turn order by seq),'[]'),coalesce(min(seq)>1,false) into page,older
      from (
        select seq,turn from buildtrack_history.site_turns
        where (owner_id,organization_id,chantier_id,thread_id)=(p_owner,p_org,p_site,tid)
          and seq<cursor_seq order by seq desc limit 20
      ) recent;
    return jsonb_build_object('thread',info,'context',h.context,'turns',page,'older',older);
  end if;
  return jsonb_build_object('thread',info,'turn',entry.turn);
exception
  when invalid_text_representation or numeric_value_out_of_range or not_null_violation or check_violation then
    return invalid;
  when foreign_key_violation then return missing;
  when unique_violation then return conflict;
end
$chat$;
revoke all on function public.site_conversations(uuid,uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.site_conversations(uuid,uuid,text,jsonb) to service_role;
notify pgrst, 'reload schema';
