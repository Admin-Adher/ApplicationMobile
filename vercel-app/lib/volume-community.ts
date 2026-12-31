import {createHash} from 'node:crypto';
import type {StoreCall} from './volume-profile';
import {kinds,isVariant} from './volume-shape-kinds';

export {kinds};
export type Sample={kind:typeof kinds[number];values:number[]};
export type CommunityRequest={owner:string;projectId:string;action:'read'|'contribute'|'learn'|'withdraw';samples?:Sample[]};
type Entry={account:string;site:string;times:number[];samples:Sample[]};
// At most 148 fixed-width numeric samples per row. Twenty-four KiB includes
// timestamps and both digests. The API request limit is independent.
const lifetime=180*24*60*60*1000,maxEntries=256,maxSites=16,maxBytes=maxEntries*24*1024;
const id=(s:unknown):s is string=>typeof s==='string'&&s.length>0&&s.length<=255&&s.trim()===s&&
  !/[\x00-\x1f\x7f\uD800-\uDFFF]/u.test(s);
const digest=(...parts:string[])=>createHash('sha256').update(JSON.stringify(['volume-community-v1',...parts])).digest('hex');
function exact(value:unknown,keys:string[]):value is Record<string,unknown>{
  return !!value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===keys.length&&
    keys.every(k=>Object.prototype.hasOwnProperty.call(value,k));
}
function compare(a:number[],b:number[]){
  for(let i=0;i<24;i++)if(a[i]!==b[i])return a[i]-b[i];
  return 0;
}

// Only two normalized sizes and 22 ratios fit the wire format. Canonical
// order makes a reordered validation a no-op, including for expiration.
function samples(raw:unknown):Sample[]|undefined{
  if(!Array.isArray(raw)||!raw.length||raw.length>2*kinds.length)return;
  const result:Sample[]=[],counts=new Map<string,number>();
  for(const sample of raw){
    if(!exact(sample,['kind','values']))return;
    const {kind,values}=sample;
    if(typeof kind!=='string'||!kinds.some(k=>k===kind)||!Array.isArray(values)||values.length!==24)return;
    for(const n of values)if(!Number.isInteger(n)||n<0||n>248||n%8!==0)return;
    const count=(counts.get(kind)??0)+1;
    if(count>2)return;
    counts.set(kind,count);
    if(!result.some(s=>s.kind===kind&&!compare(s.values,values)))
      result.push({kind:kind as Sample['kind'],values:[...values]});
  }
  return result.sort((a,b)=>kinds.indexOf(a.kind)-kinds.indexOf(b.kind)||compare(a.values,b.values));
}
export function parseCommunity(raw:unknown):CommunityRequest|undefined{
  const required=['owner','projectId','action'];
  if(!exact(raw,required)&&!exact(raw,[...required,'samples']))return;
  const {owner,projectId,action}=raw;
  if(!id(owner)||!id(projectId))return;
  if(action==='read'||action==='withdraw')return exact(raw,required)?{owner,projectId,action}:undefined;
  if((action!=='contribute'&&action!=='learn')||!exact(raw,[...required,'samples']))return;
  if(action==='learn'&&(!Array.isArray(raw.samples)||raw.samples.length!==1))return;
  const batch=samples(raw.samples);
  if(batch)return {owner,projectId,action,samples:batch};
}

