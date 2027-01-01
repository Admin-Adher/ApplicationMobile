'use client';

import {sheetLifetime,sheetVisibility} from './volume-lifetime';
import { useEffect, useMemo, useState, useRef } from 'react';
import {afterPdfPaint,assertJointSheet,launchVolume,type VolumeLaunch,type VolumeRequest} from './volume-launch';
import {loadPdfJs} from './pdfjs-client';
import {smallSheet} from './split-pdf';
import {readTimingPdf,startPlanTiming} from './plan-timing';
import {volumeReadError} from './volume-text';
import {foregroundRead} from '../../../lib/plan-read-priority';
import type {OnJointFile} from '../../../lib/joint-transfer';
import {requestPlanFile} from '../copilot/plan-file-client';
import {connectElevation,applyElevation,type ElevationSession} from './volume-elevation-session';
import type {ShapeSession} from './volume-shape-session';
import {connectChecks,initialCheckMask,type Share} from './volume-share';
import { supabaseBrowser } from '../../../lib/supabase-browser';
import type { Lang } from '../../../../lib/copilot/contracts';
import {
  acceptsSource, adjacentSheets, combineLevels, sheetGeometry, visibleLevel, legacyPlanRef,
  type SheetGeometry, type VolumeInput, type VolumeSheet,
} from './volume-source';

type Ticket = VolumeSheet & { userId:string; lang:Lang; pilotUrl?:string; page:number };
type Phase='access'|'retry'|'reading'|'geometry';
type Receipt = { ticket:Ticket; phase?:Phase; result?:SheetGeometry; error?:string };

async function sessionFor(owner: string, signal: AbortSignal) {
  const { data:{session}, error } = await supabaseBrowser.auth.getSession();
  signal.throwIfAborted();
  if (error || !session?.access_token || session.user.id !== owner || session.user.is_anonymous) throw Error('SESSION');
  return session;
}

// A neighbouring older sheet has no mounted URL and no asset UUID in
// its reference. Resolve the visible registry link for this exact user,
// then compare both the asset and signed path with the separate file grant.
async function companionGrant(ticket:Ticket,token:string,signal:AbortSignal){
  if(!legacyPlanRef(ticket.revision))throw Error('FORBIDDEN');
  const {boundedRead}=await import('../../../lib/bounded-read');
  const result=await boundedRead(async requestSignal=>{
    const response=await fetch('/api/storage/resolve',{method:'POST',signal:requestSignal,
      cache:'no-store',redirect:'error',headers:{'Content-Type':'application/json',
        Authorization:'Bearer '+token,'X-BuildTrack-Client':'web','X-BuildTrack-Client-Version':'web-current',
        'X-BuildTrack-Media-Protocol':'1'},
      body:JSON.stringify({refs:[ticket.revision],planHint:ticket.planId})});
    if(response.status===408||response.status===504)throw Error('TIMEOUT');
    if(!response.ok)throw Error('FORBIDDEN');
    return await response.json();
  },{signal,timeoutMs:12_000,retries:0});
  const item=result?.assets?.[0];
  if(!Array.isArray(result?.assets)||result.assets.length!==1||item?.ref!==ticket.revision||
      typeof item?.url!=='string'||!item.url.startsWith('https://')||!item.assetId||
      !Number.isSafeInteger(item.expiresAt)||item.expiresAt<=Date.now())throw Error('FORBIDDEN');
  return {currentUrl:item.url as string,assetId:item.assetId as string};
}

