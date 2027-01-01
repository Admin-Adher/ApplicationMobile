import {createCipheriv,createHash,createHmac,randomBytes,timingSafeEqual} from 'node:crypto';
import {gzipSync} from 'node:zlib';
import type {PlanFeature,Point} from '../../lib/copilot/plan-intelligence';
import type {VolumeLevel,StairRun} from '../app/web/plan-reserve-workspace/volume-geometry';
import {roomFinish} from '../app/web/plan-reserve-workspace/volume-room-finish';
import {parseElevation} from '../app/web/plan-reserve-workspace/volume-elevation';

export type WindowSpec={
  id:string;label:string;xmin:number;xmax:number;minWalls:number;minRooms:number;beds:number;footprints:number;
};
export type Arrival={ring:Point[];run:StairRun};
export const digest=(bytes:string|Buffer)=>createHash('sha256').update(bytes).digest('hex');
const hmac=(auth:string,fields:string[])=>createHmac('sha256',auth).update(fields.join('\n')).digest('hex');
export const responseHeaders={'Cache-Control':'private, no-store, no-transform','X-Content-Type-Options':'nosniff'};

export function challenge(request:Request,auth:string){
  const read=(key:string)=>request.headers.get('x-bt-'+key)??'';
  const time=read('time'),nonce=read('nonce'),prior=read('prior'),sig=read('sig');
  if(request.method!=='POST'||new URL(request.url).search||!/^([a-f0-9]{64})$/.test(auth)||
     !/^\d{13}$/.test(time)||Math.abs(Date.now()-Number(time))>60_000||
     !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(nonce)||
     (prior&&!/^[a-f0-9]{64}$/.test(prior))||!/^[a-f0-9]{64}$/.test(sig))return;
  const expected=hmac(auth,['bt-sync-1',time,nonce,prior]);
  if(timingSafeEqual(Buffer.from(sig),Buffer.from(expected)))return {nonce,prior};
}

// Rebuild an export from geometric primitives only. Never copy a level,
// room, audit record or source identifier wholesale into the viewer.
const collections=new Set((
  'footprints slabRepairs structuralWalls roofPatches wetClips posts rails terracePools poolShelves plantRoomsBelow poolFittings ventGrilles '+
  'sliders thresholds jambs suiteAccess slidingAccess halls sideAccess passages doors baths basins panelTracks swingPairs '+
  'bathSurrounds caseworkLinings bedroomInsets kitchenInsets livingInsets bathInsets laundryInsets utilityInsets liftCars '+
  'liftWells serviceVoids wallHatches wallPanels liningInserts deskLights bedsideLights sittingPieces headboardBackings insetCounters serviceSinks fittings '+
  'equipment racks recycling serviceCounters serviceCabinets wardrobes fittedBacks bedsideShelves nightstands consoles '+
  'bayCabinets benches toilets bidets beds sofas armchairs lowTables sideTables rugs decks walkways squareTables '+
  'kitchens chairs coffeeTables loungers tables openings'
).split(' '));
const fields=new Set((
  'x y a b top sink hob seats widthPct glassPct slats lip steps ascent fold lower landing arrival panels ring '+
  'showerFloor poolCushion panel body square casement frameCut deepReveal inferred paired exterior entry bridge '+
  'tail lowerSteps visibleFraction backReach basinSpan showerBacking'
).split(' '));
const kinds=new Set((
  'seat end bench pebble round standingLamp tableLamp closetBay bathTub vanitySingle vanityDouble vanityRight shower '+
  'bidetBowl wcBowl washBasin shirtPress collarPress formFinisher trouserFinisher frontUnit diningRound diningRect '+
  'paddedSeat diningSquare diningChair deckSeat deckChair roundStand bedStand conveyor cart stand desk press machine '+
  'washer drain sink worktop monitor chair rack'
).split(' '));

function primitive(value:unknown,s:WindowSpec,requirePoint=true):unknown{
  let count=0,inside=true;
  const visit=(v:unknown,depth:number):unknown=>{
    if(depth>10)throw Error('DEPTH');
    if(Array.isArray(v))return v.map(item=>visit(item,depth+1));
    if(typeof v==='number'&&Number.isFinite(v))return v;
    if(typeof v==='boolean')return v;
    if(!v||typeof v!=='object')throw Error('FIELD');
    const o=v as Record<string,unknown>,result:Record<string,unknown>={};
    if('x' in o||'y' in o){
      const {x,y}=o;
      if(typeof x!=='number'||typeof y!=='number'||!Number.isFinite(x+y)||x<0||y<0||x>100||y>100)
        throw Error('POINT');
      if(x<s.xmin||x>s.xmax)inside=false;
      count++;
    }
    for(const [k,part] of Object.entries(o)){
      if(part===undefined)continue;
      if(k==='room')result.room='';
      if(k==='kind'){
        if(typeof part!=='string'||!kinds.has(part))throw Error('KIND');
        result.kind=part;
      }
      if(fields.has(k))result[k]=visit(part,depth+1);
    }
    return result;
  };
  const clean=visit(value,0);
  return inside&&(!requirePoint||count)?clean:undefined;
}

