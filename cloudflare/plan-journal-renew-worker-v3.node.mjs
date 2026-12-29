import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {gzipSync} from 'node:zlib';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {layerTuple} from './plan-batch-layers-v3.mjs';
import {verifyHeadBatch} from '../vercel-app/lib/plan-head-batch-v3.mjs';
import {fixture,org,site,plan} from './plan-d1-fixture.mjs';
import {viewsFromFixture} from './plan-journal-transition-fixture.mjs';
import {buildPlanJournalManifest} from './plan-journal-projection-v3.mjs';
import {createPlanCommandWorker} from './plan-command-worker-v3.mjs';
import {DatabaseSync} from 'node:sqlite';
import {setupReplay} from './plan-journal-replay-fixture.mjs';
import {createRenewalVerifier} from './plan-journal-renew-replay-v3.mjs';
import {attachJournalPort,privateJournalEndpoint} from './plan-journal-channel-v3.mjs';
import {independentFence,primaryJournalFence} from './plan-journal-fence-v3.mjs';
import {publishJournalPhotoIndexes} from './plan-journal-photo-mirror-v3.mjs';
import {renewalDigest,createRenewalProjector} from './plan-journal-renew-control-v3.mjs';
import {createD1Source} from './plan-d1-source-v3.mjs';
import {createAccountDirectory} from './plan-d1-accounts-v3.mjs';

const {AwsClient}=createRequire(new URL('../vercel-app/package.json',import.meta.url))('aws4fetch');
const short=()=>randomBytes(16).toString('hex');
const secret=()=>randomBytes(32).toString('hex');
const sha=x=>createHash('sha256').update(x).digest('hex');
const cron=()=>({scheduledTime:Date.now(),cron:'* * * * *'});
const reply=proof=>({command:'SELECT',rowCount:1,rows:[{proof}]});
const address=name=>'postgresql://'+name+'.invalid/db';
const link=name=>({connectionString:address(name)});