// One viewer, one previously computed shape. No storage, URL, grant, PDF
// bytes or pins. A fresh server-authorized payload is mandatory on every use.
export function shapeMemo(){
  let item:{key:string;shape:SheetGeometry;until:number}|undefined;
  let timer:ReturnType<typeof setTimeout>|undefined;
  function clear(){clearTimeout(timer);item=undefined;}
  function save(key:string,shape:SheetGeometry){
    clear();
    if(!key||shape.level.pins.length||shape.level.quality?.share)return;
    item={key,shape,until:performance.now()+90000};
    timer=setTimeout(clear,90000);
  }
  async function get(key:string){
    const row=item;
    if(!row||row.key!==key||performance.now()>=row.until)return;
    const review=row.shape.level.quality?.review;
    if(review){
      const {readReview}=await import('./volume-learning');
      if(JSON.stringify(readReview(review))!==JSON.stringify(review))return;
    }else if(row.shape.withChecks||row.shape.level.footprints?.length)return;
    return item===row?row.shape:undefined;
  }
  return {save,get,clear,has:()=>!!item&&item.until>performance.now()};
}
async function shapeKey(input:unknown[]){
  try{
    const bytes=new TextEncoder().encode(JSON.stringify(input));
    if(bytes.length>8000000)return '';
    const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
    return Array.from(digest).join('.');
  }catch{return '';}
}

// The existing PDF reader resolves its own URL. The model always gets a
// separate live grant and verifies its asset against that reader below.
async function requestVolumeFile({projectId,planId,page,lang}:VolumeRequest,token:string,signal:AbortSignal,joint=false,ready?:OnJointFile){
  signal.throwIfAborted();
  return requestPlanFile({task:'plan',projectId,planId,page,lang},{
    'X-BuildTrack-Elevation':'1','X-BuildTrack-Volume-Extras':'1',
    ...(joint?{'X-BuildTrack-Joint':'1'}:{}),
    Authorization:'Bearer '+token,'X-BuildTrack-Client':'web',
    'X-BuildTrack-Client-Version':'web-current','X-BuildTrack-Media-Protocol':'1',
  },signal,false,undefined,ready);
}

export function startVolumeRead(scope:VolumeRequest,options:{resume?:boolean;size?:unknown;syncing?:boolean}={}){
  const timing=startPlanTiming(!!options.syncing);
  let unsubscribe:(()=>void)|undefined;
  let release:(()=>void)|undefined;
  void import('./volume-tools').catch(()=>undefined);
  void import('./VolumeViewer').catch(()=>undefined);
  const launch=launchVolume(scope,sessionFor,(target,token,signal,ready)=>requestVolumeFile(target,token,signal,true,ready),{
    module:loadPdfJs(),download:smallSheet(options.size)?readTimingPdf:undefined,
    accepts:uri=>/^https:\/\/[a-z\d]+(?:\.eu)?\.r2\.cloudflarestorage\.com\//i.test(uri),
  });
  return {...launch,get pdf(){return launch.pdf;},timing,resume:!!options.resume,
    media(){
      if(!unsubscribe){
        // Bridge the end of the grant through the PDF download and the
        // first completed paints. This only defers speculative background work.
        void foregroundRead(()=>new Promise<void>(resolve=>{
          const timer=setTimeout(resolve,4500);
          release=()=>{clearTimeout(timer);resolve();};
        }));
        unsubscribe=timing.subscribe(()=>{if(timing.snapshot().total!==undefined)release?.();});
      }
      return launch.media().then(url=>{if(!url)release?.();return url;},error=>{release?.();throw error;});
    },
    dispose(){release?.();unsubscribe?.();launch.dispose();}};
}

