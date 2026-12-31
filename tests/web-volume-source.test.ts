import { afterEach, describe, expect, it, vi } from 'vitest';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import type { PlanFeature } from '../lib/copilot/plan-intelligence';
import {
  acceptsSource, adjacentSheets, combineLevels, floorNumber, sheetGeometry, visibleLevel, volumeRoomAt,
} from '../vercel-app/app/web/plan-reserve-workspace/volume-source';

const auth = vi.hoisted(() => vi.fn());
const blob = vi.hoisted(() => vi.fn());
const raw = vi.hoisted(() => vi.fn());
vi.mock('../vercel-app/lib/supabase-browser',() => ({supabaseBrowser:{auth:{getSession:auth}}}));
vi.mock('../vercel-app/app/web/copilot/read-file',() => ({readBlob:blob,readSource:raw}));
// Avoid including client-only dependencies in the native TypeScript build.
const url = pathToFileURL(resolve(import.meta.dirname,'../vercel-app/app/web/plan-reserve-workspace/useVolumeSource.ts')).href;
const reader = () => import(/* @vite-ignore */ url);
const room:PlanFeature = {
  id:'r',kind:'room',label:'Room',x:10,y:15,
  polygon:[{x:5,y:5},{x:20,y:5},{x:20,y:18},{x:5,y:18}],
};
const pin = {id:'p',number:1,title:'Example',status:'open',x:10,y:12};
const analysis = {width:1800,height:1200,features:[room],lines:[]};
const mem = {version:0,revisions:[]};
const sheet = {userId:'owner',projectId:'test',planId:'a',page:1,lang:'fr' as const,
  label:'R+1',revision:'btmedia://one',building:'A',version:'v1'};
const next = {...sheet,planId:'b',revision:'btmedia://two',label:'RDC'};
const axes = [{label:'A',x:10,y:30},{label:'B',x:10,y:70},{label:'1',x:30,y:20},{label:'2',x:50,y:20}];
const file = {assetId:'one',url:'https://example.invalid/a',renderVersion:'v1',planPins:[pin],
  reviews:{...sheet,owner:'owner',assetId:'one',memory:mem},
  prepared:{assetId:'one',version:1,planId:'a',page:1,
    part:{images:['data:image/jpeg;base64,/9j/AAAA/9k='],pageCount:1,pages:[],analysis}}};
const session = {data:{session:{user:{id:'owner'},access_token:'test'}}};
const signal = new AbortController().signal;
afterEach(() => {vi.useRealTimers();vi.unstubAllGlobals();vi.resetAllMocks();});