// Both size differences must be <=24. Scale them to the same units as
// the total absolute error over the 22 ratios, whose mean must be <=24.
const tolerance=24*22;
function distance(a:number[],b:number[]){
  const size=Math.max(Math.abs(a[0]-b[0]),Math.abs(a[1]-b[1]))*22;
  let sum=0;
  for(let i=2;i<24;i++)sum+=Math.abs(a[i]-b[i]);
  return Math.max(sum,size);
}
// A near match within one label is not sufficient to suppress another
// label. Suppress only profiles that the classifier can barely distinguish.
function ambiguous(a:number[],b:number[]){
  if(Math.abs(a[0]-b[0])>16||Math.abs(a[1]-b[1])>16)return false;
  let error=0;
  for(let i=2;i<24;i++)error+=Math.abs(a[i]-b[i]);
  return error<=10*22;
}
const same=(a:Sample,b:Sample)=>a.kind===b.kind&&!compare(a.values,b.values);
function append(prior:Sample[],next:Sample){
  if(prior.some(s=>same(s,next)))return prior;
  const peers=prior.filter(s=>s.kind===next.kind);
  // Refresh a similar measurement in place. Otherwise a third view
  // of a dark grate could evict the only outline symbol on the site.
  const [near,far]=peers.sort((a,b)=>distance(next.values,a.values)-distance(next.values,b.values));
  const drop=far?(distance(next.values,near.values)<=tolerance?near:far):undefined;
  return samples([...prior.filter(s=>s!==drop),next])!;
}
type Vote={account:string;values:number[]};
type Candidate={model:Sample;support:number};
function prototypes(kind:Sample['kind'],rows:Entry[]):Candidate[]{
  const distinct=new Map<string,Vote>();
  for(const {account,samples} of rows)for(const sample of samples){
    if(sample.kind!==kind)continue;
    const key=account+':'+sample.values.join(',');
    distinct.set(key,{account,values:sample.values});
  }
  const votes=[...distinct.values()].sort((a,b)=>compare(a.values,b.values));
  // A candidate can have at most 512 neighbours. Keep one nearest shape
  // per person and require mutual agreement, not a chain of near matches.
  const n=votes.length,dist=new Uint16Array(n*n);
  const index=new Map([...new Set(votes.map(v=>v.account))].map((a,i)=>[a,i]));
  const ids=votes.map(v=>index.get(v.account)!),nearest=new Int16Array(index.size);
  // A row of this bit set marks every incompatible neighbour. At most
  // 16 words are needed to exclude all of them after accepting a vote.
  const words=Math.ceil(n/32),incompatible=new Uint32Array(n*words),blocked=new Uint32Array(words);
  for(let i=0;i<n;i++)for(let j=0;j<i;j++){
    const d=distance(votes[i].values,votes[j].values);
    dist[i*n+j]=dist[j*n+i]=d;
    if(d>tolerance){
      incompatible[i*words+(j>>>5)]|=1<<(j&31);
      incompatible[j*words+(i>>>5)]|=1<<(i&31);
    }
  }
  const results:Candidate[]=[],represented=new Set<string>();
  let remaining=votes.map((_,i)=>i);
  while(remaining.length&&results.length<2){
    let best:number[]=[],anchor=-1,fresh=0;
    const accounts=new Set(remaining.map(i=>votes[i].account));
    const unrepresented=[...accounts].filter(a=>!represented.has(a)).length;
    for(const i of remaining){
      if(i>0&&dist[i*n+i-1]===0)continue;
      nearest.fill(-1);
      let eligible=0;
      for(const j of remaining){
        const d=dist[i*n+j];
        if(d>tolerance)continue;
        const account=ids[j],previous=nearest[account];
        if(previous<0)eligible++;
        if(previous<0||d<dist[i*n+previous])nearest[account]=j;
      }
      if(eligible<best.length||eligible===best.length&&fresh===Math.min(best.length,unrepresented))continue;
      const group:number[]=[];
      blocked.fill(0);
      const candidates=remaining.filter(j=>nearest[ids[j]]===j);
      for(const j of candidates.sort((a,b)=>dist[i*n+a]-dist[i*n+b]||a-b)){
        if(blocked[j>>>5]&(1<<(j&31)))continue;
        group.push(j);
        for(let k=0;k<words;k++)blocked[k]|=incompatible[j*words+k];
      }
      // Prefer an unrepresented contributor when two styles tie for
      // the last slot. Repeated projects never multiply a vote.
      const extra=group.filter(j=>!represented.has(votes[j].account)).length;
      if(group.length>best.length||group.length===best.length&&extra>fresh){
        best=group;anchor=i;fresh=extra;
      }
      if(best.length===accounts.size)break;
    }
    if(anchor<0)break;
    const cohort=best.map(j=>votes[j]);
    for(const vote of cohort)represented.add(vote.account);
    results.push({model:{kind,values:aggregate(cohort)},support:cohort.length});
    remaining=remaining.filter(j=>dist[anchor*n+j]>tolerance);
  }
  return results;
}
function aggregate(group:Vote[]){
  // Even a single validation can suggest a shape. Its output bins are
  // disjoint from all input bins. With three votes use the median.
  const trim=group.length<3?0:Math.max(1,Math.floor(group.length/5));
  return Array.from({length:24},(_,i)=>{
    const middle=group.map(v=>v.values[i]).sort((a,b)=>a-b).slice(trim,group.length-trim);
    const mean=middle.reduce((total,x)=>total+x,0)/middle.length;
    return Math.max(4,Math.min(244,4+16*Math.round((mean-4)/16)));
  });
}

