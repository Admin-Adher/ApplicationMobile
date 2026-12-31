import {DatabaseSync} from 'node:sqlite';
import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {createHash, generateKeyPairSync, sign} from 'node:crypto';
import {readFileSync} from 'node:fs';
import worker from './worker.mjs';

const schema = readFileSync(new URL('./schema.sql',import.meta.url),'utf8');
const {privateKey, publicKey} = generateKeyPairSync('ec',{namedCurve:'prime256v1'});
const ORIGIN = 'https://reader.example.workers.dev';
const PUBLIC_KEY = publicKey.export({type:'spki',format:'der'}).toString('base64');
const read = '/v1/read', write = '/v1/publish';
const scope = {actor:'a'.repeat(64),stamp:'b'.repeat(64),target:'c'.repeat(64),kind:'volume'};
const record = {...scope,org:'d'.repeat(64),scope:'d'.repeat(64),role:'conducteur',active:true,platform:false,packet:'AQI_'};
const stale = () => Date.now()-86_400_001;

function setup() {
  const db = new DatabaseSync(':memory:');
  db.exec(schema);
  const env = {ORIGIN,PUBLIC_KEY,READER:{withSession(mode){
    assert.equal(mode, 'first-primary');
    return {
      prepare(q) {
        const s = db.prepare(q);
        return {bind(...args){return {first:()=>s.get(...args),all:()=>s.all(...args)}}};
      },
      batch(items) {
        db.exec('BEGIN');
        try {
          const rows = items.map(s=>({success:true,results:s.all()}));
          db.exec('COMMIT');
          return rows;
        } catch(e) { db.exec('ROLLBACK'); throw e; }
      },
    };
  }}};
  return {db,env};
}