export async function readVolumeSheet(ticket:Ticket, signal:AbortSignal, phase?:(step:Phase)=>void,
  memo?:ReturnType<typeof shapeMemo>,launch?:VolumeLaunch):Promise<SheetGeometry & {initialMask?:number;initialHeights?:unknown;initialShapes?:unknown}> {
  const { userId, projectId, planId, page, lang, pilotUrl } = ticket;
  signal.throwIfAborted();
  if (!projectId || !userId || !planId || !ticket.revision || !Number.isSafeInteger(page) ||
      page < 1 || page > 9999) throw Error('FORBIDDEN');
  phase?.('access');
  const session = await sessionFor(userId,signal);
  let result: SheetGeometry;
  let initialMask:number|undefined;
  let initialHeights:unknown;
  let initialShapes:unknown;
  let pending:{key:string;shape:SheetGeometry}|undefined;
  if (pilotUrl !== undefined) {
    // openWebPdf owns the grant and revocation. Read the mounted bytes
    // locally only; never obtain a substitute URL through the legacy path.
    if (!pilotUrl.startsWith('blob:' + location.origin + '/') || ticket.currentUrl !== pilotUrl) throw Error('FORBIDDEN');
    const response = await fetch(pilotUrl,{signal,credentials:'omit',cache:'no-store',redirect:'error'});
    if (response.status !== 200 || response.redirected) throw Error('FORBIDDEN');
    const pdf = await response.blob();
    if (pdf.type !== 'application/pdf' || pdf.size > 48*1024*1024 ||
        (await pdf.slice(0,5).text()) !== '%PDF-') throw Error('INPUT');
    signal.throwIfAborted();
    const { readBlob } = await import('../copilot/read-file');
    signal.throwIfAborted();
    phase?.('reading');
    const part = await readBlob(pdf,{page,plan:true,question:'',selectedPageText:true},signal);
    signal.throwIfAborted();
    phase?.('geometry');
    result = await sheetGeometry(ticket,part.analysis,{version:0,revisions:[]},[],lang,undefined,part.images?.[0]);
  } else {
    signal.throwIfAborted();
    // One retry shared by the two grant steps for this selection only. Keep the
    // original lifetime and signal, and never replay a successful file request.
    let retried = false;
    async function readGrant<T>(read:()=>Promise<T>):Promise<T> {
      try { return await read(); }
      catch (error) {
        signal.throwIfAborted();
        const transient = error instanceof Error && (error.message === 'TIMEOUT' ||
          ('code' in error && (error.code === 'READ_TIMEOUT'||error.code === 'PLAN_GATEWAY')));
        if (retried || !transient) throw error;
        retried = true;
        phase?.('retry');
        if ((await sessionFor(userId,signal)).access_token !== session.access_token) throw Error('SESSION');
        signal.throwIfAborted();
        return read();
      }
    }
    // Fetch only the reconstruction code while the file grant is pending.
    // No PDF or analysis is read here. Retry the normal import on demand.
    if(!memo?.has())void import('./volume-tools').catch(()=>undefined);
    let fromLaunch=false;
    const legacyCompanion=!ticket.currentUrl&&!ticket.revision.startsWith('btmedia://');
    const jointCompanion=legacyCompanion&&page===1&&!!ticket.version&&legacyPlanRef(ticket.revision);
    // Let the live grant run alongside the code imports even on a cold tab.
    const [file,{ preparedPart },{ initialReviews }] = await Promise.all([
      readGrant(()=>{
        const current=ticket.currentUrl?launch?.take(ticket,session.access_token,signal):undefined;
        fromLaunch=!!current;
        return current??requestVolumeFile(ticket,session.access_token,signal,jointCompanion);
      }),
      import('../../../../lib/copilot/prepared-plan'),
      import('../../../../lib/copilot/plan-initial-reviews'),
    ]);
    signal.throwIfAborted();
    // An adjacent level can use the same live upload proof as the split
    // reader. An older response still requires the separate registry lookup.
    // Never use a second authorization to recover a mismatched proof.
    let registry:Awaited<ReturnType<typeof companionGrant>>|undefined;
    if(jointCompanion&&file.sheet!==undefined){
      await assertJointSheet(ticket,file);
      registry={currentUrl:file.url,assetId:file.assetId};
    }else if(legacyCompanion){
      registry=await readGrant(() => companionGrant(ticket,session.access_token,signal));
    }
    signal.throwIfAborted();
    if (registry && registry.assetId!==file.assetId ||
        !acceptsSource(registry?{...ticket,currentUrl:registry.currentUrl}:ticket,file)) throw Error('FORBIDDEN');
    phase?.('reading');
    const {assetId} = file;
    initialHeights=file.volumeElevation;
    const scope = { projectId,planId,lang,page,assetId,pinLinks:true,roomExamples:true } as const;
    const reviews = initialReviews(userId,scope,file.reviews);
    const memory = reviews?.(userId,scope) ?? await (await import('../copilot/client')).requestPlanMemory(userId)(scope,signal);
    signal.throwIfAborted();
    const prepared = preparedPart(file.prepared,planId,assetId,page);
    const part = prepared ?? await (await import('../copilot/read-file')).readSource(file.url,{plan:true,page,question:''},signal);
    signal.throwIfAborted();
    phase?.('geometry');
    const image=part.images?.[0];
    const key=memo&&prepared?await shapeKey([userId,projectId,planId,ticket.revision,ticket.version,
      ticket.label,ticket.building,lang,assetId,page,part.analysis,image,memory]):'';
    const cached=key?await memo?.get(key):undefined;
    signal.throwIfAborted();
    const shape=cached??await sheetGeometry(ticket,part.analysis,memory,[],lang,assetId,image,userId);
    if(key&&!cached)pending={key,shape};
    // Match the live grant to this ticket, never to a memoized geometry or
    // a different authorization returned for a concurrently selected PDF.
    if((!fromLaunch||file.url===ticket.currentUrl) && reviews && prepared && shape.withChecks){
      initialMask=initialCheckMask(file.volumeChecks,shape.level.quality?.review);
      initialShapes=file.volumeShapes;
    }
    const pins=file.planPins??[];
    const check=shape.withChecks;
    result={...shape,level:{...shape.level,pins},withChecks:check?kinds=>({...check(kinds),pins}):undefined};
  }
  if ((await sessionFor(userId,signal)).access_token !== session.access_token) throw Error('SESSION');
  if(pending)memo?.save(pending.key,pending.shape);
  return {...result,...(initialMask===undefined?{}:{initialMask}),
    ...(initialHeights===undefined?{}:{initialHeights}),
    ...(initialShapes===undefined?{}:{initialShapes})};
}

