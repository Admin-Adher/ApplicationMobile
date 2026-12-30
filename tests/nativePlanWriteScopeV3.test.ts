import { strict as assert } from 'node:assert';
import { afterEach, beforeEach, it, vi } from 'vitest';
import { useReserves } from '../hooks/queries/useReserves';
import { useChantiers } from '../hooks/queries/useChantiers';
import { useVisites } from '../hooks/queries/useVisites';
import { usePhotos } from '../hooks/queries/usePhotos';
import { useOprs } from '../hooks/queries/useOprs';
import { useCompanies } from '../hooks/queries/useCompanies';
import { useLots } from '../hooks/queries/useLots';
import type { Company } from '../constants/types';
import type { Chantier, Opr, Photo, Reserve, SitePlan, Visite } from '../constants/types';

const state = vi.hoisted(() => ({
  user: { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', organizationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    role: 'admin' as string | undefined, name: 'Test', companyId:undefined as string | undefined },
  permissions: { canCreate: true, canEdit: true } as {canCreate:boolean;canEdit:boolean;canEditOwn?:boolean},
  sql: vi.fn(), upload: vi.fn(), cache: vi.fn(), local: vi.fn(), durable: vi.fn(), alert: vi.fn(), online: true,
  rows: {} as Record<string, unknown[]>,
}));
vi.mock('react', () => ({
  useRef: (current: unknown) => ({ current }), useCallback: (fn: unknown) => fn,
  useEffect: (fn: () => void) => fn(), useMemo: (fn: () => unknown) => fn(),
}));
vi.mock('react-native', () => ({ Platform: { OS: 'android' }, Alert: { alert: state.alert } }));
vi.mock('@react-native-async-storage/async-storage', () => ({ default: {} }));
vi.mock('@tanstack/react-query', () => ({
  useQuery: ({ queryKey }: { queryKey: string }) => ({ data: state.rows[queryKey] }),
  useQueryClient: () => ({ getQueryData: (key: string) => state.rows[key], setQueryData: state.cache }),
  useIsRestoring: () => false,
}));
vi.mock('expo-crypto', () => ({ randomUUID: () => crypto.randomUUID() }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({
  user: state.user, permissions: state.permissions, isSessionValidationPending: false,
}) }));
vi.mock('@/context/NetworkContext', () => ({ useNetwork: () => ({
  queue: [], queueLoaded: true, isOnline: state.online, enqueueOperation: state.local, enqueueOperationDurable: state.durable,
}) }));
vi.mock('@/lib/queryKeys', () => ({ queryKeys: new Proxy({}, { get: (_, key) => () => key }) }));
vi.mock('@/lib/supabase', () => ({ isSupabaseConfigured: true, supabase: {
  rpc: state.sql, from: state.sql, channel: () => ({ on: () => ({ subscribe: () => ({}) }) }),
} }));
vi.mock('@/lib/supabaseRest', () => ({ supabaseRestRpc: state.sql }));
vi.mock('../lib/supabaseRest', () => ({ supabaseRestRpc: state.sql }));
vi.mock('../lib/clientVersion', () => ({}));
vi.mock('@/lib/reserveOutbox', () => ({
  newOperationId: () => crypto.randomUUID(), appendReserveStatusEventOperation: state.sql, applyReservePatchOperation: state.sql,
}));
vi.mock('@/lib/offlineCache', () => ({ writeCache: state.cache, readCache: async () => null }));
vi.mock('@/lib/storage', () => ({ isLocalUri: () => false, uploadLocalPhotosInPayload: state.upload }));
vi.mock('@/lib/utils', () => ({ genId: () => crypto.randomUUID() }));
vi.mock('@/lib/reserveDescription', () => ({ getReserveDescriptionText: (x: string) => x }));
vi.mock('@/lib/reserveUtils', () => ({ toIsoDeadline: (x: string) => x }));
vi.mock('@/lib/reservePhotoIntegrity', () => ({ hasPendingReserveCreateOperation: () => false }));
vi.mock('@/lib/i18n', () => ({ default: { t: (x: string) => x } }));
vi.mock('@/lib/visibleSync', () => ({ createVisibleSync: () => ({ local: () => [] }) }));
vi.mock('@/hooks/useStartupDelay', () => ({ useStartupDelay: () => true }));
vi.mock('@/lib/mappers', () => ({
  fromVisite: (v: Visite) => ({ reserve_ids: v.reserveIds }), fromOpr: (o: Opr) => ({ items: o.items }),
}));
vi.mock('@/lib/nativePlanCommandsV3', () => import('../lib/nativePlanCommandsV3'));
vi.mock('@/lib/useNativePlanWriteScopeV3', () => import('../lib/useNativePlanWriteScopeV3'));
vi.mock('@/lib/nativePlanSyncV3', () => import('../lib/nativePlanSyncV3'));
vi.mock('@/lib/nativePlanSheetsV3', () => import('../lib/nativePlanSheetsV3'));
vi.mock('@/lib/nativePlanFormsV3', () => import('../lib/nativePlanFormsV3'));
vi.mock('@/lib/terrainPatch', () => import('../lib/terrainPatch'));
vi.mock('@/lib/nativeSyncV2', () => ({ nativeSyncV2: false }));
vi.mock('@/constants/standardLots', () => ({ STANDARD_LOTS: [] }));
vi.mock('@/lib/plan-annotations/latest-write-queue', () => ({ LatestWriteQueue: class {} }));
vi.mock('@/lib/plan-annotations/site-plan-write-policy', () => ({}));
vi.mock('@/lib/planCoordinates', () => ({}));
vi.mock('@/lib/reservePlanSync', () => ({}));
vi.mock('@/lib/appAlert', () => ({ showAlert: state.alert }));
vi.mock('@/lib/androidWakeReceipt', () => ({}));
vi.mock('@/lib/push/client', () => ({ triggerReserveCreatedPush: state.sql }));
vi.mock('@/lib/cacheKeys', () => ({ RESERVES_CACHE_KEY: 'r', VISITES_CACHE_KEY: 'v' }));

