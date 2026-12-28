import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';

const sql = name => readFileSync(new URL('./plan-'+name+'-v3.sql',import.meta.url),'utf8');
const org='11111111-2222-4333-8444-555555555555',site='pilot',actor='reader',second='other';
const row=(id='p',extra={})=>[id,'rev-1',{id,organization_id:org,chantier_id:site,...extra}];
const expires=2_000_000_000_000;
function denied(fn) {
  // Syntax errors, missing tables or unsupported bind types must fail the test.
  assert.throws(fn,e=>e.code==='ERR_SQLITE_ERROR' && (e.errcode & 255)===19);
}
function setup(t,{coordinated=false,observe}={}) {
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec('PRAGMA foreign_keys=ON; PRAGMA recursive_triggers=OFF;');
  db.exec(sql('projection'));
  if(coordinated) db.exec(sql('coordinator'));
  let schema=sql('sync');
  if(observe) {
    // Count actual row visits in the duplicate-scope check without
    // changing the keys, page bytes or any of the comparisons.
    db.function('observed_key',key=>{observe();return key;});
    schema=schema.replace('CASE WHEN x.type IS NOT','CASE WHEN observed_key(x.type) IS NOT');
  }
  db.exec(schema);
  db.exec(schema);
  const run=(q,...args)=>db.prepare(q).run(...args);
  const one=(q,...args)=>db.prepare(q).get(...args);
  const grant=(gen,user)=>run("INSERT INTO bt_grants VALUES(?,?,'admin','{}','{\"enabled\":true}',?)",gen,user,expires);
  function stage(gen='g',actors=[actor],owner=org,project=site) {
    run("INSERT INTO bt_generations(gen,org,site,site_name,ai,expected_plans,expected_pins) VALUES (?,?,?,'Fixture',0,1,0)",gen,owner,project);
    run(`INSERT INTO bt_catalog(gen,plan,meta,selection,candidate,prepared,pins)
      VALUES (?,'p','{"id":"p"}','{"id":"p"}','{"resource_id":"p"}','{"version":2}','[]')`,gen);
    for(const user of actors) {
      grant(gen,user);
      run("INSERT INTO bt_review VALUES(?,?,'p','{}')",gen,user);
    }
  }
  function page({gen='g',user=actor,kind='site_plans',index=0,rows=[row()],
    json=JSON.stringify(rows),pages=1,total=rows.length,mode='INSERT'}={}) {
    run(mode+' INTO bt_sync_pages(gen,actor,kind,page,rows_json,page_count,row_count) VALUES(?,?,?,?,?,?,?)',
      gen,user,kind,index,json,pages,total);
  }
  function pair(gen='g',user=actor) {
    page({gen,user});
    page({gen,user,kind:'reserves',rows:[]});
  }
  const seal=(gen='g')=>run("UPDATE bt_generations SET state='active',valid_until=? WHERE gen=?",expires,gen);
  const count=(gen='g')=>one('SELECT count(*) n FROM bt_sync_pages WHERE gen=?',gen).n;
  const state=(gen='g')=>one('SELECT state FROM bt_generations WHERE gen=?',gen)?.state;
  return {db,run,one,stage,grant,page,pair,seal,count,state};
}

test('sync is opt-in per generation, with independent collections for each granted user',t=>{
  const x=setup(t);
  x.stage('legacy');
  x.seal('legacy');
  assert.equal(x.count('legacy'),0);
  x.run("UPDATE bt_generations SET state='blocked' WHERE gen='legacy'");
  x.stage('g',[actor,second]);
  x.page();
  denied(()=>x.seal());
  x.page({kind:'reserves',rows:[]});
  denied(()=>x.seal());
  x.page({user:second,rows:[]});
  denied(()=>x.seal());
  x.page({user:second,kind:'reserves',rows:[row('unpositioned',{plan_id:null})]});
  x.seal();
  assert.equal(x.state(),'active');
  assert.equal(x.count(),4);
});

