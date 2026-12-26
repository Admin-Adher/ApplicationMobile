import { strict as assert } from 'node:assert';
import { it } from 'vitest';
import { createAuthScopedLoadGuard } from '../vercel-app/lib/auth-load-guard';
import { foregroundRead } from '../vercel-app/lib/plan-read-priority';
import { createWorkspaceReadQueue } from '../vercel-app/lib/progressive-workspace-load';
import { createWorkspaceVisibleSync, lostVisibleRows } from '../vercel-app/lib/workspace-visible-sync';
import { isVisibleReadDenied } from '../lib/visibleSync';

const me = { id: 'me', role: 'sous_traitant', organization_id: 'org', company_id: 'alpha' };
const options = { order: 'created_at' };
const no = async () => { throw Error('unexpected network call'); };
const done = () => undefined;
function guard() {
  const auth = createAuthScopedLoadGuard();
  auth.setAuthenticatedUser(me.id);
  return auth;
}
function result(kind: string, items: unknown[]) {
  return { data: { kind, owner: 'me', org: 'org', items, count: items.length }, error: null };
}
function item(id: string, chantier_id: string, deleted_at: string | null = null) {
  return [id, '1', { id, organization_id: 'org', chantier_id, deleted_at }];
}

it('revalidates both lists, keeps chantier IDs and reserve trash, drops hidden and deleted plans', async () => {
  const auth = guard();
  let requests = 0, progress = 0;
  const sync = createWorkspaceVisibleSync(true, async params => {
    requests++;
    assert.equal(params.p_org, 'org');
    assert.equal(params.p_owner, 'me');
    if (requests <= 2) {
      assert.deepEqual(Object.keys(params.p_known), []);
      return result(params.p_kind, [item('a','ch1'), item('b','ch2'), item('c','ch1','today')]);
    }
    assert.deepEqual({ ...params.p_known }, { a: '1', b: '1', c: '1' });
    return result(params.p_kind, [item('d','ch3'), ['a','1',null], ['c','1',null]]);
  });
  const read = (table: string) => sync.read(table, { ...me }, me.id, auth.begin(me.id), options, no, () => progress++);
  assert.deepEqual(await read('site_plans'), [item('a','ch1')[2],item('b','ch2')[2]]);
  assert.deepEqual((await read('reserves')).map(row => row.id), ['a','b','c']);
  assert.deepEqual(await read('site_plans'), [item('d','ch3')[2],item('a','ch1')[2]]);
  assert.deepEqual((await read('reserves')).map(row => row.id), ['d','a','c']);
  assert.equal(requests, 4);
  assert.equal(progress, 4);
});

it('limits the RPC to the exact portal query and keeps support organisation scoping unchanged', async () => {
  const lease = guard().begin(me.id);
  const sync = createWorkspaceVisibleSync(true, no);
  const full = async () => [{ id: 'paged' }];
  for (const opts of [{ ...options, limit: 50 }, { ...options, chantier: 'a' }, { ...options, scoped: false },
    { ...options, orgId: 'other' }, { ...options, ascending: true }, { order: 'name' }]) {
    assert.deepEqual(await sync.read('reserves', me, me.id, lease, opts, full, done), await full());
  }
  for (const profile of [{ ...me, role: 'super_admin' }, { ...me, organization_id: null }]) {
    assert.deepEqual(await sync.read('site_plans', profile, me.id, lease, options, full, done), await full());
  }
  assert.deepEqual(await sync.read('messages', me, me.id, lease, options, full, done), await full());
  const disabled = createWorkspaceVisibleSync(false, no);
  assert.deepEqual(await disabled.read('reserves', me, me.id, lease, options, full, done), await full());
});

it('invalidates revisions on company change, sign-out or access denial, including a rejected session', async () => {
  const auth = guard();
  let calls = 0;
  const sync = createWorkspaceVisibleSync(true, async p => {
    if (++calls === 3) return { data: null, error: { code: '42501' }, status: 403 };
    assert.deepEqual(Object.keys(p.p_known), []);
    return result(p.p_kind, [item('p','c')]);
  });
  const read = (company_id: string) => sync.read('site_plans', { ...me, company_id } as typeof me,
    me.id, auth.begin(me.id), options, no, done);
  await read('alpha');
  await read('beta');
  await assert.rejects(read('beta'), isVisibleReadDenied);
  await read('beta');
  sync.reset();
  await read('beta');
  const stale = auth.begin(me.id);
  auth.setAuthenticatedUser(null);
  await assert.rejects(sync.read('site_plans', me, me.id, stale, options, no, done), { name: 'AbortError' });
  assert.equal(calls, 5);
});

it('keeps bounded page fallback on missing migration, never doubles reads on overload', async () => {
  const auth = guard();
  let fullCount = 0, calls = 0;
  const sync = createWorkspaceVisibleSync(true, async p => {
    calls++;
    return p.p_kind === 'reserves'
      ? { data: null, error: { code: 'PGRST202' }, status: 404 }
      : { data: null, error: { code: '57014' }, status: 504 };
  });
  const read = (table: string) => sync.read(table, me, me.id, auth.begin(me.id), options,
    async () => { fullCount++; return [{ id: 'paged' }]; }, done);
  assert.deepEqual(await read('reserves'), [{ id: 'paged' }]);
  await read('reserves');
  await assert.rejects(read('site_plans'), { status: 504 });
  assert.equal(calls, 2);
  assert.equal(fullCount, 2);
});

it('aborts the actual list request when a new workspace load takes over', async () => {
  const auth = guard();
  let aborted = false;
  const sync = createWorkspaceVisibleSync(true, async (p, signal) => {
    signal.addEventListener('abort', () => { aborted = true; });
    auth.begin(me.id);
    return result(p.p_kind, [item('old','c')]);
  });
  await assert.rejects(sync.read('reserves', me, me.id, auth.begin(me.id), options, no, done), { name: 'AbortError' });
  assert.ok(aborted);
});

it('lets one real transfer continue alongside the reader, even when plans are ready', async () => {
  let release!: () => void;
  const drawing = foregroundRead(() => new Promise<void>(resolve => { release = resolve; }));
  try {
    const queue = createWorkspaceReadQueue(() => 10, 4, true, true);
    let running = 0, max = 0;
    const pending = ['reserves','site_plans','companies'].map(table => queue.run(table, async () => {
      max = Math.max(max, ++running);
      await Promise.resolve();
      running--;
      return table;
    }));
    await Promise.resolve();
    assert.equal(running, 1);
    assert.deepEqual(await Promise.all(pending), ['reserves','site_plans','companies']);
    assert.equal(max, 1);
  } finally { release(); await drawing; }
});

it('orders local invalidation after older writes, independently of other failed tables', async () => {
  const sync = createWorkspaceVisibleSync(true, no);
  const old = [{ id: 'a' }, { id: 'b' }];
  assert.equal(lostVisibleRows(old, [old[1], old[0]]), false);
  assert.equal(lostVisibleRows(old, [{ id: 'c' }, old[0]]), true);
  let release!: () => void;
  let stored: unknown;
  const slow = new Promise<void>(resolve => { release = resolve; });
  const put = sync.store(async () => { await slow; stored = old; });
  const clear = sync.store(async () => { stored = undefined; });
  const read = sync.store(async () => stored);
  release();
  await Promise.all([put, clear]);
  assert.equal(await read, undefined);
  await assert.rejects(sync.store(no));
  assert.equal(await sync.store(async () => 'ok'), 'ok');
});
