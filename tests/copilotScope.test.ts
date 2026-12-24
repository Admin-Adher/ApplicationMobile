import { catalogInput, openingPlan } from '../lib/copilot/catalog';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Input } from '../lib/copilot/contracts';
import type { AuthenticatedRequest } from '../vercel-app/lib/server-auth';
import { civilDay, parseInput, readCopilotBody } from '../vercel-app/lib/copilot-input';

const mocks = vi.hoisted(() => ({ client: vi.fn(), sign: vi.fn() }));
vi.mock('../vercel-app/lib/server-auth', () => ({ createUserScopedClient: mocks.client }));
vi.mock('../vercel-app/lib/private-media-server', () => ({ resolveAuthorizedMediaRefs: mocks.sign }));
// As for video inspection tests, keep the Next server's internal @/ aliases
// out of Expo's TypeScript graph while exercising the actual server module.
type Row = Record<string, unknown>;
type Scope = { user: unknown; org: string; projectId: string; canCreate: boolean; canExport: boolean; enabled: boolean };
type SnapshotRows = Record<'reserves' | 'tasks' | 'visits' | 'documents' | 'plans' | 'companies' | 'lots', Row[]>;
let openScope: (auth: AuthenticatedRequest, input: Input, readPlanIdentity?: boolean, withPicker?: boolean) => Promise<Scope>;
let resolveFile: (auth: AuthenticatedRequest, scope: Scope, input: Input) => Promise<{ assetId: string; url: string }>;
let snapshot: (scope: Scope, input: Input) => Promise<SnapshotRows>;
beforeAll(async () => {
  const moduleUrl = pathToFileURL(resolve(import.meta.dirname, '../vercel-app/lib/copilot-scope.ts')).href;
  ({ openScope, resolveFile, snapshot } = await import(/* @vite-ignore */ moduleUrl));
});
beforeEach(() => {
  mocks.client.mockReset();
  mocks.sign.mockReset();
});

const base: Input = { projectId: 'site-a', task: 'catalog', lang: 'fr' };
const minimalPlan: Input = { ...base, task: 'plan', planId: 'current' };
const minimalDoc: Input = { ...base, task: 'search', documentId: 'manual' };
const member = { organization_id: 'our-org', chantier_id: base.projectId };
const plan = {
  ...member, id: 'current', uri: 'btmedia://current', deleted_at: null, file_deleted_at: null,
  replaced_by_plan_id: null, is_latest_revision: true, file_type: 'pdf',
};
const company = { id: 'one', name: 'Plomberie', organization_id: member.organization_id };
const site = { id: base.projectId, name: 'Chantier A', organization_id: member.organization_id, deleted_at: null, company_ids: ['one'] };
const reservation = { ...member, id: 'visible', deleted_at: null, archived_at: null };
const signed = { assetId: 'asset-current', url: 'https://storage.invalid/signed' };