// A provisional rendition may use only the PDF that is already completely
// loaded and painted in the reader. It never fetches a file or reads reviews.
// Do not promote it if the authoritative check fails or the sheet changes.
export async function mountedVolume(ticket:Ticket,read:()=>Promise<Blob|undefined>,signal:AbortSignal){
  if(ticket.pilotUrl!==undefined||!ticket.currentUrl||ticket.page<1||!ticket.revision)return;
  const session=await sessionFor(ticket.userId,signal);
  const local=await read();
  signal.throwIfAborted();
  if(!local||local.type!=='application/pdf'||!local.size||local.size>8*1024*1024)return;
  const {readBlob}=await import('../copilot/read-file');
  signal.throwIfAborted();
  const part=await readBlob(local,{page:ticket.page,plan:true,question:'',selectedPageText:true},signal);
  signal.throwIfAborted();
  if(!part.images?.[0]||!part.analysis)return;
  const snapshot=await sheetGeometry(ticket,part.analysis,{version:0,revisions:[]},[],ticket.lang,undefined,part.images[0]);
  signal.throwIfAborted();
  if(!snapshot.level.footprints?.length||(await sessionFor(ticket.userId,signal)).access_token!==session.access_token)return;
  return {...snapshot,uncertain:true,level:{...snapshot.level,quality:undefined,pins:[],texture:undefined}};
}