const org = state.user.organizationId;
const other = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const plan: SitePlan = { id: 'p', name: 'Plan', uri: 'plans/p.pdf', fileType: 'pdf', chantierId: 'c', uploadedAt: '2026-01-03' };
const saved: Reserve = {
  id: 'r', title: 'Porte', description: 'Joint', priority: 'medium', deadline: '—', status: 'open',
  createdAt: '2026-01-03', building: 'A', zone: 'est', level: '1', planX: 35, planY: 72,
  planId: plan.id, chantierId: 'c', history: [], comments: [], companies: ['Entreprise'], version: 3, planNumber: 7,
};
const visit = { id: 'v', reserveIds: [] } as unknown as Visite;
const photo = { id: 'photo', reserveId: saved.id } as Photo;
const opr = { id: 'o', items: [{ id: 'item', status: 'ok' }] } as Opr;
beforeEach(() => {
  state.user.organizationId = org;
  state.user.role = 'admin';
  state.user.companyId = undefined;
  state.permissions = { canCreate: true, canEdit: true };
  state.online = true;
  state.rows = { reserves: [saved], sitePlans: [plan], visites: [visit], photos: [photo], oprs: [opr] };
  vi.stubEnv('EXPO_PUBLIC_PLAN_WRITES_V3_SITE', plan.chantierId);
  vi.stubEnv('EXPO_PUBLIC_PLAN_SYNC_V3_ORG', org);
  vi.stubEnv('EXPO_PUBLIC_PLAN_WRITES_V3_ORG', org);
});
afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); });

it('only queues an explicitly eligible assigned lift on the verified reserve version',async()=>{
  const row:Reserve={...saved,assignedLiftEligible:true,planId:undefined,planNumber:null,planX:undefined,planY:undefined};
  const action={action:'requestLift' as const,reason:'Corrigé'};
  state.user.role='sous_traitant';
  state.user.companyId='firm-1';
  state.permissions={canCreate:false,canEdit:false,canEditOwn:true};
  state.rows.reserves=[row];
  assert.equal(await useReserves().updateReserveFields(row,action),'draft');
  vi.stubEnv('EXPO_PUBLIC_PLAN_SUBCONTRACTOR_LIFTS','assigned-text-v1');
  for(const patch of [{assignedLiftEligible:false},{version:4},{archivedAt:'old'},{deletedAt:'old'},{planId:'p'},{photoUri:'old'}]){
    state.rows.reserves=[{...row,...patch}];
    assert.equal(await useReserves().updateReserveFields(row,action),'draft');
  }
  state.rows.reserves=[row];
  assert.equal(await useReserves().updateReserveFields(row,{...action,action:'rejectLift'}),'draft');
  assert.equal(await useReserves().updateReserveFields(row,action),'queued');
  const cmd=state.durable.mock.calls.at(-1)![0].planCommand;
  assert.equal(cmd.kind,'assigned-lift');
  assert.equal(cmd.companyId,'firm-1');
  assert.equal(cmd.reason,'Corrigé');
  assert.equal(cmd.baseVersion,3);
  assert.equal(cmd.fromStatus,'open');
  for (const fn of [state.sql,state.upload,state.cache,state.local]) assert.equal(fn.mock.calls.length,0);
});

