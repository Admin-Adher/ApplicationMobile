// Runs last in d1-fence.mjs, against its disposable PG17 fixture only.
// Use the actual reservation, completion and domain sync functions without
// installing storage, creating real buckets or invoking external services.
import { readFileSync } from 'node:fs';
import { strict as assert } from 'node:assert';
const sql = path => readFileSync(new URL('../../supabase/' + path, import.meta.url), 'utf8');
const registry = sql('migrations/20260810193713_add_private_tenant_media_registry.sql');
const sync = sql('migrations/20260811082302_reconcile_legacy_media_links_before_cutover.sql');
function body(source, from, until) {
  const start = source.indexOf(from), end = source.indexOf(until, start);
  assert.ok(start >= 0 && end > start);
  return source.slice(start, end);
}
const fixture = sql('tests/plan_v3_business_images.sql')
  .replace('-- INSERT LEGACY FUNCTIONS', () => [
    body(registry, 'create or replace function public.server_begin_media_upload', 'create or replace function public.server_get_media_candidates'),
    body(sync, 'create or replace function private.sync_media_resource_links', 'revoke all on function private.sync_media_resource_links'),
  ].join('\n'))
  .replace('-- INSERT MIGRATION', () => sql('migrations/20261228183000_plan_v3_business_images.sql'));
export const businessImageSteps = fixture.split(/^-- next transaction$/m);
