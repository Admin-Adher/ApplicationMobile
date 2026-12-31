-- Submit the whole batch in one call (one implicit PostgreSQL transaction).
-- This compares authorization decisions assuming a verified identity and
-- web media protocol 1. It neither creates sessions nor reads user secrets.
-- No document data, user identifiers or media references leave the block.
-- *_d1, *_added and *_removed show a hypothetical strict same-organization
-- policy. *_effective also models the existing path for out-of-scope reads,
-- including platform access to a different organization. No denial, failed
-- session, or malformed grant becomes a reason to retry through that path.
-- *_legacy_only counts cases needing original resolution, NOT extra grants.
-- A zero candidate count is a refusal. Review any nonzero unresolved counts
-- separately before making a claim about a shared or unrelated attachment.
-- This matrix concerns entitlements, not the availability of the file itself.
SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY;
SET LOCAL statement_timeout = '12s';
SET LOCAL lock_timeout = '500ms';
SET LOCAL search_path = pg_catalog;
SET LOCAL jit = off;
SET LOCAL row_security = on;

DO $audit$
DECLARE
  prior_role text := current_setting('role');
  prior_claims text := current_setting('request.jwt.claims', true);
  prior_sub text := current_setting('request.jwt.claim.sub', true);
  results jsonb := '[]'::jsonb;
  inventory jsonb;
  flags jsonb;
  a record;
  user_n integer;
  plan_n integer;
  rls_plans text[];
  rls_sites text[];
  caller_org uuid;
  caller_role text;
  totals jsonb;
