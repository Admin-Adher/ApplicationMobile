import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { ModuleKind, ScriptTarget, transpileModule } from 'typescript';
import { afterEach, beforeEach, it, vi } from 'vitest';
import { openWebPdf, webPdfClaim, webPdfPilot, type WebPdfAccess } from '../vercel-app/lib/web-plan-media-v3';

const org='11111111-2222-4333-8444-555555555555',owner='22222222-2222-4333-8444-555555555555';
const assetId='33333333-2222-4333-8444-555555555555';
const profile={id:owner,organization_id:org,role:'conducteur'};
const plan={id:'drawing',chantier_id:'site',organization_id:org,file_type:'pdf',uri:'btmedia://'+assetId};
const session={access_token:'fixture',user:{id:owner}};
const url='https://fixture.r2.cloudflarestorage.com/drawing.pdf?X-Amz-Signature='+'1'.repeat(64)+'&X-Amz-Expires=120';
const grant=()=>({ref:plan.uri,assetId,url,expiresAt:Date.now()+120000});
const claim=()=>webPdfClaim(owner,profile,plan,true)!;
const send=vi.fn<typeof fetch>();
const read=vi.fn(async()=>session);
const create=vi.fn((_blob:Blob)=>'blob:https://fixture.invalid/page');
const revoke=vi.fn();
function launch() {
  const values:WebPdfAccess[]=[];
  let notify!:()=>void;
  const settled=new Promise<void>(resolve=>{notify=resolve;});
  const run=openWebPdf(claim(),read,value=>{values.push(value);notify();});
  return {run,values,settled};
}

beforeEach(()=>{
  vi.stubEnv('NEXT_PUBLIC_PLAN_MEDIA_V3_ORG',org);
  vi.stubEnv('NEXT_PUBLIC_PLAN_MEDIA_V3_SITE',plan.chantier_id);
  vi.stubEnv('NEXT_PUBLIC_PLAN_SYNC_V3_ORG',org);
  vi.stubGlobal('fetch',send);
  vi.spyOn(URL,'createObjectURL').mockImplementation(blob=>{assert.ok(blob instanceof Blob);return create(blob);});
  vi.spyOn(URL,'revokeObjectURL').mockImplementation(revoke);
  send.mockImplementation(async input=>input===url ? new Response('%PDF-test') : Response.json({assets:[grant()]}));
});
afterEach(()=>{
  vi.useRealTimers();vi.restoreAllMocks();vi.unstubAllGlobals();vi.unstubAllEnvs();
  send.mockReset();read.mockReset();create.mockClear();revoke.mockClear();
});

it('isolates the configured organization and rejects a missing sync, owner or site without opting out',()=>{
  assert.equal(webPdfPilot(org),true);
  assert.equal(webPdfPilot('other'),false);
  assert.equal(webPdfPilot('other',org),true);
  assert.equal(webPdfPilot(null),true);
  assert.equal(webPdfClaim(owner,profile,plan,false),null);
  for(const change of [{role:'super_admin'},{organization_id:'other'},{id:org},{membership_status:'suspended'}])
    assert.equal(webPdfClaim(owner,{...profile,...change},plan,true),null);
  for(const change of [{file_type:'image'},{file_deleted_at:'x'},{replaced_by_plan_id:'x'},{deleted_at:'x'},
    {is_latest_revision:false},{chantier_id:'other'},{organization_id:'other'},{uri:'file://secret'},{uri:plan.uri+'?x'}])
    assert.equal(webPdfClaim(owner,profile,{...plan,...change},true),null);
  assert.notEqual(claim().version,webPdfClaim(owner,profile,{...plan,revision_number:2},true)?.version);
  vi.stubEnv('NEXT_PUBLIC_PLAN_SYNC_V3_ORG','other');
  assert.equal(claim(),null);assert.equal(webPdfPilot(org),true);
  vi.stubEnv('NEXT_PUBLIC_PLAN_SYNC_V3_ORG',org);
  vi.stubEnv('NEXT_PUBLIC_PLAN_MEDIA_V3_SITE','*');
  assert.equal(claim(),null);assert.equal(webPdfPilot(org),true);
  vi.stubEnv('NEXT_PUBLIC_PLAN_MEDIA_V3_ORG','');
  assert.equal(webPdfPilot(org),false);
  assert.equal(send.mock.calls.length,0);
});