export async function syncChecks(owner:string,body:object,signal:AbortSignal){
  const session=await sessionFor(owner,signal);
  const {boundedRead}=await import('../../../lib/bounded-read');
  const readOnly='add' in body&&body.add===0&&'remove' in body&&body.remove===0;
  // A read may retry once. Never replay a mutation on an ambiguous reply.
  const mask=await boundedRead(async requestSignal=>{
    const response=await fetch('/api/volume-checks',{method:'POST',cache:'no-store',redirect:'error',
      signal:requestSignal,headers:{
        'Content-Type':'application/json',Authorization:'Bearer '+session.access_token,
        'X-BuildTrack-Client':'web','X-BuildTrack-Client-Version':'web-current','X-BuildTrack-Media-Protocol':'1',
      },body:JSON.stringify(body)});
    if(!response.ok){
      if([408,502,503,504].includes(response.status))throw Object.assign(Error('PROFILE'),{status:response.status});
      throw Error('PROFILE');
    }
    return (await response.json()).mask;
  },{signal,timeoutMs:readOnly?10000:16000,retries:readOnly?1:0});
  if((await sessionFor(owner,signal)).access_token!==session.access_token)throw Error('SESSION');
  return mask;
}

// The first read begins after access, independently of the visible model.
// A user's explicit change is never queued, copied to another session or retried.
async function volumeExchange(endpoint:'/api/volume-shapes'|'/api/volume-elevation',
  owner:string,body:object,signal:AbortSignal){
  // Classify the exact payload once. A retry cannot pick up a later edit.
  const payload=JSON.stringify(body);
  const readHeights=endpoint==='/api/volume-elevation'&&JSON.parse(payload)?.action==='read';
  const {access_token:token}=await sessionFor(owner,signal);
  async function send(scope:AbortSignal):Promise<unknown>{
    scope.throwIfAborted();
    const response=await fetch(endpoint,{method:'POST',cache:'no-store',redirect:'error',
      signal:scope,headers:{
        'Content-Type':'application/json',Authorization:'Bearer '+token,
        'X-BuildTrack-Client':'web','X-BuildTrack-Client-Version':'web-current','X-BuildTrack-Media-Protocol':'1',
      },body:payload});
    if(readHeights&&[408,502,503,504].includes(response.status))
      throw Object.assign(Error('MODEL'),{status:response.status});
    if(!response.ok)throw Error(response.status===409?'CONFLICT':'MODEL');
    return response.json();
  }
  let scope=signal,data:unknown;
  if(readHeights){
    const {boundedRead}=await import('../../../lib/bounded-read');
    let first=true;
    data=await boundedRead(async attempt=>{
      if(!first&&(await sessionFor(owner,attempt)).access_token!==token)throw Error('SESSION');
      first=false;
      return send(attempt);
    },{signal,timeoutMs:26000,retries:1});
  }else{
    scope=AbortSignal.any([signal,AbortSignal.timeout(26000)]);
    data=await send(scope);
  }
  if((await sessionFor(owner,scope)).access_token!==token)throw Error('SESSION');
  return data;
}

export function exchangeShapes(owner:string,body:object,signal:AbortSignal){
  return volumeExchange('/api/volume-shapes',owner,body,signal);
}
export function exchangeElevation(owner:string,body:object,signal:AbortSignal){
  return volumeExchange('/api/volume-elevation',owner,body,signal);
}

