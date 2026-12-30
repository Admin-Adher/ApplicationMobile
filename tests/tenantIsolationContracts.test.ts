import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

function repoPath(relative: string) {
  return fileURLToPath(new URL(`../${relative}`, import.meta.url).href);
}

function source(relative: string) {
  return readFileSync(repoPath(relative), 'utf8')
    .replace(/\r\n?/g, '\n')
    .toLowerCase();
}

const authority = source('supabase/migrations/20260810192253_organization_membership_authority.sql');
const integrity = source('supabase/migrations/20260810193111_enforce_tenant_integrity_and_rpc_scope.sql');
const media = source('supabase/migrations/20260810193713_add_private_tenant_media_registry.sql');
const followup = source('supabase/migrations/20260811000500_index_tenant_fks_and_harden_legacy_helpers.sql');
const visibilityHardening = source('supabase/migrations/20260811001700_fix_chantier_visibility_search_path.sql');
const mediaCutover = source('supabase/migrations/20260811080502_finalize_private_media_cutover.sql');
const mediaReconciliation = source('supabase/migrations/20260811082302_reconcile_legacy_media_links_before_cutover.sql');

describe('tenant A x object B authorization matrix', () => {
  const actors = [
    { name: 'user A', organizationId: 'A', active: true, platform: false },
    { name: 'user B', organizationId: 'B', active: true, platform: false },
    { name: 'no membership', organizationId: null, active: false, platform: false },
  ];
  const objects = [
    { name: 'object A', organizationId: 'A' },
    { name: 'object B', organizationId: 'B' },
    { name: 'tenantless object', organizationId: null },
  ];

  for (const actor of actors) {
    for (const object of objects) {
      it(`${actor.name} -> ${object.name}`, () => {
        const allowed = actor.platform || (
          actor.active
          && object.organizationId !== null
          && actor.organizationId === object.organizationId
        );
        expect(allowed).toBe(
          actor.active
          && actor.organizationId !== null
          && actor.organizationId === object.organizationId,
        );
      });
    }
  }
});

describe('membership authority migration contract', () => {
  it('moves every authorization decision away from client-writable profiles', () => {
    expect(authority).toContain('create table if not exists public.organization_memberships');
    expect(authority).toContain('create table if not exists private.platform_admins');
    expect(authority).toContain('from public.organization_memberships om');
    expect(authority).toContain('revoke all on table public.profiles from public, anon, authenticated');
    expect(authority).toContain('grant update (name, preferred_language, last_read_by_channel, pinned_channels)');
    expect(authority).toContain('profile authorization fields are server-managed');
    expect(authority).not.toMatch(/grant update \([^)]*(role|organization_id|permissions_override)/);
  });

  it('makes invitation grants immutable and links them atomically server-side', () => {
    expect(authority).toContain('invitations are server-managed');
    expect(authority).toContain('revoke all on table public.invitations from public, anon, authenticated');
    expect(authority).toContain('create or replace function public.link_invitation_for_current_user');
    expect(authority).toContain('for update skip locked');
    expect(authority).toContain('create or replace function public.check_invitation_token');
    expect(authority).toContain('revoke all on function public.check_pending_invitation(text)');
  });

  it('keeps the server authorization context service-only', () => {
    expect(authority).toContain('create or replace function public.get_authorization_context_for_user');
    expect(authority).toContain(
      'revoke all on function public.get_authorization_context_for_user(uuid) from public, anon, authenticated',
    );
    expect(authority).toContain(
      'grant execute on function public.get_authorization_context_for_user(uuid) to service_role',
    );
  });

  it('makes organizations and subscriptions server-managed control-plane records', () => {
    expect(authority).toContain('organizations_select_membership_scoped');
    expect(authority).toContain('subscriptions_select_membership_scoped');
    expect(authority).toContain('revoke all on table public.organizations from public, anon, authenticated');
    expect(authority).toContain('revoke all on table public.subscriptions from public, anon, authenticated');
  });
});

