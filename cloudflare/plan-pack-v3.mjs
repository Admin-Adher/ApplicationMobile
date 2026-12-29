// Operator-only helper. No fetch handler, endpoint, user-supplied path,
// listing, delete, manifest update, IAM, or activation. The caller must own
// the exclusive migration lease and load a trusted immutable catalogue.
import {Buffer} from 'node:buffer';
import {createHash} from 'node:crypto';
import {id,uuid} from './plan-photo-types-v3.mjs';

const check=x=>{if(!x)throw Error('PLAN_PACK');};
const hash=x=>createHash('sha256').update(x).digest('hex');
const fields=['image','geometry','detail'];
const files=['image.jpg','geometry.json.gz','detail.json.gz'];
const hex=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);

// One request per immutable revision. The control plane pins the whole
// inventory independently. A read-back pass must run after KV propagation.
export async function packRevision({kv,source=kv,record,approvedDigest,mode,assertHeld}) {
  check(['stage','verify'].includes(mode)&&typeof assertHeld==='function'&&hex(approvedDigest));
  const raw=JSON.stringify(record);
  check(typeof raw==='string'&&raw.length<=8192&&hash(raw)===approvedDigest);
  const {org,site,plan,asset,etag,manifest:m}=JSON.parse(raw);
  check(uuid(org)&&id(site)&&id(plan)&&uuid(asset)&&id(etag)&&m?.store==='kv'&&m.version===2&&
    uuid(m.id)&&m.id[14]==='4'&&/[89ab]/.test(m.id[19])&&
    m.binding===hash(JSON.stringify([2,org,site,plan,asset,etag,1])));
  let size=0;
  for(const key of fields){
    const f=m[key];
    check(Number.isSafeInteger(f?.bytes)&&f.bytes>0&&hex(f.sha256)&&
      (key!=='image'||f.bytes<=1050000));
    size+=f.bytes;
  }
  check(size<=2000000);
  const root='private/plan-v2/'+m.id+'/';
  const dest=root+'packed-v1.bin';
  const held=async()=>check(await assertHeld(approvedDigest,mode)===true);
  await held();
  // KV values are limited by the service. Check the source size and
  // integrity against the independently approved manifest before writing.
  const data=Buffer.alloc(size);
  let offset=0;
  for(const [i,key] of fields.entries()){
    const b=await source.get(root+files[i],'arrayBuffer');
    check(b instanceof ArrayBuffer&&b.byteLength===m[key].bytes&&hash(new Uint8Array(b))===m[key].sha256);
    data.set(new Uint8Array(b),offset);
    offset+=b.byteLength;
  }
  const prior=await kv.get(dest,'arrayBuffer');
  if(prior!==null){
    check(prior instanceof ArrayBuffer&&prior.byteLength===size&&data.equals(Buffer.from(prior)));
    await held();
    return {state:'verified',bytes:size};
  }
  check(mode==='stage');
  await held();
  await kv.put(dest,data);
  await held();
  return {state:'staged',bytes:size};
}