function useSheet(input: VolumeInput, sheet: VolumeSheet | undefined, attempt: number, extra: boolean,launch?:VolumeLaunch) {
  const { userId, lang } = input;
  const {projectId,planId,label,revision,version,building,currentUrl,page=1} = sheet ?? {};
  const pilotUrl = extra ? undefined : input.pilotUrl;
  const enabled = input.enabled && !!sheet;
  // Include primary identity in the comparison scope, so a late second
  // floor cannot follow the user into a different building or revision.
  const owner = extra ? JSON.stringify([input.planId,input.revision,input.version,input.page]) : '';
  const ticket = useMemo<Ticket|undefined>(() => enabled && userId && projectId && planId && revision
    ? {userId,lang,projectId,planId,label:label ?? '',revision,version,building,currentUrl,pilotUrl,page}
    : undefined,[enabled,userId,lang,projectId,planId,label,revision,version,building,currentUrl,pilotUrl,page,owner,attempt]);
  const memo=useMemo(()=>!extra&&!pilotUrl&&userId&&currentUrl?shapeMemo():undefined,
    [extra,pilotUrl,userId,projectId,planId,page,revision,version,currentUrl,lang,attempt]);
  useEffect(()=>{
    if(!memo)return;
    const {data:{subscription}}=supabaseBrowser.auth.onAuthStateChange((event,session)=>{
      if(event==='SIGNED_OUT'||event==='USER_UPDATED'||event==='PASSWORD_RECOVERY'||
        session?.user.id!==userId||session?.user.is_anonymous)memo.clear();
    });
    const hide=()=>{if(document.hidden)memo.clear();};
    window.addEventListener('pagehide',memo.clear);
    document.addEventListener('visibilitychange',hide);
    return ()=>{
      memo.clear();subscription.unsubscribe();
      window.removeEventListener('pagehide',memo.clear);
      document.removeEventListener('visibilitychange',hide);
    };
  },[memo,userId]);
  const cycle=useMemo(()=>Symbol(),[ticket]);
  const [wake,reopen]=useState<{cycle:symbol}>();
  const [last,setLast] = useState<Receipt>();
  const [local,setLocal]=useState<{ticket:Ticket;preview:SheetGeometry}>();
  const mounted=useRef(input.mountedPdf);
  const paintReady=useRef<((read:VolumeInput['mountedPdf'])=>void)|undefined>(undefined);
  useEffect(()=>{
    mounted.current=input.mountedPdf;
    paintReady.current?.(input.mountedPdf);
  },[input.mountedPdf]);
  useEffect(() => {
    setLast(undefined);setLocal(undefined);
    if (!ticket) return;
    const returning=wake?.cycle===cycle;
    const started=Date.now();
    const control = new AbortController();
    const {signal} = control;
    const draft=new AbortController();
    const paint=!returning&&!extra&&!ticket.pilotUrl?afterPdfPaint<NonNullable<VolumeInput['mountedPdf']>>(memo?.has()?1150:400,read=>{
      if(signal.aborted||draft.signal.aborted)return;
      void mountedVolume(ticket,read,draft.signal).then(preview=>{
        if(preview&&!signal.aborted&&!draft.signal.aborted)setLocal({ticket,preview});
      }).catch(()=>{ /* The standard read is independent of the local preview. */ });
    }):undefined;
    paintReady.current=paint?.update;
    paint?.update(mounted.current);
    const stopDraft=()=>{paint?.cancel();draft.abort();};
    signal.addEventListener('abort',stopDraft,{once:true});
    const visible=sheetVisibility(()=>{
      memo?.clear();control.abort();setLocal(undefined);setLast(undefined);
    },()=>reopen({cycle}));
    const deny = () => {
      visible.close();
      setLocal(undefined);
      memo?.clear();control.abort();
      setLast({ticket,error:'FORBIDDEN'});
    };
    const suspend=()=>{if(ticket.pilotUrl)deny();else visible.hide();};
    const hide=()=>{if(document.hidden)suspend();else visible.show();};
    const {data:{subscription}} = supabaseBrowser.auth.onAuthStateChange((event,session) => {
      if (event === 'SIGNED_OUT' || event === 'USER_UPDATED' || event === 'PASSWORD_RECOVERY' ||
          !session || session.user.id !== userId || session.user.is_anonymous) deny();
    });
    window.addEventListener('pagehide',suspend);
    window.addEventListener('pageshow',hide);
    document.addEventListener('visibilitychange',hide);
    const expires = setTimeout(deny,180_000);
    signal.addEventListener('abort',()=>clearTimeout(expires),{once:true});
    let listeners:AbortController|undefined;
    const fail=(e:unknown)=>{
      if(signal.aborted)return;
      visible.close();control.abort();memo?.clear();setLocal(undefined);
      const error=e instanceof Error?('code' in e&&e.code==='READ_TIMEOUT'?'TIMEOUT':e.message):'UNAVAILABLE';
      setLast({ticket,error});
    };
    hide();
    const display=({initialMask,initialHeights,initialShapes,...result}:Awaited<ReturnType<typeof readVolumeSheet>>)=>{
        listeners?.abort();
        listeners=new AbortController();
        const signal=AbortSignal.any([control.signal,listeners.signal]);
        if(signal.aborted)return;
        setLocal(undefined);setLast({ticket,result});
        const review=result.level.quality?.review;
        let selected=result.level;
        let share:Share|undefined,shapes:ShapeSession|undefined,dimensions:ElevationSession|undefined;
        const show=()=>{
          if(signal.aborted||!selected.quality)return;
          const level=applyElevation({...selected,quality:{...selected.quality,share,shapes}},dimensions);
          const uncertain=result.uncertain||!!selected.quality.report.remaining||!!(shapes?.enabled&&shapes.added.length);
          setLast({ticket,result:{...result,level,uncertain}});
        };
        // Provisional views and pilot blobs must never expose or store a profile.
        if(result.assetId&&result.level.quality&&!ticket.pilotUrl){
          connectElevation(ticket,result.assetId,signal,
            (body,scope)=>exchangeElevation(userId,body,scope),next=>{dimensions=next;show();},initialHeights);
        }
        if(review&&result.withChecks){
          let checked=result.level,previous='';
          let study:((level:typeof checked)=>void)|undefined;
          connectChecks(ticket,review,signal,(body,scope)=>syncChecks(userId,body,scope),next=>{
            if(signal.aborted)return;
            share=next;
            const key=next.shared.join(',');
            if(previous!==key){
              const before=checked;
              checked=result.withChecks!(next.shared);
              previous=key;
              if(checked!==before){
                selected=checked;shapes=undefined;
                if(study){study(checked);return;}
              }
            }
            show();
          },undefined,initialMask);
          const {study:source,assetId}=result;
          if(source&&assetId)void import('./volume-shape-session').then(async ({connectShapes})=>{
            if(signal.aborted)return;
            const {sheet,rooms}=source();
            study=await connectShapes(ticket,assetId,sheet,rooms,signal,
              (body,scope)=>exchangeShapes(userId,body,scope),(level,memory)=>{
                selected=level;shapes=memory;show();
              },undefined,initialShapes);
            if(!signal.aborted)study?.(checked);
          }).catch(()=>{ /* The standalone 3D view remains usable offline. */ });
        }
    };
    queueMicrotask(() => {
      if (signal.aborted) return;
      void readVolumeSheet(ticket,signal,phase=>{
        if(phase==='reading'||phase==='geometry')stopDraft();
        if(!signal.aborted)setLast({ticket,phase});
      },memo,!returning&&attempt===0?launch:undefined).then(result=>{
        stopDraft();
        if(signal.aborted)return;
        if(Date.now()>=started+180_000)throw Error('TIMEOUT');
        display(result);
        if(ticket.pilotUrl||!result.assetId)return;
        clearTimeout(expires);
        sheetLifetime(signal,async scope=>{
          const fresh=await readVolumeSheet(ticket,scope);
          if(fresh.assetId!==result.assetId)throw Error('FORBIDDEN');
          return ()=>display(fresh);
        },fail,started);
      }).catch(fail);
    });
    return () => {
      paintReady.current=undefined;
      clearTimeout(expires);
      control.abort();
      subscription.unsubscribe();
      visible.close();window.removeEventListener('pagehide',suspend);
      window.removeEventListener('pageshow',hide);
      document.removeEventListener('visibilitychange',hide);
    };
  },[ticket,userId,extra,memo,launch,attempt,cycle,wake]);
  if (!ticket) return {loading:false,error:enabled ? 'FORBIDDEN' : undefined};
  if (last?.ticket !== ticket) return {loading:true};
  if (last.phase) return {loading:true,phase:last.phase,preview:local?.ticket===ticket?local.preview:undefined};
  return {loading:false,result:last.result,error:last.error};
}