it('posts one exact selection and exposes only a time-limited local PDF to the viewer',async()=>{
  vi.useFakeTimers();
  const {run,values,settled}=launch();
  await settled;
  assert.equal(send.mock.calls.length,2);
  const [[endpoint,api],[signed,r2]]=send.mock.calls;
  assert.equal(endpoint,'/api/plan-media-v3');
  assert.deepEqual(JSON.parse(String(api?.body)),{site:'site',plans:[{id:plan.id,ref:plan.uri}]});
  const headers=new Headers(api?.headers);
  assert.equal(headers.get('X-BuildTrack-Client'),'web');
  assert.equal(headers.get('X-BuildTrack-Media-Protocol'),'1');
  assert.equal(headers.get('Authorization'),'Bearer fixture');
  assert.equal(api?.method,'POST');assert.equal(api?.mode,'same-origin');assert.equal(api?.referrerPolicy,'strict-origin');
  assert.equal(signed,url);assert.equal(r2?.mode,'cors');assert.equal(r2?.referrerPolicy,'no-referrer');assert.equal(r2?.headers,undefined);
  for(const opts of [api,r2]){
    assert.equal(opts?.redirect,'error');assert.equal(opts?.cache,'no-store');assert.equal(opts?.credentials,'omit');
  }
  assert.equal(read.mock.calls.length,2);
  assert.equal(values[0].status,'ready');assert.ok(values[0].url.startsWith('blob:'));
  assert.equal(create.mock.calls[0][0].type,'application/pdf');
  assert.doesNotMatch(JSON.stringify(values),/Signature|btmedia|access_token/);
  vi.advanceTimersByTime(120001);
  assert.deepEqual(values[1],{status:'error',url:''});
  run.close();
  assert.deepEqual(revoke.mock.calls,[[values[0].url]]);
  assert.equal(send.mock.calls.length,2);
});

it('refuses redirects, invalid signatures, substitutions and failures without fallback or automatic retry',async()=>{
  for(const response of [new Response(null,{status:401}),new Response(null,{status:403}),new Response(null,{status:503}),
    new Response(null,{status:302}),Response.json({assets:[grant(),grant()]}),Response.json({assets:[grant()],fallback:true}),
    ...[{ref:'other'},{assetId:org},{url:url.replace('fixture.r2','remote.invalid')},{url:url+'&X-Amz-Expires=120'},
      {expiresAt:Date.now()-1},{expiresAt:Date.now()+500000},{extra:true}].map(change=>Response.json({assets:[{...grant(),...change}]}))]) {
    send.mockClear().mockResolvedValueOnce(response);
    const {settled,values}=launch();await settled;
    assert.deepEqual(values,[{status:'error',url:''}]);
    assert.deepEqual(send.mock.calls.map(([endpoint])=>endpoint),['/api/plan-media-v3']);
  }
  assert.equal(create.mock.calls.length,0);
});

it('rejects invalid PDFs, declared oversize files and unbounded chunked responses',async()=>{
  const block=new Uint8Array(1024*1024);
  let emitted=0,stopped=false;
  const stream=new ReadableStream<Uint8Array>({
    pull(controller){if(++emitted<=200)controller.enqueue(block);else controller.close();},
    cancel(){stopped=true;},
  });
  for(const response of [new Response('no PDF here'),new Response(null,{status:403}),
    new Response('%PDF-invalid',{headers:{'content-length':'500000000'}}),new Response(stream)]) {
    send.mockResolvedValueOnce(Response.json({assets:[grant()]})).mockResolvedValueOnce(response);
    const {settled,values}=launch();await settled;
    assert.deepEqual(values,[{status:'error',url:''}]);
  }
  assert.ok(stopped && emitted<105);assert.equal(create.mock.calls.length,0);
});

