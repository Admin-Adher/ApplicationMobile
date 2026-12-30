import { strict as assert } from 'node:assert';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { it, vi } from 'vitest';
import type { InspectionItem, InspectionStart } from '../vercel-app/lib/inspection-types';

// Keep the web server's module resolution separate from the Expo test project.
// The service, input validators and transition guards run unmodified.
const service = pathToFileURL(resolve(import.meta.dirname, '../vercel-app/lib/inspection-server.ts')).href;
const mocks = vi.hoisted(() => ({
  user: null as unknown, configured: true, suggestions: [] as InspectionItem[],
  sent: 0, frames: 0, usage:18.24 as number|undefined,
}));
vi.mock('../vercel-app/lib/server-auth', () => ({
  createUserScopedClient: (token: string) => token === 'user-session' ? mocks.user : null,
}));
vi.mock('../vercel-app/lib/private-media-server', () => ({
  resolveAuthorizedMediaRefs: async () => [{ url: 'https://storage.invalid/plan' }],
}));
vi.mock('../vercel-app/lib/inspection-ai', () => ({
  isInspectionAIConfigured: () => mocks.configured,
  InspectionAIError: class extends Error {},
  inspectionMaxNeurons: () => 350,
  analyzeInspection: async (_input:unknown,onUsage:(n:number)=>void) => {
    mocks.sent++;
    if(mocks.usage!==undefined) onUsage(mocks.usage);
    return mocks.suggestions;
  },
}));
vi.mock('../vercel-app/lib/inspection-media', () => ({
  storeInspectionFrame: async (_auth: unknown, _id: string, itemId: string) => {
    mocks.frames++;
    return 'btmedia://' + itemId;
  },
}));

const org = '00000000-0000-0000-0000-000000000002';
const owner = '5e4498c7-d7a8-4fc7-8fd5-d0d7739006dd';
const id = '1a8ca417-21ab-45a1-8603-b22d7d092f21';
const alternative = '5171220b-9abc-4a63-a5af-c36b9c15bc6f';
const project = 'site-1';
const planId = 'plan-1';
const clip: InspectionStart = {
  id, planId, revision: 'A', language: 'es', duration: 45, size: 32, mime: 'video/mp4',
  zones: [{ at: 0, x: 10, y: 80, label: 'Local 1' }, { at: 20, x: 60, y: 90, label: 'Local 2' }],
  allowAI: false,
};
const item: InspectionItem = {
  id: '935d0a6e-819f-4d18-80c2-60c45321f829', at: 3, x: 10, y: 80, zone: 'Local 1',
  title: 'Conducto', description: 'Conducto suelto', action: 'Fijar', companyId: 'company', trade: 'CVC',
  lotId: 'air', responsible: '', priority: 'medium', deadline: '', warnings: [], duplicateIds: [],
  selected: true, confirmed: false,
};

type RecordRow = Record<string, any>;

// In-memory PostgREST subset. Filters really apply, so removing an owner,
// organization, expiry, version or source predicate changes test outcomes.
function query(rows: RecordRow[], insert?: (input: RecordRow) => void) {
  const matchers: ((r: RecordRow) => boolean)[] = [];
  let patch: RecordRow | undefined;
  function result() {
    const matches = rows.filter(row => matchers.every(matchesRow => matchesRow(row)));
    if (patch) matches.forEach(row => Object.assign(row, patch));
    return structuredClone(matches);
  }
  return {
    select() { return this; },
    limit() { return this; },
    order() { return this; },
    eq(key: string, value: unknown) { matchers.push(r => r[key] === value); return this; },
    is(key: string, value: unknown) { return this.eq(key, value); },
    gt(key: string, value: string) { matchers.push(r => r[key] > value); return this; },
    neq(key: string, value: unknown) { matchers.push(r => r[key] !== value); return this; },
    insert(input: RecordRow) { assert.ok(insert); insert(input); return { error: null }; },
    update(input: RecordRow) { patch = input; return this; },
    maybeSingle() { return { data: result()[0] ?? null, error: null }; },
    then(resolveRows: (res: { data: RecordRow[]; error: null }) => void) {
      resolveRows({ data: result(), error: null });
    },
  };
}

