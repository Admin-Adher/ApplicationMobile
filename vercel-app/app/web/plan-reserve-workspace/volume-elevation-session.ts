import {dimensionNames,parseElevation,type FloorElevation} from './volume-elevation';
import type {VolumeLevel} from './volume-geometry';

type Target={userId:string;projectId:string;planId:string;page:number};
type Snapshot={revision:string;elevation:FloorElevation|null;canEdit:boolean};
type State='pending'|'ready'|'saving'|'saved'|'conflict'|'unavailable';
export type ElevationSession=Snapshot&{
  state:State;
  refresh:()=>void;
  save:(profile:FloorElevation)=>void;
};

function decode(data:unknown):Snapshot{
  const o=data as Snapshot;
  if(!o||Object.keys(o).sort().join()!=='canEdit,elevation,revision'||typeof o.canEdit!=='boolean'||
    typeof o.revision!=='string'||!/^[a-zA-Z0-9-]{0,100}$/.test(o.revision))throw Error('ELEVATION');
  const elevation=o.elevation===null?null:parseElevation(o.elevation);
  if(elevation===undefined||!!elevation!==!!o.revision)throw Error('ELEVATION');
  return {elevation,revision:o.revision,canEdit:o.canEdit};
}

// Keep the published profile separate from this viewer's manual override,
// cached geometry and shape descriptors. A late recheck uses the same profile.
export function applyElevation(level:VolumeLevel,session:ElevationSession|undefined):VolumeLevel{
  if(!session||!level.quality)return level;
  const {elevation}=session;
  const quality={...level.quality,dimensions:session};
  if(!elevation)return {...level,quality};
  return {...level,quality,elevation,ceilingMeters:elevation.ceiling};
}

export function connectElevation(scope:Target,assetId:string,signal:AbortSignal,
  request:(body:object,signal:AbortSignal)=>Promise<unknown>,publish:(session:ElevationSession)=>void,initial?:unknown){
  if(!assetId||signal.aborted)return;
  const identity={owner:scope.userId,projectId:scope.projectId,planId:scope.planId,assetId,page:scope.page};
  let snapshot:Snapshot={revision:'',elevation:null,canEdit:false};
  let current=0,busy=false;
  function show(state:State){
    if(signal.aborted)return;
    const token=++current;
    publish({...snapshot,state,
      refresh:()=>{if(token===current&&!busy)void exchange();},
      save:input=>{
        if(token!==current||busy||!snapshot.canEdit||state!=='ready'&&state!=='saved')return;
        const value=parseElevation(input);
        if(value)void exchange(value);
      },
    });
  }
  async function exchange(value?:FloorElevation){
    if(signal.aborted||busy)return;
    busy=true;
    show(value?'saving':'pending');
    let state:State='unavailable';
    try{
      const payload=value?{...identity,action:'save',revision:snapshot.revision,elevation:value}
        :{...identity,action:'read'};
      const reply=decode(await request(payload,signal));
      if(value&&dimensionNames.some(k=>reply.elevation?.[k]!==value[k]))throw Error('ELEVATION');
      snapshot=reply;
      state=value?'saved':'ready';
    }catch(error){
      if(error instanceof Error&&error.message==='CONFLICT')state='conflict';
    }finally{
      busy=false;show(state);
    }
  }
  // The opening already verified this grant. Match every identity field
  // before the first paint. Re-fetch on older responses or a bad envelope.
  if(initial&&typeof initial==='object'&&!Array.isArray(initial)){
    const {owner,projectId,planId,assetId:asset,page,...values}=initial as Record<string,unknown>;
    if(owner===identity.owner&&projectId===identity.projectId&&planId===identity.planId&&
       asset===identity.assetId&&page===identity.page){
      let loaded:Snapshot|undefined;
      try{loaded=decode(values);}catch{ /* fall through to the independent read */ }
      if(loaded){snapshot=loaded;show('ready');return;}
    }
  }
  void exchange();
}