function category(label:string){
  const finish=roomFinish(label.split('·').pop()?.trim()||label);
  const uses={bath:'Salle de bains',bedroom:'Chambre',living:'Séjour',laundry:'Buanderie',
    kitchen:'Cuisine',closet:'Dressing',terrace:'Terrasse'};
  if(finish)return uses[finish];
  if(/^(?:chambre|dormitorio)\b/i.test(label))return 'Chambre';
  if(/^(?:salle de bains|baño|sanitaires|espace d’eau)\b/i.test(label))return 'Salle de bains';
  if(/^piscina\b/i.test(label))return 'Piscine';
  if(/^jardin\b/i.test(label))return 'Jardin';
  if(/^vestibulo\b/i.test(label))return 'Vestibule';
  return 'Espace';
}

export function projectLevel(level:VolumeLevel,s:WindowSpec,arrival?:Arrival):VolumeLevel{
  if(!s.id||!s.label||!(s.xmin>=0&&s.xmax<=100&&s.xmin<s.xmax)||
      !Number.isFinite(level.width+level.height)||level.width<=0||level.height<=0)throw Error('SCOPE');
  const rooms:PlanFeature[]=[];
  for(const r of level.rooms){
    if(r.kind!=='room'||!r.polygon||r.polygon.length<3||r.reference)continue;
    const geometry=primitive([{x:r.x,y:r.y},r.polygon],s) as [Point,Point[]]|undefined;
    if(geometry)rooms.push({id:s.id+'-'+(rooms.length+1),label:category(r.label),kind:'room',
      ...geometry[0],polygon:geometry[1],...(r.candidate?{candidate:true}:{})});
  }
  const out:VolumeLevel={id:s.id,label:s.label,width:level.width,height:level.height,rooms,pins:[],stairs:[],stairRuns:[]};
  for(const [k,items] of Object.entries(level))if(collections.has(k)&&Array.isArray(items)){
    const selected=items.map(v=>primitive(v,s)).filter(v=>v!==undefined);
    Object.assign(out,{[k]:selected});
  }
  if(level.bedroomWallsFitted)out.bedroomWallsFitted=true;
  if(level.slattedSeating)out.slattedSeating=true;
  const e=level.envelope;
  if(e?.kind==='garden'&&s.xmin===0&&s.xmax===100)
    out.envelope={kind:'garden',width:e.width,length:e.length,pool:e.pool,depth:e.depth,terrace:e.terrace,annex:e.annex};
  if(level.elevation){
    const elevation=parseElevation(level.elevation);
    if(!elevation)throw Error('HEIGHTS');
    out.elevation=elevation;
    out.ceilingMeters=elevation.ceiling;
  }
  for(const k of ['printScale','metersPerWidth','ceilingMeters'] as const){
    const v=level[k];
    if(typeof v==='number'&&v>0&&Number.isFinite(v))out[k]=v;
  }
  const stairs:Point[][]=[],runs:StairRun[]=[];
  const stair=(q:Point[],run:StairRun|undefined)=>{
    const ring=primitive(q,s) as Point[]|undefined;
    if(!ring)return;
    const action=run&&primitive(run,s,false) as StairRun|undefined;
    if(ring.length!==4||!action||!Number.isInteger(action.steps)||action.steps<1)throw Error('STAIR');
    stairs.push(ring);runs.push(action);
  };
  level.stairs?.forEach((q,i)=>stair(q,level.stairRuns?.[i]));
  // A previously surveyed approach from below is retained until the
  // current level itself supplies an arrival. Never add it twice.
  if(arrival&&!runs.some(r=>r.arrival))stair(arrival.ring,arrival.run);
  out.stairs=stairs;out.stairRuns=runs;
  if(rooms.length<s.minRooms||(out.structuralWalls?.length??0)<s.minWalls||
     out.footprints?.length!==s.footprints||out.beds?.length!==s.beds||
     out.terracePools?.length!==1||!out.doors?.length||!out.sliders?.length||
     (arrival&&(!runs.some(r=>r.arrival)||!runs.some(r=>!r.arrival))))throw Error('INCOMPLETE');
  return out;
}

export function sealRelease(levels:VolumeLevel[],dataKey:string,auth:string,nonce:string,input:string){
  if(levels.length!==2||levels[0].id===levels[1].id||!/^[a-f0-9]{64}$/.test(dataKey))throw Error('CONFIG');
  const raw=Buffer.from(JSON.stringify({version:1,edition:new Date().toISOString(),levels},(k,v)=>{
    if(['texture','quality','source','reviews','references','examples','notes','memory','uri','url','metadata',
        'attachments','reserves','email','__proto__','constructor','prototype'].includes(k)||
       (k==='pins'&&(!Array.isArray(v)||v.length))||
       (typeof v==='string'&&(v.length>140||/data:|:\/\/|@|\.pdf\b/i.test(v)))||
       (typeof v==='number'&&!Number.isFinite(v)))throw Error('EXPORT');
    return v;
  }));
  if(raw.length>2_000_000)throw Error('LIMIT');
  const iv=randomBytes(12);
  const cipher=createCipheriv('aes-256-gcm',Buffer.from(dataKey,'hex'),iv);
  cipher.setAAD(Buffer.from('bt-volume-v2'));
  const bytes=Buffer.concat([Buffer.from('BT2\n'),iv,cipher.update(gzipSync(raw)),cipher.final(),cipher.getAuthTag()]);
  if(bytes.length>=524288)throw Error('LIMIT');
  return new Response(new Uint8Array(bytes),{headers:{...responseHeaders,
    'Content-Type':'application/octet-stream','X-BT-Input':input,
    'X-BT-Seal':hmac(auth,['bt-result-1',nonce,input,digest(bytes)])}});
}