it.each([
  [org, undefined, 'admin'], [undefined, org, 'admin'], [org, other, 'admin'], [other, org, 'admin'],
  [org, org, undefined], [org, org, 'super_admin'],
])('suspends SQL without dispatching a command for read=%s write=%s role=%s', async (read, write, role) => {
  vi.stubEnv('EXPO_PUBLIC_PLAN_SYNC_V3_ORG', read);
  vi.stubEnv('EXPO_PUBLIC_PLAN_WRITES_V3_ORG', write);
  state.user.role = role;
  for (const online of [true, false]) {
    state.online = online;
    const r = useReserves();
    await r.addReserve({ ...saved, id: 'new', planId: undefined, chantierId: 'other' });
    await r.updateReserve({ ...saved, description: 'Edit' });
    await r.updateReserveStatus(saved.id, 'closed');
    await r.deleteReserve(saved.id);
    await r.permanentlyDeleteReserve(saved.id);
    await r.restoreReserve(saved.id);
    await r.addComment(saved.id, 'comment');
    await r.batchUpdateReserves([saved.id], { priority: 'high' });
    const c = useChantiers();
    await c.addChantier({ id: 'new' } as Chantier, [plan]);
    await c.updateChantier({ id: 'c', name: 'New', companyIds: [] } as unknown as Chantier);
    await c.addSitePlan(plan);
    await c.updateSitePlan({ ...plan, uri: 'plans/new.pdf' });
    await c.deleteSitePlan(plan.id);
    await c.deleteChantier(plan.chantierId!);
    await c.addSitePlanVersion(plan.id, plan);
    assert.equal(await c.migrateReservesToPlan(plan.id, 'new'), 0);
    const v = useVisites();
    assert.equal((await v.attachReservesToVisite(visit.id, [saved.id])).success, false);
    assert.equal((await v.unlinkReservesFromVisite(visit.id, [saved.id])).success, false);
    await v.linkReserveToVisite(saved.id, visit.id);
    await v.deleteVisite(visit.id);
    await v.updateVisite({ ...visit, reserveIds: [saved.id] }, visit);
    const p = usePhotos();
    await p.addPhoto(photo);
    await p.deletePhoto(photo.id);
    await useOprs().updateOpr({ ...opr, items: [{ ...opr.items[0], reserveId: saved.id }] }, opr);
  }
  for (const fn of [state.sql, state.upload, state.cache, state.local, state.durable]) assert.equal(fn.mock.calls.length, 0);
  assert.ok(state.alert.mock.calls.length > 0);
});

it('retains the D1 path for the exact organization and SQL elsewhere', async () => {
  state.online = false;
  await useReserves().updateReserveStatus(saved.id, 'closed');
  assert.equal(state.durable.mock.calls[0][0].planCommand.kind, 'status');
  assert.equal(state.local.mock.calls.length, 0);
  state.user.organizationId = other;
  await useReserves().updateReserveStatus(saved.id, 'closed');
  await useChantiers().addSitePlan(plan);
  assert.equal(state.durable.mock.calls.length, 1);
  assert.equal(state.local.mock.calls[0][0].rpc.fn, 'append_reserve_status_event');
  assert.equal(state.local.mock.calls[1][0].table, 'site_plans');
});

