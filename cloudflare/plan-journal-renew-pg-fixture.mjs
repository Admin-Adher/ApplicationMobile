import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
const sql=readFileSync(new URL('./plan-journal-renew-v3.postgres.sql',import.meta.url),'utf8');
const [reserveFn,confirmFn]=['authorize','project'].map(k=>'plan_journal_api_v3.plan_v3_journal_renew_'+k);
const types='uuid,text,uuid,uuid,text,bigint,text,uuid,text,bigint,bigint,bigint';
const sig=[reserveFn+'('+types+')',confirmFn+'('+types+',uuid,text)'];
const nonce=()=>randomUUID().replaceAll('-','');
const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const now=async db=>Number((await db.query('select floor(extract(epoch from clock_timestamp())*1000)::bigint n')).rows[0].n);
export async function installRenewal(db,roles){
  await db.query('update private.plan_v3_fence set org=gen_random_uuid()');
  await assert.rejects(db.query('begin;'+sql+'commit;'),{code:'55000'});
  await db.query('rollback;update private.plan_v3_fence set org=null');
  const catalog=async()=>(
    await db.query(`select
      (select jsonb_agg(jsonb_build_array(a.attname,a.attnotnull,a.atttypid) order by a.attnum)
       from pg_attribute a where a.attrelid='private.plan_v3_journal_operations'::regclass
         and a.attnum>0 and not a.attisdropped) as columns,
      (select jsonb_agg(pg_get_constraintdef(c.oid) order by c.conname) from pg_constraint c
       where c.conrelid='private.plan_v3_journal_operations'::regclass) as constraints,
      (select jsonb_agg(jsonb_build_array(p.oid,p.proacl) order by p.oid) from pg_proc p
       where p.pronamespace='plan_journal_api_v3'::regnamespace
         or (p.pronamespace='private'::regnamespace and p.proname like 'plan_v3_journal%')) as signatures`)).rows[0];
  const before=await catalog();
  await db.query('begin;'+sql);
  try{assert.notDeepEqual(await catalog(),before);}finally{await db.query('rollback');}
  assert.deepEqual(await catalog(),before);
  await db.query('begin;'+sql+'commit;');
  const perms=async role=>(await db.query("select proname from pg_proc where pronamespace='plan_journal_api_v3'::regnamespace and has_function_privilege($1::name,oid,'EXECUTE') order by proname",[role])).rows.map(r=>r.proname);
  for(const name of ['anon','authenticated','service_role','journal_notices'])assert.deepEqual(await perms(name),[]);
  for(const role of roles)assert.equal((await perms(role)).length,1);
  await db.query('grant execute on function '+sig[0]+' to journal_authorizer;grant execute on function '+sig[1]+' to journal_projector');
  assert.deepEqual(await perms(roles[0]),['plan_v3_journal_read']);
  assert.deepEqual(await perms(roles[1]),['plan_v3_journal_authorize','plan_v3_journal_renew_authorize']);
  assert.deepEqual(await perms(roles[2]),['plan_v3_journal_project','plan_v3_journal_renew_project']);
}