describe('Plan / 3D source binding',() => {
  it('only uses a matching object and version, even if a different object was also readable',() => {
    expect(acceptsSource(sheet,file)).toBe(true);
    expect(acceptsSource(sheet,{...file,assetId:'two'})).toBe(false);
    expect(acceptsSource(sheet,{...file,renderVersion:'v2'})).toBe(false);
    const legacy={...sheet,revision:'legacy',currentUrl:file.url+'?previous=1'};
    expect(acceptsSource(legacy,file)).toBe(true);
    expect(acceptsSource(legacy,{...file,url:file.url+'2'})).toBe(false);
    expect(acceptsSource(legacy,{...file,url:'https://elsewhere.invalid/a'})).toBe(false);
  });
  it('keeps only explicit accepted contours and respects corrections and rejections',async () => {
    const source = {...analysis,features:[room,{...room,id:'axis',axis:true as const},
      {...room,id:'unknown',candidate:true as const},{...room,id:'point',polygon:undefined}]};
    const result = await sheetGeometry(sheet,source,{...mem,revisions:[{action:'correct',
      feature:{...room,label:'Corrected'}}]},[],sheet.lang);
    expect(result.level.rooms).toHaveLength(1);
    expect(result.level.rooms[0]).toMatchObject({label:'Corrected',confirmed:true});
    expect(result.uncertain).toBe(true);
    await expect(sheetGeometry(sheet,source,{...mem,revisions:[{action:'reject',feature:room}]},[],sheet.lang))
      .rejects.toThrow('EMPTY');
  });
  it('does not infer a room from a single marker, shared edge or ambiguous position',() => {
    expect(volumeRoomAt([room],pin)).toEqual(room);
    expect(volumeRoomAt([room],{x:5,y:10})).toBeUndefined();
    expect(volumeRoomAt([room,{...room,id:'second'}],pin)).toBeUndefined();
    expect(volumeRoomAt([],pin)).toBeUndefined();
  });
  it('intersects live visible pins with the authorized page, identity, number and location',async () => {
    const source = await sheetGeometry(sheet,analysis,mem,[pin],'fr','one');
    expect(visibleLevel(source,[pin,{...pin,id:'foreign'},{...pin,x:12},{...pin,number:4}],1).level.pins).toEqual([pin]);
    expect(visibleLevel(source,[pin],2).level.pins).toEqual([]);
    expect(visibleLevel(source,[],1).level.pins).toEqual([]);
  });
  it('only combines adjacent levels from the same identified building and project',() => {
    expect(adjacentSheets(sheet,next)).toBe(true);
    for(const patch of [{building:'X'},{projectId:'X'},{revision:sheet.revision},{planId:'a'},{label:'R+3'},{label:'Roof'}])
      expect(adjacentSheets(sheet,{...next,...patch})).toBe(false);
    expect(floorNumber('R-1')).toBe(-1);
    expect(floorNumber('R + 2')).toBe(2);
    expect(floorNumber('201A')).toBeUndefined();
  });
  it('requires independent, consistent structural axes and orders floors bottom to top',async () => {
    const a = {...await sheetGeometry(sheet,analysis,mem,[],'fr','one'),axes};
    const b = {...await sheetGeometry(next,analysis,mem,[],'fr','two'),
      axes:axes.map(p => ({...p,x:p.x+2,y:p.y-1}))};
    const both = combineLevels(a,b);
    expect(both.map(l => l.label)).toEqual(['RDC','R+1']);
    expect(both[0].offset).toEqual({x:-2,y:1});
    for(const patch of [{assetId:'one'},{axes:[]},{axes:axes.slice(0,3)},{axes:[...b.axes.slice(0,3),axes[3]]},
      {level:{...b.level,height:1100}}]) expect(combineLevels(a,{...b,...patch})).toEqual([a.level]);
    expect(combineLevels({...a,level:{...a.level,metersPerWidth:20}},
      {...b,level:{...b.level,metersPerWidth:25}})).toHaveLength(1);
    const line=axes.map(p => ({...p,y:15}));
    expect(combineLevels({...a,axes:line},{...b,axes:line})).toHaveLength(1);
  });
  it('opens a prepared page in one authorized file request, never starts model inference or extra downloads',async () => {
    const {readVolumeSheet}=await reader();
    auth.mockResolvedValue(session);
    const send = vi.fn(async (_url:string,_init:RequestInit) => Response.json(file));
    vi.stubGlobal('fetch',send);
    const result = await readVolumeSheet(sheet,signal);
    expect(result.level.rooms).toHaveLength(1);
    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.calls[0][0]).toBe('/api/copilot/file');
    expect(JSON.parse(String(send.mock.calls[0][1].body))).toEqual({projectId:'test',task:'plan',planId:'a',lang:'fr'});
    expect(raw).not.toHaveBeenCalled();
    expect(blob).not.toHaveBeenCalled();
  });
  it.each([408,504])('recovers once from HTTP %i with the same live selection and session',async status => {
    const {readVolumeSheet}=await reader();
    auth.mockResolvedValue(session);
    const send=vi.fn().mockResolvedValueOnce(new Response(null,{status})).mockResolvedValueOnce(Response.json(file));
    vi.stubGlobal('fetch',send);
    const phases:string[]=[];
    expect((await readVolumeSheet(sheet,signal,(phase:string)=>phases.push(phase))).level.rooms).toHaveLength(1);
    expect(phases).toEqual(['access','retry','reading','geometry']);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1]).toEqual(send.mock.calls[0]);
    expect(send.mock.calls[1][1].signal).toBe(signal);
    expect(auth).toHaveBeenCalledTimes(3);
    expect(raw).not.toHaveBeenCalled();
  });
  it('stops after the second timeout and never retries a refusal or a generic failure',async () => {
    const {readVolumeSheet}=await reader();
    auth.mockResolvedValue(session);
    for (const [status,message,attempts] of [[504,'TIMEOUT',2],[401,'SESSION',1],[403,'FORBIDDEN',1],
      [429,'UNAVAILABLE',1],[503,'UNAVAILABLE',1]] as const) {
      const send=vi.fn(async()=>new Response(null,{status}));
      vi.stubGlobal('fetch',send);
      await expect(readVolumeSheet(sheet,signal)).rejects.toThrow(message);
      expect(send).toHaveBeenCalledTimes(attempts);
    }
  });
  it('does not start a second request after token rotation or cancellation during revalidation',async () => {
    const {readVolumeSheet}=await reader();
    const send=vi.fn(async()=>new Response(null,{status:504}));
    vi.stubGlobal('fetch',send);
    auth.mockResolvedValueOnce(session).mockResolvedValueOnce({data:{session:{...session.data.session,access_token:'new'}}});
    await expect(readVolumeSheet(sheet,signal)).rejects.toThrow('SESSION');
    const controller=new AbortController();
    auth.mockResolvedValueOnce(session).mockImplementationOnce(async()=>{controller.abort();return session;});
    await expect(readVolumeSheet(sheet,controller.signal)).rejects.toMatchObject({name:'AbortError'});
    expect(send).toHaveBeenCalledTimes(2);
  });
  it('rechecks the exact revision even on a recovered grant',async () => {
    const {readVolumeSheet}=await reader();
    auth.mockResolvedValue(session);
    const send=vi.fn().mockResolvedValueOnce(new Response(null,{status:408}))
      .mockResolvedValueOnce(Response.json({...file,renderVersion:'replaced'}));
    vi.stubGlobal('fetch',send);
    await expect(readVolumeSheet(sheet,signal)).rejects.toThrow('FORBIDDEN');
    expect(send).toHaveBeenCalledTimes(2);
    expect(raw).not.toHaveBeenCalled();
  });
  it('does not publish a refused, replaced or abandoned selection',async () => {
    const {readVolumeSheet}=await reader();
    auth.mockResolvedValue(session);
    const send = vi.fn().mockResolvedValueOnce(new Response(null,{status:403}))
      .mockResolvedValueOnce(Response.json({...file,renderVersion:'v2'}))
      .mockResolvedValueOnce(Response.json(file));
    vi.stubGlobal('fetch',send);
    await expect(readVolumeSheet(sheet,signal)).rejects.toThrow('FORBIDDEN');
    await expect(readVolumeSheet(sheet,signal)).rejects.toThrow('FORBIDDEN');
    auth.mockResolvedValueOnce(session).mockResolvedValueOnce({data:{session:null}});
    await expect(readVolumeSheet(sheet,signal)).rejects.toThrow('SESSION');
    const control = new AbortController();
    control.abort();
    await expect(readVolumeSheet(sheet,control.signal)).rejects.toThrow();
    expect(send).toHaveBeenCalledTimes(3);
  });
  it('accepts a live V3 blob only on the current origin and never falls back to the legacy resolver',async () => {
    const {readVolumeSheet}=await reader();
    auth.mockResolvedValue(session);
    vi.stubGlobal('location',{origin:'https://local.invalid'});
    const send = vi.fn().mockResolvedValueOnce(new Response(new Blob(['%PDF-test'],{type:'application/pdf'})));
    vi.stubGlobal('fetch',send);
    const pilotUrl='blob:https://local.invalid/test';
    blob.mockResolvedValue({analysis});
    for(const uri of ['',file.url,'blob:https://other.invalid/example'])
      await expect(readVolumeSheet({...sheet,pilotUrl:uri,currentUrl:uri},signal)).rejects.toThrow('FORBIDDEN');
    await expect(readVolumeSheet({...sheet,pilotUrl,currentUrl:'wrong'},signal)).rejects.toThrow('FORBIDDEN');
    expect((await readVolumeSheet({...sheet,pilotUrl,currentUrl:pilotUrl},signal)).level.id).toBe('a');
    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.calls[0][0]).toBe(pilotUrl);
    expect(raw).not.toHaveBeenCalled();
  });
});

