export const shapeKinds=['basins','baths','toilets','bidets','beds','sofas','wardrobes','nightstands',
  'consoles','insetCounters','bathSurrounds','headboardBackings','stairs','tables','armchairs','chairs','loungers'] as const;
export type ShapeKind=typeof shapeKinds[number];
export type ShapeKey={scope:string;page:string;revision:string};
export type ShapeSample={kind:ShapeKind;values:number[]};
export type ShapeRow=ShapeKey & {samples:ShapeSample[]};
export type ShapeStore={rows:ShapeRow[];stamp:string};
type Store=Pick<Storage,'getItem'|'setItem'|'removeItem'>;

const maxRows=24,maxSamples=64,maxInput=2048,maxBytes=224*1024;
const hash=(value:unknown):value is string=>typeof value==='string'&&/^[0-9a-f]{64}$/.test(value);
const known=(id:ShapeKey)=>hash(id?.scope)&&hash(id.page)&&hash(id.revision);
const isKind=(kind:unknown):kind is ShapeKind=>shapeKinds.some(k=>k===kind);
const name=(id:ShapeKey)=>'bt.volume.shapes.v1.'+id.scope;
const snapshot=(rows:ShapeRow[]):ShapeStore=>({rows,stamp:rows.length?JSON.stringify(rows):''});

// A re-render may change version while keeping the same underlying PDF.
// Deduplicate by both the logical sheet and the asset page, across plan types.
export async function shapeKey(owner:string,project:string,plan:string,asset:string,version:string,
  page:number):Promise<ShapeKey|undefined>{
  if([owner,project,plan,asset].some(s=>typeof s!=='string'||s.length>2048||!s.trim())||
     typeof version!=='string'||version.length>2048||!Number.isSafeInteger(page)||page<1||page>1000000)return;
  try{
    const digest=async(...parts:(string|number)[])=>{
      const bytes=new TextEncoder().encode(JSON.stringify(parts));
      const data=new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
      return Array.from(data,n=>n.toString(16).padStart(2,'0')).join('');
    };
    const scope=await digest('volume-shapes-v1',owner,project);
    const [leaf,revision]=await Promise.all([digest(scope,'plan',plan,page),digest(scope,'asset',asset,page)]);
    return {scope,page:leaf,revision};
  }catch{return;}
}

// Only copy the fixed, numeric descriptor. Never serialize caller objects,
// drawing coordinates, annotations, image data or source identifiers.
function validSample(s:ShapeSample){
  if(!s||!isKind(s.kind)||!Array.isArray(s.values)||s.values.length!==24||Object.keys(s).length!==2)return false;
  for(const n of s.values)if(!Number.isInteger(n)||n<0||n>255)return false;
  return true;
}
const signature=(s:ShapeSample)=>s.kind+':'+s.values.join(',');

function balanced(samples:ShapeSample[]){
  const groups=new Map<ShapeKind,ShapeSample[]>(),seen=new Set<string>();
  for(const s of samples){
    const key=signature(s);
    if(seen.has(key))continue;
    seen.add(key);
    const group=groups.get(s.kind)??[];
    group.push({kind:s.kind,values:[...s.values]});
    groups.set(s.kind,group);
  }
  // Take one distinct example of every present kind before taking seconds.
  const result:ShapeSample[]=[];
  for(let i=0;result.length<Math.min(maxSamples,seen.size);i++){
    for(const kind of shapeKinds){
      const sample=groups.get(kind)?.[i];
      if(sample)result.push(sample);
      if(result.length===maxSamples)break;
    }
  }
  return result;
}

export function readShapes(id:ShapeKey,storage?:Store):ShapeStore|undefined{
  try{
    if(!known(id))return;
    const raw=(storage??window.localStorage).getItem(name(id));
    if(raw===null)return snapshot([]);
    if(typeof raw!=='string'||raw.length>maxBytes)return;
    const rows:ShapeRow[]=JSON.parse(raw);
    if(!Array.isArray(rows)||rows.length>maxRows)return;
    const pages=new Set<string>(),revisions=new Set<string>();
    for(const row of rows){
      if(!known(row)||row.scope!==id.scope||Object.keys(row).length!==4||
         pages.has(row.page)||revisions.has(row.revision)||!Array.isArray(row.samples)||
         !row.samples.length||row.samples.length>maxSamples||!row.samples.every(validSample)||
         new Set(row.samples.map(signature)).size!==row.samples.length)return;
      pages.add(row.page);
      revisions.add(row.revision);
    }
    return snapshot(rows);
  }catch{return;}
}

export function saveShapes(id:ShapeKey,kind:ShapeKind|'all'|'clear',samples:ShapeSample[],
  storage?:Store):ShapeStore|undefined{
  try{
    if(!known(id))return;
    const store=storage??window.localStorage;
    if(kind==='clear'){
      // An unreadable or oversized record must remain erasable.
      store.removeItem(name(id));
      return snapshot([]);
    }
    if((kind!=='all'&&!isKind(kind))||!Array.isArray(samples)||samples.length>maxInput)return;
    const incoming:ShapeSample[]=[];
    for(const sample of samples){
      if(!validSample(sample))return;
      if(kind==='all'||sample.kind===kind)incoming.push(sample);
    }
    if(samples.length&&!incoming.length)return;
    const current=readShapes(id,store);
    if(!current)return;
    const {scope,page,revision}=id;
    const exact=current.rows.find(r=>r.page===page&&r.revision===revision);
    // An old tab cannot revoke a newer revision or another plan's vote.
    if(!incoming.length&&!exact)return current;
    const keep=kind==='all'?[]:exact?.samples.filter(s=>s.kind!==kind)??[];
    const next=balanced([...keep,...incoming]);
    if(exact&&JSON.stringify(next)===JSON.stringify(exact.samples))return current;
    const rows=current.rows.filter(r=>r.page!==page&&r.revision!==revision);
    if(next.length)rows.push({scope,page,revision,samples:next});
    const result=snapshot(rows.slice(-maxRows));
    if(result.stamp.length>maxBytes)return;
    if(result.rows.length)store.setItem(name(id),result.stamp);
    else store.removeItem(name(id));
    return result;
  }catch{return;}
}