BEGIN
  IF current_setting('transaction_read_only') <> 'on'
     OR current_setting('transaction_isolation') <> 'repeatable read'
     OR NOT has_table_privilege('auth.users', 'SELECT')
     OR NOT pg_has_role('authenticated','MEMBER') THEN
    RAISE EXCEPTION 'Need read-only repeatable-read access and authenticated role';
  END IF;
  SELECT count(*) INTO user_n FROM (SELECT 1 FROM auth.users LIMIT 129) u;
  SELECT count(*) INTO plan_n FROM (SELECT 1 FROM public.site_plans LIMIT 129) p;
  IF user_n NOT BETWEEN 1 AND 128 OR plan_n NOT BETWEEN 1 AND 128 THEN
    RAISE EXCEPTION 'Account or plan inventory outside audit bounds';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.organization_memberships m
    WHERE m.status = 'active'
    GROUP BY m.user_id,m.is_primary,m.updated_at HAVING count(*) > 1
  ) THEN
    -- The registry omits created_at when resolving ties. Do not guess.
    RAISE EXCEPTION 'Ambiguous registry membership order';
  END IF;
  SELECT public.server_get_private_media_storage_status()::jsonb INTO flags;
  IF jsonb_typeof(flags->'enabled') IS DISTINCT FROM 'boolean'
     OR ((flags->>'enabled')::boolean AND
         coalesce((flags#>>'{details,minimum_media_protocol}')::numeric,1) > 1) THEN
    RAISE EXCEPTION 'Current web media gate is unavailable or closed';
  END IF;
  -- Match the registry's three supported reference forms once across the
  -- complete inventory. PDF requires a single unfiltered direct link in
  -- the actor's registry. A 3D resolver first filters to this exact plan.
  WITH sheets AS MATERIALIZED (
    SELECT p.id,p.organization_id AS org,p.chantier_id AS site,
      p.file_type = 'pdf' AS pdf,
      p.file_type IN ('pdf','image') AND p.deleted_at IS NULL
        AND p.file_deleted_at IS NULL AND p.replaced_by_plan_id IS NULL
        AND p.is_latest_revision IS NOT FALSE AND nullif(p.uri,'') IS NOT NULL AS live,
      EXISTS (SELECT 1 FROM public.chantiers c
        WHERE c.organization_id=p.organization_id AND c.id=p.chantier_id
          AND c.deleted_at IS NULL) AS site_active,
      EXISTS (SELECT 1 FROM public.inspection_projects i
        WHERE i.organization_id=p.organization_id AND i.chantier_id=p.chantier_id
          AND i.enabled IS TRUE) AS enabled,
      p.uri AS ref,split_part(p.uri,'?',1) AS path,
      regexp_replace(split_part(p.uri,'?',1),'^/?(photos|documents)/','','i') AS obj
    FROM public.site_plans p
  ), matches AS MATERIALIZED (
    SELECT p.id,m.id AS asset,m.organization_id=p.org AS local_org,
      m.organization_id=p.org AND l.resource_type='site_plans' AND l.resource_id=p.id
        AND m.status IN ('ready','legacy') AND nullif(m.object_key,'') IS NOT NULL
        AND CASE WHEN p.ref LIKE 'btmedia://%' THEN p.ref='btmedia://'||m.id::text
                 ELSE p.path=m.legacy_url OR p.obj=m.object_key END AS exact,
      m.provider='r2' AND l.organization_id=p.org AS r2,
      EXISTS (SELECT 1 FROM private.plan_preparation j
        JOIN private.plan_preparation_sources src
          ON (j.org,j.site,j.plan,j.asset,j.source)=(src.org,src.site,src.plan,src.asset,src.source)
        WHERE j.org=p.org AND j.site=p.site AND j.plan=p.id AND j.asset=m.id
          AND j.version=1 AND j.payload IS NOT NULL AND j.r2_manifest->>'store'='kv'
          AND j.source->>'ref'=p.ref AND j.source->>'key'=m.object_key) AS prepared
    FROM sheets p
    JOIN public.tenant_media_objects m ON m.status IN ('pending','ready','legacy')
      AND (p.ref='btmedia://'||m.id::text OR p.path=m.legacy_url OR p.obj=m.object_key)
    LEFT JOIN public.tenant_media_links l ON l.asset_id=m.id
  ), counts AS (
    SELECT id, count(*) AS all_n, count(*) FILTER (WHERE local_org) AS org_n,
           count(DISTINCT asset) FILTER (WHERE exact) AS exact_n,
           count(DISTINCT asset) FILTER (WHERE exact AND r2) AS r2_n,
           bool_or(exact AND r2 AND prepared) AS prepared
    FROM matches GROUP BY id
  )
  SELECT jsonb_agg(jsonb_build_object(
    'id',p.id,'org',p.org,'site',p.site,'pdf',p.pdf,'live',p.live,
    'site_active',p.site_active,'enabled',p.enabled,'hint',p.id ~ '^[a-zA-Z0-9_-]{1,128}$',
    'clean_ref',coalesce(strpos(p.ref,'?')=0,false),'prepared',coalesce(c.prepared,false),
    'org_n',coalesce(c.org_n,0),'all_n',coalesce(c.all_n,0),
    'exact_n',coalesce(c.exact_n,0),'r2_n',coalesce(c.r2_n,0)
  )) INTO inventory FROM sheets p LEFT JOIN counts c USING(id);
  IF jsonb_array_length(inventory) IS DISTINCT FROM plan_n THEN
    RAISE EXCEPTION 'Incomplete plan inventory';
  END IF;

  FOR a IN
    SELECT u.id, m.organization_id AS new_org, m.status='active' AS new_active,
      (pa.user_id IS NOT NULL) AS platform,
      CASE WHEN pa.user_id IS NOT NULL THEN 'super_admin'
           ELSE coalesce(m.role,'no_membership') END AS new_role,
      ctx.organization_id AS old_org,ctx.membership_status='active' AS old_active,
      ctx.is_platform_admin AS old_platform,ctx.role AS old_role
    FROM auth.users u
    LEFT JOIN LATERAL (
      SELECT x.organization_id,x.status,x.role
      FROM public.organization_memberships x WHERE x.user_id=u.id AND x.status='active'
      ORDER BY x.is_primary DESC,x.updated_at DESC,x.created_at DESC LIMIT 1
    ) m ON true
    LEFT JOIN private.platform_admins pa ON pa.user_id=u.id AND pa.status='active'
    LEFT JOIN LATERAL public.get_authorization_context_for_user(u.id) ctx ON true
  LOOP
    PERFORM set_config('request.jwt.claim.sub',a.id::text,true);
    PERFORM set_config('request.jwt.claims',
      jsonb_build_object('sub',a.id,'role','authenticated','aud','authenticated')::text,true);
    SET LOCAL ROLE authenticated;
    IF auth.uid() IS DISTINCT FROM a.id OR current_user <> 'authenticated'
      OR NOT row_security_active('public.site_plans'::regclass)
      OR NOT row_security_active('public.chantiers'::regclass) THEN
      RAISE EXCEPTION 'Caller RLS simulation unavailable';
    END IF;
    SELECT public.auth_user_org(),public.auth_user_role() INTO caller_org,caller_role;
    SELECT coalesce(array_agg(p.id::text),'{}'::text[]) INTO rls_plans FROM public.site_plans p;
    SELECT coalesce(array_agg(c.id::text),'{}'::text[]) INTO rls_sites FROM public.chantiers c
      WHERE c.organization_id=caller_org AND c.deleted_at IS NULL;
    PERFORM set_config('role',prior_role,true);
    PERFORM set_config('request.jwt.claim.sub',coalesce(prior_sub,''),true);
    PERFORM set_config('request.jwt.claims',coalesce(prior_claims,''),true);

    WITH scope AS (
      SELECT p.*,
        CASE WHEN a.platform THEN p.all_n ELSE p.org_n END AS link_n,
        (a.new_active AND p.org=a.new_org) IS TRUE AS same_member,
        p.pdf AND p.hint AND p.exact_n=1 AND p.r2_n=1
          AND CASE WHEN a.platform THEN p.all_n ELSE p.org_n END=1 AS direct,
        p.live AND p.site_active AND p.enabled AND p.exact_n=1 AND p.r2_n=1 AS model,
        (a.old_active OR a.old_platform) AND (p.org=a.old_org OR a.old_platform)
          AND p.id=ANY(rls_plans) AS old_pdf_access,
        a.new_active AND p.org=a.new_org AND a.new_role <> 'magasinier' AS new_pdf_access
      FROM jsonb_to_recordset(inventory) p(id text, org uuid, site text, pdf boolean, live boolean,
        site_active boolean,enabled boolean,hint boolean,org_n int,all_n int,exact_n int,r2_n int,
        clean_ref boolean,prepared boolean)
    ), decisions AS (
      SELECT s.*,
        (direct AND old_pdf_access) IS TRUE AS prev_pdf,
        (direct AND new_pdf_access) IS TRUE AS next_pdf,
        (model AND a.old_active AND org=a.old_org AND org=caller_org
          AND a.old_role IN ('admin','super_admin','conducteur','chef_equipe')
          AND id=ANY(rls_plans) AND site=ANY(rls_sites)) IS TRUE AS prev_model,
        (model AND a.new_active AND org=a.new_org
          AND a.new_role IN ('admin','super_admin','conducteur','chef_equipe')) IS TRUE AS next_model
      FROM scope s
    ), routes AS (
      SELECT d.*,
        -- The independent rule must agree with RLS for eligible rows, even
        -- if one side would deny access. Do not select the route by outcome.
        direct AND same_member AND clean_ref AS pdf_route,
        model AND same_member AND clean_ref AND prepared AS model_route
      FROM decisions d
    ), effective AS (
      SELECT r.*,
        CASE WHEN pdf_route THEN next_pdf ELSE prev_pdf END AS resolved_pdf,
        CASE WHEN model_route THEN next_model ELSE prev_model END AS resolved_model
      FROM routes r
    )
    SELECT jsonb_build_object(
      'role_name',a.new_role,
      'authority_diff',(a.new_org IS DISTINCT FROM a.old_org
         OR a.new_org IS DISTINCT FROM caller_org
         OR a.new_role IS DISTINCT FROM coalesce(a.old_role,'no_membership')
         OR a.new_role IS DISTINCT FROM coalesce(caller_role,'no_membership')
         OR a.platform IS DISTINCT FROM coalesce(a.old_platform,false))::int,
      'pairs',count(*),
      'pdf_old',count(*) FILTER (WHERE prev_pdf),
      'pdf_d1',count(*) FILTER (WHERE next_pdf),
      'pdf_added',count(*) FILTER (WHERE next_pdf AND NOT prev_pdf),
      'pdf_removed',count(*) FILTER (WHERE prev_pdf AND NOT next_pdf),
      'pdf_old_noncurrent',count(*) FILTER (WHERE prev_pdf AND NOT live),
      'pdf_legacy_only',count(*) FILTER (WHERE pdf AND NOT direct AND old_pdf_access),
      'pdf_no_link',count(*) FILTER (WHERE pdf AND NOT direct AND old_pdf_access AND link_n=0),
      'pdf_unresolved',count(*) FILTER (WHERE pdf AND NOT direct AND old_pdf_access AND link_n>0),
      'pdf_platform_cross_org',count(*) FILTER (WHERE prev_pdf AND a.platform AND org IS DISTINCT FROM a.new_org),
      'pdf_query_ref',count(*) FILTER (WHERE prev_pdf AND same_member AND NOT clean_ref),
      'pdf_routed_d1',count(*) FILTER (WHERE pdf_route AND next_pdf),
      'pdf_kept_legacy',count(*) FILTER (WHERE NOT pdf_route AND prev_pdf),
      'pdf_effective',count(*) FILTER (WHERE resolved_pdf),
      'pdf_effective_added',count(*) FILTER (WHERE resolved_pdf AND NOT prev_pdf),
      'pdf_effective_removed',count(*) FILTER (WHERE prev_pdf AND NOT resolved_pdf),
      'model_old',count(*) FILTER (WHERE prev_model),
      'model_d1',count(*) FILTER (WHERE next_model),
      'model_added',count(*) FILTER (WHERE next_model AND NOT prev_model),
      'model_removed',count(*) FILTER (WHERE prev_model AND NOT next_model),
      'model_routed_d1',count(*) FILTER (WHERE model_route AND next_model),
      'model_kept_legacy',count(*) FILTER (WHERE NOT model_route AND prev_model),
      'model_unprepared',count(*) FILTER (WHERE prev_model AND NOT prepared),
      'model_effective',count(*) FILTER (WHERE resolved_model),
      'model_effective_added',count(*) FILTER (WHERE resolved_model AND NOT prev_model),
      'model_effective_removed',count(*) FILTER (WHERE prev_model AND NOT resolved_model),
      'model_legacy_only',count(*) FILTER (WHERE live AND site_active AND enabled AND NOT model
        AND old_pdf_access AND a.old_active AND a.old_role IN ('admin','super_admin','conducteur','chef_equipe'))
    ) INTO totals FROM effective;
    results := results || jsonb_build_array(totals);
  END LOOP;
  IF jsonb_array_length(results) IS DISTINCT FROM user_n THEN
    RAISE EXCEPTION 'Incomplete account inventory';
  END IF;
  PERFORM set_config('buildtrack.parity_counts',results::text,true);
END;
$audit$;

SELECT role_name,count(*) AS accounts,sum(pairs) AS pairs,sum(authority_diff) AS authority_diff,
  sum(pdf_old) AS pdf_old,sum(pdf_d1) AS pdf_d1,sum(pdf_added) AS pdf_added,
  sum(pdf_removed) AS pdf_removed,sum(pdf_old_noncurrent) AS pdf_old_noncurrent,
  sum(pdf_legacy_only) AS pdf_legacy_only,sum(pdf_platform_cross_org) AS pdf_platform_cross_org,
  sum(pdf_no_link) AS pdf_no_link,sum(pdf_unresolved) AS pdf_unresolved,sum(pdf_query_ref) AS pdf_query_ref,
  sum(pdf_routed_d1) AS pdf_routed_d1,sum(pdf_kept_legacy) AS pdf_kept_legacy,
  sum(pdf_effective) AS pdf_effective,sum(pdf_effective_added) AS pdf_effective_added,
  sum(pdf_effective_removed) AS pdf_effective_removed,
  sum(model_old) AS model_old,sum(model_d1) AS model_d1,sum(model_added) AS model_added,
  sum(model_removed) AS model_removed,sum(model_legacy_only) AS model_legacy_only,
  sum(model_routed_d1) AS model_routed_d1,sum(model_kept_legacy) AS model_kept_legacy,
  sum(model_unprepared) AS model_unprepared,sum(model_effective) AS model_effective,
  sum(model_effective_added) AS model_effective_added,sum(model_effective_removed) AS model_effective_removed
FROM jsonb_to_recordset(current_setting('buildtrack.parity_counts')::jsonb) r(
  role_name text,pairs int,authority_diff int,pdf_old int,pdf_d1 int,pdf_added int,pdf_removed int,
  pdf_old_noncurrent int,pdf_legacy_only int,pdf_platform_cross_org int,model_old int,model_d1 int,
  pdf_no_link int,pdf_unresolved int,pdf_query_ref int,pdf_routed_d1 int,pdf_kept_legacy int,
  pdf_effective int,pdf_effective_added int,pdf_effective_removed int,model_added int,
  model_removed int,model_legacy_only int,model_routed_d1 int,model_kept_legacy int,
  model_unprepared int,model_effective int,model_effective_added int,model_effective_removed int)
GROUP BY role_name ORDER BY role_name;