// Model the PostgREST operations actually used by scope. Decoy rows are
// intentionally visible to the double until correct filters are applied.
function fixture(waitForConfig?: Promise<void>) {
  const rows: Record<string, Row[]> = {
    chantiers: [{ ...site }],
    inspection_projects: [{ ...member, enabled: true, ai_enabled: true }],
    companies: [company, { ...company, id: 'two', name: 'Peinture' }, { ...company, organization_id: 'other' }],
    reserves: [reservation, { ...reservation, id: 'archived', archived_at: 'yesterday' },
      { ...reservation, id: 'deleted', deleted_at: 'today' }],
    lots: [{ ...member, id: 'lot', company_id: 'one' }],
    visites: [{ ...member, id: 'tour' }],
    tasks: [{ ...member, id: 'task' }],
    documents: [{ ...member, id: 'manual', uri: 'btmedia://manual' }],
    site_plans: [plan, { ...plan, id: 'legacy', is_latest_revision: null, file_type: 'image' },
      { ...plan, id: 'old', is_latest_revision: false }, { ...plan, id: 'deleted', deleted_at: 'today' },
      { ...plan, id: 'removed', file_deleted_at: 'today' }, { ...plan, id: 'replaced', replaced_by_plan_id: 'current' },
      { ...plan, id: 'unsupported', file_type: 'dxf' }],
  };
  for (const [table, records] of Object.entries(rows)) {
    if (table === 'companies' || table === 'chantiers') continue;
    records.push({ ...records[0], id: 'foreign', organization_id: 'other' },
      { ...records[0], id: 'elsewhere', chantier_id: 'site-b' });
  }
  const projections: Array<[string,string]> = [];
  const ranges: Array<[string, number, number]> = [];
  const unavailable = new Set<string>();
  const query = (table: string) => {
    const filters: Array<(r: Row) => boolean> = [];
    const match = () => rows[table].filter(r => filters.every(fn => fn(r)));
    let order: string | undefined;
    return {
      select(fields: string) { projections.push([table,fields]); return this; },
      eq(key: string, value: unknown) { filters.push(r => r[key] === value); return this; },
      is(key: string, value: unknown) { return this.eq(key, value); },
      in(key: string, values: unknown[]) { filters.push(r => values.includes(r[key])); return this; },
      or(condition: string) {
        expect(condition).toBe('is_latest_revision.is.null,is_latest_revision.eq.true');
        filters.push(r => r.is_latest_revision === null || r.is_latest_revision === true);
        return this;
      },
      order(key: string) { order = key; return this; },
      range(start: number, end: number) {
        expect(order).toBe('id');
        ranges.push([table, start, end]);
        const error = unavailable.has(table) || unavailable.has(table + ':' + start);
        return { data: error ? null : match().slice(start, end + 1), error: error ? {} : null };
      },
      maybeSingle() {
        const matches = match();
        const result = { data: matches[0] ?? null, error: unavailable.has(table) || matches.length > 1 ? {} : null };
        if (table === 'inspection_projects' && waitForConfig) return waitForConfig.then(() => result);
        return result;
      },
    };
  };
  const user = { from: vi.fn(query) };
  const service = { from: vi.fn(query) };
  const auth: AuthenticatedRequest = {
    authority: {
      organizationId: member.organization_id, userId: 'user', membershipStatus: 'active', companyId: null,
      role: 'conducteur', roleVersion: 1, isPlatformAdmin: false, permissionsOverride: {}, email: '',
    },
    supabase: service as unknown as AuthenticatedRequest['supabase'], token: 'test-session',
  };
  mocks.client.mockImplementation(token => token === 'test-session' ? user : null);
  mocks.sign.mockResolvedValue([signed]);
  return { auth, rows, user, service, unavailable, ranges, projections };
}