test('one empty page or complete zero-based sequences, including reverse insertion order',t=>{
  const x=setup(t);
  x.stage();
  for(const p of [
    {kind:'photos'},{index:-1},{index:1},{index:0.5,pages:2,total:2},
    {pages:0},{pages:65,total:65},{pages:1.5,total:2},{pages:2,total:1},
    {total:-1},{total:1.5},{total:2001},{total:0},{rows:[],total:1},
    {rows:[],pages:2},{rows:[row(),row('q')],total:1},
  ]) denied(()=>x.page(p));
  x.page({rows:[]});
  const put=index=>x.page({index,kind:'reserves',pages:3,total:4,
    rows:index===1?[row('b'),row('c')]:[row('id-'+index)]});
  put(2);put(0);
  denied(()=>x.seal());
  put(1);
  x.seal();
  assert.equal(x.count(),4);
});

test('UTF-8 byte limit permits exactly 96 KiB and rejects one additional byte, BLOBs and invalid JSON',t=>{
  const x=setup(t);
  x.stage();
  const payload=fill=>JSON.stringify([row('p',{title:'Réserve 🧱',fill})]);
  const json=payload('x'.repeat(96*1024-Buffer.byteLength(payload(''))));
  assert.equal(Buffer.byteLength(json),98304);
  const over=json+' ';
  assert.ok(over.length<98304);
  for(const bad of [over,Buffer.from(json),'','{','{}','null','[NaN]','[]\0ignored'])
    denied(()=>x.page({json:bad}));
  x.page({json});
  x.page({kind:'reserves',rows:[]});
  x.seal();
});

test('full mobile rows require a unique identity, a nonempty string revision and the exact tenant and site',t=>{
  const x=setup(t);
  x.stage();
  const [id,rev,body]=row();
  for(const bad of [null,false,2,'text',{},[],[id,rev],[id,rev,body,{}],
    [id,rev,null],[id,rev,[]],[id,rev,{}],[id,rev,{id}],[id,1,body],
    [id,'',body],[id,'bad\0rev',body],row(''),row('bad\0id'),row(1),row(id,{id:5}),
    row(id,{id:'different'}),row(id,{organization_id:null}),row(id,{organization_id:'other'}),
    row(id,{chantier_id:'other'}),row(id,{chantier_id:null})]) denied(()=>x.page({rows:[bad]}));
  for(const key of ['organization_id','chantier_id','id']) {
    const raw=JSON.stringify([row()]).replace('}',',"'+key+'":"other"}');
    denied(()=>x.page({json:raw}));
  }
  // An escaped key is another spelling of 'id' for the eventual JSON.parse.
  denied(()=>x.page({json:JSON.stringify([row()]).replace('}',',"\\u0069d":"other"}')}));
  assert.equal(x.count(),0);
});

test('numeric-looking scope strings cannot be supplied as JSON numbers',t=>{
  const x=setup(t);
  x.stage('g',[actor],'42','17');
  for(const [owner,project] of [[42,'17'],['42',17]]) {
    denied(()=>x.page({rows:[row('x',{organization_id:owner,chantier_id:project})]}));
  }
  x.page({rows:[row('x',{organization_id:'42',chantier_id:'17'})]});
  x.page({kind:'reserves',rows:[]});
  x.seal();
});

test('count mismatches, missing pages and duplicate IDs within or across pages cannot be sealed',t=>{
  const x=setup(t);
  const bad=[
    [{rows:[row('x'),row('x')]}],
    [{pages:2,total:2,rows:[row('x')]},{index:1,pages:2,total:2,rows:[row('x',{title:'different'})]}],
    [{pages:2,total:2},{index:1,pages:2,total:3,rows:[row('b')]}],
    [{pages:3,total:3},{index:1,pages:2,total:3,rows:[row('b'),row('c')]}],
    [{total:2}],[{pages:2,total:2,index:1}],
    [{pages:2,total:2,rows:[row('a'),row('b')]},{pages:2,total:2,index:1,rows:[row('c')]}],
  ];
  for(const [index,pages] of bad.entries()) {
    const gen='bad-'+index;
    x.stage(gen);
    x.page({gen,kind:'reserves',rows:[]});
    for(const options of pages)x.page({gen,...options});
    denied(()=>x.seal(gen));
    assert.equal(x.state(gen),'staging');
  }
  x.stage();
  x.page();
  x.page({kind:'reserves',rows:[row()]});
  x.seal(); // separate tables have separate ID namespaces
});

