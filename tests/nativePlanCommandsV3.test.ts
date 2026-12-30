import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { createPlanIntent, editPlanIntent, planCommandBody, type PlanDraft, type PlanIntent } from '../lib/nativePlanFormsV3';
import type { Reserve } from '../constants/types';
import { toReserve } from '../lib/mappers';
import { afterEach, beforeEach, it, vi } from 'vitest';
import {
  blockedNativePlanMutation, legacyReserveMutation, nativePlanWriteScopeV3, nativePlanWritesV3,
  sendNativePlanCommand, planCommandPending, linkedOrUnknownPhoto,
  validNativePlanCommand, type NativePlanCommand,
} from '../lib/nativePlanCommandsV3';

const mock = vi.hoisted(() => ({
  platform: { OS: 'android' }, session: vi.fn(), post: vi.fn<typeof fetch>(),
}));
vi.mock('react-native', () => ({ Platform: mock.platform }));
vi.mock('../lib/supabaseRest', () => ({ getSupabaseAuthenticatedSession: mock.session }));
vi.mock('../lib/clientVersion', () => ({
  privateMediaClientHeaders: () => ({ 'X-BuildTrack-Client': mock.platform.OS, 'X-BuildTrack-Build': '1348' }),
}));

const org = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const actor = { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', role: 'admin', name: 'Test', organizationId: org };
const session = { accessToken: 'test-token', userId: actor.id };
const reserve = 'pin';
const site = 'pilot-site';
const operation = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const event = {
  id: 'event-1', reserve_id: reserve, actor_id: actor.id, actor_name: actor.name,
  from_status: 'open', to_status: 'closed', occurred_at: '2026-01-03T00:00:00.000Z',
  closed_by: actor.name, closed_at: '2026-01-03',
  history_entry: { id: 'entry-1', author: actor.name, action: 'Clôturé', createdAt: '2026-01-03T00:00:00.000Z' },
};
const ack = { result: { status: 'ok', reserve_id: reserve, version: 3 }, refresh: 'published' };

function fixture(intent: PlanIntent | PlanDraft = { kind: 'status', event }) {
  const planCommand: NativePlanCommand = { owner: actor.id, org, operation, reserve, site, ...intent, state: 'queued' };
  const entry = {
    table: 'reserves', op: 'rpc', id: operation, queueEntryId: 'entry', dispatchState: 'started', planCommand,
  };
  let disk = [structuredClone(entry)];
  let memory = [entry];
  const storage = {
    readCurrent: () => memory,
    write: vi.fn(async (next: typeof memory) => { disk = structuredClone(next); }),
    publish: (next: typeof memory) => { memory = next; },
  };
  const controller = new AbortController();
  const send = (row = entry, current = () => true) =>
    sendNativePlanCommand(row, actor, controller.signal, current, storage);
  return { entry, storage, send, controller, disk: () => disk };
}
beforeEach(() => {
  mock.platform.OS = 'android';
  vi.stubEnv('EXPO_PUBLIC_PLAN_WRITES_V3_ORG', org);
  vi.stubEnv('EXPO_PUBLIC_PLAN_WRITES_V3_SITE', site);
  vi.stubEnv('EXPO_PUBLIC_PLAN_SYNC_V3_ORG', org);
  vi.stubEnv('EXPO_PUBLIC_API_URL', 'https://fixture.invalid/');
  vi.stubGlobal('fetch', mock.post);
  mock.session.mockResolvedValue(session);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it('sends an assignment-only text request once on Android, with a durable claim and no client-supplied plan', async()=>{
  assert.equal(toReserve({assigned_lift_eligible:true}).assignedLiftEligible,true);
  assert.equal(toReserve({assigned_lift_eligible:'true'}).assignedLiftEligible,undefined);
  const member={...actor,role:'sous_traitant',companyId:'firm-1'};
  const rights={canEdit:false,canCreate:false,canEditOwn:true};
  const lift={kind:'assigned-lift' as const,companyId:'firm-1',baseVersion:1,fromStatus:'waiting',reason:'Reprise achevée'};
  const f=fixture(lift);
  const send=()=>sendNativePlanCommand(f.entry,member,f.controller.signal,()=>true,f.storage,()=>rights);
  assert.equal(await send(),'invalid');
  vi.stubEnv('EXPO_PUBLIC_PLAN_SUBCONTRACTOR_LIFTS','assigned-text-v1');
  mock.platform.OS='ios';
  assert.equal(await send(),'invalid');
  mock.platform.OS='android';
  assert.equal(validNativePlanCommand(f.entry,actor,rights),false);
  assert.equal(validNativePlanCommand(f.entry,{...member,companyId:'firm-2'},rights),false);
  assert.equal(validNativePlanCommand(f.entry,member,{...rights,canEditOwn:false}),false);
  for(const delta of [{baseVersion:0},{fromStatus:'closed'},{reason:' '},{reason:'a'.repeat(482)},
    {photos:[]},{plan:'untrusted'},{patch:{}},{scope:'all'}]){
    assert.equal(validNativePlanCommand(fixture({...lift,...delta}).entry,member,rights),false);
  }
  assert.equal(mock.post.mock.calls.length,0);
  mock.post.mockImplementation(async (url,options)=>{
    assert.equal(f.disk()[0].planCommand.state,'uncertain');
    assert.equal(url,'https://fixture.invalid/api/plan-command/assigned-lift');
    assert.deepEqual(JSON.parse(String(options?.body)),{operation,reserve,baseVersion:1,fromStatus:'waiting',reason:lift.reason});
    return Response.json(ack);
  });
  assert.equal(await send(),'published');
  assert.equal(await send(),'uncertain');
  assert.equal(mock.post.mock.calls.length,1);
  for(const response of [new Response(null,{status:503}),Response.json({...ack,result:{...ack.result,version:2}})]){
    const pending=fixture(lift);
    mock.post.mockResolvedValueOnce(response);
    const retry=()=>sendNativePlanCommand(pending.entry,member,pending.controller.signal,()=>true,pending.storage,()=>rights);
    assert.equal(await retry(),'uncertain');
    assert.equal(await retry(),'uncertain');
  }
  assert.equal(mock.post.mock.calls.length,3);
});

it('requires both organization opt-ins, valid mobile scope and the original owner', async () => {
  const f = fixture();
  for (const env of ['EXPO_PUBLIC_PLAN_WRITES_V3_ORG', 'EXPO_PUBLIC_PLAN_SYNC_V3_ORG']) {
    for (const value of [undefined, '*', org + ' ', actor.id]) {
      vi.stubEnv(env, value);
      assert.equal(nativePlanWritesV3(actor), false);
      assert.equal(await f.send(), 'invalid');
    }
    vi.stubEnv(env, org);
  }
  mock.platform.OS = 'web';
  assert.equal(nativePlanWritesV3(actor), false);
  mock.platform.OS = 'ios';
  assert.equal(nativePlanWritesV3(actor), true);
  assert.equal(nativePlanWritesV3({ ...actor, role: 'super_admin' }), false);
  assert.equal(validNativePlanCommand(f.entry, { ...actor, id: org }), false);
  assert.equal(validNativePlanCommand(f.entry, { ...actor, name: 'Autre' }), false);
  mock.session.mockResolvedValueOnce(null).mockResolvedValueOnce({ ...session, userId: org });
  assert.equal(await f.send(), 'deferred');
  assert.equal(await f.send(), 'denied');
  vi.stubEnv('EXPO_PUBLIC_API_URL', 'http://fixture.invalid');
  assert.equal(await f.send(), 'invalid');
  assert.equal(mock.post.mock.calls.length, 0);
  assert.equal(f.storage.write.mock.calls.length, 0);
});

it('keeps either configured native organization off SQL even without an eligible role or a matching second flag', async () => {
  const f = fixture();
  const legacy = { table: 'reserves', op: 'update' };
  for (const os of ['android', 'ios']) {
    mock.platform.OS = os;
    for (const [read, write] of [[org, undefined], [undefined, org], [org, actor.id], [actor.id, org], [org, org]]) {
      vi.stubEnv('EXPO_PUBLIC_PLAN_SYNC_V3_ORG', read);
      vi.stubEnv('EXPO_PUBLIC_PLAN_WRITES_V3_ORG', write);
      for (const role of ['admin', '', 'super_admin']) {
        const owner = { ...actor, role };
        const eligible = read === org && write === org && role === 'admin';
        assert.equal(nativePlanWriteScopeV3(owner), true);
        assert.equal(blockedNativePlanMutation(legacy, owner, null), true);
        assert.equal(nativePlanWritesV3(owner), eligible);
        assert.equal(validNativePlanCommand(f.entry, owner), eligible);
        if (!eligible) {
          assert.equal(await sendNativePlanCommand(f.entry, owner, f.controller.signal, () => true, f.storage), 'invalid');
        }
      }
      assert.equal(nativePlanWriteScopeV3({ organizationId: org }), true);
      assert.equal(nativePlanWriteScopeV3({ organizationId: operation }), false);
    }
  }
  assert.equal(mock.post.mock.calls.length, 0);
  assert.equal(mock.session.mock.calls.length, 0);
  assert.equal(f.storage.write.mock.calls.length, 0);
  mock.platform.OS = 'web';
  assert.equal(nativePlanWriteScopeV3(actor), false);
  mock.platform.OS = 'android';
  for (const flag of [undefined, '', '*', org + ' ']) {
    vi.stubEnv('EXPO_PUBLIC_PLAN_SYNC_V3_ORG', flag);
    vi.stubEnv('EXPO_PUBLIC_PLAN_WRITES_V3_ORG', flag);
    assert.equal(nativePlanWriteScopeV3(actor), false);
    assert.equal(nativePlanWriteScopeV3(null), false);
  }
});

it('quarantines old RPCs by their actual target and preserves unrelated queue entries', () => {
  const other = { ...actor, organizationId: operation };
  const rpc = (fn: string, args: Record<string, unknown> = {}) => ({ table: 'other', op: 'rpc', rpc: { fn, args } });
  const terrain = (p_table: string, target: string, before: unknown, after: unknown) =>
    rpc('apply_terrain_patch', { p_table, p_changes: [{ key: 'id', target, before, after }] });
  const linked = rpc('link_reserves_to_visite', { p_reserve_ids: [reserve] });
  const rows = [
    ...['reserves', 'site_plans', 'site_plan_progress'].flatMap(table => [
      { table, op: 'insert' }, { table, op: 'update' }, { table, op: 'delete' },
      rpc('apply_terrain_patch', { p_table: table }),
    ]),
    ...['apply_reserve_patch', 'append_reserve_status_event', 'create_reserve_with_photos',
      'unlink_reserves_from_visite', 'apply_plan_progress', 'replace_site_plan_file_safely',
      'create_site_plan_revision_with_reserve_migration', 'soft_delete_site_plan', 'soft_delete_chantier',
      'delete_web_visit', 'update_web_opr_items', 'apply_web_reserve_form', 'apply_web_plan_annotations',
      'create_web_plan_revision', 'remove_web_plan_file', 'replace_web_plan_file'].map(fn => rpc(fn)),
    linked, rpc('apply_web_terrain_action', { p_action: 'reserve_archive' }),
    { table: 'chantiers', op: 'delete' }, { table: 'visites', op: 'delete' },
    ...['name', 'buildings', 'company_ids', 'organization_id', 'deleted_at', 'id'].map(key =>
      ({ table: 'chantiers', op: 'update', data: { [key]: null } })),
    { table: 'visites', op: 'update', data: { reserve_ids: [] } },
    { table: 'photos', op: 'insert', data: { reserve_id: reserve } },
    { table: 'photos', op: 'update', data: { reserve_id: null } },
    terrain('visites', 'reserve_ids', [reserve], []),
    terrain('oprs', 'items', { reserveId: reserve }, null),
    terrain('oprs', 'items', null, { status: 'reserve' }),
  ];
  for (const row of rows) {
    assert.equal(blockedNativePlanMutation(row, actor, other), true);
    assert.equal(blockedNativePlanMutation(row, other, actor), true);
    assert.equal(blockedNativePlanMutation(row, other, other), false);
  }
  assert.equal(blockedNativePlanMutation(rpc('apply_reserve_patch', { p_organization_id: org }), other, other), true);
  assert.equal(blockedNativePlanMutation(rpc('soft_delete_photo', { p_photo_id: 'pic' }), actor, actor, id => id === 'pic'), true);
  assert.equal(planCommandPending([linked], reserve, true), true);
  assert.equal(planCommandPending([linked], 'different', true), false);
  for (const row of [
    fixture().entry, { table: 'tasks', op: 'update' }, { table: 'photos', op: 'insert', data: { reserve_id: null } },
    { table: 'visites', op: 'insert', data: { reserve_ids: [] } },
    { table: 'chantiers', op: 'update', data: { description: 'description' } },
    terrain('visites', 'checklist_items', null, { checked: true }), terrain('oprs', 'items', null, { status: 'ok' }),
    rpc('apply_web_terrain_action', { p_action: 'task_comment' }), rpc('set_message_reaction'),
  ]) assert.equal(blockedNativePlanMutation(row, actor, actor), false);
});

it('persists the per-entry claim before POST, sends the original operation and complete history once', async () => {
  for (const refresh of ['published', 'pending']) {
    const f = fixture();
    mock.post.mockImplementationOnce(async (input, init) => {
      assert.equal(f.disk()[0].planCommand.state, 'uncertain');
      assert.equal(input, 'https://fixture.invalid/api/plan-command/status');
      assert.equal(init?.method, 'POST');
      assert.equal(init?.redirect, 'error');
      assert.equal(init?.credentials, 'omit');
      const headers = new Headers(init?.headers);
      assert.equal(headers.get('Authorization'), 'Bearer test-token');
      assert.equal(headers.get('X-BuildTrack-Client'), 'android');
      assert.equal(headers.get('Content-Type'), 'application/json');
      assert.deepEqual(JSON.parse(String(init?.body)), { reserve, operation, event });
      return Response.json({ ...ack, refresh });
    });
    assert.equal(await f.send(), refresh);
    assert.equal(await f.send(f.disk()[0]), 'uncertain');
    assert.equal(await f.send(), 'uncertain');
  }
  assert.equal(mock.post.mock.calls.length, 2);
});

it('does not send on storage failure, duplicate identity, superseded owner or aborted pass', async () => {
  const failed = fixture();
  failed.storage.write.mockRejectedValueOnce(Error('full'));
  assert.equal(await failed.send(), 'uncertain');
  const duplicate = fixture();
  duplicate.storage.publish([duplicate.entry, structuredClone(duplicate.entry)]);
  assert.equal(await duplicate.send(), 'uncertain');
  const changed = fixture();
  let active = true;
  changed.storage.write.mockImplementationOnce(async () => { active = false; });
  assert.equal(await changed.send(changed.entry, () => active), 'uncertain');
  const aborted = fixture();
  aborted.controller.abort();
  assert.equal(await aborted.send(), 'deferred');
  assert.equal(mock.post.mock.calls.length, 0);
});

it('recomputes the claim on concurrent enqueue and keeps both records across a dropped response', async () => {
  const f = fixture();
  const other = { ...f.entry, id: 'other', queueEntryId: 'second', planCommand: { ...f.entry.planCommand, reserve: 'second' } };
  f.storage.write.mockImplementationOnce(async () => f.storage.publish([f.entry, other]));
  mock.post.mockRejectedValueOnce(Error('lost'));
  assert.equal(await f.send(), 'uncertain');
  assert.equal(f.disk().length, 2);
  assert.equal(f.disk()[1].planCommand.state, 'queued');
  assert.equal(await f.send(f.disk()[0]), 'uncertain');
  assert.equal(mock.post.mock.calls.length, 1);
});

it('never refreshes and resends after a denial, timeout, malformed receipt or server error', async () => {
  const cases: [Response, string][] = [
    [new Response(null, { status: 401 }), 'denied'],
    [new Response(null, { status: 403 }), 'denied'],
    [new Response(null, { status: 503 }), 'uncertain'],
    [Response.json({ ...ack, result: { ...ack.result, status: 'forbidden' } }), 'denied'],
    [Response.json({ ...ack, fallback: true }), 'uncertain'],
    [Response.json({ ...ack, result: { ...ack.result, reserve_id: 'other' } }), 'uncertain'],
    [Response.json({ ...ack, refresh: 'later' }), 'uncertain'],
    [new Response(JSON.stringify(ack)), 'uncertain'],
  ];
  for (const version of [undefined, null, 0, '1', 1.1, -1, Number.MAX_SAFE_INTEGER + 1]) {
    cases.push([Response.json({ ...ack, result: { ...ack.result, version } }), 'uncertain']);
  }
  for (const [response, expected] of cases) {
    const f = fixture();
    mock.post.mockResolvedValueOnce(response);
    assert.equal(await f.send(), expected);
    assert.equal(await f.send(f.disk()[0]), 'uncertain');
  }
  vi.useFakeTimers();
  const f = fixture();
  mock.post.mockImplementationOnce(async (_url, init) => {
    await vi.advanceTimersByTimeAsync(55_000);
    assert.equal(init?.signal?.aborted, false);
    await vi.advanceTimersByTimeAsync(5_000);
    assert.equal(init?.signal?.aborted, true);
    return Response.json(ack);
  });
  assert.equal(await f.send(), 'uncertain');
  assert.equal(mock.post.mock.calls.length, cases.length + 1);
  assert.equal(mock.session.mock.calls.length, cases.length + 1);
});

it('keeps legacy updates and conflict resolutions out of the pilot and a pending command out of SQL after rollback', () => {
  const old = { op: 'rpc', table: 'reserves', rpc: { fn: 'append_reserve_status_event', args: { p_event: event } } };
  const edit = { table: 'reserves', op: 'update', filter: { column: 'id', value: reserve } };
  assert.equal(legacyReserveMutation(old), true);
  assert.equal(legacyReserveMutation({ ...edit, conflictCheck: { entityId: reserve } }), true);
  assert.equal(legacyReserveMutation({ ...edit, data: { closed_at: null } }), true);
  assert.equal(legacyReserveMutation({ ...edit, data: { priority: 'high' } }), true);
  assert.equal(planCommandPending([old], reserve, true), true);
  assert.equal(planCommandPending([old], reserve, false), false);
  assert.equal(planCommandPending([fixture().entry], reserve, false), true);
  const source = (path: string) => readFileSync(path, 'utf8');
  const queue = source('context/NetworkContext.tsx');
  const status = source('hooks/queries/useReserves.ts').split('const updateReserveStatus = useCallback')[1]
    .split('const archiveReserve = useCallback')[0];
  assert.match(queue, /if \('planCommand' in op\) return executePlanCommand\(op\);[\s\S]*?blockedNativePlanMutation\(op, currentUser.current, user[\s\S]*?legacy_plan_mutation[\s\S]*?supabaseRestRpc\(op.rpc.fn/);
  assert.match(queue, /nativePlanWriteScopeV3\(currentUser.current\) \|\|\s*planCommandPending\(queueRef.current, conflict.reserveId\)/);
  assert.match(queue, /const enqueueOperationDurable = useCallback[\s\S]*?blockedNativePlanMutation\(op,[\s\S]*?throw new Error/);
  assert.match(status, /await submitPlan\([\s\S]*?return;[\s\S]*?queryClient.setQueryData[\s\S]*?appendReserveStatusEventOperation\(/);
  assert.match(source('context/AppContext.tsx'), /planSqlBlocked\(\) \|\| planCommandPending\(queue, id\)\) return statusUpdate;/);
  assert.match(source('app/reserve/new.tsx'), /if \(!savedReserve \|\| planSqlBlocked\(\)\)[\s\S]*?return;[\s\S]*?notifyReserveCreated\(/);
  const progress = source('app/plan-progress.tsx');
  assert.match(progress, /const pilot = nativePlanWriteScopeV3\(auth.user\)/);
  assert.match(progress, /if \(pilot && !nativePlanWritesV3\(user\)\)[\s\S]*?return;[\s\S]*?new ProgressSession/);
  for (const part of source('app/(tabs)/plans.tsx').split('await uploadDocumentDetailed(').slice(0, -1)) {
    assert.match(part.slice(-220), /if \(blockLegacyFileChange\(\)\)[\s\S]*?return;/);
  }
});

const initial = { id: 'h0', author: actor.name, action: 'Création', createdAt: event.occurred_at };
const created: Reserve = {
  id: reserve, title: 'Porte', description: 'Joint', priority: 'medium', deadline: '—', status: 'open',
  createdAt: '2026-01-03', building: 'A', zone: 'est', level: '1', planX: 35, planY: 72,
  planId: 'plan', chantierId: site, history: [initial], comments: [], companies: ['Entreprise'],
};
const saved = { ...created, version: 3, planNumber: 7 };
const changed = { ...saved, title: 'Porte 2', history: [...saved.history, { ...initial, id: 'h1', action: 'Titre' }] };

it('routes create, versioned edit and soft delete with exact bodies and no SQL metadata', async () => {
  const create = createPlanIntent(created, null);
  const edit = editPlanIntent(saved, changed, null);
  assert.ok(create && create.kind === 'create');
  assert.ok(edit && edit.kind === 'edit');
  assert.deepEqual(create.fields.history, [initial]);
  assert.deepEqual(edit.patch, { title: changed.title, history: [changed.history[1]] });
  const commands: PlanIntent[] = [create, edit, { kind: 'delete', baseVersion: saved.version, deletedAt: event.occurred_at }];
  for (const [index, command] of commands.entries()) {
    const f = fixture(command);
    mock.post.mockResolvedValueOnce(Response.json({ result: { ...ack.result, plan_number: 1 }, refresh: 'pending' }));
    assert.equal(await f.send(), 'pending');
    const [url, init] = mock.post.mock.calls[index];
    const { kind, ...rest } = command;
    assert.equal(url, 'https://fixture.invalid/api/plan-command/' + kind);
    assert.deepEqual(JSON.parse(String(init?.body)), { operation, reserve, ...rest });
    assert.equal(await f.send(f.disk()[0]), 'uncertain');
  }
  assert.equal(mock.post.mock.calls.length, 3);
});

it('blocks unsupported forms, history replacement, attachments, stale versions and scope changes', async () => {
  for (const data of [{ photoUri: 'file:///local' }, { visiteId: 'visit' }, { gpsLat: 0 }, { linkedTaskId: 'task' }]) {
    assert.equal(createPlanIntent({ ...created, ...data }, null), null);
    assert.equal(editPlanIntent(saved, { ...saved, ...data }, null), null);
  }
  assert.equal(editPlanIntent(saved, { ...changed, version: 2 }, null), null);
  assert.equal(editPlanIntent(saved, { ...changed, history: [changed.history[1]] }, null), null);
  assert.equal(editPlanIntent(saved, { ...changed, history: [...changed.history, initial] }, null), null);
  const invalid: (PlanIntent | PlanDraft)[] = [
    { kind: 'draft', action: 'edit', input: { ...changed, photos: [] } },
    { kind: 'edit', patch: { company: 'Autre' }, baseVersion: 3 },
    { kind: 'edit', patch: { history: [initial] }, baseVersion: 3 },
    { kind: 'edit', patch: { title: 'A', history: [{ ...initial, author: 'Autre' }] }, baseVersion: 3 },
    { kind: 'edit', patch: { title: 'A', history: [{ ...initial, id: 'invalid id' }] }, baseVersion: 3 },
    { kind: 'edit', patch: { description: 'é'.repeat(33000) }, baseVersion: 3 },
    { kind: 'edit', patch: { plan_x: 101 }, baseVersion: 3 },
    { kind: 'edit', patch: { title: 'A' }, baseVersion: 0 },
    { kind: 'delete', deletedAt: '2026-01-01', baseVersion: 3 },
    createPlanIntent({ ...created, status: 'closed' }, null)!,
    createPlanIntent({ ...created, history: changed.history }, null)!,
  ];
  for (const intent of invalid) {
    const f = fixture(intent);
    assert.equal(planCommandBody(f.entry.planCommand, actor.name), null);
    assert.equal(await f.send(), 'invalid');
  }
  for (const value of ['*', '', 'other', undefined]) {
    vi.stubEnv('EXPO_PUBLIC_PLAN_WRITES_V3_SITE', value);
    assert.equal(await fixture().send(), 'invalid');
  }
  assert.equal(mock.post.mock.calls.length, 0);
});

const commentRights = { canEdit:true,canCreate:true };
const add = { action:'add', id:operation, content:'Note' };
const modify = { action:'edit', id:'legacy-17', content:'Révisé', previousContent:'  Original\n' };
const drop = { action:'delete', id:'legacy-17' };
const commentFixture = (patch: Record<string,unknown>)=>fixture({kind:'edit',baseVersion:3,patch});

it('posts one strict comment on the existing edit route after the durable claim',async()=>{
  for (const comment of [add,modify,drop]) {
    const f=commentFixture({comment});
    mock.post.mockImplementationOnce(async (input,init)=>{
      assert.equal(String(input),'https://fixture.invalid/api/plan-command/edit');
      assert.equal(init?.method,'POST');
      assert.equal(new Headers(init?.headers).get('authorization'),'Bearer test-token');
      assert.equal(f.disk()[0].planCommand.state,'uncertain');
      assert.deepEqual(JSON.parse(String(init?.body)),{operation,reserve,baseVersion:3,patch:{comment}});
      return Response.json(ack);
    });
    assert.equal(await sendNativePlanCommand(f.entry,actor,f.controller.signal,()=>true,f.storage,()=>commentRights),'published');
    assert.equal(await f.send(f.disk()[0]),'uncertain');
  }
  assert.equal(mock.post.mock.calls.length,3);
});

it('rejects mixed and forged persisted comment bodies without posting',async()=>{
  const values:unknown[]=[
    null, [], {}, {...add,id:'other'}, {...add,previousContent:'x'}, {...add,authorId:actor.id},
    {...add,author:actor.name}, {...add,createdAt:'now'}, {...add,content:''}, {...add,content:' a'},
    {...add,content:'x'.repeat(501)}, {...add,content:'bad\0text'}, {...modify,previousContent:''},
    {...modify,previousContent:'x'.repeat(501)}, {...modify,editedAt:'now'}, {...modify,id:'a b'},
    {...modify,id:'x'.repeat(129)}, {...modify,id:'\u0085'}, {...modify,id:'a\t'}, {...drop,content:'x'},
    {...drop,previousContent:'x'}, {...drop,action:'other'},
  ];
  for (const patch of [...values.map(comment=>({comment})),{comment:add,title:'other'},{comment:add,history:[initial]}]) {
    const f=commentFixture(patch);
    assert.equal(planCommandBody(f.entry.planCommand,actor.name),null);
    assert.equal(await sendNativePlanCommand(f.entry,actor,f.controller.signal,()=>true,f.storage,()=>commentRights),'invalid');
  }
  for(const comment of [{...modify,previousContent:' '},{...modify,id:'x'.repeat(128),content:'a'.repeat(500)}]){
    const f=commentFixture({comment});
    assert.ok(planCommandBody(f.entry.planCommand,actor.name));
  }
  assert.equal(mock.post.mock.calls.length,0);
});

it('rechecks comment rights at dispatch and during session resolution',async()=>{
  const f=commentFixture({comment:drop});
  for (const rights of [undefined,{canEdit:true,canCreate:false},{canEdit:false,canCreate:true}]){
    assert.equal(validNativePlanCommand(f.entry,actor,rights),false);
    assert.equal(await sendNativePlanCommand(f.entry,actor,f.controller.signal,()=>true,f.storage,()=>rights),'denied');
  }
  assert.equal(validNativePlanCommand(f.entry,{...actor,role:'sous_traitant'},commentRights),false);
  let rights=commentRights;
  mock.session.mockImplementationOnce(async()=>{rights={...rights,canEdit:false};return session;});
  assert.equal(await sendNativePlanCommand(f.entry,actor,f.controller.signal,()=>true,f.storage,()=>rights),'deferred');
  assert.equal(f.disk()[0].planCommand.state,'queued');
  assert.equal(mock.post.mock.calls.length,0);
});

it('distinguishes normalized HTTP 200 refusals, never retries a receipt, and retains malformed receipts as uncertain',async()=>{
  const codes=['version_conflict','conflict','deleted','not_found','invalid_payload','duplicate_operation_mismatch','forbidden'];
  for(const status of codes) {
    const f=commentFixture({comment:modify});
    const result={reserve_id:reserve,status,...(status==='version_conflict'?{current_version:4}:{})};
    mock.post.mockResolvedValueOnce(Response.json({refresh:'pending',result}));
    assert.equal(await sendNativePlanCommand(f.entry,actor,f.controller.signal,()=>true,f.storage,()=>commentRights),
      status==='forbidden'?'denied':status);
    assert.equal(await f.send(f.disk()[0]),'uncertain');
  }
  for(const fields of [{current_version:0},{current_version:'4'},{message:'private'},{reserve_id:'different'},{status:'unknown'}]){
    const f=commentFixture({comment:modify});
    mock.post.mockResolvedValueOnce(Response.json({refresh:'published',result:{reserve_id:reserve,status:'version_conflict',...fields}}));
    assert.equal(await sendNativePlanCommand(f.entry,actor,f.controller.signal,()=>true,f.storage,()=>commentRights),'uncertain');
  }
  assert.equal(mock.post.mock.calls.length,codes.length+5);
  const network=readFileSync('context/NetworkContext.tsx','utf8');
  assert.match(network,/if \(result === 'version_conflict' \|\| result === 'conflict'\) return terminalLocalOperation\(held, result/);
  assert.match(network,/validNativePlanCommand\(op, planActor.current, planRights.current\)/);
});

it.each(['android','ios'])('claims a lift once, checks live comment permissions and sends only the delta on %s',async os=>{
  mock.platform.OS=os;
  const lift={action:'reject',plan:'sheet',fromStatus:'verification',reason:'Reprendre'};
  const f=commentFixture({lift});
  for(const rights of [undefined,{canEdit:true,canCreate:false},{canEdit:false,canCreate:true}]){
    assert.equal(validNativePlanCommand(f.entry,actor,rights),false);
    assert.equal(await sendNativePlanCommand(f.entry,actor,f.controller.signal,()=>true,f.storage,()=>rights),'denied');
  }
  let live=commentRights;
  mock.session.mockImplementationOnce(async()=>{live={...live,canEdit:false};return session;});
  assert.equal(await sendNativePlanCommand(f.entry,actor,f.controller.signal,()=>true,f.storage,()=>live),'deferred');
  assert.equal(mock.post.mock.calls.length,0);
  mock.post.mockImplementationOnce(async (input,init)=>{
    assert.equal(String(input),'https://fixture.invalid/api/plan-command/edit');
    assert.equal(f.disk()[0].planCommand.state,'uncertain');
    assert.deepEqual(JSON.parse(String(init?.body)),{operation,reserve,baseVersion:3,patch:{lift}});
    return Response.json({refresh:'published',result:{status:'ok',reserve_id:reserve,version:5}});
  });
  assert.equal(await sendNativePlanCommand(f.entry,actor,f.controller.signal,()=>true,f.storage,()=>commentRights),'published');
  assert.equal(await f.send(f.disk()[0]),'uncertain');
  assert.equal(mock.post.mock.calls.length,1);
});

it('blocks persisted lift fields that could include evidence, an actor, a conflicting effect or invalid text',()=>{
  const lift={action:'request',plan:'sheet',fromStatus:'waiting',reason:'Contrôle'};
  const max=500-'Demande de levée — '.length;
  assert.ok(planCommandBody(commentFixture({lift:{...lift,reason:'x'.repeat(max)}}).entry.planCommand,actor.name));
  for(const patch of [{lift,comment:add},{lift,photos:[]},{lift,history:[]},{lift,title:'Other'},
    ...[{actor:actor.id},{plan:''},{fromStatus:'verification'},{action:'reject'},{toStatus:'closed'},
      {reason:'x'.repeat(max+1)},{reason:' '},{reason:'\0'},{reason:'\ud800'}].map(fields=>({lift:{...lift,...fields}}))]){
    assert.equal(planCommandBody(commentFixture(patch).entry.planCommand,actor.name),null);
  }
});

it('quarantines ambiguous native photo removals, including historical SQL RPCs and absent caches',()=>{
  const deletion={table:'photos',op:'delete',filter:{column:'id',value:'p'}};
  const rpc={table:'other',op:'rpc',rpc:{fn:'soft_delete_photo',args:{p_photo_id:'p'}}};
  const gallery={id:'p'};
  const other={...actor,organizationId:operation};
  for(const entry of [deletion,rpc]){
    assert.equal(blockedNativePlanMutation(entry,actor,actor),true);
    for(const rows of [undefined,[],[{id:'other'}],[gallery,gallery],[{...gallery,reserveId:'pin'}],
      [{...gallery,reserve_id:'pin'}],[{...gallery,deletedAt:'yesterday'}]]){
      const linked=(id:string)=>linkedOrUnknownPhoto(rows,id);
      assert.equal(blockedNativePlanMutation(entry,actor,actor,linked),true);
      assert.equal(blockedNativePlanMutation(entry,other,other,linked),false);
    }
    assert.equal(blockedNativePlanMutation(entry,actor,actor,id=>linkedOrUnknownPhoto([gallery],id)),false);
  }
  assert.equal(blockedNativePlanMutation({...deletion,filter:undefined},actor,actor,()=>false),true);
  assert.equal(blockedNativePlanMutation({...rpc,rpc:{fn:'soft_delete_photo'}},actor,actor,()=>false),true);
});

it('holds indirect deletes and identity updates during cutover while leaving counters independent',()=>{
  const other={...actor,organizationId:operation};
  const identity=['name','id','deleted_at','organization_id'].map(key=>({table:'companies',op:'update',data:{[key]:null}}));
  for (const row of [...['oprs','lots','companies'].map(table=>({table,op:'delete'})),...identity]) {
    assert.equal(blockedNativePlanMutation(row,actor,other),true);
    assert.equal(blockedNativePlanMutation(row,other,actor),true);
    assert.equal(blockedNativePlanMutation(row,other,other),false);
  }
  assert.equal(blockedNativePlanMutation({table:'companies',op:'update',data:{actual_workers:2}},actor,actor),false);
});

it('includes all selected creation links in one D1 request while keeping unsupported fields local',async()=>{
  const refs={buildingId:'block-a',levelId:'one',lotId:'trade'};
  const intent=createPlanIntent({...created,...refs},null);
  assert.ok(intent&&intent.kind==='create');
  const f=fixture(intent);
  mock.post.mockResolvedValueOnce(Response.json({result:{status:'ok',reserve_id:reserve,version:1,plan_number:21},refresh:'published'}));
  assert.equal(await f.send(),'published');
  const [url,options]=mock.post.mock.calls[0];
  assert.equal(url,'https://fixture.invalid/api/plan-command/create');
  const body=JSON.parse(String(options?.body));
  assert.deepEqual(body.fields,{...createPlanIntentFields(),building_id:'block-a',level_id:'one',lot_id:'trade'});
  assert.equal(await f.send(f.disk()[0]),'uncertain');
  for(const extra of [{photos:[{id:'p'}]},{visiteId:'visit'},{linkedTaskId:'task'},{levelId:'*'},{lotId:' wrong'}])
    assert.equal(createPlanIntent({...created,...refs,...extra} as Reserve,null),null);
  assert.equal(createPlanIntent({...created,levelId:'one'},null),null);
  assert.equal(editPlanIntent(saved,{...saved,lotId:'trade'},null),null);
  const linked={...saved,...refs};
  assert.equal(editPlanIntent(linked,{...linked,building:'Other'},null),null);
  assert.equal(editPlanIntent(linked,{...linked,level:'Other'},null),null);
  for(const fields of [{...intent.fields,building_id:null},{...intent.fields,level_id:3},
    {...intent.fields,lot_id:'*'},{...intent.fields,visite_id:'visit'}])
    assert.equal(planCommandBody(fixture({...intent,fields}).entry.planCommand,actor.name),null);
  assert.equal(mock.post.mock.calls.length,1);
});

function createPlanIntentFields(){
  const plain=createPlanIntent(created,null);
  assert.ok(plain&&plain.kind==='create');
  return plain.fields;
}

it('transports complete relinks with the plan and one history entry from the mobile editor',async()=>{
  const previous={...saved,buildingId:'a',levelId:'one',lotId:'trade'};
  const next={...changed,building:'B',buildingId:'b',level:'2',levelId:'two',lotId:undefined};
  const intent=editPlanIntent(previous,next,null);
  assert.ok(intent&&intent.kind==='edit');
  const relink={plan:'plan',building:'B',building_id:'b',level:'2',level_id:'two',lot_id:null};
  assert.deepEqual(intent.patch,{title:changed.title,history:changed.history.slice(-1),relink});
  for(const invalid of [{...next,levelId:undefined},{...next,lotId:'*'},{...next,planId:'other'},
      {...next,history:previous.history}])assert.equal(editPlanIntent(previous,invalid,null),null);
  for(const bad of [{...relink,level_id:null},{...relink,plan:''},{...relink,company:'fake'}]){
    const row:ReturnType<typeof fixture>['entry']=fixture({...intent,patch:{...intent.patch,relink:bad}}).entry;
    assert.equal(planCommandBody(row.planCommand,actor.name),null);
  }
  const f=fixture(intent);
  mock.post.mockResolvedValueOnce(Response.json({...ack,result:{...ack.result,version:4}}));
  assert.equal(await f.send(),'published');
  assert.equal(await f.send(f.disk()[0]),'uncertain');
  assert.equal(mock.post.mock.calls.length,1);
  assert.deepEqual(JSON.parse(String(mock.post.mock.calls[0][1]?.body)),{operation,reserve,baseVersion:3,patch:intent.patch});
});