it.each([false,true])('shares one timeout retry with the legacy registry (file already retried: %s)',async spent=>{
  const {readVolumeSheet}=await reader();
  const older={...sheet,revision:'https://buildtrack-files.example.workers.dev/test/older.pdf'};
  auth.mockResolvedValue(session);
  vi.useFakeTimers();
  const send=vi.fn();
  if(spent)send.mockResolvedValueOnce(new Response(null,{status:504}));
  let started!:()=>void;
  const waiting=new Promise<void>(resolve=>{started=resolve;});
  const grant={ref:older.revision,url:file.url,assetId:file.assetId,expiresAt:Date.now()+60_000};
  send.mockResolvedValueOnce(Response.json(file)).mockImplementationOnce((_url,{signal})=>{
    started();
    return new Promise((_resolve,reject)=>signal.addEventListener('abort',()=>reject(signal.reason)));
  }).mockResolvedValueOnce(Response.json({assets:[grant]}));
  vi.stubGlobal('fetch',send);
  const read=readVolumeSheet(older,signal);
  const checked=spent ? expect(read).rejects.toMatchObject({code:'READ_TIMEOUT'})
    : expect(read).resolves.toMatchObject({assetId:file.assetId});
  await waiting;
  await vi.advanceTimersByTimeAsync(12_000);
  await checked;
  const fileApi='/api/copilot/file', registry='/api/storage/resolve';
  expect(send.mock.calls.map(c=>c[0])).toEqual(spent ? [fileApi,fileApi,registry] : [fileApi,registry,registry]);
  expect(raw).not.toHaveBeenCalled();
});