export function useVolumeSource(input:VolumeInput,launch?:VolumeLaunch) {
  const {lang,other,pins,page=1,enabled} = input;
  const [attempt,setAttempt] = useState(0);
  const primary = useSheet(input,input,attempt,false,launch);
  const pair = other && primary.result && input.pilotUrl === undefined && adjacentSheets(input,other)
    ? other : undefined;
  const secondary = useSheet(input,pair,attempt,true);
  const t = (fr:string,en:string,es:string) => lang === 'en' ? en : lang === 'es' ? es : fr;
  const base = useMemo(() => primary.result && visibleLevel(primary.result,pins,page),[primary.result,pins,page]);
  const extra = useMemo(() => secondary.result && visibleLevel(secondary.result,other?.pins ?? [],other?.page ?? 1),
    [secondary.result,other?.pins,other?.page]);
  const provisional=!!primary.preview&&!base&&primary.loading;
  const levels = useMemo(() => base ? combineLevels(base,extra) : primary.preview?[primary.preview.level]:[],[base,extra,primary.preview]);
  const error = enabled && primary.error ? volumeReadError(lang,primary.error) : undefined;
  const progress=primary.phase==='retry'
    ? t('Délai dépassé. Nouvelle tentative…','Timed out. Trying again…','Tiempo agotado. Nuevo intento…')
    : primary.phase==='reading'?t('Lecture du plan et des corrections…','Reading the plan and edits…','Leyendo el plano y las correcciones…')
    : primary.phase==='geometry'?undefined
    : t('Vérification de l’accès au plan…','Checking access to the plan…','Comprobando el acceso al plano…');
  const warning = provisional?t('Aperçu du PDF ouvert · Vérification des accès et des corrections…',
    'Preview of the open PDF · Checking access and edits…','Vista previa del PDF abierto · Comprobando acceso y cambios…'):!base ? undefined :
    secondary.loading ? t('Chargement du niveau adjacent…','Loading adjacent level…','Cargando la planta contigua…') :
    other && levels.length < 2 && !secondary.loading ? !extra ? t('Lecture du plan adjacent non vérifiée. Seul le niveau actif est affiché.',
      'Adjacent sheet not verified. Only the active level is shown.',
      'No se ha verificado el plano contiguo. Solo se muestra la planta activa.') :
      base.level.metersPerWidth && extra.level.metersPerWidth &&
      Math.abs(base.level.metersPerWidth/extra.level.metersPerWidth-1)>.001 ?
      t('Étalonnages incompatibles. Les niveaux restent séparés.',
        'Incompatible calibrations. Levels remain separate.',
        'Calibraciones incompatibles. Las plantas se mantienen separadas.') :
      t('Repères communs insuffisants pour superposer les niveaux.',
        'Insufficient common reference points to align levels.',
        'No hay suficientes referencias comunes para alinear las plantas.') :
    levels.length>1&&extra&&base.level.metersPerWidth&&extra.level.metersPerWidth&&
      levels.every(l=>!l.metersPerWidth) ? t('Superposition visuelle par les axes. Étalonnages différents, sans valeur de métré.',
        'Visual grid overlay only. Different calibrations. Do not use for measurements.',
        'Superposición visual por ejes. Escalas de medición distintas. No usar para medir.') :
    base.uncertain || (levels.length > 1 && extra?.uncertain) ? t('Contours partiels ou à vérifier.',
      'Partial or unverified outlines.','Contornos parciales o por verificar.') : undefined;
  return {levels, provisional, loading:primary.loading&&!provisional, progress:primary.loading?progress:undefined, error, warning, retry:() => setAttempt((n:number) => n+1)};
}
