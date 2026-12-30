import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {buildPlanJournalManifest,createPlanJournalReader} from './plan-journal-projection-v3.mjs';
import {photoSelection} from './plan-journal-photo-v3.mjs';
import {publishJournalPhotoIndexes as publish,readJournalPhotoCandidate as read} from './plan-journal-photo-mirror-v3.mjs';

const uid=i=>'00000000-0000-4000-8000-'+String(i).padStart(12,'0');
const org=uid(1),site='fixture',epoch=uid(2),generation=uid(3),actor=uid(4);
const scope={org,site,epoch,generation,revision:'14'},request={org,site,epoch,generation,actor};
const sha=v=>createHash('sha256').update(v).digest('hex');
const closed={message:'PLAN_JOURNAL_CLOSED'};
function setup(t,{actors=2,references=2,fault}={}){
  const sql=new DatabaseSync(':memory:');
  t.after(()=>sql.close());
  sql.exec('PRAGMA foreign_keys=ON');
  for(const name of ['plan-projection-v3','plan-journal-projection-v3','plan-journal-photo-mirror-v3']){
    sql.exec(readFileSync(new URL('./'+name+'.sql',import.meta.url),'utf8'));
  }
  const insert=sql.prepare('INSERT INTO bt_generations (gen,org,site,site_name,ai,expected_plans,expected_pins) VALUES (?,?,?,\'Test\',0,1,0)');
  insert.run(epoch,org,site);
  sql.prepare("UPDATE bt_generations SET state='blocked' WHERE gen=?").run(epoch);
  insert.run(generation,org,site);
  sql.prepare(`INSERT INTO bt_catalog(gen,plan,meta,selection,candidate,prepared,pins)
    VALUES(?,'a','{"id":"a"}','{"id":"a"}','{"resource_id":"a"}','{"version":2}','[]')`).run(generation);
  const control=JSON.stringify({enabled:true,documents_private:true,photos_private:true});
  const views=Array.from({length:actors},(_,i)=>{
    const who=uid(i+4),query={actor:who,org,site,photos:true};
    sql.prepare("INSERT INTO bt_grants VALUES(?,?,'admin','{}',?,?)").run(generation,who,control,Date.now()+60000);
    sql.prepare("INSERT INTO bt_review VALUES(?,?,'a','{}')").run(generation,who);
    const entries=Array.from({length:references},(_,n)=>[sha('q'+n),sha(who+'-'+n)]).sort(([a],[b])=>a<b?-1:1);
    return {query,payload:JSON.stringify({selection:photoSelection(scope,query),generation,entries})};
  });
  const doc=buildPlanJournalManifest(scope,views);
  sql.prepare('INSERT INTO bt_plan_journal_manifests VALUES (?,?,?,?)').run(generation,epoch,scope.revision,doc.manifest);
  const activate=()=>sql.prepare("UPDATE bt_generations SET state='active',valid_until=? WHERE gen=?")
    .run(Date.now()+60000,generation);
  const count=()=>sql.prepare('SELECT count(*) AS n FROM bt_plan_journal_photos').get().n;
  const db={
    prepare(text){
      const stmt=sql.prepare(text);
      return {bind(...values){
        return {
          run:()=>stmt.run(...values),
          all:async()=>({success:true,results:stmt.all(...values)}),
          first:async()=>{
            const item=stmt.get(...values);
            if(fault==='read'&&item)item.payload+=' ';
            return item;
          },
        };
      }};
    },
    withSession(kind){assert.equal(kind,'first-primary');return db;},
    async batch(statements){
      sql.exec('BEGIN');
      const list=[];
      try{
        for(const [i,s] of statements.entries()){
          if(fault==='batch'&&i===1)throw Error('interrupted');
          list.push({success:true,meta:{changes:s.run().changes}});
        }
        sql.exec('COMMIT');
      }catch(e){sql.exec('ROLLBACK');throw e;}
      if(fault==='ack')throw Error('lost');
      return list;
    },
  };
  return {sql,views,doc,db,activate,count};
}
test('only the exact approved actor indexes can be staged, reread and checked against the primary head',async t=>{
  const {db,views,doc,activate,count}=setup(t);
  assert.deepEqual(await publish(db,doc,[...views].reverse()),{actors:2,references:4});
  assert.equal(count(),2);
  await assert.rejects(read(db,request),closed);
  activate();
  const candidate=await read(db,request);
  assert.deepEqual(candidate,{generation,revision:'14',manifest:doc.manifest,payload:views[0].payload});
  let observations=0;
  const pool={async query({values}){
    observations++;
    return {command:'SELECT',rowCount:1,rows:[{proof:{...doc.head,challenge:values[2],observedAt:Date.now()}}]};
  }};
  const reader=createPlanJournalReader({minimum:doc.head,pool});
  const approved=await reader.read(views[0].query,()=>read(db,request),new AbortController().signal);
  assert.equal(observations,2);
  assert.deepEqual(approved,JSON.parse(views[0].payload));
  for(const patch of [{org:uid(8)},{site:'another'},{epoch:uid(9)},{generation:uid(9)},{actor:uid(9)}]){
    await assert.rejects(read(db,{...request,...patch}),closed);
  }
  await assert.rejects(publish(db,doc,views),closed);assert.equal(count(),2);
});
test('refuses incomplete coverage, duplicate actors, mixed leaves or replaced roots before inserting',async t=>{
  const {db,views,doc,count}=setup(t);
  for(const invalid of [[],[views[0]],[views[0],views[0]],[views[1],{...views[0],payload:views[1].payload}]]){
    await assert.rejects(publish(db,doc,invalid),closed);
  }
  const changed=structuredClone(views);
  const body=JSON.parse(changed[0].payload);body.entries.pop();changed[0].payload=JSON.stringify(body);
  await assert.rejects(publish(db,doc,changed),closed);
  await assert.rejects(publish(db,{...doc,head:{...doc.head,digest:'d'.repeat(64)}},views),closed);
  await assert.rejects(publish(db,buildPlanJournalManifest(scope,changed),changed),closed);
  assert.equal(count(),0);
});
test('SQL rejects undeclared, changed, replaced and removed live leaves, permits only blocked cleanup',async t=>{
  const {db,sql,views,doc,activate,count}=setup(t);
  const {payload}=views[0],key=JSON.parse(payload).selection;
  const add=sql.prepare('INSERT OR REPLACE INTO bt_plan_journal_photos VALUES(?,?,?,?,?)');
  assert.throws(()=>add.run(generation,actor,key,'f'.repeat(64),payload),/invalid photo index/);
  assert.throws(()=>add.run(generation,uid(9),key,sha(payload),payload),/invalid photo index/);
  await publish(db,doc,views);
  assert.throws(()=>sql.exec('DELETE FROM bt_plan_journal_photos'),/live photo index/);
  activate();
  assert.throws(()=>add.run(generation,actor,key,sha(payload),payload),/invalid photo index/);
  assert.throws(()=>sql.exec("UPDATE bt_plan_journal_photos SET actor='other'"),/sealed photo index/);
  assert.throws(()=>sql.exec('DELETE FROM bt_plan_journal_photos'),/live photo index/);
  sql.prepare("UPDATE bt_generations SET state='blocked' WHERE gen=?").run(generation);
  await assert.rejects(read(db,request),closed);
  sql.exec('DELETE FROM bt_plan_journal_photos');
  assert.equal(count(),0);
});
for(const fault of ['batch','ack','read']){
  test('stops without retry on '+fault+' failure',async t=>{
    const {db,views,doc,count}=setup(t,{fault});
    await assert.rejects(publish(db,doc,views),closed);
    assert.equal(count(),fault==='batch'?0:2);
  });
}
test('nine actors with 855 private proofs each use one index per actor',async t=>{
  const {db,views,doc,activate,count}=setup(t,{actors:9,references:855});
  assert.deepEqual(await publish(db,doc,views),{actors:9,references:7695});
  assert.equal(count(),9);activate();
  assert.equal(JSON.parse((await read(db,request)).payload).entries.length,855);
});