function fixture() {
  Object.assign(mocks, { configured: true, suggestions: [item], sent: 0, frames: 0, usage:18.24 });
  const plan = {
    id: planId, organization_id: org, chantier_id: project, deleted_at: null,
    name: 'SPA', revision_code: clip.revision, uri: 'btmedia://' + alternative, file_type: 'pdf',
  };
  const config = { organization_id: org, chantier_id: project, enabled: true, ai_enabled: true, manual_company_ids: [] as string[] };
  const tables: Record<string, RecordRow[]> = {
    site_plans: [plan], chantiers: [{ id: project, organization_id: org, company_ids: ['company'], deleted_at: null }],
    companies: ['company', 'excluded'].map(cid => ({ id: cid, organization_id: org, name: cid })),
    lots: [{ id: 'air', organization_id: org, chantier_id: project, name: 'Air', company_id: 'company' }],
    reserves: [], site_plan_progress: [],
  };
  const drafts: RecordRow[] = [];
  const controls = { allowed: true, lookupFailure: false, storageFailure: false, uploadSize: 0, contentType: String(clip.mime),
    custom: null as RecordRow | null, analyzeQuota: true, startQuota: true, replay: false,
    ledgerFailure:false, badLedger:false, failSettlement:false, spent:0,
    duringSigning:()=>{}, duringDownload:()=>{} };
  const events = { quotas: [] as string[], tickets: [] as string[], downloads: 0, commits: 0, notifications: [] as string[][],
    ledger:[] as RecordRow[], holds:new Map<string,number>(), readLifetimes:[] as number[] };
  const jobs: (() => Promise<void>)[] = [];
  const created = [{ id: 'RSV-1', itemId: item.id, number: 69 }, { id: 'RSV-2', itemId: alternative, number: 70 }];
  const key = [org, owner, id, 'video'].join('/');
  mocks.user = {
    from(name: string) { assert.ok(tables[name]); return query(tables[name]); },
    async rpc(name: string, args: RecordRow) {
      if (name === 'can_create_video_inspection') return controls.lookupFailure
        ? { data: null, error: { code:'TIMEOUT' } }
        : { data: controls.allowed && args.p_plan_id === planId };
      assert.equal(name, 'commit_video_inspection');
      assert.equal(args.p_id, id);
      assert.equal(args.p_version, drafts[0].version);
      assert.deepEqual(args.p_items.map((r: InspectionItem) => r.id), [item.id, alternative]);
      events.commits++;
      Object.assign(drafts[0], { status: 'committed', created_reserves: created, version: args.p_version + 1 });
      return { data: { created, replayed: controls.replay } };
    },
  };
  const admin = {
    from(name: string) {
      if (name === 'inspection_projects') return query([config]);
      if (name === 'inspection_responsibilities') return query([]);
      assert.equal(name, 'video_inspections');
      return query(drafts, input => {
        assert.equal(input.owner_id, owner);
        assert.equal(input.organization_id, org);
        assert.equal(input.chantier_id, project);
        assert.ok(!drafts.some(row => row.id === input.id));
        drafts.push({ ...structuredClone(input), source_ref: plan.uri, version: 1, status: 'uploading',
          created_at: new Date().toISOString(), updated_at: new Date().toISOString(), expires_at: '2100-01-01',
          video_deleted_at: null, attempts: 0, frames: {}, items: [], created_reserves: [], error: '' });
      });
    },
    async rpc(name: string, args: RecordRow) {
      if(name==='inspection_ai_budget') {
        events.ledger.push(args);
        const {p_operation:op,p_neurons:cost,p_reservation:key}=args;
        if(controls.ledgerFailure) return {data:null,error:{code:'timeout'}};
        if(controls.badLedger) return {data:{ok:true,remaining:10_000}};
        assert.ok(!('p_organization_id' in args));
        assert.ok(!('p_account_total' in args) && !('p_measured_at' in args));
        const remaining=()=>Math.max(0,10_000-(controls.analyzeQuota?controls.spent:10_000)-
          [...events.holds.values()].reduce((a,b)=>a+b,0));
        let ok=true;
        if(op==='reserve') {
          events.quotas.push('analyze');
          assert.match(key,/^[0-9a-f-]{36}$/);
          ok=cost<=remaining() && !events.holds.has(key);
          if(ok) events.holds.set(key,cost);
        } else if(op==='settle') {
          if(controls.failSettlement) throw Error('settlement unavailable');
          assert.ok(events.holds.delete(key));
          controls.spent+=cost;
        } else assert.equal(op,'read');
        return {data:{ok,used:controls.analyzeQuota?controls.spent:10_000,limit:10_000,remaining:remaining(),
          blocked:remaining()<cost,estimated:false}};
      }
      assert.equal(name, 'claim_inspection_quota');
      assert.equal(args.p_organization_id, org);
      assert.equal(args.p_action,'start');
      events.quotas.push(args.p_action);
      return { data: controls.startQuota };
    },
    storage: {
      from(bucket: string) {
        assert.equal(bucket, 'inspection-videos');
        return {
          info(path: string) {
            assert.equal(path, key);
            if (controls.storageFailure) return {data:null,error:{status:503}};
            return controls.uploadSize ? { data: { size: controls.uploadSize, contentType: controls.contentType, metadata: controls.custom } }
              : { data: null, error: { status: 404 } };
          },
          createSignedUploadUrl(path: string, options: object) {
            assert.equal(path, key);
            assert.deepEqual(options, { upsert: false });
            events.tickets.push(path);
            controls.duringSigning();
            return { data: { signedUrl: 'https://storage.invalid/upload/' + events.tickets.length } };
          },
          createSignedUrl(path: string, ttl: number) {
            assert.equal(path, key);
            events.readLifetimes.push(ttl);
            controls.duringSigning();
            return { data: { signedUrl: 'https://storage.invalid/video' } };
          },
          async download(path: string) {
            assert.equal(path, key);
            events.downloads++;
            controls.duringDownload();
            return { data: new Blob([Uint8Array.from(Buffer.from('000000206674797069736f6d0000000069736f6d6d70343269736f3261766331', 'hex'))]) };
          },
        };
      },
    },
  };
  const authority = { organizationId: org, userId: owner, membershipStatus: 'active' };
  const auth = { token: 'user-session', authority, supabase: admin };
  async function call(action: string, params: RecordRow = {}) {
    const { inspectVideo } = await import(/* @vite-ignore */ service);
    return inspectVideo(auth, { action, id, ...params }, (job: () => Promise<void>) => jobs.push(job),
      async (ids: string[]) => { events.notifications.push(ids); });
  }
  async function begin(allowAI = false) {
    await call('start', { ...clip, allowAI });
    controls.uploadSize = clip.size;
    return call('complete');
  }
  async function flush() { while (jobs.length) await jobs.shift()!(); }
  return { plan, config, tables, authority, drafts, controls, events, jobs, created, call, begin, flush };
}

