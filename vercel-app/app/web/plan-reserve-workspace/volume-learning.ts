import type { VolumeReport } from './volume-audit';
import type { VolumeLevel } from './volume-geometry';

export const categories=['wall','door','glazing','slab','outline','stairs','furniture','sanitary'] as const;
export type Category=typeof categories[number];
export type Vote=Category|'ok';
type Entry={page:string;revision:string;vote:Vote};
const families={unit:'U',collective:'C',detached:'D'} as const;
type Identity=Pick<Entry,'page'|'revision'> & {scope:string;family:keyof typeof families};
export type Review=Identity & {vote?:Vote;history:boolean;watch:Category[];automatic:Category[];imported:Category[]};
export type Quality={report:VolumeReport;review?:Review;share?:import('./volume-share').Share;shapes?:import('./volume-shape-session').ShapeSession;dimensions?:import('./volume-elevation-session').ElevationSession};
type Store=Pick<Storage,'getItem'|'setItem'|'removeItem'>;
const cap=32;
const validKey=(key:unknown):key is string=>typeof key==='string' && /^[a-f0-9]{64}$/.test(key);
const isVote=(v:unknown):v is Vote=>v==='ok'||categories.some(k=>k===v);
const storageKey=(id:Identity)=>'bt.volume.v1.'+id.scope;
const known=(id:Identity)=>validKey(id.scope)&&validKey(id.page)&&validKey(id.revision)&&
  Object.prototype.hasOwnProperty.call(families,id.family);

// Only an opaque page identity and one explicit assessment are kept.
// Scope also versions the policy, so a future incompatible rule starts fresh.
export async function reviewIdentity(owner:string,project:string,plan:string,asset:string,
  version:string,page:number,level:VolumeLevel):Promise<Identity|undefined>{
  if(!owner||!project||!plan||!asset||!Number.isSafeInteger(page)||page<1||!level.footprints?.length)return;
  const digest=async (parts:(string|number)[])=>{
    const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(parts)));
    return Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,'0')).join('');
  };
  const detached=level.footprints.filter(ring=>ring.reduce((s,p,i)=>{
    const q=ring[(i+1)%ring.length];return s+p.x*q.y-p.y*q.x;
  },0)>0).length>1;
  const family=detached?'detached':level.rooms.length>4?'collective':'unit';
  try{
    const scope=await digest(['volume-v1',owner,project,family]);
    const [leaf,revision]=await Promise.all([digest([scope,plan,page]),digest([scope,asset,version,page])]);
    return {scope,page:leaf,revision,family};
  }catch{return;}
}

function entries(store:Store,id:Identity){
  const raw=store.getItem(storageKey(id));
  if(!raw||raw.length>8192)return [];
  let list:unknown;
  try{list=JSON.parse(raw);}catch{return [];}
  if(!Array.isArray(list)||list.length>cap)return [];
  const clean:Entry[]=[];
  for(const row of list){
    if(!row||!validKey(row.page)||!validKey(row.revision)||!isVote(row.vote)||
       clean.some(e=>e.page===row.page||e.revision===row.revision))continue;
    clean.push({page:row.page,revision:row.revision,vote:row.vote});
  }
  return clean;
}