export async function exerciseRenewal(t,{db,reader,writer,projector,call,read,authorize,project,notice,build,args,veto}){
  const before=await read(),{org,site,epoch,revision:expectedRevision,generation:previous,digest:priorDigest}=before;
  const make=async(patch={})=>{
    const businessAt=await now(db);
    const v={org,site,epoch,operation:randomUUID(),kind:'renewCompact',expectedRevision,nonce:nonce(),
      previous,priorDigest,previousUntil:businessAt+60000,businessAt,validUntil:businessAt+250000,...patch};
    return {...v,requestHash:hash(['bt-renew-1',v.org,v.site,v.epoch,v.operation,v.expectedRevision,
      v.nonce,v.previous,v.priorDigest,v.previousUntil,v.businessAt,v.validUntil])};
  };
  const wire=g=>[g.org,g.site,g.epoch,g.operation,g.requestHash,g.expectedRevision,g.nonce,
    g.previous,g.priorDigest,g.previousUntil,g.businessAt,g.validUntil];
  const reserve=(g,c=writer)=>call(c,reserveFn,wire(g));
  const confirm=(g,h,c=projector)=>call(c,confirmFn,[...wire(g),h.generation,h.digest]);
  const inspect=(g,challenge=nonce())=>call(projector,confirmFn,[...wire(g),null,'inspect-v1:'+challenge]);
  const next=build(String(BigInt(expectedRevision)+1n)).head;
  const business=()=>args.with(3,randomUUID()).with(7,expectedRevision).with(8,nonce());
  await t.test('wrong role, scope, timestamp, actor substitution, digest or pending predecessor is denied',async()=>{
    const g=await make();
    await veto(reserve(g,reader),'42501');await veto(reserve(g,projector),'42501');
    await veto(confirm(g,next,writer),'42501');await veto(confirm(g,next,reader),'42501');
    await veto(confirm(g,next));await veto(inspect(g));
    // Even an erroneously added EXECUTE must not substitute for the enrolled login.
    await db.query('grant execute on function '+sig[0]+' to journal_reader');
    try{await veto(reserve(g,reader));}
    finally{await db.query('revoke execute on function '+sig[0]+' from journal_reader');}
    await veto(authorize(business().with(4,null)));
    await veto(authorize(business().with(5,'renewCompact')));
    for(let i=0;i<wire(g).length;i++)await veto(call(writer,reserveFn,wire(g).with(i,null)));
    for(const patch of [{previous:randomUUID()},{priorDigest:'e'.repeat(64)},
      {expectedRevision:'0'},{operation:args[3]},{nonce:args[8]},
      {businessAt:g.businessAt+30000},{businessAt:g.businessAt-21000},
      {previousUntil:g.businessAt-1},{validUntil:g.businessAt+500},{previousUntil:g.businessAt+90000},
      {validUntil:g.businessAt+301000}]){
      await veto(reserve(await make(patch)));
    }
    await veto(reserve({...g,requestHash:'a'.repeat(64)}));
    await db.query('update private.plan_v3_publication_approvals set revoked=true');
    try{await veto(reserve(g));}finally{await db.query('update private.plan_v3_publication_approvals set revoked=false');}
    await db.query('begin');
    try{
      await veto(db.query("insert into private.plan_v3_journal_operations(org,site,epoch,operation,actor,kind,request_hash,expected_revision,nonce) values ($1,$2,$3,$4,null,'edit',$5,$6,$7)",wire(g).slice(0,7)),'23514');
    }finally{await db.query('rollback');}
    assert.equal((await read()).generation,previous);
  });
  await t.test('a rollback clears only the uncommitted reservation, and pending operations block all readers and competitors',async()=>{
    const g=await make();
    await writer.query('begin');
    try{
      assert.equal((await reserve(g)).state,'pending');
      await veto(read(),'55P03');await veto(notice(before),'55P03');
    }finally{await writer.query('rollback');}
    assert.equal((await read()).generation,previous);
    await writer.query('begin');
    try{
      assert.equal((await authorize(business())).state,'pending');
      await veto(reserve(g));
    }finally{await writer.query('rollback');}
    assert.equal((await read()).generation,previous);
  });
  await t.test('an expired predecessor cannot be revived by replaying the same reservation',async()=>{
    await writer.query('begin');
    try{
      const businessAt=await now(db);
      const g=await make({businessAt,previousUntil:businessAt+1800,validUntil:businessAt+80000});
      assert.equal((await reserve(g)).state,'pending');
      await writer.query('select pg_sleep(1.82)');
      await veto(reserve(g));
    }finally{await writer.query('rollback');}
    assert.equal((await read()).generation,previous);
  });
  await t.test('new technical revision uses a second login, suppresses notices and never changes business state',async()=>{
    const g=await make();
    const pending={...g,revision:next.revision,state:'pending',generation:null,digest:null};
    assert.deepEqual(await reserve(g),pending);assert.deepEqual(await reserve(g),pending);
    await veto(read());await veto(notice(before));await veto(authorize(business()));
    await veto(reserve(await make()));
    await veto(inspect(g,'wrong'));await veto(confirm(g,before));
    await veto(confirm(await make({operation:g.operation}),next));
    await veto(project(business().with(3,g.operation).with(5,'renewCompact'),next));
    const classic=business().with(3,g.operation).with(6,g.requestHash).with(8,g.nonce);
    await veto(authorize(classic));await veto(project(classic,next));
    await db.query('grant execute on function '+sig[1]+' to journal_authorizer');
    try{await veto(confirm(g,next,writer));}
    finally{await db.query('revoke execute on function '+sig[1]+' from journal_authorizer');}

    const challenge=nonce(),observed=await inspect(g,challenge);
    assert.deepEqual(observed,{grant:g,previous,priorDigest,challenge,observedAt:observed.observedAt});
    assert.ok(observed.observedAt>=g.businessAt&&observed.observedAt<g.previousUntil);
    await db.query("update public.organization_memberships set status='inactive'");
    try{await veto(inspect(g));await veto(confirm(g,next));}
    finally{await db.query("update public.organization_memberships set status='active'");}
    await db.query('update private.synthetic_exclusion set ready=false');
    try{await veto(confirm(g,next),'42501');}finally{await db.query('update private.synthetic_exclusion set ready=true');}
    await veto(read());
    const ack={...pending,state:'projected',generation:next.generation,digest:next.digest};
    assert.deepEqual(await confirm(g,next),ack);assert.deepEqual(await confirm(g,next),ack);
    assert.deepEqual(await reserve(g),ack);await veto(inspect(g));await veto(confirm(g,{...next,digest:priorDigest}));
    const {observedAt,challenge:c,...head}=await read();
    assert.deepEqual(head,next);assert.equal(await notice(next),true);await veto(notice(before));
    const counts=(await db.query("select count(*) filter(where kind='renewCompact' and actor is null)::int n,count(*) filter(where actor is not null)::int business from private.plan_v3_journal_operations where epoch=$1",[epoch])).rows[0];
    assert.deepEqual(counts,{n:1,business:Number(expectedRevision)});
    await veto(reserve(await make({previous:next.generation,priorDigest:next.digest,expectedRevision:next.revision})));
    const real=business().with(7,next.revision),after=build(String(BigInt(next.revision)+1n)).head;
    assert.equal((await authorize(real)).state,'pending');await veto(read());await veto(confirm(g,next));
    assert.equal((await project(real,after)).generation,after.generation);
    assert.equal((await read()).generation,after.generation);
  });
  await t.test('the renewal client and separate projector share one real PostgreSQL sequence',async()=>{
    const {createRenewalControl,createRenewalProjector}=await import('./plan-journal-renew-control-v3.mjs');
    const prior=await read(),pilot={org,site,baseline:epoch};
    const expected=build(String(BigInt(prior.revision)+1n));
    let held,inspections=0,promotions=0;
    const projection=createRenewalProjector({pilot,projectPool:projector,readPool:reader,
      async inspectRenewal({grant,generation}){
        assert.deepEqual(grant,held);assert.equal(generation,expected.head.generation);
        assert.equal(grant.previous,prior.generation);assert.equal(grant.priorDigest,prior.digest);
        assert.equal(grant.expectedRevision,prior.revision);assert.equal(Object.hasOwn(grant,'actor'),false);
        inspections++;
        return {...expected,async promote(ack){
          assert.equal(ack.digest,expected.head.digest);
          assert.equal((await read()).generation,generation);
          promotions++;return true;
        }};
      }});
    const control=createRenewalControl({pilot,readPool:reader,authorizePool:writer,projection,
      onReserved(grant){assert.equal(held,undefined);held=grant;}});
    const at=await now(db);
    const permit=await control.reserve({generation:prior.generation,previousUntil:at+60000,validUntil:at+200000});
    await veto(read());await veto(notice(prior));
    const ack=await permit.confirm(expected.head.generation);
    assert.deepEqual(ack,{...held,state:'projected',revision:expected.head.revision,
      generation:expected.head.generation,digest:expected.head.digest});
    await assert.rejects(permit.confirm(expected.head.generation),/PLAN_JOURNAL_CLOSED/);
    assert.equal(inspections,1);assert.equal(promotions,1);
    assert.equal(await notice(expected.head),true);
  });
}