test('64 pages can hold exactly 2,000 rows per collection without truncation',t=>{
  const x=setup(t);
  x.stage();
  for(const kind of ['reserves','site_plans']) {
    for(let i=0;i<64;i++){
      const rows=Array.from({length:i<16?32:31},(_,j)=>row(i+'-'+j));
      x.page({kind,index:i,rows,pages:64,total:2000});
    }
  }
  x.seal();
  assert.equal(x.count(),128);
  assert.equal(x.one('SELECT sum(json_array_length(rows_json)) n FROM bt_sync_pages').n,4000);
});

test('the actor and generation must exist before staging, even with deferred foreign keys',t=>{
  const x=setup(t);
  x.stage('g',[actor]);
  x.stage('other',[second]);
  x.db.exec('BEGIN; PRAGMA defer_foreign_keys=ON;');
  denied(()=>x.page({gen:'other'}));
  denied(()=>x.page({user:second}));
  denied(()=>x.page({gen:'missing'}));
  x.db.exec('ROLLBACK');
  assert.equal(x.count(),0);
});

test('immutable staging, active and blocked pages cannot be altered or replaced, while revocation cascades',t=>{
  const x=setup(t);
  x.stage('g',[actor,second]);
  x.pair();x.pair('g',second);
  for(const state of ['staging','active','blocked']) {
    if(state==='active')x.seal();
    if(state==='blocked')x.run("UPDATE bt_generations SET state='blocked' WHERE gen='g'");
    denied(()=>x.run('UPDATE bt_sync_pages SET rows_json=rows_json'));
    denied(()=>x.run('DELETE FROM bt_sync_pages'));
    denied(()=>x.page({mode:'INSERT OR REPLACE'}));
    denied(()=>x.run(`INSERT OR REPLACE INTO bt_grants
      VALUES('g',?,'super_admin','{}','{"enabled":true}',?)`,actor,expires));
    if(state==='active') {
      x.run('DELETE FROM bt_grants WHERE gen=? AND actor=?','g',second);
      assert.equal(x.count(),2);
      assert.equal(x.one('SELECT count(*) n FROM bt_sync_pages WHERE actor=?',second).n,0);
      denied(()=>x.grant('g',second));
      denied(()=>x.page({user:second}));
    }
    assert.equal(x.state(),state);
  }
  x.run('DELETE FROM bt_generations WHERE gen=?','g');
  assert.equal(x.count(),0);
  assert.deepEqual(x.db.prepare('PRAGMA foreign_key_check').all(),[]);
});

test('an incomplete batch cannot retire a good generation, and a mutation blocks a coordinated snapshot',t=>{
  const x=setup(t,{coordinated:true});
  const claim=(nonce,op)=>x.run('INSERT INTO bt_plan_writers(nonce,org,site,operation) VALUES(?,?,?,?)',
    nonce.repeat(32),org,site,op);
  const release=nonce=>x.run("UPDATE bt_plan_writers SET status='released' WHERE nonce=?",nonce.repeat(32));
  claim('a','publish');
  x.stage();x.pair();x.seal();release('a');
  claim('b','publish');
  x.stage('next');
  x.page({gen:'next'});
  x.db.exec('BEGIN');
  x.run("UPDATE bt_generations SET state='blocked' WHERE gen='g'");
  denied(()=>x.seal('next'));
  x.db.exec('ROLLBACK');
  assert.equal(x.state(),'active');
  x.page({gen:'next',kind:'reserves',rows:[]});
  x.db.exec('BEGIN');
  x.run("UPDATE bt_generations SET state='blocked' WHERE gen='g'");
  x.seal('next');
  x.db.exec('COMMIT');
  release('b');
  claim('c','mutate');
  assert.equal(x.state('next'),'blocked');
  release('c');
});