it('checks the account twice and ignores an old response even if the transport ignores cancellation',async()=>{
  read.mockResolvedValueOnce({...session,user:{id:org}});
  const denied=launch();await denied.settled;
  assert.equal(send.mock.calls.length,0);
  read.mockResolvedValueOnce(session).mockResolvedValueOnce({...session,access_token:'changed'});
  const switched=launch();await switched.settled;
  assert.deepEqual(switched.values,[{status:'error',url:''}]);
  let release!:(value:Response)=>void;
  send.mockClear().mockImplementationOnce(()=>new Promise(resolve=>{release=resolve;}));
  const stale=launch();await Promise.resolve();
  stale.run.close();
  assert.ok(send.mock.calls[0][1]?.signal?.aborted);
  release(Response.json({assets:[grant()]}));await new Promise(resolve=>setImmediate(resolve));
  assert.equal(stale.values.length,0);assert.equal(send.mock.calls.length,1);assert.equal(create.mock.calls.length,0);
});

it('revokes an active object immediately and needs a new request after a refusal',async()=>{
  const active=launch();await active.settled;
  active.run.deny();active.run.deny();
  assert.deepEqual(active.values[1],{status:'error',url:''});assert.equal(revoke.mock.calls.length,1);
  send.mockResolvedValueOnce(new Response(null,{status:403}));
  const retry=launch();await retry.settled;
  assert.deepEqual(retry.values,[{status:'error',url:''}]);assert.equal(send.mock.calls.length,3);
  assert.equal(create.mock.calls.length,1);
});

