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

const revision = '123/456/(0,1)';
const pilot = { organizationId: 'org', getSession: async () => ({ access_token: 'signed', user: { id: 'me' } }) };
const triple = (id: string, deleted: string | null = null) => [id, revision, item(id, 'ch1', deleted)[2]];
async function withPlanFetch(request: typeof fetch, run: () => Promise<void>) {
  const saved = globalThis.fetch;
  globalThis.fetch = request;
  try { await run(); } finally { globalThis.fetch = saved; }
}

it('routes both exact pilot lists through the same-origin API with the current session and separate revision maps', async () => {
  const auth = guard();
  let requests = 0, sessions = 0, progress = 0;
  const sync = createWorkspaceVisibleSync(false, no, {
    organizationId: 'org',
    getSession: async () => ({ access_token: 'fresh-' + (++sessions), user: { id: 'me' } }),
  });
  const read = (table: string) => sync.read(table, me, me.id, auth.begin(me.id), options, no, () => progress++);
  await withPlanFetch(async (url, init) => {
    requests++;
    assert.equal(url, '/api/plan-sync');
    assert.equal(init?.method, 'POST');
    assert.equal(init?.mode, 'same-origin');
    assert.equal(init?.redirect, 'error');
    assert.equal(init?.cache, 'no-store');
    assert.equal(init?.credentials, 'omit');
    const headers = new Headers(init?.headers);
    assert.equal(headers.get('Authorization'), 'Bearer fresh-' + requests);
    assert.equal(headers.get('content-type'), 'application/json');
    assert.equal(headers.get('x-buildtrack-client'), 'web');
    assert.equal(headers.get('x-buildtrack-client-version'), 'web-current');
    assert.equal(headers.get('x-buildtrack-media-protocol'), '1');
    const kind = requests % 2 ? 'reserves' : 'site_plans';
    assert.deepEqual(JSON.parse(String(init?.body)), {
      p_org: 'org', p_owner: me.id, p_kind: kind,
      p_known: requests <= 2 ? {} : { [kind]: revision, trash: revision },
    });
    const items = requests <= 2 ? [triple(kind), triple('trash', 'today')] : [[kind, revision, null]];
    return Response.json(result(kind, items).data);
  }, async () => {
    assert.deepEqual((await read('reserves')).map(x => x.id), ['reserves', 'trash']);
    assert.deepEqual((await read('site_plans')).map(x => x.id), ['site_plans']);
    assert.deepEqual((await read('reserves')).map(x => x.id), ['reserves']);
    assert.deepEqual((await read('site_plans')).map(x => x.id), ['site_plans']);
  });
  assert.equal(requests, 4);
  assert.equal(sessions, requests);
  assert.equal(progress, requests);
});

it('leaves other workspaces, support accounts, differently scoped lists and unrelated tables alone', async () => {
  const lease = guard().begin(me.id);
  const full = async () => [{ id: 'legacy' }];
  const sync = createWorkspaceVisibleSync(false, no, { organizationId: 'org', getSession: no });
  assert.ok(sync.delegates(me));
  for (const profile of [{ ...me, role: 'super_admin' }, { ...me, organization_id: null },
    { ...me, organization_id: 'ORG' }, { ...me, organization_id: 'other' }]) {
    assert.equal(sync.delegates(profile), false);
    assert.deepEqual(await sync.read('reserves', profile, me.id, lease, options, full, done), await full());
  }
  for (const organizationId of [undefined, '', '*', ' org']) {
    assert.equal(createWorkspaceVisibleSync(false, no, { organizationId, getSession: no }).delegates(me), false);
  }
  assert.deepEqual(await sync.read('tasks', me, me.id, lease, options, full, done), await full());
  for (const extra of [{ limit: 1 }, { ascending: true }, { scoped: false }, { orgId: 'other' }]) {
    assert.deepEqual(await sync.read('site_plans', me, me.id, lease, { ...options, ...extra }, full, done), await full());
  }
  const v2 = createWorkspaceVisibleSync(true, async p => result(p.p_kind, [item('old','ch1')]),
    { organizationId: 'other', getSession: no });
  assert.deepEqual(await v2.read('reserves', me, me.id, lease, options, no, done), [item('old','ch1')[2]]);
});

