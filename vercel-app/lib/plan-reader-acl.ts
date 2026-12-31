import {createCipheriv,createDecipheriv,createHash,createHmac,createPrivateKey,hkdfSync,randomBytes,sign} from 'node:crypto';
import {gzipSync,gunzipSync} from 'node:zlib';
import type {SupabaseClient} from '@supabase/supabase-js';

// This module runs on the server. No user JWT, signed file, bucket key or
// readable plan metadata is sent to the authorization Worker.
export type PlanIdentity={actor:string;stamp:string};
type Target={kind:'pdf'|'volume'|'compare';plan:string;scope:string};
type Pair={visible:Record<string,any>;service:Record<string,any>};
const version='buildtrack-plan-acl-v1';
const hex=/^[a-f0-9]{64}$/;
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const limit=640000;
const maxPlain=1500000;
const endpoint=/^https:\/\/buildtrack-plan-acl-v1\.[a-z0-9-]{1,63}\.workers\.dev$/;
function requireValue(value:unknown):asserts value {
  if(!value)throw Error('PLAN_READER_UNAVAILABLE');
}

export async function planIdentity(caller:SupabaseClient,signal:AbortSignal):Promise<PlanIdentity|null>{
  signal.throwIfAborted();
  const result=await caller.rpc('plan_reader_stamp_v1').abortSignal(signal);
  signal.throwIfAborted();
  if(result.status===401||result.status===403)return null;
  requireValue(!result.error);
  const v=result.data;
  if(v===null)return null;
  requireValue(typeof v?.actor==='string' && uuid.test(v.actor) && typeof v.stamp==='string' && hex.test(v.stamp));
  return {actor:v.actor,stamp:v.stamp};
}