// Synthetic D1 with actual claims, private media policy and immutable grants.
// Only the two database ports, external holds and verifier are stand-ins.
async function setup(t,ttlMs=45000){
  const payloads=[],mode={},log=[],etag=short();
  let asset,tuple,blueprint;
  const x=await fixture(t,({opts})=>{opts.ttlMs=ttlMs;},{compact:true,configurePrepared(prepared){
    const {manifest:m}=prepared;
    asset=prepared.assetId;
    prepared.etag=etag;
    m.binding=sha(JSON.stringify([2,org,site,plan,asset,etag,1]));
    m.store='kv';m.id=randomUUID();
    for(const [kind,data] of Object.entries({image:Buffer.from([255,216,255,1,255,217]),
      geometry:gzipSync('{"pageCount":1,"width":100,"height":70,"features":[],"partial":false}'),
      detail:gzipSync('{"pages":[{"page":1,"text":""}],"lines":[]}')})){
      m[kind]={bytes:data.length,sha256:sha(data)};
      payloads.push(data);
    }
    tuple=layerTuple(m);
    blueprint=structuredClone(prepared);
  }});
  const {opts,sql}=x,{baseline:epoch,issuer,admissions}=opts.pilot;
  const active=()=>sql.prepare("SELECT gen,valid_until FROM bt_generations WHERE state='active'").get();
  const first=active(),approvedUntil=Date.now()+208000;
  sql.exec(readFileSync(new URL('./plan-journal-projection-v3.sql',import.meta.url),'utf8'));
  async function record(revision){
    const scope={org,site,epoch,generation:active().gen,revision};
    const cert=buildPlanJournalManifest(scope,await viewsFromFixture(x,scope));
    sql.prepare('INSERT INTO bt_plan_journal_manifests VALUES(?,?,?,?)')
      .run(scope.generation,epoch,revision,cert.manifest);
    return cert.head;
  }
  let head=await record('0'),pending;
  const initial=head;
  const receipt=(g,r)=>({...g,revision:'1',generation:r?.generation??null,
    state:r?'projected':'pending',digest:r?.digest??null});
  class Pool {
    constructor({connectionString}){this.address=connectionString;}
    async connect(){assert.fail('user session not allowed');}
    async query(q,v){
      if(this.address===address('read')){
        log.push('read');
        assert.match(q,/plan_journal_api_v3\.plan_v3_journal_read\(/);
        assert.deepEqual(v.slice(0,2),[org,site]);
        if(pending)throw Error('pending');
        const result={...head,challenge:v[2],observedAt:Date.now()};
        if(mode.stale)result.generation=randomUUID();
        if(mode.digest)result.digest=secret();
        return reply(result);
      }
      assert.equal(this.address,address('authorize'));
      assert.match(q,/plan_journal_api_v3\.plan_v3_journal_renew_authorize\(/);
      assert.equal(v.length,12);
      assert.equal(pending,undefined);
      log.push('reserve');
      const [o,s,e,operation,requestHash,expectedRevision,nonce,previous,priorDigest,
        previousUntil,businessAt,validUntil]=v;
      assert.deepEqual([o,s,e,previous,previousUntil,expectedRevision],
        [org,site,epoch,first.gen,first.valid_until,'0']);
      pending={org,site,epoch,kind:'renewCompact',operation,requestHash,expectedRevision,nonce,previous,
        priorDigest,previousUntil,businessAt,validUntil};
      assert.equal(requestHash,renewalDigest(pending));
      if(mode.race)sql.prepare("UPDATE bt_generations SET state='blocked' WHERE gen=?").run(previous);
      return reply(receipt(pending));
    }
    async end(){log.push('close');}
  }
  const key='plans/a',entries=[[plan,asset,key,etag,tuple]],inventory=[[sha(key),sha(asset),123,etag,true]];
  const shared={PLAN_HEAD_BATCH_PIN:sha(JSON.stringify([2,org,site,epoch,entries])),
    PLAN_STORAGE_DUAL_MODE:'eu-v1',PLAN_HEAD_BATCH_MODE:'active',
    PLAN_HEAD_BATCH_LAYERS:'packed-v1',PLAN_HEAD_BATCH_SECRET:secret()};
  const storage={...shared,VERCEL_ENV:'production',PLAN_READER_V3_ORG:org,PLAN_READER_V3_SITE:site,
    PLAN_HEAD_BATCH_BASELINE:epoch,PLAN_READER_V3_KV_LAYOUT:'packed-v1',BUILDTRACK_PLAN_PACKED_SECRET:secret(),
    BUILDTRACK_PLAN_STORE_SECRET:secret(),PLAN_STORAGE_UPLOAD_MODE:'source-seal-v1',
    PLAN_STORAGE_UPLOAD_SECRET:secret(),PLAN_STORAGE_HEAD_MODE:'source-heads-v1',PLAN_STORAGE_HEAD_SECRET:secret(),
    PLAN_STORAGE_HEAD_ACCESS_KEY_ID:short(),PLAN_STORAGE_HEAD_SECRET_ACCESS_KEY:secret(),
    PLAN_SOURCE_R2_KEYS:sha(key),PLAN_SOURCE_R2_PIN:sha(sha(key)),R2_ACCOUNT_ID:short(),R2_BUCKET:'legacy',
    R2_ACCESS_KEY_ID:short(),R2_SECRET_ACCESS_KEY:secret(),BT_EU_ACCOUNT:short(),BT_EU_PLANS:'documents',
    BT_EU_MEDIA:'images',BT_EU_SCOPE_PIN:sha(JSON.stringify(inventory)),BT_EU_ACCESS_KEY_ID:short(),
    BT_EU_SECRET_ACCESS_KEY:secret(),BT_EU_MODE:'active',PLAN_PDF_EU_MODE:'inventory-v1'};
  shared.PLAN_STORAGE_DUAL_PIN=storage.PLAN_STORAGE_DUAL_PIN=sha(JSON.stringify(['eu-v1',storage.R2_ACCOUNT_ID,
    storage.R2_BUCKET,'eu',storage.BT_EU_ACCOUNT,storage.BT_EU_PLANS,storage.BT_EU_SCOPE_PIN,
    storage.PLAN_SOURCE_R2_PIN,shared.PLAN_HEAD_BATCH_PIN]));
  const env={...shared,PLAN_KV_LAYOUT:'packed-v1',PLAN_HEAD_BATCH_ORIGIN:'https://buildtrack-mobile.vercel.app',
    PLAN_DB:opts.db,PLAN_WRITES_V3_MODE:'active',
    PLAN_COMMAND_PILOT:JSON.stringify({org,site,baseline:epoch,issuer,admissions}),
    PLAN_COMMAND_SECRET:secret(),PLAN_READER_FINGERPRINT:secret(),PLAN_SYNC_FINGERPRINT:secret(),
    PLAN_ACCOUNT_MODE:'projection-v1',PLAN_ACCOUNTS:link('accounts'),PLAN_PUBLICATION_ACCOUNTS:link('publication'),
    PLAN_AUTH_ISSUER:issuer,PLAN_AUTH_PUBLISHABLE_KEY:'sb_publishable_'+secret(),
    PLAN_RENEW_MODE:'journal-v1',PLAN_PUBLICATION_MODE:'directory',PLAN_PROJECTION_MODE:'compact',
    PLAN_JOURNAL_MODE:'independent-v1',PLAN_JOURNAL_READ:link('read'),PLAN_JOURNAL_AUTHORIZE:link('authorize'),
    PLAN_JOURNAL_PROJECTION:{async confirmRenewal({grant,generation}){
      log.push('confirm');
      assert.deepEqual(grant,pending);
      assert.equal(active().gen,generation);
      assert.equal(active().valid_until,grant.validUntil);
      assert.equal(sql.prepare("SELECT count(*) n FROM bt_plan_writers WHERE status!='released'").get().n,0);
      if(mode.lost)throw Error('lost');
      head=await record('1');
      if(mode.wrongMirror)head={...head,digest:secret()};
      const ack=receipt(grant,head);
      pending=undefined;
      return ack;
    }},
    PLAN_FENCE:{async verifyFence({grant,...q}){
      log.push('fence/'+q.operation);
      if(q.operation==='authorize')assert.equal(grant,undefined);
      else {
        assert.equal(q.operation,'publish');
        assert.deepEqual(grant,pending);
      }
      const {ddlFenced,...proof}=await opts.verifyExternalFence(q);
      proof.journalFenced=true;
      if(q.operation==='authorize')proof.validUntil=first.valid_until;
      if(mode.fence===q.operation)proof.mediaWritersFenced=false;
      if(mode.short&&grant)proof.validUntil=grant.validUntil-1;
      return proof;
    }},
    PLAN_PARTS:{async get(){assert.fail('unexpected direct KV read');}}};
  const worker=createPlanCommandWorker({Pool,async send(request){
    assert.equal(request.url,env.PLAN_HEAD_BATCH_ORIGIN+'/api/plan-head-batch-v3');
    return verifyHeadBatch(request,storage,{AwsClient,inventory,preparedPart:p=>p.part.pageCount===1,
      async readPackedPlanKV(path){
        log.push('kv');assert.equal(path,'private/plan-v2/'+tuple[2]+'/packed-v1.bin');
        return new Response(mode.corrupt?Buffer.from('bad'):Buffer.concat(payloads));
      },
      async send(req){
        log.push('head');assert.equal(req.method,'HEAD');
        assert.equal(new URL(req.url).host,storage.BT_EU_ACCOUNT+'.eu.r2.cloudflarestorage.com');
        assert.equal(req.headers.get('if-match'),'"'+etag+'"');
        return new Response(null,{headers:{etag:'"'+etag+'"','content-length':'123','content-type':'application/pdf'}});
      }});
  },preparedPart:()=>assert.fail('expected a signed batch'),createPublicationDirectory({pool}){
      assert.equal(pool.address,address('publication'));
      return {async resolveAll(q){
        log.push('directory');
        const rows=await opts.publicationDirectory.resolveAll(q);
        if(mode.revoked)return [];
        return rows.map(r=>({...r,approvedUntil:mode.limit??approvedUntil,
          expires:Math.min(r.expires,mode.limit??approvedUntil)}));
      }};
    }});
  // Drive the same Worker through the signed private endpoint, backed by an
  // independently built SQLite checkpoint. No direct projection callback.
  async function integrated(){
    let bootstrap=true;
    const source=await fixture(t,undefined,{compact:true,configurePrepared(p){
      Object.assign(p,structuredClone(blueprint));
    },beforePublish({opts:src}){
      const fence=src.verifyExternalFence;
      src.verifyExternalFence=async claim=>{
        const proof=await fence(claim);
        if(bootstrap)return {...proof,validUntil:first.valid_until};
        const {ddlFenced,...independent}=proof;
        return {...independent,journalFenced:true};
      };
    }});
    bootstrap=false;
    const pilot={...opts.pilot,journal:'independent-v1',journalFence:'independent-v1',accountMode:'projection-v1'},scope={org,site,epoch};
    const old={...scope,generation:first.gen,revision:'0'};
    const views=await viewsFromFixture(source,old),prior=buildPlanJournalManifest(old,views);
    assert.deepEqual(prior.head,initial);
    sql.exec(readFileSync(new URL('./plan-journal-photo-mirror-v3.sql',import.meta.url),'utf8'));
    await publishJournalPhotoIndexes(opts.db,prior,views.filter(v=>v.query.photos===true));
    const {state,options}=setupReplay(t,{source,target:x,pilot,scope,prior});
    const reader=new Pool(link('read'));
    const readPool={query:(q,args)=>args?reader.query(q,args):reader.query(q.text,q.values)};
    const projectPool={async query(q,args){
      assert.match(q,/plan_journal_api_v3\.plan_v3_journal_renew_project\(/);
      assert.ok(pending);
      const g=pending;
      assert.deepEqual(args.slice(0,12),[g.org,g.site,g.epoch,g.operation,g.requestHash,g.expectedRevision,
        g.nonce,g.previous,g.priorDigest,g.previousUntil,g.businessAt,g.validUntil]);
      if(args[12]===null){
        log.push('pending');
        assert.match(args[13],/^inspect-v1:[0-9a-f]{32}$/);
        return reply({grant:g,previous:g.previous,priorDigest:g.priorDigest,
          challenge:args[13].slice('inspect-v1:'.length),observedAt:Date.now()});
      }
      const staged=state.staged.get(g.operation);
      assert.ok(staged);assert.ok(Date.now()<g.previousUntil);
      assert.deepEqual(args.slice(12),[staged.head.generation,staged.head.digest]);
      log.push('commit');
      state.primary=head=staged.head;
      pending=undefined;
      return reply(receipt(g,head));
    }};
    const verifier=createRenewalVerifier({...options,readPool,projectPool});
    const renewal='journal-v1';
    const projector=createRenewalProjector({pilot,readPool,projectPool,inspectRenewal:verifier.inspectRenewal});
    const reject=async()=>assert.fail('user capability requested by a scheduled task');
    const fence=primaryJournalFence({scope:{org,site,baseline:epoch},readPool,projectPool,renewal,verifyIntent:reject});
    const origin='https://controller-test-only.vercel.app',digest=sha(origin);
    const config={scope,origin,digest,renewal,ingress:secret(),writer:secret(),fence:secret()};
    const endpoint=privateJournalEndpoint(config,{port:{record:reject,receipt:reject},
      projector:{...projector,approveTiming:reject,confirmGeneration:reject},fence});
    const send=async(url,init)=>{
      assert.equal(url,origin+'/api/private/plan-journal-v3');
      const request=new Request(url,init),call=request.headers.get('x-bt-call');
      assert.ok(['observe','confirmRenewal'].includes(call));
      log.push(call);
      const answer=await endpoint(request);
      if(mode.drop&&call==='confirmRenewal'&&answer.status===200)throw Error('ack lost');
      return answer;
    };
    const transport=role=>({PLAN_CHANNEL_ROLE:role,PLAN_CHANNEL_ORIGIN:origin,PLAN_CHANNEL_PIN:digest,
      PLAN_CHANNEL_KEY:config[role],PLAN_CHANNEL_PROTECTION:secret()});
    const witness=attachJournalPort({...transport('fence'),
      PLAN_FENCE_SCOPE:JSON.stringify({org,site,baseline:epoch,journal:pilot.journal})},'fence',send);
    const {PLAN_JOURNAL_PROJECTION:standIn,PLAN_FENCE:holds,...bindings}=env;
    const writer=attachJournalPort({...bindings,...transport('writer')},'writer',send);
    assert.notEqual(writer.PLAN_JOURNAL_PROJECTION,standIn);
    writer.PLAN_FENCE={async verifyFence(claim){
      const {grant,...q}=claim;
      const verified=await independentFence(witness.PLAN_JOURNAL_FENCE,q,active()?.gen,grant??null);
      assert.deepEqual(verified,initial);
      return holds.verifyFence(claim);
    }};
    return {state,source,pending:()=>pending,tick:()=>worker.scheduled(cron(),writer)};
  }
  return {x,active,first,mode,log,initial,approvedUntil,env,worker,integrated,
    tick:(patch={},at=cron())=>worker.scheduled(at,{...env,...patch})};
}
test('witnessed refresh binds the live manifest, compact payload, approvals, layers and the new deadline',async t=>{
  const {x,active,first,tick,log,approvedUntil}=await setup(t);
  const claims=x.sql.prepare('SELECT count(*) n FROM bt_plan_writers').get().n;
  const pages=x.sql.prepare('SELECT count(*) n FROM bt_data_pages').get().n;
  await tick();
  const next=active();
  assert.notEqual(next.gen,first.gen);
  assert.equal(next.valid_until,approvedUntil);
  assert.equal(x.sql.prepare('SELECT payload FROM bt_compact_links WHERE gen=?').get(next.gen).payload,first.gen);
  assert.equal(x.sql.prepare('SELECT count(*) n FROM bt_data_pages').get().n,pages);
  assert.equal(x.sql.prepare('SELECT count(*) n FROM bt_plan_writers').get().n,claims+1);
  assert.equal(x.sql.prepare("SELECT count(*) n FROM bt_journal_log WHERE kind='receipts'").get().n,0);
  assert.equal(x.sql.prepare('SELECT count(*) n FROM bt_plan_journal_manifests').get().n,2);
  assert.deepEqual(log.filter(x=>['read','reserve','confirm','head'].includes(x)),['read','reserve','head','confirm','read']);
  assert.ok(log.indexOf('fence/authorize')<log.indexOf('reserve'));
  assert.ok(log.indexOf('reserve')<log.indexOf('fence/publish'));
  assert.equal(log.filter(v=>v==='kv').length,1);
  assert.equal(log.filter(v=>v==='close').length,4);
  assert.ok(await x.open());
  await tick();
  assert.deepEqual(active(),next);
  assert.equal(log.filter(v=>v==='reserve').length,1);
});
test('no legacy fallback, mixed credentials, public renewal route or implicit timer',async t=>{
  const {active,first,tick,log,worker,env}=await setup(t);
  for(const patch of [{PLAN_RENEW_MODE:'active'},{PLAN_RENEW_MODE:undefined},{PLAN_RENEW_MODE:'other'},
    {PLAN_STORAGE_DUAL_MODE:undefined},{PLAN_STORAGE_DUAL_PIN:undefined},{PLAN_JOURNAL_MODE:undefined},{PLAN_JOURNAL_MODE:'unknown'},{PLAN_PROJECTION_MODE:undefined},
    {PLAN_PUBLICATION_MODE:undefined},{PLAN_ACCOUNT_MODE:undefined},{PLAN_JOURNAL_PROJECTION:{}},
    {PLAN_JOURNAL_AUTHORIZE:link('read')},{PLAN_JOURNAL_PROJECT:link('private')},
    {PLAN_JOURNAL_PROJECT_PG:'forbidden'},{PLAN_JOURNAL_READ:link('publication')},
    {PLAN_JOURNAL_READ:link('accounts')},{PLAN_JOURNAL_AUTHORIZE:undefined},
    {PLAN_SUBCONTRACTOR_LIFTS:'assigned-text-v1'}])
    await assert.rejects(tick(patch),/PLAN_RENEWAL/);
  await assert.rejects(tick({},{...cron(),scheduledTime:Date.now()-60000}),/PLAN_RENEWAL/);
  await assert.rejects(tick({},{...cron(),cron:'*/2 * * * *'}),/PLAN_RENEWAL/);
  const res=await worker.fetch(new Request('https://worker.invalid/private/plan-v3/renew',{method:'POST'}),env);
  assert.ok([403,503].includes(res.status));assert.equal(await res.text(),'');
  assert.equal(log.includes('reserve'),false);assert.deepEqual(active(),first);
});
test('before the 80 second window a scheduled invocation cannot mutate the journal or prune',async t=>{
  const {tick,active,first,log}=await setup(t,130000);
  await tick({PLAN_PRUNE_MODE:'active'});
  assert.deepEqual(active(),first);
  assert.ok(log.every(x=>x==='close'));
});
test('unverified account, lost fence, stale head or non-extending deadline fail before reservation',async t=>{
  const {tick,active,first,log,mode}=await setup(t);
  for(const patch of [{fence:'authorize'},{revoked:true},{stale:true},{limit:first.valid_until}]){
    Object.assign(mode,patch);
    await assert.rejects(tick(),/PLAN_RENEWAL/);
    for(const k of Object.keys(patch))delete mode[k];
    assert.deepEqual(active(),first);
    assert.equal(log.includes('reserve'),false);
  }
});
for(const [reason,patch] of Object.entries({mismatchedDigest:{digest:true},withdrawn:{race:true},
  lostFence:{fence:'publish'},shorterFence:{short:true},badMedia:{corrupt:true},missingAck:{lost:true},
  wrongMirror:{wrongMirror:true}}))
  test('witnessed renewal refuses '+reason+' without a second attempt',async t=>{
    const {tick,log,mode}=await setup(t);
    Object.assign(mode,patch);
    await assert.rejects(tick(),/PLAN_RENEWAL/);
    assert.equal(log.filter(v=>v==='reserve').length,1);
    assert.equal(log.filter(v=>v==='confirm').length,patch.lost||patch.wrongMirror?1:0);
  });
test('journal renewal always requires a bounded ceiling and a valid compact predecessor',async t=>{
  const {x,first}=await setup(t);
  const directory=createAccountDirectory(x.opts);
  const pilot={...x.opts.pilot,journal:'independent-v1'};
  for(const patch of [{},{journalCeiling:Date.now()-1},{journalCeiling:Date.now()+320000},
    {journalCeiling:Date.now()+60000,renewFrom:'bad'}])
    assert.throws(()=>createD1Source({...x.opts,pilot,directory,renewFrom:first.gen,...patch}));
});

const imageSupport={skip:!DatabaseSync.prototype.serialize&&'requires Node SQLite memory image support'};
test('scheduled Worker confirms a compact refresh via signed witness, independent replay and private promotion',
  imageSupport,async t=>{
    const {x,active,first,log,integrated}=await setup(t,60000);
    const {state,source,pending,tick}=await integrated();
    const previous=state.current;
    await tick();
    assert.equal(pending(),undefined);
    assert.equal(state.promoted,1);
    assert.equal(state.opened,0);
    assert.equal(state.current.head.generation,active().gen);
    assert.equal(state.current.head.revision,'1');
    assert.notEqual(state.current.sourceGeneration,active().gen);
    assert.notEqual(state.current.sourceGeneration,previous.sourceGeneration);
    assert.notEqual(first.gen,active().gen);
    assert.equal(sha(source.sql.serialize()),previous.imageDigest);
    assert.equal(x.sql.prepare('SELECT count(*) n FROM bt_plan_journal_photos').get().n,2);
    assert.deepEqual(log.filter(x=>['reserve','confirmRenewal','commit'].includes(x)),['reserve','confirmRenewal','commit']);
    assert.ok(log.filter(x=>x==='observe').length>=3);
    assert.ok(log.filter(x=>x==='pending').length>=4);
    await tick();
    assert.equal(state.promoted,1);
  });
test('an independent replay losing its hold leaves the scheduled reservation pending, never projected',
  imageSupport,async t=>{
    const {log,integrated}=await setup(t,60000);
    const {state,pending,tick}=await integrated();
    const previous=state.current;
    state.revoke=true;
    await assert.rejects(tick(),/PLAN_RENEWAL/);
    assert.ok(pending());assert.equal(state.promoted,0);
    assert.equal(state.current,previous);assert.equal(state.staged.size,1);
    assert.ok(!log.includes('commit'));
  });
test('a lost signed answer after promotion cannot trigger another scheduled grant',
  imageSupport,async t=>{
    const {mode,log,integrated}=await setup(t,60000);
    const {state,pending,tick}=await integrated();
    mode.drop=true;
    await assert.rejects(tick(),/PLAN_RENEWAL/);
    assert.equal(state.promoted,1);assert.equal(pending(),undefined);
    await tick();
    assert.equal(log.filter(v=>v==='reserve').length,1);
    assert.equal(log.filter(v=>v==='commit').length,1);
  });
