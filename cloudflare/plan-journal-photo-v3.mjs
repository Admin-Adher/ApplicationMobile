// Private server and independent publisher only. No route, signer, R2 token
// or network access. A photo entry never grants plan/list access by itself.
import {createHash} from 'node:crypto';
import {preparePlanPhotos} from './plan-photo-import-v3.mjs';
import {id,uuid,ref,safeKey,validDate,okSize} from './plan-photo-types-v3.mjs';

const check=x=>{if(!x)throw Error('PLAN_JOURNAL_CLOSED');};
const uid=x=>uuid(x)&&x!=='00000000-0000-0000-0000-000000000000';
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const tag=x=>typeof x==='string'&&/^[a-f0-9]{32}$/.test(x);
const exact=(x,fields)=>x&&Object.getPrototypeOf(x)===Object.prototype&&
  Object.keys(x).length===fields.length&&fields.every(f=>Object.hasOwn(x,f));
const sha=x=>createHash('sha256').update(x,'utf8').digest('hex');
const queryFields=['actor','org','site','reserve','ref'];

function reference(h,q){
  check(exact(q,queryFields)&&uid(q.actor)&&uid(q.org)&&q.org===h.org&&id(q.site)&&q.site===h.site&&
    id(q.reserve)&&ref(q.ref)&&!(/^[a-z][a-z0-9+.-]*:/i.test(q.ref)&&!/^https:\/\/|^btmedia:\/\//.test(q.ref)));
  return sha(JSON.stringify(['/private/plan-v3/photo',q.actor,q.org,q.site,q.reserve,q.ref]));
}

const group=({org,site,actor})=>({org,site,actor,photos:true});
export function photoSelection(h,q){
  check(exact(q,['actor','org','site','photos'])&&q.photos===true&&
    uid(q.actor)&&uid(q.org)&&q.org===h.org&&id(q.site)&&q.site===h.site);
  return sha(JSON.stringify(['/private/plan-v3/photo',q.actor,q.org,q.site]));
}

// A single outer entry per actor. The private payload contains only digests
// of exact reserve/reference pairs and approved object metadata, never keys.
export function photoProjection(h,q,payload){
  check(typeof payload==='string'&&Buffer.byteLength(payload)<=1048576);
  const x=JSON.parse(payload);
  check(exact(x,['selection','generation','entries'])&&JSON.stringify(x)===payload&&
    x.selection===photoSelection(h,q)&&uid(h.generation)&&x.generation===h.generation&&
    Array.isArray(x.entries)&&x.entries.length<=7500);
  let previous='';
  for(const item of x.entries){
    check(Array.isArray(item)&&item.length===2&&hex(item[0])&&hex(item[1])&&previous<item[0]);
    previous=item[0];
  }
  return x;
}

// Inputs come from the reviewed private build, not from either HTTP request.
// The legacy source remains authoritative for identity. Only its separately
// verified EU copy may ever enter the private D1 seed.
export function createJournalPhotoRegistry({rows,scopePin,account,bucket,plans,supabaseOrigin=undefined}){
  const validBucket=s=>typeof s==='string'&&/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(s);
  check(tag(account)&&validBucket(bucket)&&validBucket(plans)&&bucket!==plans&&
    Array.isArray(rows)&&rows.length>0&&rows.length<=2000&&hex(scopePin)&&sha(JSON.stringify(rows))===scopePin);
  const target=sha(JSON.stringify(['r2-eu',account,bucket,scopePin]));
  const entries=new Map();
  for(const entry of rows){
    check(Array.isArray(entry)&&entry.length===5);
    const [key,proof,bytes,etag,plan]=entry;
    check(hex(key)&&hex(proof)&&tag(etag)&&!entries.has(key)&&typeof plan==='boolean'&&Number.isSafeInteger(bytes)&&bytes>0);
    entries.set(key,{proof,bytes,etag,plan});
  }

  // Adapt only the private in-memory seed. The source URL, owner, links and
  // asset ID stay unchanged. Never change a sealed D1 registry in place.
  function prepare(scope,{records,activePlans,inventory,heads}){
    try{
      const data=structuredClone(inventory),owners=new Map(records.map(row=>[row.id,row]));
      const expected=data.expected,copies=new Map(),used=new Set();
      const supabase=expected.supabase===undefined?0:expected.supabase;
      const unassigned=expected.unassigned===undefined?0:expected.unassigned;
      check(heads instanceof Map&&Number.isSafeInteger(supabase)&&supabase>=0&&
        Number.isSafeInteger(unassigned)&&unassigned>=0);
      for(const asset of data.assets){
        if(asset.provider!=='supabase')continue;
        const links=data.links.filter(l=>{
          const row=owners.get(l.resource_id);
          return l.asset_id===asset.id&&row&&row.archived_at==null&&row.deleted_at==null;
        });
        if(!links.length)continue;
        const k=asset.object_key,url=asset.legacy_url;
        check(typeof supabaseOrigin==='string'&&/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(supabaseOrigin));
        const prefix=supabaseOrigin+'/storage/v1/object/public/photos/';
        check(asset.bucket==='photos'&&asset.status==='legacy'&&asset.deleted_at===null&&
          asset.organization_id===scope.org&&uid(asset.id)&&safeKey(k)&&ref(url)&&url.startsWith(prefix));
        const parts=url.slice(prefix.length).split('/');
        check(parts.length===k.split('/').length&&parts.map(decodeURIComponent).join('/')===k);
        for(const link of links){
          const row=owners.get(link.resource_id),slot=link.slot;
          check(id(row.plan_id)&&row.photo_uri===url&&
            (slot==='auto'||slot==='photo_uri'||(Array.isArray(row.photos)&&
            row.photos.some((p,i)=>p?.uri===url&&(slot==='photos'||slot==='photos:'+(i+1))))));
        }
        check(!copies.has(asset.id));
        copies.set(asset.id,{key:k,url});
        asset.provider='r2';
        asset.object_key='supabase/photos/'+k;
      }
      check(copies.size===supabase);
      const photos=preparePlanPhotos({org:scope.org,site:scope.site,baseline:scope.epoch,
        enabled:true,dataStore:'d1',syncLists:true},records,activePlans,data);
      const verifiedPhotos=new Map();
      let retained=0;
      for(const {reserve,plan,ref:value,asset} of photos){
        const copy=copies.get(asset.id),objectKey=asset.object_key,head=heads.get(objectKey);
        const row=owners.get(reserve);
        check(row.archived_at===null&&row.deleted_at===null&&uid(asset.id)&&Buffer.byteLength(objectKey)<=1024);
        if(copy){
          check(id(plan)&&value===copy.url&&objectKey==='supabase/photos/'+copy.key);
          used.add(asset.id);
        }
        if(plan===null){check(!copy);retained++;}
        const entry=entries.get(sha(objectKey));
        check(entry&&entry.plan===false&&entry.proof===sha(['eu1',scope.org,asset.id,
          copy?'supabase':'r2','photos',sha(copy?.key??objectKey),asset.status,'','','','',''].join('\n')));
        check(head?.ok===true&&head.account===account&&head.bucket===bucket&&head.key===objectKey&&
          head.etag===entry.etag&&head.bytes===entry.bytes&&!head.contentEncoding&&okSize(head.bytes)&&
          head.format==='image/jpeg'&&validDate(head.modified)&&
          (asset.etag==null||String(asset.etag).replace(/^"([^"]+)"$/,'$1')===entry.etag)&&
          (asset.actual_size==null||Number(asset.actual_size)===head.bytes)&&
          (!asset.content_type||asset.content_type.toLowerCase()===head.format));
        verifiedPhotos.set(objectKey,{etag:head.etag,bytes:head.bytes,modified:head.modified,format:head.format});
      }
      check(retained===unassigned&&used.size===supabase);
      return {inventory:data,verifiedPhotos,photos,retained};
    }catch{throw Error('PLAN_JOURNAL_CLOSED');}
  }

  // Use only *independently authorized* plan and reserve views from the same
  // generation, never a set of candidate rows supplied by the serving Worker.
  // The trusted head reader must read this account and bucket, not the source.
  function seal(selection,generation,{plan,asset,objectKey,etag,size,format,modified}){
    check(uid(generation)&&id(plan)&&uid(asset)&&safeKey(objectKey)&&Buffer.byteLength(objectKey)<=1024&&
      tag(etag)&&okSize(size)&&format==='image/jpeg'&&validDate(modified));
    return sha(JSON.stringify(['photo-v1',selection,generation,target,plan,asset,sha(objectKey),etag,size,format,modified]));
  }

  function view(scope,{actor,projections,reserves,inventory,heads}){
    try{
      const {org,site,generation}=scope;
      const query=group({actor,org,site}),selection=photoSelection(scope,query);
      check(projections instanceof Map&&heads instanceof Map&&reserves.owner===actor&&reserves.org===org&&
        reserves.kind==='reserves'&&Array.isArray(reserves.items)&&reserves.count===reserves.items.length&&
        reserves.count<=2000);
      const records=reserves.items.map(item=>{
        check(Array.isArray(item)&&item.length===3&&item[0]===item[2].id&&
          typeof item[1]==='string'&&/^\d+\/\d+\/\(\d+,\d+\)$/.test(item[1]));
        return item[2];
      });
      const {photos,verifiedPhotos}=prepare(scope,{records,activePlans:[...projections.keys()],inventory,heads});
      // Independent reservations have verified retention but no plan grant.
      const list=photos.filter(p=>p.plan!==null).map(({plan,reserve,ref,asset})=>{
        const {visible:v,service:s}=projections.get(plan);
        const a=s.authority,c=s.control;
        check(v.plan.id===plan&&v.actor===actor&&v.org===org&&v.site.id===site&&
          a.user_id===actor&&a.organization_id===org&&a.membership_status==='active'&&
          ['admin','conducteur','chef_equipe'].includes(a.role)&&s.project===site&&s.plan===plan&&
          c.enabled===true&&c.photos_private===true&&c.documents_private===true&&
          Array.isArray(v.pins)&&v.pins.filter(p=>p.id===reserve&&p.plan_id===plan).length===1);
        const objectKey=asset.object_key,head=verifiedPhotos.get(objectKey);
        const k=reference(scope,{actor,org,site,reserve,ref});
        return [k,seal(k,generation,{plan,asset:asset.id,objectKey,etag:head.etag,size:head.bytes,
          format:head.format,modified:head.modified})];
      });
      list.sort(([a],[b])=>a<b?-1:a>b?1:0);
      const payload=JSON.stringify({selection,generation,entries:list});
      photoProjection(scope,query,payload);
      return {query,payload};
    }catch{throw Error('PLAN_JOURNAL_CLOSED');}
  }

  // Call with the result of the primary-backed journal reader and the
  // *current*, token-checked Worker decision, before AND after the fenced GET.
  // Never authorize from a cached manifest, from the key alone or from a URL.
  async function verify(reader,query,load,signal,reportGeneration){
    check(typeof reader?.read==='function'&&typeof load==='function'&&signal instanceof AbortSignal&&!signal.aborted);
    const q=Object.freeze({...query}),k=reference(q,q);
    let grant;
    const approved=await reader.read(group(q),async(input,active)=>{
      check(input.actor===q.actor&&input.site===q.site&&input.org===q.org&&input.photos===true);
      const result=await load(q,active);
      check(!grant&&exact(result,['candidate','grant'])&&
        exact(result.grant,['gen','plan','asset','objectKey','etag','modified','size','format','until']));
      grant=Object.freeze({...result.grant});
      return result.candidate;
    },signal);
    check(grant&&!signal.aborted);
    check(uid(grant.gen)&&(reportGeneration===undefined||grant.gen===reportGeneration)&&
      Number.isSafeInteger(grant.until)&&grant.until>Date.now()&&safeKey(grant.objectKey));
    const entry=entries.get(sha(grant.objectKey));
    check(approved.generation===grant.gen&&entry?.plan===false&&entry.etag===grant.etag&&entry.bytes===grant.size&&
      approved.entries.find(item=>item[0]===k)?.[1]===seal(k,grant.gen,grant));
    return grant;
  }
  return Object.freeze({prepare,view,verify});
}