it.each(['editPhotos','liftRequest'] as const)('persists %s as a non-replayable draft before confirming', async action => {
  const r = useReserves();
  const next: Reserve = {
    ...saved, status: 'verification',
    comments: [{ id: 'm', content: 'Evidence', author: state.user.name, authorId: state.user.id, createdAt: '2026-01-03' }],
    photos: [{ id: 'p', uri: 'file:///documents/photos/p.jpg', kind: 'resolution', takenAt: '2026-01-03', takenBy: 'T' }],
  };
  let release!: () => void;
  state.durable.mockReturnValueOnce(new Promise<void>(resolve => { release = resolve; }));
  const pending = r.updateReserveFields(next, action);
  assert.equal(state.alert.mock.calls.length, 0);
  assert.equal(state.durable.mock.calls.length, 1);
  const entry = JSON.parse(JSON.stringify(state.durable.mock.calls[0][0]));
  assert.deepEqual(Object.keys(entry).sort(), ['op','planCommand','table']);
  assert.equal(entry.planCommand.kind, 'draft');
  assert.equal(entry.planCommand.action, action);
  assert.equal(entry.planCommand.owner, state.user.id);
  assert.equal(entry.planCommand.org, org);
  assert.equal(entry.planCommand.site, saved.chantierId);
  assert.deepEqual(entry.planCommand.input, next);
  release();
  assert.equal(await pending, 'draft');
  assert.match(state.alert.mock.calls.at(-1)![0], /Brouillon enregistré/);
  state.durable.mockRejectedValueOnce(Error('storage'));
  assert.equal(await r.updateReserveFields(next, action), undefined);
  assert.match(state.alert.mock.calls.at(-1)![0], /non confirmé/);
  vi.stubEnv('EXPO_PUBLIC_PLAN_WRITES_V3_ORG', undefined);
  assert.equal(await r.updateReserveFields(next, action), undefined);
  assert.equal(state.durable.mock.calls.length, 2);
  for (const fn of [state.sql, state.upload, state.cache, state.local]) assert.equal(fn.mock.calls.length, 0);
});

const existing = { id: 'existing', content: '  Ancien texte\n', author: 'Another display name', authorId: state.user.id,
  createdAt: '2026-03-01' };
it.each(['admin','conducteur','chef_equipe'])('submits only individual versioned comments for staff role %s', async role => {
  state.user.role = role;
  state.rows.reserves = [{ ...saved, comments: [existing] }];
  const r = useReserves();
  for (const online of [true,false]) {
    state.online = online;
    await r.addComment(saved.id,'  Message  ');
    await r.updateComment(saved.id,existing.id,'  Edit  ');
    await r.deleteComment(saved.id,existing.id);
    const [add,edit,remove] = state.durable.mock.calls.slice(-3).map(([row]) => row.planCommand);
    for (const cmd of [add,edit,remove]) {
      assert.equal(cmd.kind,'edit');
      assert.equal(cmd.baseVersion,3);
      assert.equal(cmd.site,saved.chantierId);
      assert.equal(cmd.reserve,saved.id);
    }
    assert.deepEqual(add.patch,{comment:{action:'add',id:add.operation,content:'Message'}});
    assert.deepEqual(edit.patch,{comment:{action:'edit',id:existing.id,content:'Edit',previousContent:existing.content}});
    assert.deepEqual(remove.patch,{comment:{action:'delete',id:existing.id}});
    for (const fn of [state.sql,state.upload,state.cache,state.local]) assert.equal(fn.mock.calls.length,0);
  }
});

it('preserves unsupported comment inputs locally without matching by name, widening rights or changing the SQL cache',async()=>{
  for (const comments of [[],[existing,existing],[{...existing,authorId:undefined,author:state.user.name}],
      [{...existing,authorId:other,author:state.user.name}]]) {
    state.rows.reserves=[{...saved,comments}];
    const r=useReserves();
    await r.updateComment(saved.id,existing.id,'mine');
    await r.deleteComment(saved.id,existing.id);
  }
  for(const version of [undefined,0,-1,1.1]){
    state.rows.reserves=[{...saved,comments:[existing],version}];
    await useReserves().addComment(saved.id,'draft');
  }
  state.rows.reserves=[{...saved,comments:[existing]}];
  for(const [canCreate,canEdit] of [[false,true],[true,false],[false,false]]){
    state.permissions={canCreate,canEdit};
    await useReserves().addComment(saved.id,'draft');
  }
  state.permissions={canCreate:true,canEdit:true};
  for(const role of ['magasinier','observateur','sous_traitant']){
    state.user.role=role;
    await useReserves().addComment(saved.id,'draft');
  }
  state.user.role='admin';
  await useReserves().addComment(saved.id,'draft','Another author');
  assert.equal(state.durable.mock.calls.length,19);
  for (const [row] of state.durable.mock.calls) assert.equal(row.planCommand.kind,'draft');
  for (const fn of [state.sql,state.upload,state.cache,state.local]) assert.equal(fn.mock.calls.length,0);
});