test('an exact staging copy does not validate identical rows again and still requires complete grants',t=>{
  let visited=0;
  const x=setup(t,{observe:()=>visited++});
  x.stage('g',[actor,second]);
  const extra=Object.fromEntries(Array.from({length:37},(_,i)=>['field'+i,'value']));
  const rows=Array.from({length:32},(_,i)=>row('id'+i,extra));
  x.page({rows});
  assert.equal(visited,32);
  visited=0;
  const copy=user=>x.run(`INSERT INTO bt_sync_pages(gen,actor,kind,page,rows_json,page_count,row_count)
    SELECT ?,?,kind,page,rows_json,?,? FROM bt_sync_pages WHERE gen=? AND actor=? AND kind=? AND page=?`,
    'g',user,1,rows.length,'g',actor,'site_plans',0);
  denied(()=>copy('missing'));
  copy(second);
  denied(()=>copy(second));
  assert.equal(visited,0);
  assert.equal(x.one('SELECT rows_json FROM bt_sync_pages WHERE actor=?',second).rows_json,JSON.stringify(rows));
  x.page({kind:'reserves',rows:[]});
  denied(()=>x.seal());
  x.page({kind:'reserves',rows:[],user:second});
  x.seal();
  assert.equal(x.state(),'active');
});

test('different bytes or page coordinates always run the full validator',t=>{
  let visited=0;
  const x=setup(t,{observe:()=>visited++});
  x.stage('g',[actor,second]);
  x.stage('another',[second]);
  const original={pages:2,total:3,rows:[row()]};
  x.page(original);
  for(const delta of [
    {gen:'another'},{kind:'reserves'},{index:1},{pages:3},{total:4},
    {json:JSON.stringify(original.rows)+' '},
    {rows:[row('p',{title:'extra'})]},
    {rows:[['p','rev-2',row()[2]]]},
  ]) {
    x.db.exec('SAVEPOINT candidate');
    visited=0;
    x.page({...original,user:second,...delta});
    assert.ok(visited>=1,JSON.stringify(delta));
    x.db.exec('ROLLBACK TO candidate; RELEASE candidate');
  }
  const duplicate=JSON.stringify(original.rows).replace('}',',"chantier_id":"elsewhere"}');
  denied(()=>x.page({...original,user:second,json:duplicate}));
  denied(()=>x.page({...original,user:second,rows:[row('p',{organization_id:'foreign'})]}));
  denied(()=>x.page({...original,user:second,rows:[row('p',{chantier_id:'elsewhere'})]}));
  assert.equal(x.count(),1);
});

test('the first witness cannot authorize another scope or bypass duplicate-ID sealing',t=>{
  const x=setup(t);
  x.stage('g',[actor,second]);
  const rows=[row(),row()];
  for(const user of [actor,second]) {
    x.page({user,rows});
    x.page({user,kind:'reserves',rows:[]});
  }
  denied(()=>x.seal());
  for(const [gen,owner,project] of [['new-org','foreign',site],['new-site',org,'elsewhere']]) {
    x.stage(gen,[second],owner,project);
    denied(()=>x.page({gen,user:second,rows}));
  }
  assert.equal(x.state(),'staging');
});

test('scope keys cannot be repeated with a null, an escaped spelling or an identical value',t=>{
  const x=setup(t);x.stage();
  const base=JSON.stringify([row()]);
  for(const key of ['id','organization_id','chantier_id']) {
    const escaped='\\u'+key.charCodeAt(0).toString(16).padStart(4,'0')+key.slice(1);
    for(const k of [key,escaped])for(const value of [null,row()[2][key],'foreign']){
      denied(()=>x.page({json:base.replace('}',',"'+k+'":'+JSON.stringify(value)+'}')}));
    }
  }
  assert.equal(x.count(),0);
  x.page({rows:[row('p',{nested:{id:'b',organization_id:'c',chantier_id:'d'}})]});
  assert.equal(x.count(),1);
});