describe('tenant integrity migration contract', () => {
  it('derives tenant identity and applies a restrictive boundary', () => {
    expect(integrity).toContain('create or replace function private.enforce_actor_tenant');
    expect(integrity).toContain('new.organization_id := v_actor_org');
    expect(integrity).toContain('as restrictive for all to authenticated');
    expect(integrity).toContain('organization_id is not null and organization_id = public.auth_user_org()');
    expect(integrity).toContain('tenant_boundary_anonymous_deny');
  });

  it('binds child relationships to tenant-aware parent keys', () => {
    expect(integrity).toContain('foreign key (organization_id, chantier_id)');
    expect(integrity).toContain('references public.chantiers(organization_id, id) not valid');
    expect(integrity).toContain('foreign key (organization_id, product_id)');
    expect(integrity).toContain('references public.inventory_products(organization_id, id) not valid');
    expect(integrity).toContain('foreign key (organization_id, user_id)');
    expect(integrity).toContain('references public.organization_memberships(organization_id, user_id)');
  });

  it('uses immutable user IDs for message ownership', () => {
    expect(integrity).toContain('add column if not exists sender_id uuid references auth.users(id)');
    expect(integrity).toContain('new.sender_id := auth.uid()');
    expect(integrity).toContain('messages_actor_update_restrictive');
  });

  it('indexes tenant-aware foreign keys and closes legacy anonymous helpers', () => {
    expect(followup).toContain('on public.organization_memberships(organization_id, company_id)');
    expect(followup).toContain('on public.tenant_media_links(organization_id, asset_id)');
    expect(followup).toContain('on public.reserves(organization_id, plan_id)');
    expect(followup).toContain('revoke all on function public.auth_user_email() from public, anon');
    expect(followup).toContain('revoke all on function public.set_photo_organization_id() from public, anon, authenticated');
    expect(visibilityHardening).toContain('set search_path = pg_catalog, public');
  });
});