it('never retries the RPC or pages SQL on delegated errors, malformed lists or unknown revisions', async () => {
  const auth = guard();
  let sql = 0, updates = 0, posts = 0;
  const legacy = async () => { sql++; return result('reserves', []); };
  const full = async () => { sql++; return []; };
  const good = result('reserves', [triple('r')]).data;
  const responses = [
    ...[401, 403, 404, 426, 500, 503].map(status => () => Response.json({ code: 'PGRST202' }, { status })),
    () => { throw new TypeError('offline'); }, () => new Response('<html>unavailable</html>'),
    () => Response.json(null), () => Response.json({ fallback: true }),
    () => Response.json({ ...good, count: 2 }), () => Response.json({ ...good, org: 'other' }),
    () => Response.json({ ...good, owner: 'other' }), () => Response.json({ ...good, kind: 'site_plans' }),
    () => Response.json(result('reserves', [['r', revision, null]]).data),
    () => Response.json(result('reserves', [triple('r'), triple('r')]).data),
    () => Response.json(result('reserves', [['r','bad',triple('r')[2]]]).data),
    () => Response.json(result('reserves', [['r',revision,triple('another')[2]]]).data),
  ];
  for (const reply of responses) {
    const sync = createWorkspaceVisibleSync(true, legacy, pilot);
    await withPlanFetch(async () => { posts++; return reply(); }, async () => {
      await assert.rejects(sync.read('reserves', me, me.id, auth.begin(me.id), options, full, () => updates++));
    });
  }
  assert.equal(sql, 0);
  assert.equal(updates, 0);
  assert.equal(posts, responses.length);
});

it('blocks missing, anonymous or switched sessions and aborts in-flight delegated reads on sign-out', async () => {
  const auth = guard();
  let posts = 0;
  await withPlanFetch(async () => { posts++; return Response.json({}); }, async () => {
    for (const session of [null, { access_token: '', user: { id: 'me' } },
      { access_token: 'signed', user: { id: 'me', is_anonymous: true } },
      { access_token: 'another', user: { id: 'other' } }]) {
      const sync = createWorkspaceVisibleSync(false, no, { ...pilot, getSession: async () => session });
      await assert.rejects(sync.read('site_plans', me, me.id, auth.begin(me.id), options, no, done), isVisibleReadDenied);
    }
    const sync = createWorkspaceVisibleSync(false, no, {
      ...pilot, getSession: async () => { auth.begin(me.id); return pilot.getSession(); },
    });
    await assert.rejects(sync.read('site_plans', me, me.id, auth.begin(me.id), options, no, done), { name: 'AbortError' });
  });
  assert.equal(posts, 0);
  let aborted = false;
  const sync = createWorkspaceVisibleSync(false, no, pilot);
  await withPlanFetch(async (_, init) => {
    init?.signal?.addEventListener('abort', () => { aborted = true; });
    auth.setAuthenticatedUser(null);
    return Response.json(result('site_plans', [triple('late')]).data);
  }, async () => {
    await assert.rejects(sync.read('site_plans', me, me.id, auth.begin(me.id), options, no, done), { name: 'AbortError' });
  });
  assert.equal(aborted, true);
});

it('a web denial discards previous revisions before a later online refresh', async () => {
  const auth = guard();
  const sync = createWorkspaceVisibleSync(true, no, pilot);
  let requests = 0;
  const read = () => sync.read('reserves', me, me.id, auth.begin(me.id), options, no, done);
  await withPlanFetch(async (_, init) => {
    requests++;
    const known = JSON.parse(String(init?.body)).p_known;
    assert.deepEqual(known, requests === 2 ? { old: revision } : {});
    if (requests === 2) return Response.json({}, { status: 403 });
    return Response.json(result('reserves', requests === 1 ? [triple('old')] : []).data);
  }, async () => {
    await read();
    await assert.rejects(read(), isVisibleReadDenied);
    assert.deepEqual(await read(), []);
  });
  assert.equal(requests, 3);
});