// Fixed, canonical v1 vocabulary. Only family and check categories travel.
// The code is a manual request for extra scrutiny, never proof of a vote.
const tags:Record<Category,string>={wall:'W',door:'D',glazing:'G',slab:'L',outline:'O',stairs:'S',furniture:'F',sanitary:'B'};
const profileKey=(id:Identity)=>'bt.volume.import.v1.'+id.scope;
function encode(id:Identity,kinds:Category[]){
  return 'BT1-'+families[id.family]+'-'+categories.filter(k=>kinds.includes(k)).map(k=>tags[k]).join('');
}
export function profileCategories(id:Identity,code:unknown):Category[]|undefined{
  if(!known(id)||typeof code!=='string'||code.length<7||code.length>14)return;
  const suffix=code.slice(6);
  const kinds=categories.filter(k=>suffix.includes(tags[k]));
  if(kinds.length&&encode(id,kinds)===code)return kinds;
}
export function exportProfile(id:Identity,storage?:Store):string|undefined{
  if(!known(id))return;
  try{
    // Read fresh, deduplicated local votes only. Never serialize a Review.
    const rows=entries(storage??window.localStorage,id);
    const kinds=categories.filter(k=>rows.filter(r=>r.vote===k).length>=2);
    if(kinds.length)return encode(id,kinds);
  }catch{return;}
}
export function importProfile(id:Identity,code:string,storage?:Store):Review|undefined{
  const incoming=profileCategories(id,code);
  if(!incoming)return;
  try{
    const store=storage??window.localStorage;
    const existing=profileCategories(id,store.getItem(profileKey(id)))??[];
    store.setItem(profileKey(id),encode(id,[...existing,...incoming]));
    return readReview(id,store);
  }catch{return;}
}

// Ephemeral hints can only expand structural checks. They never authorize a
// change, disable a guard or count as a human decision. No document is retained.
const hints=new Map<string,{scope:string;revision:string;kinds:Category[]}>();
export function observe(review:Review,report:VolumeReport){
  // Do not propagate an alert discovered by the very rule it would reinforce.
  const kinds=categories.filter(k=>k!=='door'&&k!=='furniture'&&k!=='sanitary'&&k!=='glazing'&&!review.watch.includes(k)&&
    !review.automatic.includes(k)&&report.issues.some(i=>i.kind===k));
  hints.delete(review.page);
  hints.set(review.page,{scope:review.scope,revision:review.revision,kinds});
  if(hints.size>cap)hints.delete(hints.keys().next().value!);
}

export function readReview(id:Identity,storage?:Store):Review|undefined{
  if(!known(id))return;
  try{
    const store=storage??window.localStorage;
    const rows=entries(store,id);
    const imported=profileCategories(id,store.getItem(profileKey(id)))??[];
    const vote=rows.find(e=>e.page===id.page&&e.revision===id.revision)?.vote;
    // One vote affects only the exact page. Two distinct pages of the same
    // family must agree before the stricter policy travels to another sheet.
    const others=rows.filter(e=>e.page!==id.page&&e.revision!==id.revision);
    const watch=categories.filter(k=>imported.includes(k)||vote===k||(!vote&&others.filter(e=>e.vote===k).length>=2));
    const prior=[...hints.entries()].filter(([page,h])=>h.scope===id.scope&&h.kinds.length&&page!==id.page&&h.revision!==id.revision);
    const automatic=categories.filter(k=>!watch.includes(k)&&prior.some(([,h])=>h.kinds.includes(k)));
    return {scope:id.scope,page:id.page,revision:id.revision,family:id.family,vote,imported,
      history:!!rows.length||!!prior.length||!!imported.length,watch,automatic};
  }catch{return;}
}

export function updateReview(id:Identity,choice:Vote|'undo'|'reset'|'forgetImport',storage?:Store):Review|undefined{
  if(!known(id))return;
  try{
    const store=storage??window.localStorage;
    if(choice==='forgetImport'){
      store.removeItem(profileKey(id));
    }else if(choice==='reset'){
      store.removeItem(profileKey(id));
      store.removeItem(storageKey(id));
      for(const [key,h] of hints)if(h.scope===id.scope)hints.delete(key);
    }else{
      const current=entries(store,id);
      const rows=current.filter(e=>choice==='undo'?!(e.page===id.page&&e.revision===id.revision)
        :e.page!==id.page&&e.revision!==id.revision);
      if(choice!=='undo'){
        if(!isVote(choice))return;
        rows.push({page:id.page,revision:id.revision,vote:choice});
      }
      if(rows.length)store.setItem(storageKey(id),JSON.stringify(rows.slice(-cap)));
      else store.removeItem(storageKey(id));
    }
    return readReview(id,store);
  }catch{return;}
}