it('stores a refusal with its reason in exactly one local draft',async()=>{
  const result=await useReserves().updateReserveFields(saved,{action:'rejectLift',reason:'Still open'});
  assert.equal(result,'draft');
  assert.equal(state.durable.mock.calls.length,1);
  const c=state.durable.mock.calls[0][0].planCommand;
  assert.equal(c.kind,'draft');
  assert.equal(c.input.status,'in_progress');
  assert.equal(c.input.reason,'Still open');
  for (const fn of [state.sql,state.upload,state.cache,state.local]) assert.equal(fn.mock.calls.length,0);
});

it.each([true,false])('keeps the existing comment queue and legacy ownership outside the pilot, online=%s',async online=>{
  state.online=online;
  state.user.organizationId=other;
  state.rows.reserves=[{...saved,comments:[{...existing,author:state.user.name,authorId:undefined}]}];
  const r=useReserves();
  await r.addComment(saved.id,'first');
  await r.updateComment(saved.id,existing.id,'second');
  await r.deleteComment(saved.id,existing.id);
  assert.deepEqual(state.local.mock.calls.map(([r])=>r.commentPatch.action),['add','edit','delete']);
  assert.equal(state.durable.mock.calls.length,0);
  assert.ok(state.cache.mock.calls.length>0);
});

it.each([true,false])('queues one text-only lift action with the original version after durable storage online=%s',async online=>{
  state.online=online;
  for (const action of ['requestLift','rejectLift'] as const) {
    const request=action==='requestLift';
    const row:Reserve={...saved,status:request?'waiting':'verification'};
    state.rows.reserves=[row];
    let release!:()=>void;
    state.durable.mockReturnValueOnce(new Promise<void>(resolve=>{release=resolve;}));
    const pending=useReserves().updateReserveFields(row,{action,reason:'Contrôle'});
    assert.equal(state.alert.mock.calls.length,request?0:1);
    release();
    assert.equal(await pending,'queued');
    const c=state.durable.mock.calls.at(-1)![0].planCommand;
    assert.equal(c.kind,'edit');
    assert.equal(c.baseVersion,3);
    assert.deepEqual(c.patch,{lift:{action:request?'request':'reject',plan:row.planId,fromStatus:row.status,reason:'Contrôle'}});
    assert.equal(c.reserve,row.id);
    assert.equal(c.owner,state.user.id);
    assert.equal(c.site,row.chantierId);
    assert.equal(c.input,undefined);
    assert.match(state.alert.mock.calls.at(-1)![0],/En attente/);
  }
  assert.equal(state.durable.mock.calls.length,2);
  for (const fn of [state.sql,state.upload,state.cache,state.local]) assert.equal(fn.mock.calls.length,0);
});

it('does not rebase a stale lift or send it without rights and does not report failed storage as queued',async()=>{
  const action={action:'requestLift' as const,reason:'À vérifier'};
  for (const row of [{...saved,version:4},{...saved,status:'closed'},{...saved,archivedAt:'2026-01-03'},
    {...saved,deletedAt:'2026-01-03'},{...saved,planId:'moved'}]) {
    state.rows.reserves=[row];
    assert.equal(await useReserves().updateReserveFields(saved,action),'draft');
  }
  state.rows.reserves=[saved];
  for (const [canEdit,canCreate] of [[false,true],[true,false]]) {
    state.permissions={canEdit,canCreate};
    assert.equal(await useReserves().updateReserveFields(saved,action),'draft');
  }
  state.permissions={canEdit:true,canCreate:true};
  state.user.role='sous_traitant';
  assert.equal(await useReserves().updateReserveFields(saved,action),'draft');
  state.user.role='conducteur';
  assert.equal(await useReserves().updateReserveFields(saved,{...action,reason:'x'.repeat(500)}),'draft');
  for(const [entry] of state.durable.mock.calls)assert.equal(entry.planCommand.kind,'draft');
  state.durable.mockRejectedValueOnce(Error('storage'));
  assert.equal(await useReserves().updateReserveFields(saved,action),undefined);
  assert.match(state.alert.mock.calls.at(-1)![0],/non confirmé/);
  for (const fn of [state.sql,state.upload,state.cache,state.local]) assert.equal(fn.mock.calls.length,0);
});