it('bounds playback by both the original expiry and the normal 30-minute limit', async () => {
  const f=fixture();
  await f.begin();
  await f.call('get');
  assert.deepEqual(f.events.readLifetimes,[1800]);
  const expires=new Date(Date.now()+60_000).toISOString();
  f.drafts[0].expires_at=expires;
  assert.ok((await f.call('get')).videoUrl);
  assert.ok(f.events.readLifetimes[1]>0 && f.events.readLifetimes[1]<=55);
  assert.equal(f.drafts[0].expires_at,expires);
  f.drafts[0].expires_at=new Date(Date.now()+3000).toISOString();
  await assert.rejects(f.call('get'),{code:'FORBIDDEN'});
  assert.equal(f.events.readLifetimes.length,2);
});

it('does not renew late PUTs but accepts an already received video until expiry', async () => {
  const f=fixture();
  await f.call('start',clip);
  f.drafts[0].expires_at=new Date(Date.now()+600_000).toISOString();
  await assert.rejects(f.call('start',clip),{code:'UPLOAD'});
  assert.equal(f.events.tickets.length,1);
  f.controls.uploadSize=clip.size;
  assert.equal((await f.call('start',{...clip,resumeIfReceived:true})).confirmed,true);
  assert.equal(f.drafts[0].status,'review');
  assert.equal(f.events.tickets.length,1);
});

it('withholds GET and PUT tickets if signing would extend their lifetime past expiry',async()=>{
  const clock=vi.spyOn(Date,'now');
  try {
    for (const upload of [true,false]) {
      const now=new Date().getTime();
      clock.mockReturnValue(now);
      const f=fixture();
      if(upload) await f.call('start',clip);
      else await f.begin();
      f.drafts[0].expires_at=new Date(now+(upload?7_210_000:60_000)).toISOString();
      f.controls.duringSigning=()=>{clock.mockReturnValue(now+12_000);};
      await assert.rejects(upload?f.call('start',clip):f.call('get'),{code:upload?'UPLOAD':'FORBIDDEN'});
    }
  } finally {clock.mockRestore();}
});

it('does not forward video to AI if access expires or is revoked during download',async()=>{
  for(const reason of ['expiry','deletion','plan','consent','version']) {
    const f=fixture();
    await f.begin(true);
    f.controls.duringDownload=()=>{
      if(reason==='expiry') f.drafts[0].expires_at='2000-01-01';
      if(reason==='deletion') f.drafts[0].video_deleted_at=new Date().toISOString();
      if(reason==='plan') f.controls.allowed=false;
      if(reason==='consent') f.drafts[0].start_data.allowAI=false;
      if(reason==='version') f.drafts[0].version++;
    };
    await f.flush();
    assert.equal(f.events.downloads,1);
    assert.equal(mocks.sent,0);
    assert.deepEqual(f.events.notifications,[]);
  }
});

it('allows a listed manual choice without adding any automatic lot assignment', async () => {
  const f = fixture();
  f.config.manual_company_ids.push('excluded', 'other-org');
  f.tables.companies.push({ id: 'other-org', organization_id: alternative, name: 'other' });
  f.tables.lots[0].company_id = 'excluded';
  await f.begin();
  const review = await f.call('get');
  assert.deepEqual(review.context.companies.map((c: RecordRow) => c.id), ['company', 'excluded']);
  assert.equal(review.context.lots[0].companyId, undefined);
  assert.deepEqual(review.context.rules, []);
});

it('requires active plan access and an enabled project before issuing any ticket', async () => {
  const f = fixture();
  for (const disabled of ['membership', 'plan', 'project', 'organization']) {
    f.authority.membershipStatus = disabled === 'membership' ? 'inactive' : 'active';
    f.controls.allowed = disabled !== 'plan';
    f.config.enabled = disabled !== 'project';
    f.config.organization_id = disabled === 'organization' ? alternative : org;
    await assert.rejects(f.call('start', clip), { code: 'FORBIDDEN' });
    if (disabled !== 'membership') {
      assert.deepEqual(await f.call('list', { planId }), { enabled: false, inspections: [], aiAvailable: false });
    }
  }
  assert.equal(f.drafts.length, 0);
  assert.deepEqual(f.events.tickets, []);
});