function request(path,x,opts={}) {
  const body = typeof x === 'string' ? x : JSON.stringify(x);
  const time = String(opts.time ?? Date.now());
  const digest = createHash('sha256').update(body).digest('hex');
  const raw = ['buildtrack-plan-acl-v1',ORIGIN,'POST',path,time,digest].join('\n');
  const sig = sign('sha256',Buffer.from(raw),{key:privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url');
  return new Request((opts.origin||ORIGIN) + (opts.path||path),{
    method:'POST', body:opts.body ?? body,
    headers:{'content-type':'application/json','x-bt-time':time,'x-bt-sig':sig,...opts.headers},
  });
}

async function check(env,path,x,status=200,expected={packet:record.packet,mode:'shadow'},opts={}) {
  const result = await worker.fetch(request(path,x,opts),env);
  assert.equal(result.status,status);
  assert.ok(result.headers.get('cache-control')?.includes('no-store'));
  assert.equal(result.headers.get('content-type'),'application/json');
  assert.deepEqual(await result.json(),status===200?expected:status===404?{miss:true}:{});
}

test('published grants are scoped, single-packet, dynamic-mode and idempotent',async()=>{
  const {db,env}=setup();
  await check(env,read,scope,404);
  await check(env,write,record);
  await check(env,read,scope);
  const {issued} = db.prepare('select issued from reader_grants').get();
  await check(env,write,{...record,packet:'Zm9v'});
  assert.equal(db.prepare('select issued from reader_grants').get().issued, issued);
  for(const key of ['actor','stamp','target','kind']) await check(env,read,{...scope,[key]:key==='kind'?'compare':'f'.repeat(64)},404);
  db.exec("update reader_mode set mode='live'");
  db.exec(schema);
  await check(env,read,scope,200,{packet:record.packet,mode:'live'});
  db.exec('delete from reader_mode');
  await check(env,read,scope,503);
});

test('wrong org, role change and impersonation cannot append or replace grants',async()=>{
  const {db,env}=setup();
  await check(env,write,record);
  for(const fields of [{role:'admin'},{active:false},{scope:'e'.repeat(64)},
    {org:'e'.repeat(64),scope:'e'.repeat(64)},{platform:true},{role:'super_admin'},{role:'super_admin',platform:true}]) {
    await check(env,write,{...record,...fields},403);
    await check(env,write,{...record,...fields,target:'e'.repeat(64)},403);
  }
  assert.equal(db.prepare('select count(*) as n from reader_grants').get().n,1);
  await check(env,read,scope);
  db.exec('update reader_members set active=0');
  await check(env,read,scope,403);
  await check(env,write,record,403);
  db.exec("update reader_members set active=1,role='sous_traitant'");
  await check(env,read,scope,403);
  db.exec("update reader_members set role='super_admin'");
  await check(env,read,scope,403);
  db.exec("update reader_members set role='admin';update reader_grants set scope=actor");
  await check(env,read,scope,403);
});

test('role matrix across three separate operations',async()=>{
  for(const role of ['super_admin','admin','conducteur','chef_equipe','sous_traitant','observateur','magasinier']){
    const {env}=setup();
    for(const kind of ['pdf','volume','compare']){
      const allow=kind==='pdf'?role!=='magasinier':['super_admin','admin','conducteur','chef_equipe'].includes(role);
      await check(env,write,{...record,role,kind,platform:role==='super_admin'},allow?200:403);
      if(allow) await check(env,read,{...scope,kind});
    }
  }
});

test('24 h packet limit independent of cleanup, bounded deletes, renew on fresh evidence',async()=>{
  const {env,db}=setup();
  for(let n=0;n<12;n++)await check(env,write,{...record,actor:n.toString(16).padStart(64,'0')});
  db.prepare('update reader_grants set issued=?').run(stale());
  db.prepare('update reader_members set touched=?').run(stale());
  const zero={...scope,actor:'0'.repeat(64)};
  await check(env,read,zero,404);
  await check(env,write,{...record,...zero,packet:'Zm9v'},200,{mode:'shadow',packet:'Zm9v'});
  assert.equal(db.prepare('select count(*) as n from reader_grants').get().n,8);
  assert.equal(db.prepare('select count(*) as n from reader_members').get().n,8);
  await check(env,read,zero,200,{mode:'shadow',packet:'Zm9v'});
});

test('no misplaced credentials, redirects, stale signatures, unexpected inputs or oversized bodies',async()=>{
  const {env}=setup();
  for(const opts of [{time:Date.now()-10001},{time:Date.now()+20000},{origin:'https://reader.other.workers.dev'},
    {path:read},{path:write+'?x=1'},{body:JSON.stringify({...record,role:'admin'})},
    {headers:{'x-bt-sig':'x'.repeat(86)}},{headers:{cookie:'a'}},{headers:{authorization:'Bearer test'}},
    {headers:{'content-type':'text/plain'}},{headers:{'content-length':'100'}},{headers:{'content-encoding':'gzip'}}]){
    await check(env,write,record,403,undefined,opts);
  }
  for(const x of [{...record,x:1},scope,{...record,packet:'AAA='},{...record,packet:'a'.repeat(640001)},
    {...record,packet:'a'.repeat(650000)},{...record,platform:0},{...record,role:'Magasinier'},
    {...record,active:1},{...record,actor:'a'},{...record,kind:'read'},
    '{"role":"admin",'+JSON.stringify(record).slice(1),'[]','true','null','{'])await check(env,write,x,403);
  await check(env,read,record,403);
  await check(env,read,scope,404);
  const large='x'.repeat(640000);
  await check(env,write,{...record,packet:large},200,{mode:'shadow',packet:large});
});

test('failed batch rolls back membership and returns no leaked data',async()=>{
  const {env,db}=setup();
  db.exec("create trigger fail before insert on reader_grants begin select raise(abort,'sensitive'); end;");
  await check(env,write,record,503);
  assert.equal(db.prepare('select count(*) as n from reader_members').get().n,0);
  await check({...env,READER:null},read,scope,503);
});