it('opens an adjacent legacy level with one live joint authorization and rejects a different upload without fallback',async()=>{
  const {readVolumeSheet}=await reader();
  const older={...sheet,revision:'https://buildtrack-files.example.workers.dev/test/older.pdf',version:JSON.stringify(['today',1])};
  const digest=createHash('sha256').update(JSON.stringify([older.userId,older.projectId,
    older.planId,older.revision,older.version,file.assetId])).digest('hex');
  auth.mockResolvedValue(session);
  const send=vi.fn(async(_url:string,_init:RequestInit)=>Response.json({...file,sheet:digest}));
  vi.stubGlobal('fetch',send);
  expect((await readVolumeSheet(older,signal)).level.rooms).toHaveLength(1);
  expect(send).toHaveBeenCalledOnce();
  expect(send.mock.calls[0][1].headers).toMatchObject({'X-BuildTrack-Joint':'1'});
  for(const patch of [{planId:'other'},{projectId:'elsewhere'},{version:'stale'},
    {revision:older.revision+'.old'}]){
    await expect(readVolumeSheet({...older,...patch},signal)).rejects.toThrow('FORBIDDEN');
  }
  expect(send.mock.calls.map(c=>c[0])).toEqual(Array(5).fill('/api/copilot/file'));
  expect(raw).not.toHaveBeenCalled();
});