it('binds drafts to the current user, organization, source, plan and expiry', async () => {
  const f = fixture();
  await f.begin();
  const base = structuredClone(f.drafts[0]);
  for (const patch of [
    { owner_id: alternative }, { organization_id: alternative }, { plan_id: 'other' },
    { chantier_id: 'other' }, { source_ref: 'changed' }, { revision: 'B' },
    { expires_at: '2000-01-01' }, { video_deleted_at: new Date().toISOString() },
  ]) {
    const rowId = alternative.slice(0, -1) + String(f.drafts.length);
    f.drafts.push({ ...base, ...patch, id: rowId });
    const code = 'source_ref' in patch || 'revision' in patch ? 'REVISION' : 'FORBIDDEN';
    await assert.rejects(f.call('get', { id: rowId }), { code });
  }
  const list = await f.call('list', { planId });
  assert.deepEqual(list.inspections.map((entry: RecordRow) => entry.id), [id]);
  await assert.rejects(f.call('get', { owner: alternative + '/' + org }), { code: 'FORBIDDEN' });
  f.plan.uri = 'replaced';
  await assert.rejects(f.call('get'), { code: 'REVISION' });
  assert.deepEqual((await f.call('list', { planId })).inspections, []);
});

it('distinguishes an unavailable access check or storage read from revocation or a missing file', async () => {
  const f=fixture();
  f.controls.lookupFailure=true;
  await assert.rejects(f.call('list',{planId}), {status:503,code:'UNAVAILABLE'});
  await assert.rejects(f.call('start',clip), {status:503});
  f.controls.lookupFailure=false;
  assert.equal((await f.call('list',{planId})).enabled,true);
  f.controls.storageFailure=true;
  await assert.rejects(f.call('start',clip), {status:503});
  assert.deepEqual(f.events.tickets,[]);
  assert.deepEqual(f.jobs,[]);
});

it('combines resume and receipt only for the same verified recording, retaining legacy clients',async()=>{
  const f=fixture();
  const body={...clip,resumeIfReceived:true};
  const ticket=await f.call('start',body);
  assert.ok(ticket.uploadUrl);
  assert.equal(ticket.confirmed,undefined);
  f.controls.uploadSize=clip.size-1;
  await assert.rejects(f.call('start',body),{code:'UPLOAD'});
  f.controls.uploadSize=clip.size;
  const legacy=await f.call('start',clip);
  assert.equal(legacy.confirmed,undefined);
  assert.equal(legacy.status,'uploading');
  await assert.rejects(f.call('start',{...body,allowAI:true}),{code:'CONFLICT'});
  const receipt={id,status:'review',confirmed:true};
  assert.deepEqual(await f.call('start',body),receipt);
  assert.deepEqual(await f.call('start',body),receipt);
  assert.deepEqual(f.events.quotas,['start']);
  assert.equal(f.events.tickets.length,1);
  assert.equal(f.jobs.length,0);
});

it('keeps restored files available without automatically using AI, including a late client receipt',async()=>{
  for(const manual of [true,false]){
    const f=fixture();
    const body={...clip,allowAI:true};
    await f.call('start',body);
    f.controls.uploadSize=clip.size;
    Object.assign(f.drafts[0],{status:'ready',version:2});
    assert.deepEqual(await f.call('start',{...body,resumeIfReceived:true}),{id,status:'ready',confirmed:true});
    assert.deepEqual(await f.call('complete'),{id,status:'ready'});
    assert.equal((await f.call('get')).status,'ready');
    assert.equal(f.jobs.length,0);
    assert.deepEqual(f.events.quotas,['start']);
    await assert.rejects(f.call('save',{items:[item],version:2}),{code:'CONFLICT'});
    await assert.rejects(f.call('save',{items:[],version:1}),{code:'CONFLICT'});
    await assert.rejects(f.call('analyze',{allowAI:false}),{code:'CONSENT'});
    if(manual){
      assert.equal((await f.call('save',{items:[],version:2})).version,3);
      assert.equal((await f.call('get')).status,'review');
      assert.equal(f.jobs.length,0);
    } else {
      assert.equal((await f.call('analyze',{allowAI:true})).status,'analyzing');
      assert.equal(f.jobs.length,1);
    }
    assert.equal(f.events.commits,0);
    assert.equal(f.events.notifications.length,0);
  }
});

