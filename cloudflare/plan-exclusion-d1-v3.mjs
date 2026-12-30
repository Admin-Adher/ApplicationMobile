// The D1 schema has no per-table DDL grant. The custody object owns the
// application migration path and never accepts SQL. Check the real primary,
// all account token policies and effective member permissions independently.
// A database digest cannot replace revocation of competing control access.
import {createHash,randomUUID} from 'node:crypto';
import {id,uuid} from './plan-photo-types-v3.mjs';
const deny=()=>{throw Error('PLAN_D1_ADMIN_CLOSED');};
const check=v=>{if(!v)deny();};
const uid=v=>uuid(v)&&v!=='00000000-0000-0000-0000-000000000000';
const hex=v=>typeof v==='string'&&/^[a-f0-9]{32}$/.test(v);
const keys=(v,k)=>v&&typeof v==='object'&&Object.getPrototypeOf(v)===Object.prototype&&
  Object.keys(v).length===k.length&&k.every(a=>Object.hasOwn(v,a));
const digest=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const fields=['org','site','domain','resource','adapter','installation','challenge'];
const names=['org','site','adapter','baseline','account','database','catalog','access'];
const hash=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const critical=['bt_plan_writers','bt_generations','bt_journal_commits','bt_sheet_commits','bt_grants','bt_photo_sets'];
const pagesRead='Pages Metadata Read',accountScope='com.cloudflare.api.account';

export async function inspectD1Catalog(db){
  const session=db.withSession('first-primary');
  const r=await session.prepare("SELECT type,name,tbl_name,rootpage,sql FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*' AND name<>'_cf_KV' ORDER BY type,name").all();
  check(r.success===true&&Array.isArray(r.results)&&r.results.length<=500&&
    r.results.every(x=>['table','trigger','index','view'].includes(x.type)&&id(x.name)&&id(x.tbl_name)&&
      Number.isSafeInteger(x.rootpage)&&typeof x.sql==='string'&&x.sql.length>0&&x.sql.length<=120000)&&
    critical.every(n=>r.results.some(x=>x.type==='table'&&x.name===n))&&r.results.some(x=>x.type==='trigger'));
  return digest(r.results.map(v=>[v.type,v.name,v.tbl_name,v.rootpage,v.sql]));
}

async function inventory(scope,token,send,signal){
  check(typeof token==='string'&&/^[a-zA-Z0-9_-]{32,160}$/.test(token));
  const read=async(path,kind='list')=>{
    const url='https://api.cloudflare.com/client/v4/accounts/'+scope.account+path+(kind==='list'?'?page=1&per_page=50':'');
    const res=await send(url,
      {method:'GET',headers:{authorization:'Bearer '+token,accept:'application/json'},cache:'no-store',
        redirect:'manual',referrerPolicy:'no-referrer',credentials:'omit',signal});
    try{
      check(res.status===200&&!res.redirected&&(!res.url||res.url===url)&&
        !res.headers.has('location')&&/^application\/json(?:;|$)/i.test(res.headers.get('content-type')));
      const reader=res.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true});
      let raw='',bytes=0;
      for(;;){
        const {done,value}=await reader.read();
        if(done)break;
        bytes+=value.length;
        check(bytes<=524288&&!signal.aborted);
        raw+=decoder.decode(value,{stream:true});
      }
      const {result:r,result_info:i,success,errors}=JSON.parse(raw+decoder.decode());
      check(success===true&&Array.isArray(errors)&&errors.length===0);
      if(kind==='list')check(Array.isArray(r)&&i?.page===1&&i.count===r.length&&i.total_count===r.length&&r.length<=50);
      if(kind==='group')check(Array.isArray(r)&&r.length===1&&(i===undefined||
        (i?.page===1&&i.count===1&&i.total_count===1&&(i.total_pages===undefined||i.total_pages===1))));
      return r;
    }finally{await res.body?.cancel().catch(()=>{});}
  };
  const [members,tokens,db]=await Promise.all([read('/members'),read('/tokens'),read('/d1/database/'+scope.database,'db')]);
  check(db?.uuid===scope.database&&db.version==='production'&&members.length>0);
  // Even owner access must be independently restricted. A hidden token,
  // pending invite, unrecognised policy or mutable admin is a hard stop.
  const people=members.map(m=>{
    check(hex(m.id)&&m.status==='accepted'&&m.api_access_enabled===false&&
      Array.isArray(m.roles)&&m.roles.length>0&&Array.isArray(m.policies)&&m.policies.length===0);
    for(const role of m.roles){
      check(hex(role.id)&&role.permissions?.d1?.edit===false&&role.permissions?.worker?.edit===false&&
        Object.values(role.permissions).every(v=>v?.edit===false));
    }
    return [m.id,m.roles.map(x=>x.id).sort()];
  });
  const account=accountScope+'.'+scope.account;
  let pagesId;
  const credentials=tokens.map(t=>{
    check(hex(t.id)&&t.status==='active'&&Array.isArray(t.policies)&&t.policies.length>0);
    for(const p of t.policies){
      check(p.effect==='allow'&&Array.isArray(p.permission_groups)&&p.permission_groups.length>0);
      for(const g of p.permission_groups){
        check(hex(g?.id));
        if(g.name===pagesRead){
          check(keys(p.resources,[account])&&p.resources[account]==='*'&&(!pagesId||pagesId===g.id));
          pagesId=g.id;
        }else check(['D1 Read','D1 Metadata Read','Account Settings Read',
          'Account API Tokens Read','Workers Scripts Read','Workers KV Storage Read'].includes(g.name));
      }
    }
    return [t.id,digest(t.policies)];
  });
  check(new Set(people.map(v=>v[0])).size===people.length&&new Set(credentials.map(v=>v[0])).size===credentials.length);
  if(pagesId){
    // The route guard must list Pages projects. Resolve the exact metadata-only
    // group from the account token catalog on every inspection, using the same
    // read-only token and deadline. The access digest also pins its policy ID.
    const [group]=await read('/tokens/permission_groups?name='+encodeURIComponent(pagesRead)+'&scope='+accountScope,'group');
    check(group?.id===pagesId&&group.name===pagesRead&&Array.isArray(group.scopes)&&
      group.scopes.length===1&&group.scopes[0]===accountScope);
  }
  return digest([people.sort(),credentials.sort(),scope.database]);
}