it('cross-checks an adjacent legacy plan with its own live registry grant before using geometry',async()=>{
  const {readVolumeSheet}=await reader();
  const older={...sheet,revision:'https://buildtrack-files.example.workers.dev/test/older.pdf'};
  const grant={ref:older.revision,url:file.url+'?other-signature',assetId:file.assetId,expiresAt:Date.now()+60_000};
  auth.mockResolvedValue(session);
  const send=vi.fn();
  vi.stubGlobal('fetch',send);
  for(const g of [grant,{...grant,assetId:'mismatch'},{...grant,expiresAt:1},{...grant,url:file.url+'2'},null]){
    send.mockResolvedValueOnce(Response.json(file))
      .mockResolvedValueOnce(g?Response.json({assets:[g]}):new Response(null,{status:403}));
    const read=readVolumeSheet(older,signal);
    if(g===grant)expect((await read).level.rooms).toHaveLength(1);
    else await expect(read).rejects.toThrow('FORBIDDEN');
  }
  expect(send.mock.calls.map(c=>c[0])).toEqual(Array(5).fill(['/api/copilot/file','/api/storage/resolve']).flat());
  expect(raw).not.toHaveBeenCalled();
});

it.each([408,504])('retries only the companion grant after HTTP %i',async status=>{
  const {readVolumeSheet}=await reader();
  const older={...sheet,revision:'https://buildtrack-files.example.workers.dev/test/older.pdf'};
  auth.mockResolvedValue(session);
  const grant={ref:older.revision,url:file.url,assetId:file.assetId,expiresAt:Date.now()+60_000};
  const send=vi.fn().mockResolvedValueOnce(Response.json(file))
    .mockResolvedValueOnce(new Response(null,{status}))
    .mockResolvedValueOnce(Response.json({assets:[grant]}));
  vi.stubGlobal('fetch',send);
  expect((await readVolumeSheet(older,signal)).assetId).toBe(file.assetId);
  expect(send.mock.calls.map(c=>c[0])).toEqual(['/api/copilot/file','/api/storage/resolve','/api/storage/resolve']);
  expect(raw).not.toHaveBeenCalled();
});

it('separates cross-sheet labels from measured floor support while honoring local rejections',async()=>{
  const {volumeCandidates}=await import('../vercel-app/app/web/plan-reserve-workspace/volume-source');
  const extra={x:35,y:12,clue:'closed' as const,polygon:[{x:30,y:5},{x:40,y:5},{x:40,y:18},{x:30,y:18}]};
  const source={...analysis,interiors:[extra]};
  const base=await volumeCandidates(source,mem,'fr');
  expect(base.structure.map(f=>f.polygon)).toEqual([room.polygon,extra.polygon]);
  const feature={...room,id:'linked',reference:'adjacent',...extra,candidate:true as const};
  const memory={...mem,references:[feature]};
  const linked=await volumeCandidates(source,memory,'fr');
  expect(linked.candidates).toHaveLength(1);
  expect(linked.structure).toEqual(base.structure);
  const rejected=await volumeCandidates(source,{...memory,revisions:[{action:'reject',feature:base.structure[1]}]},'fr');
  expect(rejected.structure).toHaveLength(1);
  expect(rejected.structure[0].id).toBe(room.id);
  const without=await volumeCandidates(analysis,{...mem,references:[{...feature,candidate:undefined}]},'fr');
  expect(without.structure).toHaveLength(1);
  expect(without.structure[0].id).toBe(room.id);
});

describe('Provisional view of an already painted page',()=>{
  it('never obtains new assets or reads a companion, a pilot URL or incomplete bytes',async()=>{
    const {mountedVolume}=await reader();
    const send=vi.fn();vi.stubGlobal('fetch',send);
    const active={...sheet,currentUrl:'https://example.invalid/a'};
    const local=vi.fn().mockResolvedValue(undefined);
    auth.mockResolvedValue(session);
    await mountedVolume(sheet,local,signal);
    await mountedVolume({...active,pilotUrl:'blob:test'},local,signal);
    expect(local).not.toHaveBeenCalled();
    await mountedVolume(active,local,signal);
    await mountedVolume(active,async()=>new Blob(['text'],{type:'text/plain'}),signal);
    expect(blob).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });
  it('discards a late read when the owner leaves the document',async()=>{
    const {mountedVolume}=await reader();
    const control=new AbortController();
    auth.mockResolvedValue(session);
    await expect(mountedVolume({...sheet,currentUrl:'https://example.invalid/a'},async()=>{
      control.abort();return new Blob(['%PDF-x'],{type:'application/pdf'});
    },control.signal)).rejects.toThrow();
    expect(blob).not.toHaveBeenCalled();
    auth.mockResolvedValue({...session,data:{session:{...session.data.session,user:{id:'another'}}}});
    const read=vi.fn();
    await expect(mountedVolume({...sheet,currentUrl:'https://example.invalid/a'},read,signal)).rejects.toThrow('SESSION');
    expect(read).not.toHaveBeenCalled();
  });
});