function discard(response:Response){
  try{void response.body?.cancel().catch(()=>{});}catch{ /* already released */ }
}
const encode=(entries:Entry[])=>JSON.stringify({version:1,entries});
async function decode(response:Response,now:number):Promise<Entry[]>{
  const size=response.headers.get('content-length'),length=Number(size);
  if(!size||!/^[1-9]\d{0,6}$/.test(size)||length>maxBytes||!response.body){
    discard(response);throw Error('COMMUNITY');
  }
  // Enforce the bound while reading too, even for an incorrect length.
  const reader=response.body.getReader(),bytes=new Uint8Array(length);
  let offset=0;
  try{
    for(;;){
      const {value,done}=await reader.read();
      if(done)break;
      if(!value.length||offset+value.length>length)throw Error();
      bytes.set(value,offset);offset+=value.length;
    }
    if(offset!==length)throw Error();
    const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
    const raw:unknown=JSON.parse(text);
    if(!exact(raw,['version','entries'])||raw.version!==1||!Array.isArray(raw.entries)||raw.entries.length>maxEntries)
      throw Error();
    const entries:Entry[]=[],sites=new Map<string,Set<string>>();
    for(const entry of raw.entries){
      if(!exact(entry,['account','site','times','samples']))throw Error();
      const {account,site,times}=entry;
      if(typeof account!=='string'||!/^[a-f0-9]{64}$/.test(account)||typeof site!=='string'||!/^[a-f0-9]{64}$/.test(site))
        throw Error();
      const existing=sites.get(account)??new Set<string>();
      if(existing.has(site)||existing.size>=maxSites)throw Error();
      existing.add(site);sites.set(account,existing);
      const batch=samples(entry.samples);
      if(!batch||!Array.isArray(times)||times.length!==batch.length||
         times.some(t=>!Number.isSafeInteger(t)||t<0||t>now+300000))throw Error();
      entries.push({account,site,times,samples:batch});
    }
    // Reject noncanonical payloads including duplicate JSON keys.
    if(encode(entries)!==text)throw Error();
    return entries;
  }catch{
    void reader.cancel().catch(()=>{});throw Error('COMMUNITY');
  }finally{reader.releaseLock();}
}
function makeRoom(entries:Entry[],account:string){
  const counts=new Map<string,number>();
  for(const e of entries)counts.set(e.account,(counts.get(e.account)??0)+1);
  if((counts.get(account)??0)>=maxSites)throw Error('LIMIT');
  if(entries.length<maxEntries)return;
  // Only a new account can displace an old one. Prefer retiring an
  // additional site over removing somebody's sole remaining contribution.
  if(counts.has(account))throw Error('LIMIT');
  const extra=entries.filter(e=>counts.get(e.account)!>1);
  const oldest=(extra.length?extra:entries).reduce((a,b)=>Math.max(...a.times)<=Math.max(...b.times)?a:b);
  entries.splice(entries.indexOf(oldest),1);
}

export async function community(change:CommunityRequest,org:string,call:StoreCall):Promise<{models:Sample[];contributed:boolean}>{
  const request=parseCommunity(change);
  if(!request||!id(org))throw Error('INPUT');
  // The account is global. Project identifiers are local to an organisation.
  const account=digest('account',request.owner),site=digest('site',org,request.projectId);
  const own=(e:Entry)=>e.account===account&&e.site===site;
  const result=(rows:Entry[])=>{
    const candidates=kinds.flatMap(k=>prototypes(k,rows));
    // Never suggest two equally supported incompatible labels for the
    // same coarsened shape. Keep support private, even for one example.
    const models=candidates.filter(({model,support})=>!candidates.some(other=>
      other.model.kind!==model.kind&&other.support>=support&&
      isVariant(other.model.kind)===isVariant(model.kind)&&ambiguous(other.model.values,model.values)
    )).map(c=>c.model);
    return {models,contributed:rows.some(own)};
  };
  let initial:Entry|undefined;
  for(let attempt=0;attempt<3;attempt++){
    const response=await call({method:'GET'}),now=Date.now();
    let entries:Entry[]=[],condition:Record<string,string>={'If-None-Match':'*'};
    if(response.status===200){
      const tag=response.headers.get('etag');
      if(!tag||!/^"[a-z0-9-]{1,100}"$/i.test(tag)){discard(response);throw Error('COMMUNITY');}
      entries=await decode(response,now);
      condition={'If-Match':tag};
    }else{
      discard(response);
      if(response.status!==404)throw Error('STORAGE');
    }
    const active=entries.flatMap(e=>{
      const live=(t:number)=>t>now-lifetime;
      const times=e.times.filter(live);
      return times.length?[{...e,times,samples:e.samples.filter((_,i)=>live(e.times[i]))}]:[];
    });
    if(request.action==='read')return result(active);
    const current=entries.find(own),prior=active.find(own);
    if(request.action==='withdraw'&&!current)return result(active);
    const batch=request.action==='learn'?append(prior?.samples??[],request.samples![0]):request.samples;
    if(batch&&prior&&JSON.stringify(prior.samples)===JSON.stringify(batch))return result(active);
    // Concurrent individual additions can merge. Do not silently restore a
    // withdrawn or replaced validation after a conditional write failed.
    if(attempt&&JSON.stringify(initial)!==JSON.stringify(current)){
      if(request.action!=='learn'||!current||initial?.samples.some(s=>!current.samples.some(o=>same(s,o))))throw Error('CONFLICT');
    }
    initial=current;
    const next=active.filter(e=>!own(e));
    if(batch){
      makeRoom(next,account);
      const times=batch.map(s=>{
        const i=prior?.samples.findIndex(p=>same(s,p))??-1;
        return i<0?now:prior!.times[i];
      });
      next.push({account,site,times,samples:batch});
    }
    const body=encode(next);
    if(body.length>maxBytes)throw Error('LIMIT');
    const updated=await call({method:'PUT',body,headers:{...condition,
      'Content-Type':'application/octet-stream','Cache-Control':'private, no-store'}});
    discard(updated);
    if([200,201,204].includes(updated.status))return result(next);
    if(updated.status!==409&&updated.status!==412)throw Error('STORAGE');
  }
  throw Error('CONFLICT');
}