it('resumes one upload without creating another draft or charging a second capture', async () => {
  const f = fixture();
  f.controls.startQuota = false;
  await assert.rejects(f.call('start', clip), { code: 'QUOTA' });
  f.controls.startQuota = true;
  await assert.rejects(f.call('start', { ...clip, revision: 'stale' }), { code: 'REVISION' });
  const first = await f.call('start', clip);
  const retry = await f.call('start', clip);
  assert.ok(first.uploadUrl && retry.uploadUrl && retry.uploadUrl !== first.uploadUrl);
  await assert.rejects(f.call('start', { ...clip, duration: 51 }), { code: 'CONFLICT' });
  f.controls.uploadSize = clip.size - 1;
  await assert.rejects(f.call('complete'), { code: 'UPLOAD' });
  f.controls.uploadSize = clip.size;
  assert.equal((await f.call('start', clip)).uploadUrl, undefined);
  assert.equal((await f.call('complete')).status, 'review');
  assert.equal((await f.call('complete')).status, 'review');
  assert.equal(f.drafts.length, 1);
  assert.equal(f.drafts[0].version, 2);
  assert.deepEqual(f.events.quotas, ['start', 'start']);
});

it('verifies actual object properties on both resume and completion, ignoring custom metadata', async () => {
  const f = fixture();
  await f.call('start', clip);
  f.controls.custom = { size: clip.size, mimetype: clip.mime };
  for (const [size, type] of [[clip.size - 1, clip.mime], [clip.size, 'text/plain']] as const) {
    f.controls.uploadSize = size;
    f.controls.contentType = type;
    await assert.rejects(f.call('start', clip), { code: 'UPLOAD' });
    await assert.rejects(f.call('complete'), { code: 'UPLOAD' });
    assert.equal(f.drafts[0].status, 'uploading');
  }
  f.controls.contentType = 'video/mp4; charset=binary';
  f.controls.custom = { size: 1, mimetype: 'text/plain' };
  assert.equal((await f.call('start', clip)).uploadUrl, undefined);
  assert.equal((await f.call('complete')).status, 'review');
  assert.equal(f.events.tickets.length, 1);
  assert.equal(f.events.downloads, 0);
});

it('keeps the video local to BuildTrack when consent, configuration or quota is missing', async () => {
  for (const reason of ['consent', 'project', 'configuration', 'quota']) {
    const f = fixture();
    f.config.ai_enabled = reason !== 'project';
    mocks.configured = reason !== 'configuration';
    f.controls.analyzeQuota = reason !== 'quota';
    const receipt = await f.begin(reason !== 'consent');
    assert.equal(receipt.status, reason === 'quota' ? 'failed' : 'review');
    if (reason === 'quota') {
      assert.equal(f.drafts[0].error, 'ai_budget');
      assert.equal((await f.call('list', { planId })).inspections[0].aiQuota, true);
      await assert.rejects(f.call('analyze', { allowAI: false }), { code: 'CONSENT' });
      await assert.rejects(f.call('analyze', { allowAI: 'true' }), { code: 'CONSENT' });
      assert.deepEqual(f.events.quotas, ['start', 'analyze']);
    } else assert.deepEqual(f.events.quotas, ['start']);
    await f.flush();
    assert.equal(f.events.downloads, 0);
    assert.equal(mocks.sent, 0);
  }
});

it('allows a new explicit request after the daily limit resets without automatic AI work or another upload', async () => {
  const f = fixture();
  f.controls.analyzeQuota = false;
  assert.equal((await f.begin(true)).status, 'failed');
  assert.equal((await f.call('get')).error, 'ai_budget');
  f.controls.analyzeQuota = true;
  f.drafts[0].updated_at = new Date(Date.now() - 86400000).toISOString();
  assert.equal((await f.call('get')).error, 'ai_deferred');
  assert.equal((await f.call('list', {planId})).inspections[0].aiQuota, undefined);
  assert.equal(f.jobs.length, 0);
  assert.equal((await f.call('complete')).status, 'failed');
  assert.deepEqual(f.events.quotas, ['start','analyze']);
  await assert.rejects(f.call('analyze', { allowAI:false }), { code:'CONSENT' });
  assert.equal((await f.call('analyze', { allowAI:true })).status, 'analyzing');
  assert.equal(f.jobs.length, 1);
  assert.equal(f.events.tickets.length, 1);
  assert.deepEqual(f.events.quotas, ['start','analyze','analyze']);
});

it('rechecks permission at task execution and delivers only suggestions before human review', async () => {
  for (const revoked of [true, false]) {
    const f = fixture();
    assert.equal((await f.begin(true)).status, 'analyzing');
    await f.call('complete');
    assert.equal(f.jobs.length, 1);
    f.controls.allowed = !revoked;
    await f.flush();
    assert.equal(f.events.downloads, revoked ? 0 : 1);
    assert.equal(mocks.sent, revoked ? 0 : 1);
    assert.equal(f.events.commits, 0);
    assert.deepEqual(f.events.notifications, []);
    if (!revoked) {
      const review = await f.call('get');
      assert.equal(review.status, 'review');
      assert.equal(review.items[0].confirmed, false);
      assert.deepEqual(review.context.companies.map((c: RecordRow) => c.id), ['company']);
    }
  }
});