describe('Shared controls on a slow network',()=>{
  it('retries a transient read once without replaying a change or an access denial',async()=>{
    const {syncChecks}=await reader();
    auth.mockResolvedValue(session);
    const send=vi.fn().mockResolvedValueOnce(new Response(null,{status:503}))
      .mockResolvedValueOnce(Response.json({mask:4}))
      .mockResolvedValueOnce(new Response(null,{status:503}))
      .mockResolvedValueOnce(new Response(null,{status:403}));
    vi.stubGlobal('fetch',send);
    const body={add:0,remove:0};
    expect(await syncChecks('owner',body,signal)).toBe(4);
    await expect(syncChecks('owner',{...body,add:4},signal)).rejects.toThrow('PROFILE');
    await expect(syncChecks('owner',body,signal)).rejects.toThrow('PROFILE');
    expect(send).toHaveBeenCalledTimes(4);
  });
});

describe('Reopening the current prepared sheet',()=>{
  it('reuses only identical geometry after checking the new grant, current pins and corrections',async()=>{
    const {readVolumeSheet,shapeMemo}=await reader();
    const memo=shapeMemo();
    auth.mockResolvedValue(session);
    const send=vi.fn().mockResolvedValueOnce(Response.json(file))
      .mockResolvedValueOnce(Response.json({...file,planPins:[]}))
      .mockResolvedValueOnce(Response.json({...file,reviews:{...file.reviews,memory:{...mem,metersPerWidth:18}}}))
      .mockResolvedValueOnce(new Response(null,{status:403}));
    vi.stubGlobal('fetch',send);
    try{
      const first=await readVolumeSheet(sheet,signal,undefined,memo);
      expect(first.level.pins).toEqual([pin]);
      const second=await readVolumeSheet(sheet,signal,undefined,memo);
      expect(second.level.pins).toEqual([]);
      expect(second.level.rooms).toBe(first.level.rooms);
      const changed=await readVolumeSheet(sheet,signal,undefined,memo);
      expect(changed.level.rooms).not.toBe(first.level.rooms);
      expect(changed.level.metersPerWidth).toBe(18);
      await expect(readVolumeSheet(sheet,signal,undefined,memo)).rejects.toThrow('FORBIDDEN');
      expect(send).toHaveBeenCalledTimes(4);
    }finally{memo.clear();}
  });
  it('expires the one shape and never retains live pins or an unverifiable audit',async()=>{
    const {shapeMemo}=await reader();
    const memo=shapeMemo();
    vi.useFakeTimers();
    try{
      const shape=await sheetGeometry(sheet,analysis,mem,[],'fr','one');
      memo.save('a',{...shape,level:{...shape.level,pins:[pin]}});
      expect(memo.has()).toBe(false);
      memo.save('b',{...shape,level:{...shape.level,footprints:[room.polygon]}});
      expect(await memo.get('b')).toBeUndefined();
      memo.save('c',shape);
      expect(await memo.get('c')).toBe(shape);
      expect(await memo.get('d')).toBeUndefined();
      await vi.advanceTimersByTimeAsync(90001);
      expect(memo.has()).toBe(false);
    }finally{memo.clear();}
  });
});