it('only reports an executable scalar edit after durable storage, never a signature, receipt or failed write',async()=>{
  const r=useReserves();
  const next={...saved,title:'Reprise'};
  let release!: () => void;
  state.durable.mockReturnValueOnce(new Promise<void>(resolve=>{release=resolve;}));
  const pending=r.updateReserveFields(next);
  assert.equal(state.durable.mock.calls[0][0].planCommand.kind,'edit');
  release();
  assert.equal(await pending,'queued');
  state.durable.mockRejectedValueOnce(Error('storage'));
  assert.equal(await r.updateReserveFields(next),undefined);
  assert.match(state.alert.mock.calls.at(-1)![0],/non confirmé/);
  for (const change of [{enterpriseSignature:'<svg/>'},{enterpriseAcknowledgedAt:'2026-03-01'},
    {company:'Other',companies:['Other']}]){
    assert.equal(await r.updateReserveFields({...saved,...change}),undefined);
    assert.equal(state.durable.mock.calls.at(-1)![0].planCommand.kind,'draft');
  }
  for(const fn of [state.sql,state.upload,state.cache,state.local])assert.equal(fn.mock.calls.length,0);
});

it.each([true,false])('keeps linked and unverified photo deletes out of SQL and the queue online=%s',async online=>{
  state.online=online;
  const gallery={id:photo.id};
  for(const rows of [[],[photo],[gallery,gallery],[{...gallery,reserve_id:'pin'}]]){
    state.rows.photos=rows;
    await usePhotos().deletePhoto(photo.id);
  }
  for(const fn of [state.sql,state.local,state.cache])assert.equal(fn.mock.calls.length,0);
  state.rows.photos=[gallery];
  if(online)state.sql.mockResolvedValueOnce({error:null});
  await usePhotos().deletePhoto(photo.id);
  assert.equal(state.sql.mock.calls.length,online?1:0);
  assert.equal(state.local.mock.calls.length,online?0:1);
  assert.equal(state.cache.mock.calls.length,online?2:0);
});

it.each([true,false])('prevents indirect OPR, lot and company deletion before optimistic changes online=%s',async online=>{
  state.online=online;
  const company={id:'co',name:'Test'} as Company;
  state.rows.companies=[company];
  state.rows.lots=[{id:'lot'}];
  state.rows.oprs=[{...opr,items:[{id:'i',status:'reserve',reserveId:saved.id}]}];
  await useLots().deleteLot('lot');
  await useOprs().deleteOpr(opr.id);
  await useCompanies().deleteCompany(company.id);
  await useCompanies().updateCompanyFull({...company,name:'Changed'});
  for(const fn of [state.sql,state.upload,state.cache,state.local,state.durable])assert.equal(fn.mock.calls.length,0);
  assert.equal(state.alert.mock.calls.length,4);
  state.online=false;
  await useCompanies().updateCompanyFull({...company,actualWorkers:3});
  const write=state.local.mock.calls[0][0];
  assert.equal(write.table,'companies');
  assert.equal(write.data.actual_workers,3);
  assert.equal(Object.prototype.hasOwnProperty.call(write.data,'name'),false);
  state.user.organizationId=other;
  await useLots().deleteLot('lot');
  await useOprs().deleteOpr(opr.id);
  await useCompanies().deleteCompany(company.id);
  assert.deepEqual(state.local.mock.calls.slice(1).map(([row])=>row.table),['lots','oprs','companies']);
});

it.each([true,false])('keeps edits on an issue without a plan as local drafts online=%s',async online=>{
  state.online=online;
  const entry:Reserve={...saved,planId:undefined,planNumber:null,planX:undefined,planY:undefined};
  state.rows.reserves=[entry];
  const r=useReserves();
  assert.equal(await r.updateReserveFields({...entry,title:'Reprise'}),undefined);
  await r.deleteReserve(entry.id);
  assert.deepEqual(state.durable.mock.calls.map(([row])=>row.planCommand.action),['edit','delete']);
  for(const [row] of state.durable.mock.calls){
    assert.equal(row.planCommand.kind,'draft');
    assert.equal(row.planCommand.reserve,entry.id);
    assert.equal(row.planCommand.input.planId,undefined);
  }
  assert.deepEqual(state.rows.reserves,[entry]);
  for(const fn of [state.sql,state.upload,state.cache,state.local])assert.equal(fn.mock.calls.length,0);
});
