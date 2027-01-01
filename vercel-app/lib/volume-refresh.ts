import {gunzipSync} from 'node:zlib';
import {preparedPart} from '../../lib/copilot/prepared-plan';
import {fittedEdition,layerReader,unpack} from './plan-layers';
import {shapeStore} from './volume-opening-shapes';
import {community} from './volume-community';
import {exchangeElevation} from './volume-elevation-store';
import {publicationMemory} from './volume-rebuild-memory';
import {rebuildVolume} from './volume-rebuild';
import {challenge,digest,projectLevel,responseHeaders,sealRelease,type Arrival,type WindowSpec} from './volume-publication';

const parts=['image','geometry','detail'] as const;
type Manifest=Record<typeof parts[number],{bytes:number;sha256:string}>&{
  store:'kv';version:2;binding:string;id:string;
};
type Sheet=WindowSpec&{org:string;site:string;plan:string;asset:string;etag:string;manifest:Manifest};
type Grant={auth:string;dataKey:string;sheets:[Sheet,Sheet];arrival:Arrival};
const hash=/^[a-f0-9]{64}$/;

// A separately provisioned publication is bound to immutable digests, not to
// a URL, a filename, an account session or any caller-supplied selection.
function validate(s:Sheet){
  const m=s.manifest;
  if(!s.org||!s.site||!s.plan||!s.asset||!s.etag||!m.id||m.version!==2||m.store!=='kv'||
     m.binding!==digest(JSON.stringify([2,s.org,s.site,s.plan,s.asset,s.etag,1]))||
     !parts.every(k=>Number.isSafeInteger(m[k].bytes)&&m[k].bytes>0&&hash.test(m[k].sha256))||
     m.image.bytes>1_050_000||parts.reduce((n,k)=>n+m[k].bytes,0)>2_000_000||
     ![s.minWalls,s.minRooms,s.beds,s.footprints].every(n=>Number.isInteger(n)&&n>0))throw Error('SCOPE');
  return fittedEdition(m.id,m.binding);
}

async function source(s:Sheet,edition:ReturnType<typeof fittedEdition>,signal:AbortSignal){
  const load=layerReader();
  if(!load)throw Error('LAYER');
  const m=s.manifest;
  const length=parts.reduce((sum,k)=>sum+m[k].bytes,0);
  const bytes=await unpack(await load(edition?.id??m.id,signal),length+(edition?.bytes??0),signal);
  let at=0;
  const [image,geometry,detail]=parts.map(k=>{
    const part=bytes.subarray(at,at+m[k].bytes);
    if(digest(part)!==m[k].sha256)throw Error('INTEGRITY');
    at+=m[k].bytes;
    return part;
  });
  const parse=(b:Buffer,maxOutputLength=2_000_000)=>JSON.parse(gunzipSync(b,{maxOutputLength}).toString('utf8'));
  const {width,height,pageCount,partial,features}=parse(geometry);
  const {pages,...extra}=parse(detail);
  delete extra.serviceSymbols;
  if(edition){
    const symbols=bytes.subarray(length);
    if(digest(symbols)!==edition.sha256)throw Error('SYMBOLS');
    extra.serviceSymbols=parse(symbols,65536);
  }
  const part=preparedPart({version:1,planId:s.plan,assetId:s.asset,page:1,part:{
    pages,pageCount,analysis:{...extra,width,height,features,partial},
    images:['data:image/jpeg;base64,'+image.toString('base64')]
  }},s.plan,s.asset,1);
  if(!part||partial)throw Error('INCOMPLETE');
  return {analysis:part.analysis,image:part.images[0]};
}

const empty=(status:number,phase?:number)=>new Response(null,{status,headers:{
  ...responseHeaders,...(phase?{'X-BT-Phase':String(phase)}:{})
}});

export async function refreshVolumes(request:Request){
  let phase=1;
  try{
    if(process.env.VERCEL_ENV!=='production'||!process.env.BT_VOLUME_REFRESH)return empty(404);
    const config:Grant=JSON.parse(process.env.BT_VOLUME_REFRESH);
    const {auth,sheets,dataKey,arrival}=config;
    const job=challenge(request,auth);
    if(!job)return empty(403);
    if(!hash.test(dataKey)||dataKey===auth||!arrival?.run.arrival||sheets.length!==2||
       sheets[0].org!==sheets[1].org||sheets[0].site!==sheets[1].site||
       sheets[0].plan===sheets[1].plan||sheets[0].asset===sheets[1].asset)throw Error('PAIR');
    const editions=sheets.map(validate);
    const signal=AbortSignal.any([request.signal,AbortSignal.timeout(50_000)]);
    const {org,site}=sheets[0];
    // This actor has no account. Consume only shared geometry, quantities
    // and aggregate votes. Personal review history and pins stay private.
    const owner='publication';
    const build=process.env.VERCEL_GIT_COMMIT_SHA||process.env.VERCEL_DEPLOYMENT_ID;
    if(!build)throw Error('EDITION');
    phase=2;
    const memories=await publicationMemory(sheets,signal,auth);
    if(memories.length!==2)throw Error('MEMORY');
    phase=3;
    const store=shapeStore(signal);
    const {models}=await community({owner,projectId:site,action:'read'},org,args=>{
      if(args.method!=='GET')throw Error('READ_ONLY');
      return store({method:'GET',headers:{'Accept-Encoding':'identity'}});
    });
    phase=4;
    const profiles=await Promise.all(sheets.map(s=>exchangeElevation({
      action:'read',owner,projectId:site,planId:s.plan,assetId:s.asset,page:1
    },org,signal)));
    const input=digest(JSON.stringify([build,sheets,editions,arrival,profiles,models,memories]));
    if(input===job.prior)return empty(204);
    const levels=[];
    for(const [index,s] of sheets.entries()){
      phase=10+index*10;
      const data=await source(s,editions[index],signal);
      phase++;
      // A naming suggestion must not suppress measured local contours.
      const memory=memories[index];
      const references=memory.references?.filter(f=>!f.candidate&&!f.reference);
      const full=await rebuildVolume({...data,
        memory:{version:memory.version,revisions:[],metersPerWidth:memory.metersPerWidth,references},
        sheet:{owner,projectId:site,planId:s.plan,assetId:s.asset},
        models,elevation:profiles[index].elevation,masks:{collective:0,unit:0,detached:0}});
      signal.throwIfAborted();
      phase++;
      levels.push(projectLevel(full,s,index===0?arrival:undefined));
    }
    phase=30;
    return sealRelease(levels,dataKey,auth,job.nonce,input);
  }catch{return empty(503,phase);}
}
