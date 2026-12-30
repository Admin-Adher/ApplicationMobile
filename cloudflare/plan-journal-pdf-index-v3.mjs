// Private operator only. Never import from the app or a Worker. Pass the
// approved source adapter's full PDF views, then its final successful result.
// Neither the collector nor its return value logs, writes or publishes data.
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {buildPlanJournalManifest} from './plan-journal-projection-v3.mjs';
import {uuid,id} from './plan-photo-types-v3.mjs';

const deny=()=>{throw Error('PLAN_PDF_INDEX_CLOSED');};
const check=v=>{if(!v)deny();};
const sha=s=>createHash('sha256').update(s,'utf8').digest('hex');
const hash=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const tag=v=>typeof v==='string'&&/^[a-f0-9]{32}$/.test(v);
const uid=v=>uuid(v)&&v!=='00000000-0000-0000-0000-000000000000';
const live=v=>Number.isSafeInteger(v)&&v>Date.now();
const fields=['org','site','epoch','revision','generation'];

function documents(rows,pin){
  check(Array.isArray(rows)&&rows.length>0&&rows.length<=2000&&hash(pin)&&sha(JSON.stringify(rows))===pin);
  let last='';
  const approved=new Map();
  for(const row of rows){
    check(Array.isArray(row)&&row.length===5);
    const [key,proof,size,etag,pdf]=row;
    check(hash(key)&&last<key&&hash(proof)&&Number.isSafeInteger(size)&&size>0&&
      size<=9999999999&&tag(etag)&&typeof pdf==='boolean');
    last=key;
    if(pdf)approved.set(key,{proof,size,etag});
  }
  check(approved.size>0&&approved.size<=500);
  return approved;
}

// Exact independent binding used by vercel-app/lib/eu-replica.ts. The file
// class, source key, media registration and source revision must all agree.
function verifyDocument(docs,c,p,site){
  const key=sha(c.object_key),entry=docs.get(key);
  const fields=['eu1',c.organization_id,c.asset_id,c.provider,c.bucket,key,c.status,
    p.id,site,String(p.revision_number??''),p.uploaded_at,sha(p.uri)];
  check(fields.every(s=>typeof s==='string'&&!/[\r\n]/.test(s))&&entry?.proof===sha(fields.join('\n')));
  return {key,...entry};
}
function matchHead(scope,candidate,expected){
  const {head,manifest}=candidate;
  check(typeof manifest==='string'&&Buffer.byteLength(manifest)<=1048576&&
    same(head,{...scope,digest:sha(manifest)}));
  const parsed=JSON.parse(manifest),prefix=['bt-plan-views-v1',...fields.map(k=>scope[k])];
  check(Array.isArray(parsed)&&parsed.length===7&&JSON.stringify(parsed)===manifest&&
    prefix.every((x,i)=>parsed[i]===x)&&Array.isArray(parsed[6])&&parsed[6].length<=7500);
  let last='';
  const proof=new Map();
  for(const e of parsed[6]){
    check(Array.isArray(e)&&e.length===2&&hash(e[0])&&hash(e[1])&&last<e[0]);
    last=e[0];
    proof.set(last,e[1]);
  }
  for(const [key,value] of expected)check(proof.get(key)===value);
}

export function createPrivatePdfIndex(options){
  try{
    const {scope:source,account,bucket,inventory,scopePin,approved}=options;
    const scope=Object.freeze({...source});
    check(Object.keys(scope).length===5&&fields.every(k=>Object.hasOwn(scope,k))&&
      uid(scope.org)&&id(scope.site)&&uid(scope.epoch)&&uid(scope.generation)&&scope.generation!==scope.epoch&&
      scope.revision==='0'&&tag(account)&&typeof bucket==='string'&&/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket)&&
      Array.isArray(approved)&&approved.length>0&&approved.length<=3750);
    const docs=documents(inventory,scopePin),roster=new Map(),people=new Set();
    for(const a of approved){
      check(uid(a.actor)&&!people.has(a.actor));
      people.add(a.actor);
      if(a.mediaUntil===undefined)continue;
      check(live(a.mediaUntil)&&live(a.approvedUntil)&&a.mediaUntil<=a.approvedUntil&&
        ['admin','conducteur','chef_equipe'].includes(a.role));
      roster.set(a.actor,{role:a.role,permissions:structuredClone(a.permissionsOverride),until:a.mediaUntil,seen:new Set()});
    }
    check(roster.size>0&&roster.size*docs.size*2<=7500);
    const identities=new Map(),assets=new Set(),mapped=new Set(),expect=new Map(),lines=new Set();
    const current=()=>[...roster.values()].every(r=>live(r.until));
    let closed=false;
    const accept=row=>{
      try{
        check(!closed);
        const {query:q,payload,mediaUntil}=row;
        const actor=roster.get(q.actor);
        check(actor&&live(actor.until)&&mediaUntil===actor.until&&q.compare===false&&
          !actor.seen.has(q.plan)&&actor.seen.size<docs.size);
        // Use the canonical authority and revision checks. Also bind both
        // leaves to the final independently produced projection manifest.
        const {manifest}=buildPlanJournalManifest(scope,[{query:q,payload,mediaUntil}]);
        const entries=JSON.parse(manifest)[6];
        check(entries.length===2);
        for(const [k,v] of entries){check(!expect.has(k));expect.set(k,v);}
        const {visible:{plan:p},service:s}=JSON.parse(payload),c=s.candidates[0];
        check(s.authority.role===actor.role&&same(s.authority.permissions_override,actor.permissions));
        const {key,etag,size}=verifyDocument(docs,c,p,scope.site);
        const revision=sha(JSON.stringify([1,s.prepared.manifest.binding,p.uploaded_at,p.revision_number]));
        const stamp=sha(JSON.stringify([p,c,s.prepared.etag,revision]));
        if(identities.has(q.plan))check(identities.get(q.plan)===stamp);
        else{
          check(!assets.has(c.asset_id)&&!mapped.has(key));
          assets.add(c.asset_id);mapped.add(key);identities.set(q.plan,stamp);
          const pin=sha(JSON.stringify([1,account,bucket,scope.org,scope.site,q.plan,c.asset_id,
            c.object_key,p.uri,revision]));
          lines.add([pin,etag,size].join(':'));
        }
        actor.seen.add(q.plan);
      }catch{closed=true;deny();}
    };
    const finish=candidate=>{
      try{
        check(!closed);
        closed=true;
        check(current()&&identities.size===docs.size&&mapped.size===docs.size&&lines.size===docs.size&&
          [...roster.values()].every(a=>a.seen.size===docs.size));
        matchHead(scope,candidate,expect);
        let value=[...lines].sort().join(',');
        lines.clear();
        check(value.length>0&&value.length<=60000);
        // Only a private sink gets the string. Serializing this handle reveals
        // the document count alone. Never relay sink errors or retry a send.
        return Object.freeze({count:docs.size,async writeTo(sink){
          const pending=value;
          value=null;
          try{
            check(current()&&!!pending&&typeof sink==='function');
            check(await sink('PLAN_PDF_EU_INDEX',pending)===true);
          }catch{deny();}
        }});
      }catch{deny();}
    };
    return Object.freeze({accept,finish});
  }catch{deny();}
}