// Explicitly restrict the projection to the two unambiguous linked reads.
// The normal application still validates revision, menu, client policy and
// media identity before any signed URL can be issued.
function eligible(data:Pair,target:Target,owner:string){
  const {visible:v,service:s}=data;
  const a=s?.authority;
  const asset=s?.candidates?.[0];
  if(a?.user_id!==owner || !a.organization_id || a.membership_status!=='active' ||
     typeof a.is_platform_admin!=='boolean'||(a.role==='super_admin')!==a.is_platform_admin ||
     typeof a.role!=='string'|| !/^[a-z_]{1,40}$/.test(a.role) || a.role==='magasinier' ||
     typeof s.control?.enabled!=='boolean'|| !Array.isArray(s.candidates)||s.candidates.length!==1||
     !asset?.object_key || !asset.asset_id || asset.organization_id!==a.organization_id ||
     asset.provider!=='r2'|| !['legacy','ready'].includes(asset.status) ||
     asset.resource_type!=='site_plans' || asset.resource_id!==target.plan)return false;
  const ref=target.kind==='pdf'?target.scope:s.uri;
  if(!ref || typeof ref!=='string'||ref.includes('?'))return false;
  if(ref.startsWith('btmedia://')?ref!=='btmedia://'+asset.asset_id:
     (ref!==asset.legacy_url && ref.replace(/^\/?(photos|documents)\//i,'')!==asset.object_key))return false;
  if(target.kind==='pdf')return v?.id===target.plan && !s.overflow;
  return ['admin','super_admin','conducteur','chef_equipe'].includes(a.role) &&
    v?.actor===owner && v.org===a.organization_id && v.site?.id===target.scope &&
    s.project===target.scope && s.plan===target.plan && v.plan?.id===target.plan &&
    v.plan.uri===ref && v.plan.uploaded_at===s.uploaded_at && v.plan.revision_number===s.revision_number &&
    Array.isArray(v.plans)&&v.plans.length<=500&&v.plans.some((p:any)=>p.id===target.plan&&p.revision_number===s.revision_number)&&
    Array.isArray(v.pins)&&v.pins.length<=500&&v.pins.every((p:any)=>p.plan_id===target.plan) &&
    s.prepared?.version===2 && s.prepared.assetId===asset.asset_id && s.prepared.manifest?.store==='kv';
}

export function planReader(env=process.env) {
  if(env.VERCEL_ENV!=='production'||!env.BT_PLAN_ACL_V1)return;
  const {origin,key,seal}=JSON.parse(env.BT_PLAN_ACL_V1);
  requireValue(typeof origin==='string'&&endpoint.test(origin)&&typeof key==='string'&&key.length<512&&
    typeof seal==='string'&&Buffer.from(seal,'base64').length===32);
  const signer=createPrivateKey({key:Buffer.from(key,'base64'),format:'der',type:'pkcs8'});
  requireValue(signer.asymmetricKeyType==='ec'&&signer.asymmetricKeyDetails?.namedCurve==='prime256v1');
  const derive=(purpose:string)=>Buffer.from(hkdfSync('sha256',Buffer.from(seal,'base64'),version,purpose,32));
  const encryption=derive('packets');
  const indexKey=derive('indexes');
  const index=(...parts:string[])=>createHmac('sha256',indexKey).update(JSON.stringify(parts)).digest('hex');
  return async (identity:PlanIdentity,target:Target,caller:SupabaseClient,signal:AbortSignal)=>{
    const {actor:owner,stamp}=identity;
    const {plan,scope,kind}=target;
    requireValue(uuid.test(owner)&&hex.test(stamp)&&plan&&scope);
    const lookup={actor:index('actor',owner),stamp,target:index('target',kind,plan,scope),kind};
    const aad=Buffer.from(JSON.stringify([version,origin,lookup]));
    const invoke=async(path:'/v1/read'|'/v1/publish',extra?:object)=>{
      signal.throwIfAborted();
      const body=JSON.stringify({...lookup,...extra});
      const time=String(Date.now());
      const hash=createHash('sha256').update(body).digest('hex');
      const sig=sign('sha256',Buffer.from([version,origin,'POST',path,time,hash].join('\n')),
        {key:signer,dsaEncoding:'ieee-p1363'}).toString('base64url');
      const result=await fetch(origin+path,{method:'POST',body,signal:AbortSignal.any([signal,AbortSignal.timeout(2200)]),
        credentials:'omit',cache:'no-store',redirect:'error',
        headers:{'Content-Type':'application/json','X-BT-Time':time,'X-BT-Sig':sig}});
      signal.throwIfAborted();
      requireValue(!result.redirected && result.headers.get('content-type')?.split(';')[0]==='application/json');
      const data=await result.json();
      if(path==='/v1/read'&&result.status===404&&data?.miss===true&&Object.keys(data).length===1)return;
      requireValue(result.status===200&&(data?.mode==='shadow'||data?.mode==='live')&&
        typeof data.packet==='string'&&data.packet.length<=limit&&/^[a-zA-Z0-9_-]+$/.test(data.packet));
      const bytes=Buffer.from(data.packet,'base64url');
      const decoder=createDecipheriv('aes-256-gcm',encryption,bytes.subarray(0,12));
      decoder.setAAD(aad);
      decoder.setAuthTag(bytes.subarray(12,28));
      const plain=Buffer.concat([decoder.update(bytes.subarray(28)),decoder.final()]);
      const pair:Pair=JSON.parse(gunzipSync(plain,{maxOutputLength:maxPlain}).toString('utf8'));
      requireValue(eligible(pair,target,owner));
      return {pair,mode:data.mode as 'live'|'shadow'};
    };
    const seen=await invoke('/v1/read');
    return {
      data:seen?.mode==='live'?seen.pair:undefined,
      async confirm(pair:Pair) {
        signal.throwIfAborted();
        if(seen?.mode==='live')return;
        if(!eligible(pair,target,owner)){
          requireValue(!seen);
          return;
        }
        const raw=JSON.stringify(pair);
        if(Buffer.byteLength(raw)>maxPlain){requireValue(!seen);return;}
        const iv=randomBytes(12);
        const cipher=createCipheriv('aes-256-gcm',encryption,iv);
        cipher.setAAD(aad);
        const bytes=Buffer.concat([cipher.update(gzipSync(raw,{level:1})),cipher.final()]);
        const packet=Buffer.concat([iv,cipher.getAuthTag(),bytes]).toString('base64url');
        if(packet.length>limit){requireValue(!seen);return;}
        // No grant may bridge a change to the session, policy, account,
        // registry, pin, revision or personal corrections during hydration.
        const end=await planIdentity(caller,signal);
        requireValue(end?.actor===owner&&end.stamp===stamp);
        const a=pair.service.authority;
        const authorized=seen??await invoke('/v1/publish',{
          org:index('org',a.organization_id),scope:index('org',pair.service.candidates[0].organization_id),
          role:a.role,active:a.membership_status==='active',platform:a.is_platform_admin,packet,
        });
        requireValue(authorized && JSON.stringify(authorized.pair)===raw);
        console.info('plan-reader-acl',kind,seen?'matched':'projected',authorized.mode);
      }
    };
  };
}