it('confirms two independent frames atomically and never notifies twice on either replay path', async () => {
  for (const replay of [false, true]) {
    const f = fixture();
    await f.begin();
    const version = (await f.call('save', { version: 2, items: [item] })).version;
    await assert.rejects(f.call('save', { version: 2, items: [] }), { code: 'CONFLICT' });
    const items: InspectionItem[] = [];
    for (const itemId of [item.id, alternative]) {
      const { photoRef } = await f.call('frame', { itemId, version, jpeg: 'mock' });
      items.push({ ...item, id: itemId, photoRef, confirmed: true });
    }
    assert.equal(mocks.frames, 2);
    await assert.rejects(f.call('commit', { version, items: [{ ...items[0], confirmed: false }] }), { code: 'CONFIRM' });
    await assert.rejects(f.call('commit', { version, items: [{ ...items[0], photoRef: items[1].photoRef }] }), { code: 'PHOTO' });
    assert.equal(f.events.commits, 0);
    f.controls.replay = replay;
    assert.deepEqual(await f.call('commit', { version, items }), { created: f.created, replayed: replay });
    assert.deepEqual(await f.call('commit', { version, items }), { created: f.created, replayed: true });
    await f.flush();
    assert.equal(f.events.commits, 1);
    assert.deepEqual(f.events.notifications, replay ? [] : [['RSV-1', 'RSV-2']]);
  }
});

it('resumes a restored video in manual mode and appends AI without replacing the draft or its frame',async()=>{
  const f=fixture();
  await f.begin();
  Object.assign(f.drafts[0],{status:'ready'});
  const manual={...item,source:'ai',confirmed:true,responsible:'Ana',deadline:'2027-01-03',x:10.45};
  const {version}=await f.call('save',{items:[manual],version:2,editDraft:true});
  const first=await f.call('get');
  assert.equal(first.aiBudget.remaining,10_000);
  assert.equal(first.aiAttemptsRemaining,3);
  assert.deepEqual(first.items,[{...manual,source:'manual'}]);
  const {photoRef}=await f.call('frame',{version,itemId:item.id,jpeg:'mock'});
  const suggestion={...item,id:alternative,title:'Otra abertura',at:10,confirmed:true};
  mocks.suggestions=[suggestion];
  await assert.rejects(f.call('analyze',{version}),{code:'CONSENT'});
  await assert.rejects(f.call('analyze',{allowAI:true}),{code:'CONFLICT'});
  await assert.rejects(f.call('analyze',{allowAI:true,version:2}),{code:'CONFLICT'});
  assert.deepEqual(f.events.quotas,['start']);
  const request={version,allowAI:true};
  const results=await Promise.allSettled([f.call('analyze',request),f.call('analyze',request)]);
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  assert.equal((await f.call('get')).status,'analyzing');
  await assert.rejects(f.call('save',{version,items:[]}),{code:'CONFLICT'});
  assert.equal(f.jobs.length,1);
  await f.flush();
  const after=await f.call('get');
  assert.equal(after.status,'review');
  assert.equal(after.version,version+2);
  assert.equal(after.aiBudget.remaining,10_000-18.24);
  assert.equal(after.aiAttemptsRemaining,2);
  assert.deepEqual(after.items,[first.items[0],{...suggestion,source:'ai',selected:false,confirmed:false}]);
  assert.equal(f.drafts[0].frames[item.id],photoRef);
  assert.deepEqual(f.events.quotas,['start','analyze']);
  assert.equal(mocks.sent,1);
  assert.equal(f.events.commits,0);
  assert.deepEqual(f.events.notifications,[]);
  assert.equal((await f.call('start',{...clip,resumeIfReceived:true})).confirmed,true);
  assert.equal(f.jobs.length,0);
  const next=await f.call('save',{version:after.version,items:[after.items[0],{...after.items[1],source:'manual',description:'Revisado'}]});
  await f.call('analyze',{version:next.version,allowAI:true});
  await f.flush();
  const reopened=await f.call('get');
  assert.equal(reopened.items.length,2);
  assert.equal(reopened.items[1].source,'ai');
  assert.equal(reopened.items[1].description,'Revisado');
});

it('preserves legacy drafts on quota refusal, invalid AI results, revoked access, timeout and late completion',async()=>{
  for(const reason of ['quota','malformed','revoked','timeout']) {
    const f=fixture();
    await f.begin();
    const previous={...item,at:1.75,confirmed:true};
    Object.assign(f.drafts[0],{items:[previous],frames:{[item.id]:'btmedia://'+item.id}});
    f.controls.analyzeQuota=reason!=='quota';
    if(reason==='malformed') mocks.suggestions=[{...item,id:alternative,at:120}];
    await f.call('analyze',{version:2,allowAI:true});
    if(reason==='revoked') f.controls.allowed=false;
    if(reason==='timeout') {
      f.drafts[0].updated_at=new Date(Date.now()-200_000).toISOString();
      const expired=await f.call('get');
      assert.equal(expired.error,'ai_timeout');
    }
    await f.flush();
    f.controls.allowed=true;
    const result=await f.call('get');
    assert.equal(result.status,'failed');
    assert.equal(result.version,4);
    assert.deepEqual(result.items,[previous]);
    assert.deepEqual(f.drafts[0].frames,{[item.id]:'btmedia://'+item.id});
    assert.equal(result.aiAttemptsRemaining,reason==='quota'?3:2);
    if(reason==='quota') assert.equal(result.aiBudget.remaining,0);
    if(reason==='malformed') {
      assert.equal(result.aiBudget.used,18.24);
      assert.equal(f.events.holds.size,0);
      assert.equal(f.events.ledger.filter(v=>v.p_operation==='settle').length,1);
    }
    assert.equal(mocks.sent,reason==='malformed'?1:0);
    await assert.rejects(f.call('save',{items:[],version:4}),{code:'CONFLICT'});
    const manual=await f.call('save',{items:[previous],version:4,editDraft:true});
    assert.deepEqual((await f.call('get')).items,[{...previous,source:'legacy'}]);
    assert.equal((await f.call('save',{version:manual.version,items:[],clearDraft:true})).version,6);
  }
});