describe('Direct split selection',()=>{
  const active={...sheet,currentUrl:'https://test.invalid/media'};
  it('uses the exact opening profile immediately and keeps it out of the geometry cache',async()=>{
    const {readVolumeSheet,shapeMemo}=await reader();
    const {connectElevation}=await import('../vercel-app/app/web/plan-reserve-workspace/volume-elevation-session');
    const scope={owner:sheet.userId,planId:sheet.planId,assetId:file.assetId,projectId:sheet.projectId,page:1};
    const elevation={ceiling:3,opening:2.1,wardrobe:2.3,nightstand:.52,headboard:1.2,
      headboardBase:.1,counter:.85,tubRim:.53,basinRim:.89};
    const initial={...scope,canEdit:true,revision:'test-rev',elevation};
    auth.mockResolvedValue(session);
    const send=vi.fn().mockResolvedValueOnce(Response.json({...file,volumeElevation:initial}))
      .mockResolvedValueOnce(Response.json(file));
    vi.stubGlobal('fetch',send);
    const memo=shapeMemo();
    try{
      const {initialHeights}=await readVolumeSheet(active,signal,undefined,memo);
      expect(send.mock.calls[0][1].headers['X-BuildTrack-Elevation']).toBe('1');
      expect(initialHeights).toEqual(initial);
      const request=vi.fn().mockResolvedValue({canEdit:false,revision:'',elevation:null}),show=vi.fn();
      connectElevation(active,file.assetId,signal,request,show,initialHeights);
      expect(show).toHaveBeenCalledWith(expect.objectContaining({state:'ready',elevation}));
      expect(request).not.toHaveBeenCalled();
      expect((await readVolumeSheet(active,signal,undefined,memo)).initialHeights).toBeUndefined();
      for(const patch of [{owner:'b'},{projectId:'b'},{assetId:'b'},{page:2},{planId:'b'},
        {canEdit:1},{elevation:{...elevation,ceiling:0}},{extra:1}]){
        show.mockClear();request.mockClear();
        connectElevation(active,file.assetId,signal,request,show,{...initial,...patch});
        expect(request).toHaveBeenCalledOnce();
        expect(show).toHaveBeenCalledWith(expect.objectContaining({state:'pending',elevation:null}));
        await Promise.resolve();
        expect(show).toHaveBeenLastCalledWith(expect.objectContaining({state:'ready',elevation:null}));
      }
    }finally{memo.clear();}
  });
  it.each([502,522,524])('recovers once from an upstream %i without replaying the rendered file',async status=>{
    const {startVolumeRead,readVolumeSheet}=await reader();
    auth.mockResolvedValue(session);
    const send=vi.fn().mockResolvedValueOnce(new Response('gateway',{status})).mockResolvedValueOnce(Response.json(file));
    vi.stubGlobal('fetch',send);
    const launch=startVolumeRead(active);
    try {
      const phase=vi.fn();
      const opened=await readVolumeSheet(active,signal,phase,undefined,launch);
      expect(opened.level.rooms).toHaveLength(1);
      expect(phase).toHaveBeenCalledWith('retry');
      expect(send).toHaveBeenCalledTimes(2);
    } finally {launch.dispose();}
  });
  it.each([401,403,429,502,503,522])('does not retry application decisions including %i',async status=>{
    const {readVolumeSheet}=await reader();
    auth.mockResolvedValue(session);
    const send=vi.fn(async()=>Response.json({code:'UNAVAILABLE'},{status}));
    vi.stubGlobal('fetch',send);
    await expect(readVolumeSheet(active,signal)).rejects.toThrow();
    expect(send).toHaveBeenCalledOnce();
  });
  it('does not loop when the gateway stays down',async()=>{
    const {readVolumeSheet}=await reader();
    auth.mockResolvedValue(session);
    const send=vi.fn(async()=>new Response('gateway',{status:522}));
    vi.stubGlobal('fetch',send);
    await expect(readVolumeSheet(active,signal)).rejects.toThrow('UNAVAILABLE');
    expect(send).toHaveBeenCalledTimes(2);
  });
  it('starts on selection, consumes one fresh grant and never reuses it on a second opening',async()=>{
    const {startVolumeRead,readVolumeSheet}=await reader();
    auth.mockResolvedValue(session);
    const send=vi.fn(async(_url:string,_init:RequestInit)=>Response.json(file));
    vi.stubGlobal('fetch',send);
    const launch=startVolumeRead(active);
    try{
      await vi.waitFor(()=>expect(send).toHaveBeenCalledOnce());
      expect(send.mock.calls[0][1].cache).toBe('no-store');
      const opened=await readVolumeSheet(active,signal,undefined,undefined,launch);
      expect(opened.level.rooms).toHaveLength(1);
      expect(send).toHaveBeenCalledOnce();
      await readVolumeSheet(active,signal,undefined,undefined,launch);
      expect(send).toHaveBeenCalledTimes(2);
    }finally{launch.dispose();}
  });
  it('rejects stale paths on legacy sheets even after the reader authorized an opening',async()=>{
    const {startVolumeRead,readVolumeSheet}=await reader();
    const legacy={...active,revision:'legacy',currentUrl:'https://test.invalid/not-the-media'};
    auth.mockResolvedValue(session);
    vi.stubGlobal('fetch',vi.fn(async()=>Response.json(file)));
    const launch=startVolumeRead(legacy);
    try{
      await expect(readVolumeSheet(legacy,signal,undefined,undefined,launch)).rejects.toThrow('FORBIDDEN');
      expect(raw).not.toHaveBeenCalled();
    }finally{launch.dispose();}
  });
  it('does not retry a refused grant or continue across a token change',async()=>{
    const {startVolumeRead,readVolumeSheet}=await reader();
    auth.mockResolvedValue(session);
    const send=vi.fn().mockResolvedValueOnce(new Response('',{status:403})).mockResolvedValueOnce(Response.json(file));
    vi.stubGlobal('fetch',send);
    const first=startVolumeRead(active);
    await expect(readVolumeSheet(active,signal,undefined,undefined,first)).rejects.toThrow('FORBIDDEN');
    expect(send).toHaveBeenCalledOnce();
    first.dispose();
    const second=startVolumeRead(active);
    await vi.waitFor(()=>expect(send).toHaveBeenCalledTimes(2));
    auth.mockResolvedValue({data:{session:{...session.data.session,access_token:'changed'}}});
    await expect(readVolumeSheet(active,signal,undefined,undefined,second)).rejects.toThrow('SESSION');
    second.dispose();
    expect(send).toHaveBeenCalledTimes(2);
  });
  it('only hands off the requested page, owner, project, revision and language',async()=>{
    const {startVolumeRead}=await reader();
    auth.mockResolvedValue(session);
    vi.stubGlobal('fetch',vi.fn(async()=>Response.json(file)));
    const launch=startVolumeRead(active);
    for(const patch of [{planId:'other'},{userId:'other'},{projectId:'other'},{revision:'other'},
      {version:'other'},{lang:'es' as const},{page:2}]){
      expect(launch.take({...active,...patch},'test',signal)).toBeUndefined();
    }
    await expect(launch.take(active,'test',signal)).resolves.toMatchObject({assetId:'one'});
    launch.dispose();
  });
  it('disposes of an abandoned selection and never keeps an unused response',async()=>{
    const {startVolumeRead}=await reader();
    auth.mockResolvedValue(session);
    vi.useFakeTimers();
    const send=vi.fn(async()=>Response.json(file));
    vi.stubGlobal('fetch',send);
    const abandoned=startVolumeRead(active);
    abandoned.dispose();
    await vi.advanceTimersByTimeAsync(1);
    expect(send).not.toHaveBeenCalled();
    const unused=startVolumeRead(active);
    await vi.advanceTimersByTimeAsync(12001);
    expect(unused.take(active,'test',signal)).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });
});