describe('Copilot site authority', () => {
  it.each(['super_admin', 'admin', 'conducteur', 'chef_equipe'])('resolves %s from the active session', async role => {
    const { auth, user, service } = fixture();
    auth.authority.role = role;
    const scope = await openScope(auth, base);
    expect(scope).toMatchObject({ enabled: true, canCreate: true, canExport: role !== 'chef_equipe', projectId: base.projectId });
    expect(mocks.client).toHaveBeenCalledWith(auth.token);
    expect(scope.user).toBe(user);
    expect(service.from.mock.calls).toEqual([['inspection_projects']]);
    expect(user.from.mock.calls).toEqual([['chantiers']]);
  });

  it('omits the building tree on plan and plan picker reads only', async () => {
    const {auth, projections} = fixture();
    await openScope(auth, minimalPlan);
    await openScope(auth, {...base, catalogFor:'plan'});
    await openScope(auth, base);
    expect(projections.filter(([table]) => table === 'chantiers')).toEqual([
      ['chantiers','id,name'], ['chantiers','id,name'], ['chantiers','id,name,company_ids,buildings'],
    ]);
  });

  it.each(['file','memory'])('overlaps only the RLS lookup for %s and consumes it once', async mode => {
    let release!: () => void;
    const {auth, user, rows} = fixture(new Promise<void>(resolve => { release = resolve; }));
    const input = mode === 'file' ? parseInput(minimalPlan,true)
      : {...minimalPlan,assetId:signed.assetId,page:1};
    const pending = openScope(auth,input,true).then(scope => resolveFile(auth,scope,input).then(() => scope));
    await Promise.resolve();
    expect(user.from.mock.calls).toEqual([['chantiers'],['site_plans']]);
    expect(mocks.sign).not.toHaveBeenCalled();
    release();
    const scope = await pending;
    expect(user.from.mock.calls.filter(([table]) => table === 'site_plans')).toHaveLength(1);
    expect(mocks.sign).toHaveBeenCalledTimes(1);
    expect(mocks.sign).toHaveBeenCalledWith(auth,[plan.uri],180,{id:plan.id,assetId:input.assetId});
    rows.site_plans = [];
    await expect(resolveFile(auth,scope,input)).rejects.toMatchObject({code:'FORBIDDEN'});
    await expect(resolveFile(auth,await openScope(auth,input,true),input)).rejects.toMatchObject({code:'FORBIDDEN'});
    expect(mocks.sign).toHaveBeenCalledTimes(1);
  });

  it('does not use a concurrent plan read for a refused site, another request or a model prompt', async () => {
    const {auth,user,rows} = fixture();
    const scope = await openScope(auth,minimalPlan,true);
    rows.site_plans = [];
    await expect(resolveFile(auth,scope,{...minimalPlan})).rejects.toMatchObject({code:'FORBIDDEN'});
    user.from.mockClear();
    await openScope(auth,{...minimalPlan,question:'',assetId:signed.assetId});
    expect(user.from.mock.calls).toEqual([['chantiers']]);
    rows.inspection_projects[0].enabled = false;
    await expect(openScope(auth,minimalPlan,true)).rejects.toMatchObject({code:'FORBIDDEN'});
    expect(mocks.sign).not.toHaveBeenCalled();
  });

  it('rejects unauthorized roles and inactive memberships before touching any site', async () => {
    for (const change of [{ role: 'magasinier' }, { role: 'sous_traitant' }, { role: 'observateur' },
      { role: 'unknown' }, { membershipStatus: 'revoked' }, { membershipStatus: null },
      { organizationId: null }, { userId: '' }]) {
      const { auth, service } = fixture();
      Object.assign(auth.authority, change, { permissionsOverride: { canCreate: true } });
      await expect(openScope(auth, base)).rejects.toMatchObject({ code: 'FORBIDDEN' });
      expect(service.from).not.toHaveBeenCalled();
    }
    expect(mocks.client).not.toHaveBeenCalled();
  });

  it('enforces explicit create and export overrides independently of read access', async () => {
    const { auth } = fixture();
    auth.authority.role = 'chef_equipe';
    auth.authority.permissionsOverride = { canCreate: false, canExport: true };
    for (const task of ['dictate', 'photo', 'verify', 'reminder'] as const) {
      await expect(openScope(auth, { ...base, task })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    }
    expect(mocks.client).not.toHaveBeenCalled();
    await expect(openScope(auth, { ...base, task: 'summary' })).resolves.toMatchObject({ canCreate: false, canExport: true });
    auth.authority.role = 'admin';
    auth.authority.permissionsOverride.canExport = false;
    await expect(openScope(auth, base)).resolves.toMatchObject({ canExport: false });
  });

  it('requires both an accessible non-deleted site and its own enabled configuration', async () => {
    for (const patch of [{ deleted_at: 'yesterday' }, { organization_id: 'other' }, { id: 'site-b' }]) {
      const { auth, rows } = fixture();
      Object.assign(rows.chantiers[0], patch);
      await expect(openScope(auth, base)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    }
    const { auth, rows } = fixture();
    rows.inspection_projects[0].ai_enabled = false;
    await expect(openScope(auth, base)).resolves.toMatchObject({ enabled: false });
    rows.inspection_projects[0].enabled = false;
    await expect(openScope(auth, base)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    rows.inspection_projects.shift();
    await expect(openScope(auth, base)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('treats client, configuration and RLS failures as unavailable without falling back to service reads', async () => {
    const { auth, unavailable, service } = fixture();
    await expect(openScope({ ...auth, token: 'expired' }, base)).rejects.toMatchObject({ code: 'UNAVAILABLE' });
    for (const table of ['inspection_projects', 'chantiers']) {
      unavailable.add(table);
      await expect(openScope(auth, base)).rejects.toMatchObject({ code: 'UNAVAILABLE' });
      unavailable.clear();
    }
    expect(service.from.mock.calls).toEqual([['inspection_projects'], ['inspection_projects']]);
  });

  it('excludes unrelated, archived, deleted and obsolete records from all evidence', async () => {
    const { auth, service } = fixture();
    const input: Input = { ...base, task: 'chat' };
    const data = await snapshot(await openScope(auth, input), input);
    const ids = (rows: Row[]) => rows.map(row => row.id);
    expect(ids(data.reserves)).toEqual(['visible']);
    expect(ids(data.tasks)).toEqual(['task']);
    expect(ids(data.visits)).toEqual(['tour']);
    expect(ids(data.documents)).toEqual(['manual']);
    expect(ids(data.plans)).toEqual(['current', 'legacy']);
    expect(ids(data.companies)).toEqual(['one']);
    expect(ids(data.lots)).toEqual(['lot']);
    expect(service.from.mock.calls).toEqual([['inspection_projects']]);
  });

  it('loads every page without double-counting, refusing a partial snapshot if page two fails', async () => {
    const { auth, rows, ranges, unavailable } = fixture();
    const input: Input = { ...base, task: 'duplicates' };
    const scope = await openScope(auth, input);
    rows.reserves = Array.from({ length: 1001 }, (_, id) => ({ ...reservation, id }));
    const data = await snapshot(scope, input);
    expect(data.reserves).toEqual(rows.reserves);
    expect(ranges).toEqual([['reserves', 0, 499], ['reserves', 500, 999], ['reserves', 1000, 1499]]);
    unavailable.add('reserves:500');
    await expect(snapshot(scope, input)).rejects.toMatchObject({ code: 'UNAVAILABLE' });
  });

  it('never signs a stale, missing, foreign, inaccessible or unsupported file', async () => {
    const { auth, unavailable } = fixture();
    const scope = await openScope(auth, base);
    for (const planId of ['old', 'deleted', 'removed', 'replaced', 'unsupported', 'foreign', 'elsewhere', 'unknown']) {
      await expect(resolveFile(auth, scope, { ...minimalPlan, planId })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    }
    for (const documentId of ['foreign', 'elsewhere', 'unknown']) {
      await expect(resolveFile(auth, scope, { ...minimalDoc, documentId })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    }
    unavailable.add('documents');
    await expect(resolveFile(auth, scope, minimalDoc)).rejects.toMatchObject({ code: 'UNAVAILABLE' });
    expect(mocks.sign).not.toHaveBeenCalled();
  });

  it('only serves pins from the signed plan and reads them again under the caller’s rights', async () => {
    const {auth, service, rows, unavailable} = fixture();
    const scope = await openScope(auth, minimalPlan);
    const pin = { ...reservation, plan_id:'current', plan_number:4, plan_x:0, plan_y:100,
      title:'Reprise du joint', status:'open', description:'private details', photos:['private url'] };
    rows.reserves = [pin, ...[
      {plan_id:'legacy'}, {organization_id:'other'}, {chantier_id:'site-b'},
      {deleted_at:'today'}, {archived_at:'yesterday'},
    ].map((change,i)=>({...pin,...change,id:'wrong'+i,plan_number:10+i}))];
    const input=parseInput({...minimalPlan,planPins:[{number:999,x:10,y:15}]},true);
    expect(await resolveFile(auth,scope,input)).toEqual({...signed,planPinsPartial:false,
      planPins:[{id:pin.id,number:4,x:0,y:100,title:'Reprise du joint',status:'open'}]});
    expect((await snapshot(scope,input)).reserves).toEqual([pin]);
    rows.reserves[0].archived_at = 'just now';
    expect((await snapshot(scope,input)).reserves).toEqual([]);
    unavailable.add('reserves');
    await expect(snapshot(scope,input)).rejects.toMatchObject({code:'UNAVAILABLE'});
    expect(service.from.mock.calls).toEqual([['inspection_projects']]);
  });

  it('signs the reference from the caller-visible row and rechecks the asset after client extraction', async () => {
    const { auth, service } = fixture();
    const scope = await openScope(auth, base);
    const input = parseInput({ ...minimalDoc, url: 'https://untrusted.invalid', uri: 'btmedia://other' }, true);
    await expect(resolveFile(auth, scope, input)).resolves.toEqual(signed);
    expect(mocks.sign).toHaveBeenCalledWith(auth, ['btmedia://manual'], 180);
    await expect(resolveFile(auth, scope, { ...minimalPlan, assetId: signed.assetId })).resolves.toEqual(signed);
    expect(mocks.sign).toHaveBeenCalledWith(auth, ['btmedia://current'], 180);
    await expect(resolveFile(auth, scope, { ...input, assetId: 'superseded' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    for (const result of [[], [{ ...signed, url: 'http://insecure.invalid/' }]]) {
      mocks.sign.mockResolvedValueOnce(result);
      await expect(resolveFile(auth, scope, input)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    }
    expect(service.from.mock.calls).toEqual([['inspection_projects']]);
  });
});

describe('Copilot request boundary', () => {
  const chat = { ...base, task: 'chat', question: 'Où ?' };
  const jpeg = 'data:image/jpeg;base64,/9j/AAAA';
  const extracted = { ...minimalDoc, page: 2, pageCount: 85, assetId: 'asset', question: 'Joint ?',
    pages: [{ page: 3, text: 'Joint à reprendre' }] };
  const request = (body: string, headers: Record<string, string> = {}) => new Request('https://buildtrack.invalid/api/copilot', {
    method: 'POST', headers: { 'Content-Type': 'application/json; charset=utf-8', ...headers }, body,
  });

  it('discards caller-supplied permissions, system context, provider settings, identity and usage', () => {
    const raw = { ...chat, userId: 'admin', organizationId: 'other', model: 'chosen', context: 'private',
      role: 'system', canCreate: true, usage: 0, history: [{ role: 'user', text: ' Question ', tools: ['write'] }] };
    expect(parseInput(raw)).toEqual({ ...chat, images: [], history: [{ role: 'user', text: 'Question' }] });
    expect(parseInput({ ...raw, ...base })).toEqual(base);
    expect(parseInput({ ...extracted, ...raw, ...minimalDoc }, true)).toEqual(minimalDoc);
    expect(parseInput(minimalPlan, true)).toEqual(minimalPlan);
    expect(() => parseInput({ ...chat, planId: 'current' }, true)).toThrow('INVALID');
    expect(() => parseInput(base, true)).toThrow('INVALID');
  });

  it('rejects invalid identities, role injection, malformed dates and excessive history', () => {
    const turn = { role: 'assistant', text: 'ok' };
    const today = new Date().toISOString().slice(0, 10);
    expect(parseInput({ ...chat, today, history: Array(8).fill(turn) }).today).toBe(today);
    expect(civilDay('2024-02-29T13:00:00Z')).toBe('2024-02-29');
    expect(civilDay('2023-02-29')).toBe('');
    for (const patch of [{ projectId: '   ' }, { projectId: 'a\nb' }, { projectId: 'z'.repeat(256) }, { lang: 'de' },
      { task: '__proto__' }, { question: 'x'.repeat(4001) }, { question: ' \t ' }, { today: '2000-01-01' },
      { today: today + 'T12:00Z' }, { history: [{ ...turn, role: 'system' }] }, { history: Array(9).fill(turn) },
      { history: [{ ...turn, text: 'x'.repeat(1501) }] }, { task: 'visit' }, { task: 'reminder' }]) {
      expect(() => parseInput({ ...chat, ...patch })).toThrow();
    }
  });

  it('binds extracted passages to valid pages, asset, selection and per-page limits', () => {
    expect(parseInput(extracted)).toEqual({ ...extracted, images: [] });
    const late = { page: 81, text: 'explicit page' };
    expect(parseInput({ ...extracted, page: 81, pages: [late] }).pages).toEqual([late]);
    for (const patch of [{ page: 86 }, { page: 0 }, { pageCount: 10000 }, { assetId: '' }, { pages: [] },
      { pages: [late] }, { pages: [...extracted.pages, ...extracted.pages] },
      { pages: [{ page: 2, text: 'z'.repeat(1601) }] }, { pages: Array.from({ length: 8 }, (_, i) => ({ page: i + 1, text: 'x' })) },
      { ...minimalPlan, images: [jpeg] }]) expect(() => parseInput({ ...extracted, ...patch })).toThrow();
  });

  it('checks supported media counts and lengths before model-level JPEG validation', () => {
    const verify = { ...base, task: 'verify', reserveId: 'r' };
    const pair = [jpeg, jpeg + 'AAAA'];
    expect(parseInput({ ...verify, images: pair }).images).toEqual(pair);
    for (const images of [[], [jpeg], [jpeg, jpeg], [...pair, jpeg], ['https://other.invalid', jpeg]]) {
      expect(() => parseInput({ ...verify, images })).toThrow();
    }
    expect(() => parseInput({ ...base, task: 'photo', images: [jpeg + 'a'.repeat(1_400_000)] })).toThrow('TOO_LARGE');
    expect(() => parseInput({ ...chat, images: [jpeg] })).toThrow('INPUT');
  });

  it('refuses malformed JSON, non-JSON and oversized bodies even if content-length is missing or false', async () => {
    for (const body of ['{', 'null', '[]', '"not an object"', 'false']) {
      await expect(readCopilotBody(request(body))).rejects.toMatchObject({ code: 'INVALID' });
    }
    const body = JSON.stringify(chat);
    await expect(readCopilotBody(request(body, { 'Content-Type': 'text/plain' }))).rejects.toMatchObject({ code: 'INVALID' });
    await expect(readCopilotBody(request(body, { 'Content-Length': '3100001' }))).rejects.toMatchObject({ code: 'TOO_LARGE' });
    await expect(readCopilotBody(request(' '.repeat(3_100_001)))).rejects.toMatchObject({ code: 'TOO_LARGE' });
    await expect(readCopilotBody(request(JSON.stringify({ ...minimalDoc, note: 'é'.repeat(2050) }),
      { 'Content-Length': '1' }), true)).rejects.toMatchObject({ code: 'TOO_LARGE' });
  });

  it('reconstructs UTF-8 accents split between streamed chunks', async () => {
    const bytes = new TextEncoder().encode(JSON.stringify(chat));
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const byte of bytes) controller.enqueue(new Uint8Array([byte]));
        controller.close();
      },
    });
    const req = new Request('https://buildtrack.invalid/api/copilot', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body, duplex: 'half',
    } as RequestInit);
    await expect(readCopilotBody(req)).resolves.toEqual({ ...chat, images: [] });
  });
});

it('accepts a bounded page reference and reminder tone but no injected context or recipient',()=>{
  const question={...base, task:'chat', question:'Suite ?'};
  const focus={kind:'reserve', id:'visible'};
  expect(parseInput({...question,focus:{...focus,label:'untrusted'}}).focus).toEqual(focus);
  for (const invalid of [{...focus,kind:'__proto__'},{kind:'reserve'},'reserve',[]]) {
    expect(()=>parseInput({...question,focus:invalid})).toThrow();
  }
  expect(()=>parseInput({...base,task:'delays',focus})).toThrow();
  const reminder={...base,task:'reminder',companyId:'one',reserveId:'visible',tone:'firm'};
  const result=parseInput({...reminder,recipient:'untrusted'});
  expect(result).toMatchObject(reminder);
  expect(result).not.toHaveProperty('recipient');
  expect(()=>parseInput({...reminder,tone:'send'})).toThrow();
  expect(()=>parseInput({...reminder,reserveId:''})).toThrow();
});

it('rechecks the PDF revision and editing rights for detection without loading site issues',async()=>{
  const {auth,unavailable}=fixture();
  const input={...minimalPlan,planId:'current',ductScanRef:plan.uri};
  const scope=await openScope(auth,input);
  unavailable.add('reserves');
  await expect(resolveFile(auth,scope,input)).resolves.toMatchObject(signed);
  await expect(resolveFile(auth,scope,{...input,ductScanRef:'btmedia://other'})).rejects.toMatchObject({code:'FORBIDDEN'});
  await expect(resolveFile(auth,{...scope,canCreate:false},input)).rejects.toMatchObject({code:'FORBIDDEN'});
  auth.authority.permissionsOverride.canEdit=false;
  await expect(resolveFile(auth,scope,input)).rejects.toMatchObject({code:'FORBIDDEN'});
});

describe('Concurrent plan preview and picker', () => {
  it('overlaps only the first RLS page of labels and consumes that page once', async () => {
    let release!: () => void;
    const {auth,rows,ranges,projections}=fixture(new Promise<void>(resolve => { release=resolve; }));
    rows.site_plans.push(...Array.from({ length: 500 }, (_, i) => ({...plan,id:'p' + i})));
    const menu=catalogInput(base.projectId,'fr','plan');
    const pending=openScope(auth,minimalPlan,true,true);
    await Promise.resolve();
    expect(ranges).toEqual([['site_plans',0,499]]);
    expect(projections).toContainEqual(['site_plans','id,name,building,level,revision_code,revision_number,file_type']);
    expect(mocks.sign).not.toHaveBeenCalled();
    release();
    const scope=await pending;
    const result=await snapshot(scope,menu);
    expect(result.plans).toHaveLength(502);
    expect(ranges).toEqual([['site_plans',0,499],['site_plans',500,999]]);
    rows.site_plans=[];
    expect((await snapshot(scope,menu)).plans).toEqual([]);
    expect(ranges).toHaveLength(3);
  });

  it('keeps menu errors separate from the selected file and rejects a disabled site', async () => {
    const {auth,unavailable,rows}=fixture();
    unavailable.add('site_plans:0');
    const scope=await openScope(auth,minimalPlan,true,true);
    await expect(snapshot(scope,catalogInput(base.projectId,'fr','plan'))).rejects.toMatchObject({code:'UNAVAILABLE'});
    await expect(resolveFile(auth,scope,minimalPlan)).resolves.toMatchObject(signed);
    rows.inspection_projects[0].enabled=false;
    await expect(openScope(auth,minimalPlan,true,true)).rejects.toMatchObject({code:'FORBIDDEN'});
    expect(mocks.sign).toHaveBeenCalledTimes(1);
  });

  it('only reads active plans, even when the remaining site tables cannot respond', async () => {
    const {auth,unavailable,user,ranges,rows} = fixture();
    for (const table of ['reserves','visites','companies','lots','documents']) unavailable.add(table);
    const input = parseInput(catalogInput(base.projectId, 'fr', 'plan'));
    const scope = await openScope(auth, input);
    rows.site_plans.push(...Array.from({ length: 500 }, (_, i) => ({...plan,id:'p' + i})));
    const result = await snapshot(scope, input);
    expect(result.plans).toHaveLength(502);
    expect(result.plans.slice(0,2).map(p => p.id)).toEqual(['current','legacy']);
    expect(result).toMatchObject({reserves:[],visits:[],companies:[],documents:[],lots:[],tasks:[]});
    expect(user.from.mock.calls).toEqual([['chantiers'],['site_plans'],['site_plans']]);
    expect(ranges).toEqual([['site_plans',0,499],['site_plans',500,999]]);
    expect(mocks.sign).not.toHaveBeenCalled();
    await expect(snapshot(scope,base)).rejects.toMatchObject({code:'UNAVAILABLE'});
  });

  it('does not grant access while loading or bypass authorization for a selected plan', async () => {
    expect(openingPlan('plan')).toBeUndefined();
    expect(openingPlan('verify','current')).toBeUndefined();
    expect(openingPlan('plan','current','A')).toEqual({
      project:'',enabled:false,canCreate:false,canExport:false,plans:[{id:'current',label:'A'}],
      reserves:[],companies:[],visits:[],documents:[],
    });
    const {auth} = fixture();
    const scope = await openScope(auth,base);
    await expect(resolveFile(auth,scope,{...minimalPlan,planId:'foreign'})).rejects.toMatchObject({code:'FORBIDDEN'});
    expect(mocks.sign).not.toHaveBeenCalled();
  });

  it('keeps catalog selection separate from file access and AI requests', () => {
    expect(catalogInput(base.projectId,'fr','verify')).toEqual(base);
    expect(() => parseInput({...base,catalogFor:'documents'})).toThrow('INVALID');
    expect(() => parseInput({...minimalPlan,catalogFor:'plan'},true)).toThrow('INVALID');
    expect(() => parseInput({...base,catalogFor:'plan'},true)).toThrow('INVALID');
  });
});