it('suppresses repeat findings at the same instant, respects capacity and never reopens a committed inspection',async()=>{
  const f=fixture();
  await f.begin();
  const existing=Array.from({length:19},(_,i)=>({...item,id:alternative.slice(0,-4)+String(i).padStart(4,'0'),at:3+i}));
  f.drafts[0].items=existing;
  const suggestion={...item,id:owner,at:40,title:'Nueva'};
  mocks.suggestions=[{...item,title:' CONDÚCTO '},suggestion,{...item,id:alternative,at:44,title:'Otra'}];
  await f.call('analyze',{version:2,allowAI:true});
  await f.flush();
  const result=await f.call('get');
  assert.equal(result.items.length,20);
  assert.deepEqual(result.items.slice(0,19),existing);
  assert.equal(result.items[19].title,suggestion.title);
  await assert.rejects(f.call('analyze',{version:result.version,allowAI:true}),{code:'LIMIT'});
  Object.assign(f.drafts[0],{items:[item],attempts:3});
  await assert.rejects(f.call('analyze',{version:result.version,allowAI:true}),{code:'UNAVAILABLE'});
  Object.assign(f.drafts[0],{status:'committed',attempts:1});
  assert.equal((await f.call('get')).aiAvailable,false);
  await assert.rejects(f.call('analyze',{version:result.version,allowAI:true}),{code:'CONFLICT'});
  assert.deepEqual(f.events.quotas,['start','analyze']);
  assert.equal(f.jobs.length,0);
});

it('preserves the initial ledger balance and settles one server hold even on an empty result',async()=>{
  const f=fixture();
  await f.begin();
  Object.assign(f.drafts[0],{status:'failed',error:'ai_quota'});
  f.controls.spent=44.079;
  const opened=await f.call('get');
  assert.equal(opened.error,'ai_deferred');
  assert.equal(opened.aiAvailable,true);
  assert.equal(opened.aiQuota,undefined);
  assert.equal(opened.aiBudget.used,44.079);
  assert.equal(opened.aiBudget.estimated,false);
  assert.equal(f.events.ledger[0].p_operation,'read');
  mocks.suggestions=[];
  const request={version:opened.version,allowAI:true,p_reservation:id,p_neurons:0,p_account_total:0};
  await f.call('analyze',request);
  await assert.rejects(f.call('analyze',request),{code:'CONFLICT'});
  await f.flush();
  assert.equal(mocks.sent,1);
  assert.deepEqual(f.events.ledger.map(row=>row.p_operation),['read','reserve','settle']);
  const [,reserved,settled]=f.events.ledger;
  assert.equal(reserved.p_account_total,undefined);
  assert.equal(reserved.p_measured_at,undefined);
  assert.notEqual(reserved.p_reservation,id);
  assert.equal(reserved.p_neurons,350);
  assert.deepEqual(settled,{p_operation:'settle',p_reservation:reserved.p_reservation,p_neurons:18.24});
  assert.equal(f.events.holds.size,0);
  assert.equal((await f.call('get')).aiBudget.used,44.079+18.24);
});

it('blocks spending on insufficient balance or unavailable ledger without preventing manual review',async()=>{
  for(const reason of ['insufficient','timeout','malformed']) {
    const f=fixture();
    f.controls.spent=9991;
    f.controls.ledgerFailure=reason==='timeout';
    f.controls.badLedger=reason==='malformed';
    assert.equal((await f.begin(true)).status,'failed');
    const opened=await f.call('get');
    assert.equal(opened.aiAvailable,false);
    assert.equal(opened.aiAttemptsRemaining,3);
    if(reason==='insufficient') {
      assert.equal(opened.aiBudget.blocked,true);
      assert.equal(opened.aiBudget.remaining,9);
      assert.equal(opened.error,'ai_budget');
    } else {
      assert.equal(opened.aiBudget,undefined);
      assert.equal(opened.error,'ai_unavailable');
    }
    await f.call('save',{version:opened.version,items:[item]});
    assert.equal((await f.call('get')).items[0].title,item.title);
    assert.equal(f.events.downloads,0);
    assert.equal(f.events.holds.size,0);
    assert.equal(f.jobs.length,0);
    assert.equal(mocks.sent,0);
  }
});

