// Canonical, complete V2 manifest shared by the private publisher and the
// independent batch verifier. Tuple positions fix the meaning of every byte.
import {createHash} from 'node:crypto';

const check=x=>{if(!x)throw Error('PLAN_BATCH_LAYERS');};
const exact=(value,keys)=>value&&Object.getPrototypeOf(value)===Object.prototype&&
  Object.keys(value).length===keys.length&&keys.every(k=>Object.hasOwn(value,k));
const parts=['image','geometry','detail'];
const hex=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);

export function layerTuple(manifest){
  check(exact(manifest,['version','store','id','binding',...parts]));
  return [manifest.version,manifest.store,manifest.id,manifest.binding,...parts.map(name=>{
    const item=manifest[name];
    check(exact(item,['bytes','sha256']));
    return [item.bytes,item.sha256];
  })];
}

export function checkLayers(tuple,org,site,plan,asset,etag){
  check(Array.isArray(tuple)&&tuple.length===7&&tuple[0]===2&&tuple[1]==='kv'&&
    typeof tuple[2]==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4})-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(tuple[2])&&
    tuple[3]===createHash('sha256').update(JSON.stringify([2,org,site,plan,asset,etag,1])).digest('hex'));
  let total=0;
  for(let i=4;i<=6;i++){
    const part=tuple[i];
    check(Array.isArray(part)&&part.length===2&&Number.isSafeInteger(part[0])&&
      part[0]>0&&part[0]<=(i===4?1050000:2000000)&&hex(part[1]));
    total+=part[0];
  }
  check(total<=2000000);
  return total;
}