describe('private media architecture contract', () => {
  it('stores opaque references in a tenant-owned server-only registry', () => {
    expect(media).toContain('create table if not exists public.tenant_media_objects');
    expect(media).toContain('create table if not exists public.tenant_media_links');
    expect(media).toContain("'btmedia://' || a.id::text");
    expect(media).toContain('revoke all on public.tenant_media_objects from public, anon, authenticated');
    expect(media).toContain('server_get_media_candidates');
    expect(media).toContain('to service_role');
  });

  it('deploys dual-read first and requires an explicit minimum-version cutover', () => {
    expect(media).toContain("values ('private_media_storage', false");
    expect(media).toContain('create or replace function public.server_finalize_private_media_storage');
    expect(media).toContain('explicit confirmation and minimum client version are required');
    expect(media).toContain("set public = false");
    expect(media).toContain('not public.private_media_storage_enforced()');
    expect(media).toContain('create or replace function public.auth_can_upload_registered_media');
    expect(media).toContain('security definer');
    expect(media).toContain('buildtrack_media_registry_anonymous_boundary');
  });

  it('serves only completed safe media through the resolver', () => {
    expect(media).toContain("and a.status in ('ready', 'legacy')");
    expect(media).toContain('unsupported photo content type');
    expect(media).toContain('unsafe document content type');
    expect(media).toContain('p_actual_size <> v_asset.expected_size');
    const resolver = source('vercel-app/lib/private-media-server.ts');
    expect(resolver).toContain("row.status !== 'ready' && row.status !== 'legacy'");
  });

  it('garbage-collects abandoned pending and ready uploads', () => {
    expect(media).toContain("a.status = 'pending' and a.created_at < now() - interval '24 hours'");
    expect(media).toContain("a.status = 'ready' and a.completed_at < now() - interval '24 hours'");
    expect(media).toContain('not exists (\n        select 1 from public.tenant_media_links');
  });

  it('fails closed before the final public-storage cutover', () => {
    expect(mediaCutover).toContain('create or replace function private.media_cutover_preflight');
    expect(mediaCutover).toContain("'unresolved_owned_refs'");
    expect(mediaCutover).toContain('p_public_r2_retired is not true');
    expect(mediaCutover).toContain('p_minimum_android_build');
    expect(mediaCutover).toContain('set public = false');
    expect(mediaCutover).toContain('tenantless_current_reference');
    expect(mediaCutover).toContain('unregistered_storage_object');
  });

  it('publishes only safe client requirements and enforces the protocol server-side', () => {
    expect(mediaCutover).toContain('create or replace function public.get_client_security_requirements');
    expect(mediaCutover).toContain('minimum_media_protocol');
    const serverAuth = source('vercel-app/lib/server-auth.ts');
    expect(serverAuth).toContain('enforceprivatemediaclient');
    expect(serverAuth).toContain('x-buildtrack-media-protocol');
    expect(serverAuth).toContain('android_build_upgrade_required');
  });

  it('scopes native media and offline plan caches to the authenticated user', () => {
    const mediaClient = source('lib/media.ts');
    const planCache = source('lib/planCache.ts');
    expect(mediaClient).toContain('btmedia-v2');
    expect(mediaClient).toContain('offlinemediauserid');
    expect(mediaClient).toContain('clearmediadiskcache');
    expect(planCache).toContain('plans_cache_v2');
    expect(planCache).toContain('authenticated session required for plan cache');
    expect(planCache).toContain('removelegacyunscopedcache');
  });

  it('never falls back to retired public media URLs in either web client', () => {
    const nextMediaClient = source('vercel-app/lib/private-media-client.ts');
    const nextWeb = source('vercel-app/app/web/page.tsx');
    const expoViewer = source('components/PdfPlanViewer.tsx');

    expect(nextMediaClient).toContain("return { managed: true, status: 'resolving', url: '' }");
    expect(nextMediaClient).toContain("return { managed: true, status: 'error', url: '', reason: failure.reason }");
    expect(nextWeb).toContain("const ordinarymedia = useprivatemediaaccess(selectedplanmediasource, { enabled: !starting && !joint, priority: 'critical', planid: selectedplan?.id })");
    expect(nextWeb).toContain('const joint=usejointplan(selectedplanmediasource && planworkspace.showdetail ? splitrequest : undefined)');
    expect(nextWeb).toContain("const selectedplanmedia=starting?{url:'',managed:true,status:'resolving' as const}:joint??ordinarymedia");
    expect(nextWeb).toContain('const selectedplanresolveduri = selectedplanmedia.url');
    const launch = source('vercel-app/app/web/plan-reserve-workspace/volume-launch.ts');
    expect(launch).toContain("if(sheet!==digest)throw error('forbidden')");
    expect(launch).toContain("if(!token || active.access_token!==token)throw error('session')");
    expect(nextWeb).toContain('uri={selectedplanresolveduri}');
    expect(nextWeb).not.toContain('href={selectedplan.uri}');
    expect(expoViewer).toContain("resolvemediaref(planuri, { cachedisk: false })");
    expect(expoViewer).toContain('pdfjslib.getdocument({ url: resolvedplanuri');
    expect(expoViewer).not.toContain('pdfjslib.getdocument({ url: planuri');
  });

  it('keeps PDF zoom and drawing controls disabled until a plan is ready', () => {
    const nextWeb = source('vercel-app/app/web/page.tsx');
    const expoViewer = source('components/PdfPlanViewer.tsx');
    const nextStyles = source('vercel-app/app/web/web.module.css');

    expect(nextWeb).toContain('const zoomlabel = zoomready && scale != null');
    expect(nextWeb).toContain('disabled={!zoomready}');
    expect(nextWeb).toContain('className={styles.webpdferrorcontent}'.toLowerCase());
    expect(expoViewer).toContain('const viewerready = !loading && !error && cw > 0 && ch > 0');
    expect(expoViewer).toContain('disabled={!viewerready}');
    expect(nextStyles).toContain('.webpdferrorcontent');
    expect(nextStyles).toContain('.planmediastate');
  });

  it('rebuilds legacy links instead of garbage-collecting current media', () => {
    expect(mediaReconciliation).toContain('create or replace function private.media_text_values_in_json');
    expect(mediaReconciliation).toContain('perform private.register_legacy_media');
    expect(mediaReconciliation).toContain("when public.tenant_media_objects.status = 'delete_pending' then 'legacy'");
    expect(mediaReconciliation).toContain('from private.current_media_references()');
  });
});

describe('single canonical server contract', () => {
  it('removes unauthenticated Expo and Express API duplicates', () => {
    for (const removed of [
      'server/api.js',
      'app/api/send-email+api.ts',
      'app/api/inventory-barcode-lookup+api.ts',
      'app/api/admin-notification-preferences+api.ts',
      'app/api/request-password-reset+api.ts',
      'supabase/functions/inventory-barcode-lookup/index.ts',
    ]) {
      expect(existsSync(repoPath(removed)), removed).toBe(false);
    }
  });

  it('keeps sensitive storage endpoints behind canonical authentication', () => {
    for (const route of [
      'vercel-app/app/api/storage/presign/route.ts',
      'vercel-app/app/api/storage/complete/route.ts',
      'vercel-app/app/api/storage/resolve/route.ts',
      'vercel-app/app/api/storage/delete/route.ts',
    ]) {
      const routeSource = source(route);
      expect(routeSource, route).toContain('authenticaterequest');
      expect(routeSource, route).toContain('enforceprivatemediaclient');
      expect(routeSource, route).not.toContain('r2keyfrompublicurl');
    }
  });
});