it('keeps the conservative hold on missing receipts or failed settlement without losing proposals',async()=>{
  for(const reason of ['missing','timeout']) {
    const f=fixture();
    f.controls.spent=9650;
    f.controls.failSettlement=reason==='timeout';
    if(reason==='missing') mocks.usage=undefined;
    assert.equal((await f.begin(true)).status,'analyzing');
    assert.deepEqual([...f.events.holds.values()],[350]);
    await f.flush();
    const result=await f.call('get');
    assert.equal(result.status,'review');
    assert.equal(result.items.length,1);
    assert.equal(result.aiBudget.blocked,true);
    assert.equal(result.aiBudget.remaining,0);
    assert.equal(f.events.holds.size,1);
    assert.equal(f.events.ledger.filter(v=>v.p_operation==='settle').length,reason==='missing'?0:1);
    assert.equal(mocks.sent,1);
  }
});

it('binds evidence to the initial proposal and separates pending, rejected, accepted and edited feedback',async()=>{
  const f=fixture();
  const evidence={source:'both' as const,at:3,checked:true,speechAt:2.5};
  mocks.suggestions=[{...item,evidence}];
  await f.begin(true);
  await f.flush();
  let view=await f.call('get');
  assert.equal(view.items[0].decision,'pending');
  const save=async(change:Partial<InspectionItem>)=>{
    const row={...view.items[0],...change,source:'manual',evidence:{at:90,source:'speech',checked:false},wasEdited:false};
    await f.call('save',{version:view.version,items:[row]});
    view=await f.call('get');
    assert.equal(view.items[0].source,'ai');
    assert.deepEqual(view.items[0].evidence,evidence);
    return view.items[0].decision;
  };
  assert.equal(await save({decision:'accepted'}),'pending');
  assert.equal(await save({decision:'rejected',confirmed:true}),'rejected');
  assert.equal(view.items[0].confirmed,false);
  assert.equal(await save({decision:'pending'}),'pending');
  assert.equal(await save({selected:true,responsible:'A'}),'accepted');
  assert.equal(await save({at:10,title:'Correction'}),'edited');
  assert.equal(await save({selected:false,decision:'rejected'}),'rejected');
  assert.equal(await save({selected:true,decision:'accepted'}),'edited');
  await f.call('save',{version:view.version,items:[...view.items,{...item,id:alternative,evidence,decision:'accepted',source:'ai'}]});
  const manual=(await f.call('get')).items[1];
  assert.equal(manual.source,'manual');
  assert.equal(manual.evidence,undefined);
  assert.equal(manual.decision,undefined);
});

it('offers only the active plan level and accessible manual companies for the editor',async()=>{
  const f=fixture();
  const building = {id:'b1',name:'Villa',levels:[
    {id:'l1',name:'RDC',zones:[{name:'Hall'}, {name:' Hall '}, 'Studio', null, {name:'x'.repeat(121)}]},
    {id:'l2',name:'1er',zones:[{name:'Chambre'}]},
  ]};
  Object.assign(f.tables.chantiers[0],{name:'Chantier test',buildings:JSON.stringify([building,
    {id:'b2',name:'Villa',levels:[{id:'l3',name:'RDC',zones:[{name:'Autre bâtiment'}]}]}])});
  Object.assign(f.plan, {building:'Villa',building_id:'b1',level:'RDC',level_id:'l1'});
  f.config.manual_company_ids.push('excluded','company','elsewhere');
  f.tables.companies.push({id:'another',organization_id:org,name:'company'});
  await f.begin();
  const {context}=await f.call('get');
  assert.equal(context.siteName,'Chantier test');
  assert.deepEqual(context.zoneNames,['Hall','Studio']);
  assert.deepEqual(context.manualCompanyIds,['excluded']);
  assert.deepEqual(context.ambiguousCompanyIds,['company']);
  assert.equal(context.companies.length,2);
  assert.equal(mocks.sent,0);
  Object.assign(f.plan,{building_id:'', level_id:''});
  assert.deepEqual((await f.call('get')).context.zoneNames,[], 'ambiguous building names');
  f.tables.chantiers[0].buildings=[building];
  assert.deepEqual((await f.call('get')).context.zoneNames,['Hall','Studio']);
  f.tables.chantiers[0].buildings='invalid';
  assert.deepEqual((await f.call('get')).context.zoneNames,[]);
});

it('round trips a checked pin and an unmodified old draft without starting analysis', async()=>{
  const f=fixture();
  await f.begin();
  const initial=await f.call('get');
  const old = {...item, id:alternative, title:'',description:'',lotId:'',companyId:'',selected:false};
  await f.call('save',{version:initial.version,items:[item,old],editDraft:true});
  const first=await f.call('get');
  assert.equal(first.items[1].pointVerified,undefined);
  await f.call('save',{version:first.version,items:[{...first.items[0],pointVerified:true},first.items[1]],editDraft:true});
  const result=await f.call('get');
  assert.equal(result.items[0].pointVerified,true);
  assert.deepEqual(result.items[1],first.items[1]);
  assert.equal(result.items[0].selected,true);
  assert.equal(mocks.sent,0);
  assert.equal(f.events.commits,0);
});