export function createD1Admin(storage,env,send=globalThis.fetch){
  const sql=(q,...p)=>storage.sql.exec(q,...p).toArray();
  const act=async(method,input)=>{
    let observed;
    try{
      const raw=env.PLAN_DDL_SCOPE,token=env.PLAN_DDL_INVENTORY_TOKEN,db=env.PLAN_DB;
      check(env.PLAN_DDL_MODE==='sealed-v1'&&typeof raw==='string'&&raw.length<=1600);
      const scope=JSON.parse(raw);
      check(keys(scope,names)&&JSON.stringify(scope)===raw&&id(scope.site)&&hex(scope.account)&&
        [scope.org,scope.adapter,scope.baseline,scope.database].every(uid)&&hash(scope.catalog)&&hash(scope.access));
      const take=method==='take',inspect=method==='inspect';
      check(keys(input,[...fields,...(take?[]:inspect?['epoch','baseline','hold']:['epoch','request','token'])]));
      const q=Object.freeze({...input});
      check(q.domain==='control'&&q.resource==='d1-ddl'&&q.org===scope.org&&q.site===scope.site&&
        q.adapter===scope.adapter&&uid(q.installation)&&hex(q.challenge)&&(take||uid(q.epoch))&&
        (!inspect||(q.baseline===scope.baseline&&uid(q.hold)))&&(inspect||take||(uid(q.request)&&hex(q.token))));
      const current=()=>{
        const [row]=sql('SELECT * FROM custody WHERE singleton=1');
        check((!row&&take)||(row?.closed===0&&row.scope===raw&&row.installation===q.installation&&
          uid(row.epoch)&&(take||row.epoch===q.epoch)&&(!inspect||row.hold===null||row.hold===q.hold)));
        return row;
      };
      storage.transactionSync(()=>{
        sql('CREATE TABLE IF NOT EXISTS custody(singleton INTEGER PRIMARY KEY CHECK(singleton=1),scope TEXT NOT NULL,installation TEXT NOT NULL,epoch TEXT NOT NULL,hold TEXT,closed INTEGER NOT NULL DEFAULT 0)');
        current();
      });
      observed=q.installation;
      const signal=AbortSignal.timeout(1500);
      const [before,access]=await Promise.all([inspectD1Catalog(db),inventory(scope,token,send,signal)]);
      check(access===scope.access&&before===scope.catalog&&await inspectD1Catalog(db)===before&&
        !signal.aborted&&env.PLAN_DDL_SCOPE===raw&&env.PLAN_DDL_INVENTORY_TOKEN===token&&env.PLAN_DDL_MODE==='sealed-v1');
      const epoch=storage.transactionSync(()=>{
        if(take)sql('INSERT INTO custody(singleton,scope,installation,epoch) VALUES(1,?,?,?) ON CONFLICT(singleton) DO NOTHING',raw,q.installation,randomUUID());
        const row=current();
        if(inspect&&row.hold===null)sql('UPDATE custody SET hold=? WHERE singleton=1',q.hold);
        return row.epoch;
      });
      return take||inspect?{...q,epoch,inFlight:0}:{...q,outcome:'declined',expires:null};
    }catch{
      try{if(observed)storage.transactionSync(()=>sql('UPDATE custody SET closed=1 WHERE installation=?',observed));}
      finally{deny();}
    }
  };
  return Object.freeze({takeOwnership:q=>act('take',q),inspectOwnership:q=>act('inspect',q),
    execute:q=>act('execute',q),resolve:q=>act('resolve',q)});
}