const page=readFileSync(resolve(import.meta.dirname,'../vercel-app/app/web/page.tsx'),'utf8');
it('removes all PDF sources from legacy access, thumbnails and persistent preview paths',()=>{
  assert.match(page,/useLegacyPlanMedia\(planWorkspace, pilotPdf \? null : selectedPlan, jointRead\)/);
  assert.match(page,/pilotPdf \? delegatedMedia.media : legacyMedia.media/);
  assert.match(page,/pilotPdf \? delegatedMedia.retry/);
  assert.match(page,/onRetryMedia=\{pilotPdf \? undefined : retrySelectedMedia\}/);
  assert.match(page,/onManualMediaRetry=\{pilotPdf \? retrySelectedMedia : undefined\}/);
  assert.match(page,/selectedPlanPreviewKey = selectedPlan && !pilotPdf/);
  assert.match(page,/activeCachedPlanPreview = !pilotPdf &&/);
  assert.match(page,/onPreviewReady=\{pilotPdf \? undefined : cacheSelectedPlanPreview\}/);
  assert.match(page,/source: plan.file_deleted_at \|\| \(webPdfPilot[\s\S]{1,220}\? '' : source/);
  assert.match(page,/!pilotPdf && selectedPlanResolvedUri \? \(/);
  assert.match(page,/!pilotPdf && progressOpen && selectedPlan && progressContext/);
  assert.match(page,/!pilotPdf && planCanCreate && inspectionOrganizationId/);
  assert.match(page,/planCanExport = Boolean\(canExportReports\) && !mediaOrg/);
});

it('does not open a new PDF on a stale button or repeated click and drops the object on hiding the page',()=>{
  const start=page.indexOf('function useWebPdfAccess('),end=page.indexOf('function useLegacyPlanMedia(');
  assert.ok(start>0 && end>start);
  const js=transpileModule(page.slice(start,end),{compilerOptions:{target:ScriptTarget.ES2022,module:ModuleKind.None}});
  let cleanup=()=>{},hide=()=>{},auth=(_event:string)=>{};
  const update=vi.fn(),deny=vi.fn(),close=vi.fn(),unsubscribe=vi.fn();
  const doc={hidden:false,addEventListener:(_:string,fn:()=>void)=>{hide=fn;},removeEventListener:vi.fn()};
  const screen=runInNewContext(js.outputText+';useWebPdfAccess(claim)',{
    claim:claim(),useState:(v:unknown)=>[v, v===0?update:vi.fn()],useMemo:(fn:()=>unknown)=>fn(),useRef:()=>({current:null}),
    useEffect:(fn:()=>()=>void)=>{cleanup=fn();},openWebPdf:()=>({deny,close}),
    document:doc,
    window:{addEventListener:vi.fn(),removeEventListener:vi.fn()},
    supabaseBrowser:{auth:{onAuthStateChange:(fn:typeof auth)=>{auth=fn;return {data:{subscription:{unsubscribe}}};}}},
  },{timeout:1000});
  doc.hidden=true;hide();screen.retry();
  assert.equal(deny.mock.calls.length,1);assert.equal(update.mock.calls.length,0);
  doc.hidden=false;
  auth('SIGNED_OUT');assert.equal(deny.mock.calls.length,2);
  screen.retry();screen.retry();
  assert.deepEqual(update.mock.calls,[[1]]);
  cleanup();screen.retry();
  assert.equal(unsubscribe.mock.calls.length,1);assert.equal(close.mock.calls.length,1);
  assert.equal(update.mock.calls.length,1);
});

it('routes the actual selection and retry to a single resolver, including dormant and hidden views',()=>{
  function part(start:string,end:string) {
    const from=page.indexOf(start),to=page.indexOf(end,from+start.length);
    assert.ok(from>=0 && to>from);
    return page.slice(from,to);
  }
  const code=part('function useLegacyPlanMedia(', 'function PlansView({') +
    part('const mediaOrg = webPdfPilot(', 'const hasPlanActions =') +
    part('const legacyMedia = useLegacyPlanMedia(', 'const selectedPlanReportSource =') +
    '\n;({selectedPlanResolvedUri,selectedPlanPreviewKey,retrySelectedMedia})';
  const js=transpileModule(code,{compilerOptions:{target:ScriptTarget.ES2022,module:ModuleKind.None}});
  function render(delegated:boolean,visible:boolean) {
    const historical=vi.fn(),legacyRetry=vi.fn(),manual=vi.fn(),requested=vi.fn();
    const screen=runInNewContext(js.outputText,{
      authUserId:owner,inspectionOrganizationId:org,mediaProfile:profile,mediaDelegated:delegated,
      selectedPlan:plan,isPdfPlan:()=>true,canExportReports:true,webPdfPilot,webPdfClaim,
      planWorkspace:{shouldLoadDetailMedia:visible},
      jointRead:undefined,useCloudflareSheet:()=>undefined,
      usePrivateMediaAccess:(ref:string,opts:{planId?:string})=>{
        if(ref || opts.planId)historical(ref,opts.planId);
        return {url:'legacy'};
      },retryPrivateMedia:legacyRetry,isRegistryBackedRef:(ref:string)=>ref===plan.uri,
      useWebPdfAccess:(value:unknown)=>{if(value)requested(value);return {media:{status:'error',url:''},retry:manual};},
    },{timeout:1000});
    return {screen,historical,legacyRetry,manual,requested};
  }
  for(const [delegated,visible] of [[true,true],[false,true],[true,false]]) {
    const {screen,historical,legacyRetry,manual,requested}=render(delegated,visible);
    assert.equal(historical.mock.calls.length,0);
    assert.equal(screen.selectedPlanResolvedUri,'');assert.equal(screen.selectedPlanPreviewKey,'');
    assert.equal(requested.mock.calls.length,delegated && visible ? 1 : 0);
    screen.retrySelectedMedia();
    assert.equal(legacyRetry.mock.calls.length,0);assert.equal(manual.mock.calls.length,1);
  }
  vi.stubEnv('NEXT_PUBLIC_PLAN_MEDIA_V3_ORG','');
  const outside=render(true,true);
  assert.deepEqual(outside.historical.mock.calls,[[plan.uri,plan.id]]);
  assert.equal(outside.screen.selectedPlanResolvedUri,'legacy');
  outside.screen.retrySelectedMedia();
  assert.equal(outside.legacyRetry.mock.calls.length,1);assert.equal(outside.requested.mock.calls.length,0);
});

it('keeps the restricted PDF out of both desktop and compact external-open actions',()=>{
  const shell=page.slice(page.indexOf('function WebPdfPlan('),page.indexOf('  return pdfShell;'));
  assert.match(page,/allowExternalOpen=\{!pilotPdf\}/);
  assert.match(shell,/allowExternalOpen = true/);
  assert.match(shell,/const externalUri = allowExternalOpen \? uri : ''/);
  assert.equal(shell.match(/href=\{externalUri\}/g)?.length,2);
  assert.doesNotMatch(shell,/href=\{uri\}/);
  assert.match(shell,/externalUri \|\| canAnnotate \|\| \(canMovePins && focusedPin\)/);
});
